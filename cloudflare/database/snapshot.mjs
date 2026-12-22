import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { constants, DatabaseSync } from "node:sqlite";
import { neon } from "@neondatabase/serverless";
import { d1Timestamp } from "../../lib/d1.ts";

export const businessTables = [
  "cf_jobs", "follow_exit_deliveries", "notification_accounts", "notification_channels",
  "notification_deliveries", "notification_logins", "notification_rotation", "position_events",
  "position_follow_verifications", "position_snapshots", "product_events", "product_visitors",
  "public_statements", "telegram_deliveries", "telegram_observations", "telegram_subscribers",
  "telegram_updates", "tg_bind_tokens", "trader_request_challenges", "trader_subscriptions",
  "trader_tracking_requests", "user_follows", "users", "watch_daily", "watch_feed",
];

const metadataTable = "neon_snapshot_manifest";
const parents = ["users", "user_follows", "notification_channels", "product_visitors", "telegram_subscribers", "trader_subscriptions"];
const rank = name => parents.includes(name) ? parents.indexOf(name) : parents.length;

function identifier(value) {
  if (typeof value !== "string" || !/^[a-z][a-z0-9_]*$/.test(value)) throw Error("Invalid snapshot identifier");
  return `"${value}"`;
}

function digest(rows) {
  const hash = createHash("sha256");
  for (const row of rows.map(values => JSON.stringify(values)).sort()) hash.update(row + "\n");
  return hash.digest("hex");
}

function literal(value) {
  return value === null ? "NULL" : `'${value.replaceAll("'", "''")}'`;
}

function insert(table, row) {
  const statement = `INSERT INTO ${table} VALUES (${row.map(literal).join(", ")});`;
  if (Buffer.byteLength(statement) > 100_000) throw Error(`D1 SQL statement length exceeded in ${table}`);
  return statement;
}

export function manifestSql(manifest) {
  return `CREATE TABLE ${metadataTable} (snapshot TEXT NOT NULL CHECK(json_valid(snapshot))) STRICT;\n` +
    insert(metadataTable, [JSON.stringify(manifest)]) + "\n";
}

export function snapshot(catalog, data, source) {
  const statements = [];
  const tables = catalog.map((table, index) => {
    const name = identifier(table.name);
    const columns = table.columns.map(column => `${identifier(column.name)} TEXT${column.required ? " NOT NULL" : ""}`);
    columns.push(`PRIMARY KEY (${table.primary_key.map(identifier).join(", ")})`);
    statements.push(`CREATE TABLE ${name} (${columns.join(", ")}) STRICT, WITHOUT ROWID;`);
    const rows = data[index];
    for (const row of rows) {
      if (row.length !== table.columns.length || row.some(value => value !== null && typeof value !== "string")) {
        throw Error(`Unexpected source row format in ${name}`);
      }
      statements.push(insert(name, row));
    }
    return { ...table, rows: rows.length, sha256: digest(rows) };
  });
  const manifest = { ...source, tables };
  return { manifest, dump: statements.join("\n") + "\n" + manifestSql(manifest) };
}

export function verify(manifest, dump) {
  const { tables } = manifest;
  const db = new DatabaseSync(":memory:");
  db.setAuthorizer(action => action === constants.SQLITE_ATTACH ? constants.SQLITE_DENY : constants.SQLITE_OK);
  try {
    try { db.exec(dump); } catch { throw Error("Could not load the SQLite export"); }
    const actual = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(row => row.name);
    if (JSON.stringify(actual) !== JSON.stringify([metadataTable, ...tables.map(table => table.name)].sort())) {
      throw Error("Snapshot tables differ");
    }
    const metadata = db.prepare(`SELECT snapshot FROM ${metadataTable}`).all();
    if (metadata.length !== 1 || metadata[0].snapshot !== JSON.stringify(manifest)) throw Error("Snapshot manifest differs");
    if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok") throw Error("SQLite integrity check failed");
    return tables.map(table => {
      const name = identifier(table.name);
      const schema = db.prepare(`PRAGMA table_info(${name})`).all();
      const expected = table.columns.map(column => ({
        name: column.name, type: "TEXT", notnull: Number(column.required), pk: table.primary_key.indexOf(column.name) + 1,
      }));
      if (JSON.stringify(schema.map(({ name, type, notnull, pk }) => ({ name, type, notnull, pk }))) !== JSON.stringify(expected)) {
        throw Error(`Column or primary key mismatch in ${name}`);
      }
      const query = db.prepare(`SELECT ${table.columns.map(column => identifier(column.name)).join(", ")} FROM ${name}`);
      query.setReturnArrays(true);
      const rows = query.all();
      if (rows.length !== table.rows || digest(rows) !== table.sha256) throw Error(`Row count or content mismatch in ${name}`);
      return rows;
    });
  } finally {
    db.close();
  }
}

export function postgresRecovery(manifest, dump) {
  const rows = verify(manifest, dump);
  // shortcut: parent order matches the current schema, revisit when adding foreign keys.
  const tables = manifest.tables.map((table, index) => ({ ...table, data: rows[index] }))
    .sort((a, b) => rank(a.name) - rank(b.name));
  const names = tables.map(table => `public.${identifier(table.name)}`);
  const occupied = names.map(name => `EXISTS (SELECT FROM ${name})`).join(" OR ");
  const sql = [
    "BEGIN;",
    "SET LOCAL standard_conforming_strings = on;",
    "SET LOCAL lock_timeout = '3s';",
    "SET LOCAL TIME ZONE 'UTC';",
    `LOCK TABLE ${names.join(", ")} IN SHARE ROW EXCLUSIVE MODE;`,
    `DO $empty$ BEGIN IF ${occupied} THEN RAISE EXCEPTION 'Recovery requires empty business tables'; END IF; END $empty$;`,
  ];
  for (const [index, table] of tables.entries()) {
    if (!table.data.length) continue;
    const name = names[index];
    const columns = table.columns.map(column => identifier(column.name));
    const override = table.columns.some(column => column.identity === "a") ? " OVERRIDING SYSTEM VALUE" : "";
    const values = table.data.map(row => `(${row.map(literal).join(", ")})`).join(",\n");
    // Precision triggers must leave already-normalized prices and ticks intact.
    sql.push(`ALTER TABLE ${name} DISABLE TRIGGER USER;`,
      `INSERT INTO ${name} (${columns.join(", ")})${override} VALUES\n${values};`,
      `ALTER TABLE ${name} ENABLE TRIGGER USER;`);
  }
  for (const sequence of manifest.sequences) {
    const value = sequence.last_value ?? sequence.start_value;
    if (typeof value !== "string" || !/^-?\d+$/.test(value)) throw Error("Invalid sequence position");
    sql.push(`SELECT pg_catalog.setval('public.${identifier(sequence.sequencename)}', ${value}, ${sequence.last_value !== null});`);
  }
  return sql.concat("COMMIT;", "").join("\n");
}

function runtimeRows(manifest, dump) {
  return verify(manifest,dump).map((rows,i) => rows.map(row=>row.map((value,j)=>{
    if (value === null) return null;
    const {type} = manifest.tables[i].columns[j];
    if (type === "timestamp with time zone") {
      const normalized = d1Timestamp(value);
      if (normalized === value && value !== "infinity" && value !== "-infinity" && !value.endsWith("Z")) {
        throw Error("Unrecognized PostgreSQL timestamp");
      }
      return normalized;
    }
    if (type === "boolean") {
      if (value === "true" || value === "t") return "1";
      if (value === "false" || value === "f") return "0";
      throw Error("Unrecognized PostgreSQL boolean");
    }
    return value;
  })));
}

export function runtimeSeed(manifest, dump) {
  const rows = runtimeRows(manifest,dump);
  const sql = [readFileSync(new URL("./schema.sql",import.meta.url),"utf8")];
  const tables = manifest.tables.map((table,i)=>({...table,data:rows[i]})).sort((a,b)=>rank(a.name)-rank(b.name));
  for (const table of tables) {
    const columns = table.columns.map(column=>identifier(column.name));
    for (const row of table.data) sql.push(insert(`${identifier(table.name)} (${columns.join(",")})`,row));
  }
  for (const seq of manifest.sequences) {
    const value = seq.last_value;
    if (value === null) continue;
    if (typeof value !== "string" || !/^-?\d+$/.test(value)) throw Error("Invalid sequence position");
    if (seq.sequencename === "notification_device_ids") {
      sql.push(`UPDATE notification_device_sequence SET last_id=${value} WHERE id=1;`);
      continue;
    }
    const table = tables.find(row=>row.columns.some(c=>c.identity==="a" && row.name+"_"+c.name+"_seq"===seq.sequencename));
    if (!table || BigInt(value)<0n) throw Error("Sequence has no D1 identity column");
    const name=literal(table.name);
    sql.push(`UPDATE sqlite_sequence SET seq=max(seq,${value}) WHERE name=${name};`,
      `INSERT INTO sqlite_sequence(name,seq) SELECT ${name},${value} WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name=${name});`);
  }
  return sql.concat("").join("\n");
}

export function verifyRuntime(manifest, snapshotDump, runtimeDump) {
  const expected=runtimeRows(manifest,snapshotDump);
  const db=new DatabaseSync(":memory:");
  db.setAuthorizer(action=>action===constants.SQLITE_ATTACH?constants.SQLITE_DENY:constants.SQLITE_OK);
  try {
    // Exports can order parent and child tables differently.
    db.exec("PRAGMA foreign_keys=OFF");
    try { db.exec(runtimeDump); } catch { throw Error("Could not load the D1 runtime export"); }
    if (db.prepare("PRAGMA foreign_key_check").get()) throw Error("D1 runtime foreign key mismatch");
    for (const [i,table] of manifest.tables.entries()) {
      const fields=table.columns.map(c=>`CAST(${identifier(c.name)} AS TEXT)`).join(",");
      const stmt=db.prepare(`SELECT ${fields} FROM ${identifier(table.name)}`);
      stmt.setReturnArrays(true);
      if (digest(stmt.all())!==digest(expected[i])) throw Error(`D1 runtime content mismatch in ${table.name}`);
    }
  } finally { db.close(); }
}

function readCatalog(sql) {
  return sql`SELECT n.nspname AS schema, c.relname AS name, c.relkind::text AS kind, c.relrowsecurity AS rls,
    (SELECT json_agg(json_build_object('name', a.attname, 'type', format_type(a.atttypid, a.atttypmod),
        'required', a.attnotnull, 'identity', a.attidentity::text, 'default', pg_get_expr(d.adbin, d.adrelid)) ORDER BY a.attnum)
      FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) AS columns,
    ARRAY(SELECT a.attname::text FROM pg_constraint p
      CROSS JOIN LATERAL unnest(p.conkey) WITH ORDINALITY k(attnum, ordinal)
      JOIN pg_attribute a ON a.attrelid = p.conrelid AND a.attnum = k.attnum
      WHERE p.conrelid = c.oid AND p.contype = 'p' ORDER BY k.ordinal) AS primary_key,
    ARRAY(SELECT pg_get_constraintdef(p.oid) FROM pg_constraint p WHERE p.conrelid = c.oid ORDER BY p.conname) AS constraints
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' AND c.relkind IN ('r', 'p', 'f', 'm')
    ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C"`;
}

async function capture(directory) {
  const url = process.env.NEON_DATABASE_URL;
  if (!url) throw Error("Set NEON_DATABASE_URL to the authorized Neon source");
  let source;
  try { source = new URL(url); } catch { throw Error("Invalid Neon source URL"); }
  if (!source.hostname.endsWith(".neon.tech") || !source.password || !["postgres:", "postgresql:"].includes(source.protocol)) {
    throw Error("Expected a Neon PostgreSQL source URL");
  }
  const sql = neon(url, { fetchOptions: { cache: "no-store" } });
  // shortcut: capture fits in one Neon HTTP response, switch to a streaming transaction as the archive grows.
  const transaction = queries => sql.transaction(queries, {
    isolationLevel: "RepeatableRead", readOnly: true, fetchOptions: { signal: AbortSignal.timeout(60_000) },
  }).catch(error => {
    throw Error(`Neon read-only snapshot failed (${error.code ?? error.name})`);
  });
  const [catalog] = await transaction([readCatalog(sql)]);
  if (JSON.stringify(catalog.map(table => table.name)) !== JSON.stringify(businessTables) ||
      catalog.some(table => table.schema !== "public" || table.kind !== "r" || !table.primary_key.length)) {
    throw Error("Unexpected source table or primary key layout");
  }
  const [, [sourceState], confirmed, sequences, ...data] = await transaction([
    sql`SELECT set_config('TimeZone', 'UTC', true), set_config('DateStyle', 'ISO, YMD', true),
      set_config('row_security', 'off', true)`,
    sql`SELECT transaction_timestamp()::text AS captured_at, pg_current_snapshot()::text AS transaction_snapshot,
      current_setting('server_version') AS postgres_version, pg_database_size(current_database())::text AS source_bytes`,
    readCatalog(sql),
    sql`SELECT schemaname, sequencename, start_value::text, increment_by::text, last_value::text, cycle,
      has_sequence_privilege(format('%I.%I', schemaname, sequencename), 'SELECT, USAGE') AS readable
      FROM pg_sequences WHERE schemaname = 'public' ORDER BY sequencename`,
    ...catalog.map(table => {
      const values = table.columns.map(column => `${identifier(column.name)}::text`).join(", ");
      return sql.query(`SELECT json_build_array(${values})::text AS cells FROM public.${identifier(table.name)}`);
    }),
  ]);
  if (JSON.stringify(confirmed) !== JSON.stringify(catalog)) throw Error("Neon schema changed during snapshot preparation");
  if (sequences.some(sequence => !sequence.readable)) throw Error("Neon source role cannot read every sequence");
  const { manifest, dump } = snapshot(catalog, data.map(rows => rows.map(({ cells }) => JSON.parse(cells))), {
    ...sourceState, sequences,
  });
  mkdirSync(directory, { mode: 0o700 });
  const options = { mode: 0o600, flag: "wx" };
  writeFileSync(join(directory, "snapshot.sql"), dump, options);
  writeFileSync(join(directory, "manifest.json"), JSON.stringify(manifest, null, 2), options);
  return manifest;
}

if (import.meta.main) {
  try {
    const [command, path, dump, output, ...extra] = process.argv.slice(2);
    let result;
    if (command === "capture" && path && !dump) {
      result = await capture(path);
    } else if (command === "verify" && path && dump && !output) {
      result = JSON.parse(readFileSync(path, "utf8"));
      verify(result, readFileSync(dump, "utf8"));
    } else if (command === "recover" && path && dump && output && !extra.length) {
      result = JSON.parse(readFileSync(path, "utf8"));
      writeFileSync(output, postgresRecovery(result, readFileSync(dump, "utf8")), { mode: 0o600, flag: "wx" });
    } else if ((command === "seed" || command === "verify-runtime") && path && dump && output && !extra.length) {
      result = JSON.parse(readFileSync(path,"utf8"));
      const snapshotDump = readFileSync(dump,"utf8");
      if (command === "seed") writeFileSync(output,runtimeSeed(result,snapshotDump),{mode:0o600,flag:"wx"});
      else verifyRuntime(result,snapshotDump,readFileSync(output,"utf8"));
    } else {
      throw Error("Usage: snapshot.mjs capture <directory> | verify <manifest> <snapshot> | recover|seed|verify-runtime <manifest> <snapshot> <sql-file>");
    }
    console.log(JSON.stringify({ capturedAt: result.captured_at, tables: result.tables.length,
      rows: result.tables.reduce((total, table) => total + table.rows, 0), sequences: result.sequences.length }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
