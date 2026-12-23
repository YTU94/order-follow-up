import { restoreMarketData } from "./market-storage";
import { useCallback, useEffect, useRef, useState } from "react";

import { applyFeedPage, type Packet } from "./feed-page";

export async function fetchFeed<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("Source unavailable");
  return restoreMarketData(await response.json());
}

export function useFeed<T extends object>(url: string | null, interval: number, merge?: (previous: T, page: T, refresh: boolean) => T, initial?: Packet<T>,
  readHead?: (signal: AbortSignal) => Promise<Packet<T>>) {
  const [cache, setCache] = useState<Record<string, Packet<T>>>(() => url && initial ? { [url]: initial } : {});
  const [pending, setPending] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const seeds = useRef<Record<string, Packet<T>>>({});
  const freshAt = useRef<Record<string, number>>({});
  const load = useCallback(async (cursor?: string) => {
    if (!url || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(url);
    if (cursor) setPageError(null);
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const path = cursor ? `${url}&cursor=${encodeURIComponent(cursor)}` : url;
      const result = readHead && !cursor ? await readHead(controller.signal) : await fetchFeed<Packet<T>>(path, controller.signal);
      if ((!result.snapshot && result.state !== "unsupported") || (cursor && !result.snapshot)) throw new Error("Invalid feed response");
      if (request.current !== controller) return;
      if (!cursor) freshAt.current[url] = result.state === "fresh" || result.state === "unsupported" ? Date.now() : 0;
      setCache(previous => ({ ...previous, [url]: applyFeedPage(previous[url], result, cursor, merge) }));
    } catch {
      if (request.current === controller) {
        if (!cursor) freshAt.current[url] = 0;
        if (cursor) setPageError(url);
        else setCache(previous => {
          const last = previous[url]?.snapshot ?? null;
          return { ...previous, [url]: { ...previous[url], refreshFailed: true, state: last ? "stale" : "unavailable", snapshot: last } };
        });
      }
    } finally {
      window.clearTimeout(timeout);
      if (request.current === controller) {
        request.current = null;
        setPending(null);
      }
    }
  }, [merge, url, readHead]);

  useEffect(() => {
    if (!url) return;
    if (initial && seeds.current[url] !== initial) {
      seeds.current[url] = initial;
      freshAt.current[url] = initial.state === "fresh" || initial.state === "unsupported" ? Date.now() : 0;
      setCache(previous => previous[url] === initial ? previous : { ...previous, [url]: initial });
    }
    let timer: number | undefined;
    function poll() {
      if (!document.hidden) void load();
      if (interval) timer = window.setTimeout(poll, interval);
    }
    function resume() {
      if (document.hidden) return;
      window.clearTimeout(timer);
      poll();
    }
    const remaining = (freshAt.current[url] || 0) + interval - Date.now();
    if (!freshAt.current[url] || (interval && remaining <= 0)) poll();
    else if (interval) timer = window.setTimeout(poll, remaining);
    if (interval) document.addEventListener("visibilitychange", resume);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
      request.current?.abort();
      request.current = null;
      setPending(null);
    };
  }, [initial, interval, load, url]);

  return { reading: url ? cache[url] ?? initial ?? null : null, busy: Boolean(url && url === pending), pagingError: Boolean(url && url === pageError), load };
}
