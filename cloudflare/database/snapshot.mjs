import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { constants, DatabaseSync } from "node:sqlite";

// Keep the original manifest identifier to validate archived dumps offline.
const metadataTable = "neon_snapshot_manifest";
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

if (import.meta.main) {
  try {
    const [command, path, dump, ...extra] = process.argv.slice(2);
    if (command !== "verify" || !path || !dump || extra.length) throw Error("Usage: snapshot.mjs verify <manifest> <snapshot>");
    const result = JSON.parse(readFileSync(path, "utf8"));
    verify(result, readFileSync(dump, "utf8"));
    console.log(JSON.stringify({ capturedAt: result.captured_at, tables: result.tables.length,
      rows: result.tables.reduce((total, table) => total + table.rows, 0), sequences: result.sequences.length }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
