import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { constants, DatabaseSync } from "node:sqlite";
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

if (import.meta.main) {
  try {
    const [command, path, dump, output, ...extra] = process.argv.slice(2);
    let result;
    if (command === "verify" && path && dump && !output) {
      result = JSON.parse(readFileSync(path, "utf8"));
      verify(result, readFileSync(dump, "utf8"));
    } else if ((command === "seed" || command === "verify-runtime") && path && dump && output && !extra.length) {
      result = JSON.parse(readFileSync(path,"utf8"));
      const snapshotDump = readFileSync(dump,"utf8");
      if (command === "seed") writeFileSync(output,runtimeSeed(result,snapshotDump),{mode:0o600,flag:"wx"});
      else verifyRuntime(result,snapshotDump,readFileSync(output,"utf8"));
    } else {
      throw Error("Usage: snapshot.mjs verify <manifest> <snapshot> | seed|verify-runtime <manifest> <snapshot> <sql-file>");
    }
    console.log(JSON.stringify({ capturedAt: result.captured_at, tables: result.tables.length,
      rows: result.tables.reduce((total, table) => total + table.rows, 0), sequences: result.sequences.length }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
