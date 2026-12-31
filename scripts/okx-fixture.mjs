import { readFileSync } from "node:fs";
import { after } from "node:test";
import { profiles } from "../lib/catalog.ts";

// Exercise two venues for one trader without enabling an OKX account in production.
export function addOkx(t) {
  const okxCode = "0123456789ABCDEF";
  const profile = { key: "aoying-okx", slug: "aoying", name: "熬鹰", mark: "熬", platform: "OKX", color: "violet",
    source: "leader", url: "https://www.okx.com/zh-hans/copy-trading/account/" + okxCode, okxCode, archiveKey: "aoying-okx" };
  profiles.unshift(profile);
  const restore = () => profiles.splice(profiles.indexOf(profile), 1);
  if (t) t.after(restore);
  else after(restore);
  return profile;
}

// Grant this fixture the same public snapshot and archive access as the second venue.
export function okxSchema() {
  return readFileSync(new URL("../cloudflare/database/schema.sql", import.meta.url), "utf8")
    .replace(/'(job\/trader-position-archive\/|consensus\/close\/)?aoying-binance'/g,
      (match, prefix = "") => `'${prefix}aoying-okx',${match}`);
}
