import { publicStatement } from "../d1-public.ts";
import { profiles, usesBinanceHistory } from "../catalog.ts";
import { tradeBookKey } from "../copy-trades.ts";
import { requireD1, d1Json } from "../d1.ts";
import { binanceReplaySource, positionCoverage, type State } from "../model.ts";
import { hasHistory } from "../site.ts";
import { archivedTraders, traderCheckMaxAge, jobKey, type TraderArchiveProgress, sampleMaxAge } from "./store.ts";

export async function readBinanceCollectorHealth() {
  const collectors = profiles.filter(profile => profile.platform === "币安");
  const keys = collectors.flatMap(profile => usesBinanceHistory(profile)
    ? [tradeBookKey(profile.key), jobKey(profile.key)] : [tradeBookKey(profile.key)]);
  const sqlite = requireD1();
  const rows = await sqlite.query(publicStatement("binanceCollectorHealth", JSON.stringify(keys)));
  const tasks = collectors.map(profile => {
    const bookMs = Number(rows.find(row => row.feed_key === tradeBookKey(profile.key))?.book_ms);
    const book = new Date(bookMs);
    const bookAt = bookMs > 0 && Number.isFinite(book.getTime()) ? book.toISOString() : null;
    const problems: string[] = [];
    if (!bookAt || expired(bookAt)) problems.push("book");
    const job = profile.source === "binance" ? profile.key : "binance/" + profile.key;
    if (!usesBinanceHistory(profile)) return { job, bookAt, problems };
    const historyAt: string | null = rows.find(row => row.feed_key === jobKey(profile.key))?.history_at ?? null;
    if (!historyAt || expired(historyAt, 10 * 60_000)) problems.push("history");
    return { job, bookAt, historyAt, problems };
  });
  return { ok: tasks.length > 0 && tasks.every(task => task.problems.length === 0), tasks };
}

export async function readTraderArchiveHealth(summary = false) {
  const sqlite = requireD1();
  const [rows, counts] = (await sqlite.batch([
    publicStatement("traderHealthProgress", JSON.stringify(archivedTraders.map(p => jobKey(p.key)))),
    publicStatement(summary ? "traderHealthSnapshots" : "traderHealthCounts", JSON.stringify(archivedTraders.map(p => p.key))),
  ])).map(result => result.results);
  const accounts = Object.fromEntries(archivedTraders.map(profile => {
    const packet = rows.find(row => row.feed_key === jobKey(profile.key))?.packet;
    const progress = d1Json(packet) as TraderArchiveProgress | undefined;
    const totals = counts.find(row => row.account_key === profile.key);
    const current = progress?.current;
    const history = progress?.history;
    const checkedAt = progress?.checkedAt ?? null;
    const alive = !!checkedAt && !expired(checkedAt);
    const sampledAt = current?.snapshot?.updatedAt ?? null;
    const ageLimit = sampleMaxAge(current?.snapshot?.source);
    const currentState = current?.state === "fresh" && (!sampledAt || expired(sampledAt, ageLimit))
      ? "stale" : current?.state ?? "unavailable";
    // Position collection advances checkedAt even when a history refresh fails or isn't due.
    const historyState = history ? savedHistoryState(history, history.updatedAt) : "unavailable";
    const replay = current?.snapshot?.replay;
    const coverage = replay && {
      orders: replay.orders, orderTotal: replay.orderTotal, completeOrders: replay.completeOrders,
      periods: replay.periods, periodTotal: replay.periodTotal, completePeriods: replay.completePeriods,
      missingPrices: replay.missingPrices, pending: replay.pending,
      ...positionCoverage(current.snapshot!.positions),
    };
    const covered = current?.snapshot?.source !== binanceReplaySource ||
      (coverage?.completePeriods && coverage.completeOrders && !coverage.missingPrices);
    const currentReady = currentState === "fresh" && totals?.snapshots && covered ||
      profile.source === "binance" && currentState === "unsupported";
    const ready = Boolean(alive && currentReady &&
      (!hasHistory(profile) || (history?.ready && historyState === "fresh")));
    return [profile.key, {
      ready, alive, checkedAt, sampledAt, currentState, coverage, source: current?.snapshot?.source ?? null,
      ...(!summary && { snapshots: totals?.snapshots ?? 0, events: totals?.events ?? 0, closes: totals?.closes ?? 0 }),
      history: hasHistory(profile) ? historyState : "unsupported",
      historyCheckedAt: history?.checkedAt ?? null,
      backfillPending: Boolean(history?.cursor && !history.ready),
    }];
  }));
  const statuses = Object.values(accounts);
  return { ok: statuses.every(account => account.ready), alive: statuses.every(account => account.alive), accounts };
}

export function expired(checkedAt: string, maxAge = traderCheckMaxAge) {
  const time = Date.parse(checkedAt);
  const age = Date.now() - time;
  return !Number.isFinite(age) || age < -60_000 || age >= maxAge;
}

export function savedHistoryState(history: NonNullable<TraderArchiveProgress["history"]>, checkedAt: string): State {
  return expired(history.checkedAt ?? checkedAt) ? "stale" : history.state;
}
