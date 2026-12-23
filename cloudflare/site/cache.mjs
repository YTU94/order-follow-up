// Keep serialized copies: restoring market precision mutates the returned object.
const slot = Symbol.for("aoying-position-watch/public-snapshot-cache");
const entries = globalThis[slot] ??= new Map();
const cache = {
  async get(key) {
    const entry = entries.get(key);
    if (entry && Date.now() < entry.until) return JSON.parse(entry.json);
    entries.delete(key);
    return null;
  },
  async set(key, value, { ttl } = {}) {
    if (!(ttl > 0) || !/^positions\/(public-snapshots|consensus-close)\//.test(key)) return;
    entries.delete(key);
    if (entries.size >= 64) entries.delete(entries.keys().next().value);
    entries.set(key, { json: JSON.stringify(value), until: Date.now() + ttl * 1000 });
  },
};
export const getCache = () => cache;
