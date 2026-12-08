import { useCallback, useEffect, useRef, useState } from "react";

type Packet<T> = { state: "fresh" | "stale" | "unavailable" | "unsupported"; snapshot: T | null };

export function useFeed<T>(url: string | null, interval: number, merge?: (previous: T, page: T) => T) {
  const [cache, setCache] = useState<Record<string, Packet<T>>>({});
  const [pending, setPending] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const pagedUrl = useRef<string | null>(null);
  const load = useCallback(async (cursor?: string) => {
    if (!url || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(url);
    setPageError(null);
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const path = cursor ? `${url}&cursor=${encodeURIComponent(cursor)}` : url;
      const response = await fetch(path, { signal: controller.signal, cache: "no-store" });
      if (!response.ok) throw new Error("Source unavailable");
      const result: Packet<T> = await response.json();
      if ((!result.snapshot && result.state !== "unsupported") || (cursor && !result.snapshot)) throw new Error("Invalid feed response");
      if (request.current !== controller) return;
      pagedUrl.current = cursor ? url : null;
      setCache(previous => {
        const existing = previous[url]?.snapshot;
        if (cursor && merge && existing && result.snapshot) {
          const state = previous[url].state === "stale" ? "stale" : result.state;
          return { ...previous, [url]: { state, snapshot: merge(existing, result.snapshot) } };
        }
        return { ...previous, [url]: result };
      });
    } catch {
      if (request.current === controller) {
        if (cursor) setPageError(url);
        else setCache(previous => {
          const last = previous[url]?.snapshot ?? null;
          return { ...previous, [url]: { state: last ? "stale" : "unavailable", snapshot: last } };
        });
      }
    } finally {
      window.clearTimeout(timeout);
      if (request.current === controller) {
        request.current = null;
        setPending(null);
      }
    }
  }, [merge, url]);

  useEffect(() => {
    if (!url) return;
    function visibleRead() { if (!document.hidden && pagedUrl.current !== url) void load(); }
    void load();
    const timer = interval ? window.setInterval(visibleRead, interval) : undefined;
    if (interval) document.addEventListener("visibilitychange", visibleRead);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibleRead);
      request.current?.abort();
      request.current = null;
    };
  }, [interval, load, url]);

  return { reading: (url && cache[url]) || null, busy: Boolean(url && url === pending), pagingError: Boolean(url && url === pageError), load };
}
