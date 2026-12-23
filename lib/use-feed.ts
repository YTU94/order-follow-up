import { restoreMarketData } from "./market-storage";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";

import { applyFeedPage, rememberFeed, type Packet } from "./feed-page";

export async function fetchFeed<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("Source unavailable");
  return restoreMarketData(await response.json());
}

type Entry<T> = { packet: Packet<T>; seed?: Packet<T> };

export function useFeed<T extends object>(url: string | null, interval: number, merge?: (previous: T, page: T, refresh: boolean) => T, initial?: Packet<T>,
  readHead?: (signal: AbortSignal) => Promise<Packet<T>>) {
  const [cache, setCache] = useState(() => new Map<string, Entry<T>>());
  const [pending, setPending] = useState<{ url: string; silent: boolean } | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const previousUrl = useRef(url);
  const load = useCallback(async (cursor?: string, silent = false) => {
    if (!url || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending({ url, silent });
    if (cursor) setPageError(null);
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const path = cursor ? url + "&cursor=" + encodeURIComponent(cursor) : url;
      const result = readHead && !cursor ? await readHead(controller.signal) : await fetchFeed<Packet<T>>(path, controller.signal);
      if ((!result.snapshot && result.state !== "unsupported") || (cursor && !result.snapshot)) throw new Error("Invalid feed response");
      if (request.current !== controller) return;
      setCache(previous => {
        const entry = previous.get(url);
        return rememberFeed(previous, url, { seed: entry?.seed, packet: applyFeedPage(entry?.packet, result, cursor, merge) });
      });
    } catch {
      if (request.current === controller) {
        if (cursor) setPageError(url);
        else setCache(previous => {
          const entry = previous.get(url);
          const last = entry?.packet.snapshot ?? null;
          return rememberFeed(previous, url, { seed: entry?.seed, packet: {
            ...entry?.packet, refreshFailed: true, state: last ? "stale" : "unavailable", snapshot: last,
          } });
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

  const entry = url ? cache.get(url) : undefined;
  const newSeed = initial && initial !== entry?.seed ? initial : undefined;
  const reading = newSeed ?? entry?.packet ?? null;
  const enter = useEffectEvent((key: string) => {
    const active = newSeed ? { packet: newSeed, seed: newSeed } : entry;
    if (active) setCache(previous => rememberFeed(previous, key, active));
    return { cached: Boolean(entry), fresh: reading?.state === "fresh" || reading?.state === "unsupported" };
  });
  useEffect(() => {
    const changed = previousUrl.current !== url;
    previousUrl.current = url;
    setPageError(null);
    if (!url) return;
    const { cached, fresh } = enter(url);
    let timer: number | undefined;
    function poll(silent = false) {
      if (!document.hidden) void load(undefined, silent);
      if (interval) timer = window.setTimeout(poll, interval);
    }
    function resume() {
      if (document.hidden) return;
      window.clearTimeout(timer);
      poll();
    }
    if (changed && cached) poll(true);
    else if (!fresh) poll();
    else if (interval) timer = window.setTimeout(poll, interval);
    if (interval) document.addEventListener("visibilitychange", resume);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
      request.current?.abort();
      request.current = null;
      setPending(null);
    };
  }, [initial, interval, load, url]);

  const busy = Boolean(url && url === pending?.url);
  return { reading: url ? reading : null, busy, refreshing: busy && !pending?.silent, pagingError: Boolean(url && url === pageError), load };
}
