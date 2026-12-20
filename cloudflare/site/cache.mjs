// The Worker always reads the public snapshots from Neon. Only Vercel populates caches.
export const getCache = () => ({ async get() { return null; }, async set() {} });
