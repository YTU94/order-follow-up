import { AsyncLocalStorage } from "node:async_hooks";
export { getCache } from "../site/cache.mjs";
export const scope = new AsyncLocalStorage();
export function cache(load) {
  const calls = new WeakMap();
  return (...args) => {
    const request = scope.getStore();
    if (!request) return load(...args);
    if (!calls.has(request)) calls.set(request, new Map());
    const values = calls.get(request);
    const key = JSON.stringify(args);
    if (!values.has(key)) values.set(key, load(...args));
    return values.get(key);
  };
}

export class QueueClient {
  send() { throw new Error("Vercel queues are not available in Workers"); }
}
