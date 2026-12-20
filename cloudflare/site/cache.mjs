// Shared snapshots and leases live in Neon. Skip the optional regional cache in Workers.
export const getCache = () => ({ async get() { return null; }, async set() {} });
