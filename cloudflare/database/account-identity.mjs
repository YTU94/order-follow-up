import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const migration = readFileSync(new URL("./account-identity.sql", import.meta.url), "utf8");
export function missingColumns(columns) {
  return migration.split("\n").filter(line => {
    const column = line.match(/^ALTER TABLE users ADD COLUMN (\w+) TEXT;$/)?.[1];
    return column && !columns.some(row => row.name === column);
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const execute = command => JSON.parse(execFileSync("./node_modules/.bin/wrangler", [
    "d1", "execute", "aoying-position-watch-d1", "-c", "cloudflare/private/wrangler.jsonc",
    process.argv.includes("--remote") ? "--remote" : "--local", "--json", "--command", command,
  ], { encoding: "utf8" }))[0].results;
  const pending = () => missingColumns(execute("PRAGMA table_info(users)"));
  for (const sql of pending()) {
    console.log(sql);
    execute(sql);
  }
  if (pending().length) throw Error("Incomplete users migration");
  console.log("Account columns ready");
}
