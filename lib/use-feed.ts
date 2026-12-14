import { useCallback, useEffect, useRef, useState } from "react";

import { applyFeedPage, type Packet } from "./feed-page";

export function useFeed<T extends { nextCursor?: string }>(url: string | null, interval: number, merge?: (previous: T, page: T, refresh: boolean) => T,
  initial?: Packet<T>, cacheKey = url) {
  const [cache, setCache] = useState<Record<string, Packet<T>>>(() => cacheKey && initial ? { [cacheKey]: initial } : {});
  const [pending, setPending] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const load = useCallback(async (cursor?: string) => {
    if (!url || !cacheKey || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(url);
    if (cursor) setPageError(null);
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const path = cursor ? `${url}&cursor=${encodeURIComponent(cursor)}` : url;
      const response = await fetch(path, { signal: controller.signal });
      if (!response.ok) throw new Error("Source unavailable");
      const result: Packet<T> = await response.json();
      if ((!result.snapshot && result.state !== "unsupported") || (cursor && !result.snapshot)) throw new Error("Invalid feed response");
      if (request.current !== controller) return;
      setCache(previous => ({ ...previous, [cacheKey]: applyFeedPage(previous[cacheKey], result, cursor, merge) }));
    } catch {
      if (request.current === controller) {
        if (cursor) setPageError(url);
        else setCache(previous => {
          const last = previous[cacheKey]?.snapshot ?? null;
          return { ...previous, [cacheKey]: { ...previous[cacheKey], state: last ? "stale" : "unavailable", snapshot: last } };
        });
      }
    } finally {
      window.clearTimeout(timeout);
      if (request.current === controller) {
        request.current = null;
        setPending(null);
      }
    }
  }, [cacheKey, merge, url]);

  useEffect(() => {
    if (!url) return;
    function visibleRead() { if (!document.hidden) void load(); }
    if (!initial || initial.state === "unavailable" || initial.state === "stale") visibleRead();
    const timer = interval ? window.setInterval(visibleRead, interval) : undefined;
    if (interval) document.addEventListener("visibilitychange", visibleRead);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibleRead);
      request.current?.abort();
      request.current = null;
    };
  }, [initial, interval, load, url]);

  return { reading: (cacheKey && cache[cacheKey]) || null, busy: Boolean(url && url === pending), pagingError: Boolean(url && url === pageError), load };
}
