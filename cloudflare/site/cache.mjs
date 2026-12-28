import { siteUrl } from "../../lib/site-config.ts";

// Keep serialized copies: restoring market precision mutates the returned object.
const slot = Symbol.for("aoying-position-watch/public-snapshot-cache");
const entries = globalThis[slot] ??= new Map();
const publicSnapshot = /^positions\/(public-snapshots|consensus-close|trader-samples)\//;
const expiresHeader = "X-Aoying-Snapshot-Expires";

function cacheUrl(key) {
  const backend = process.env.DATABASE_BACKEND === "d1" ? "d1" : "neon";
  return new URL("/.aoying-snapshots/" + backend + "/" + encodeURIComponent(key), siteUrl).href;
}

function remember(url, entry) {
  entries.delete(url);
  const until = globalThis.caches?.default ? Math.min(entry.until, Date.now() + 60_000) : entry.until;
  entries.set(url, { json: entry.json, until });
  if (entries.size > 64) entries.delete(entries.keys().next().value);
}

async function get(key) {
  if (!publicSnapshot.test(key)) return null;
  try {
    const url = cacheUrl(key);
    let entry = entries.get(url);
    if (!entry || entry.until <= Date.now()) {
      entries.delete(url);
      const hit = await globalThis.caches?.default.match(url);
      const until = Number(hit?.headers.get(expiresHeader));
      if (!hit || !(until > Date.now())) return null;
      entry = { json: await hit.text(), until };
    }
    const value = JSON.parse(entry.json);
    remember(url, entry);
    return value;
  } catch { return null; }
}

async function set(key, value, { ttl } = {}) {
  if (!publicSnapshot.test(key) || !Number.isFinite(ttl) || ttl <= 0) return;
  try {
    const url = cacheUrl(key);
    const entry = { json: JSON.stringify(value), until: Date.now() + ttl * 1000 };
    remember(url, entry);
    await globalThis.caches?.default.put(url, new Response(entry.json, { headers: {
      "Content-Type": "application/json", "Cache-Control": "public, max-age=" + ttl, [expiresHeader]: String(entry.until),
    } }));
  } catch { /* The isolate copy remains available if the edge write fails. */ }
}

export const getCache = () => ({ get, set });
