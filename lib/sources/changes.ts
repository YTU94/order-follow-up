import { publicStatement } from "../d1-public.ts";
import { okxTrades, tradeBookKey, tradeTrace, type BookReading } from "../copy-trades.ts";
import { priceChanges } from "../order-evidence.ts";
import { d1, d1Json } from "../d1.ts";
import { storedFeed } from "../archive.ts";
import { binanceArchivePage, binanceChanges, confirmsSignalHistory, signalPage } from "../position-changes.ts";
import { usesBinanceHistory, type Profile } from "../catalog.ts";
import { type ChangesPage, type Reading, type PositionChange, type Snapshot } from "../model.ts";
import { readTraderChanges, readTraderOverview, traderCheckMaxAge } from "../trader-archive.ts";
import { hasHistory } from "../site.ts";
import { json } from "./http.ts";
import { feedKeys } from "./keys.ts";
import { original, messagesPath, binancePage } from "./qwer.ts";
import { copyTradeFeed, monitoredBook } from "./binance-book.ts";
import { readPositions, positionFeed } from "./positions.ts";

export async function collectBinanceArchive(cursor?: string) {
  const offset = Number(cursor?.slice("signals:".length) ?? 0);
  const page = await binancePage(offset, 100).catch(() => binancePage(offset, 100, "https://qwer22.com/api/ao-ying/"));
  const archive = binanceArchivePage(page, offset);
  if (offset || page.status !== "ok" || page.syncOnline !== false || page.positionHasMore ||
      archive.holdings.length + archive.leverage.length + archive.signals.changes.length !== page.positions.length ||
      page.positionTotal !== page.positions.length || page.binanceAccount?.source !== "aoying-binance" ||
      !page.binanceAccount.portfolioId || !d1()) return archive;
  const book = await monitoredBook("aoying-binance");
  if (book.state !== "fresh" || book.snapshot.portfolioId !== page.binanceAccount.portfolioId ||
      !confirmsSignalHistory(archive.signals, book.snapshot)) return archive;
  return { ...archive, state: "fresh" as const, verifiedAt: new Date(book.snapshot.checkedAt).toISOString() };
}

async function binanceChangeFeed(cursor?: string) {
  const [mode, index] = cursor?.split(":") ?? [];
  const offset = Number(index ?? "0");
  if (mode === "signals") return signalPage(await binancePage(offset, 30), offset);
  const fallback = async () => {
    const data = await binancePage(offset, 12).catch(() => json(original + messagesPath("position", offset), 60, 3500));
    return binanceChanges(data, offset);
  };
  if (mode === "snapshots") return fallback();
  // The source lists its full-position reports first, then its explicit trade signals.
  const deadline = Date.now() + 8500;
  const head = await binancePage(0, 100).catch(() => null);
  if (!head) return fallback();
  let page = head, start = 0;
  let incomplete = false;
  while (true) {
    const signals = signalPage(page, start);
    incomplete ||= signals.snapshot.incomplete === true;
    if (signals.snapshot.changes.length) {
      signals.snapshot.incomplete = incomplete;
      return signals;
    }
    if (!page.positionHasMore || !page.positions.length || Date.now() >= deadline) break;
    start += page.positions.length;
    const next = await binancePage(start, 100).catch(() => null);
    if (!next) break;
    page = next;
  }
  const snapshots = binanceChanges(head, 0);
  snapshots.snapshot.incomplete ||= incomplete;
  return snapshots;
}

async function collectChanges(profile: Profile, cursor?: string): Promise<ChangeReading> {
  try {
    const sqlite = d1();
    if (cursor && sqlite && profile.platform === "币安") {
      // The same indexed read supplies older events and the order book. Never append head orders to a cursor page.
      const { changes, book } = await readTraderOverview(sqlite, profile, cursor);
      return withBookPrices(changes, book);
    }
    if (d1()) return await readTraderChanges(profile, cursor);
    if (profile.key === "aoying-binance") return await binanceChangeFeed(cursor);
    if (!hasHistory(profile)) return { state: "fresh" as const, snapshot: { changes: [] } };
    const historyCursor = cursor && (usesBinanceHistory(profile) || cursor.startsWith("okx:") ? cursor : "qwer:" + cursor);
    const history = await (historyCursor ? readPositions(profile, "history", historyCursor) : positionFeed(profile, "history"));
    if (!history.snapshot) throw new Error("No history snapshot");
    const changes: PositionChange[] = [];
    for (const row of history.snapshot.positions) {
      if (row.side && row.quantity !== null && row.quantity > 0 && row.closedAt) {
        changes.push({ id: row.id, instrument: row.instrument, side: row.side, unit: row.unit, at: row.closedAt,
          kind: "close", before: row.quantity, after: 0 });
      }
    }
    return { state: history.state, snapshot: { changes, source: history.snapshot.source, nextCursor: history.snapshot.nextCursor?.replace(/^qwer:/, "") } };
  } catch {
    return { state: "unavailable", snapshot: null };
  }
}

type ChangeReading = { state: "fresh" | "stale"; snapshot: ChangesPage; refreshFailed?: true }
  | { state: "unavailable"; snapshot: null };

function failedChanges(previous?: ChangesPage | null, book?: BookReading | null): ChangeReading {
  const trades = book?.snapshot ? book.snapshot.trades.slice(0, 20) : previous?.trades;
  if (!previous && !trades?.length) return { state: "unavailable", snapshot: null };
  return {
    state: "stale", refreshFailed: true,
    snapshot: {
      ...(previous ?? { changes: [], storage: "d1" }), incomplete: true, trades,
      tradesStale: bookIsStale(book),
    },
  };
}

function bookIsStale(book?: BookReading | null) {
  if (book?.state !== "fresh") return true;
  const age = Date.now() - book.snapshot.checkedAt;
  return !Number.isFinite(age) || age < -60_000 || age >= traderCheckMaxAge;
}

function withBookPrices(reading: ChangeReading, book?: BookReading | null): ChangeReading {
  if (!reading.snapshot || !book?.snapshot?.trades?.length || bookIsStale(book)) return reading;
  return { ...reading, snapshot: { ...reading.snapshot, changes: priceChanges(reading.snapshot.changes, book.snapshot.trades) } };
}

function binanceChangeReading(reading: ChangeReading, book?: BookReading | null, current?: Snapshot | null, previous?: ChangesPage | null): ChangeReading {
  if (!reading.snapshot) return failedChanges(previous, book);
  if (!book?.snapshot?.trades?.length) return reading;
  const checked = book.snapshot;
  const tradesStale = bookIsStale(book);
  const confirmed = current && !tradesStale && Array.isArray(checked.periods) ? current.positions.flatMap(position =>
    tradeTrace(position, Date.parse(current.updatedAt), checked)?.changes ?? []).sort((a, b) => b.at - a.at).slice(0, 20) : undefined;
  return withBookPrices({ state: reading.state, snapshot: { ...reading.snapshot, confirmed, trades: checked.trades.slice(0, 20), tradesStale } }, book);
}

function okxChangeReading(reading: ChangeReading, current: Reading, history: Reading): ChangeReading {
  if (!reading.snapshot) return reading;
  const trades = okxTrades(current.snapshot, history.snapshot);
  if (!trades.length) return reading;
  const tradesStale = current.state !== "fresh" || history.state !== "fresh";
  const changes = tradesStale ? reading.snapshot.changes : priceChanges(reading.snapshot.changes, trades);
  return { ...reading, snapshot: { ...reading.snapshot, changes, trades, tradesStale } };
}

export async function overviewFeed(profile: Profile) {
  const sqlite = d1();
  if (sqlite && process.env.CF_ARCHIVE_READER === "1") {
    try {
      const { current, changes, history, historyState, book } = await readTraderOverview(sqlite, profile);
      return { current, historyState, changes: history ? okxChangeReading(changes, current, history) : binanceChangeReading(changes, book, current.snapshot) };
    } catch {
      console.warn("Account overview archive unavailable", profile.key);
      const unavailable = { state: "unavailable", snapshot: null } as const;
      return { current: unavailable, changes: unavailable };
    }
  }
  const [current, changes] = await Promise.all([positionFeed(profile, "current"), changeFeed(profile)]);
  return { current, changes };
}

export function changeFeed(profile: Profile, cursor?: string) {
  if (cursor) return collectChanges(profile, cursor);
  return storedFeed<ChangeReading>(feedKeys.change(profile), 55, async previous => {
    const reading = await collectChanges(profile);
    if (profile.platform === "币安") {
      // Reconcile only orders backed by the same public position snapshot in this read.
      let current:Snapshot|undefined;
      const sqlite = d1();
      const book = await (sqlite
        ? (sqlite.query(publicStatement("positionBook", "job/trader-position-archive/"+profile.key, tradeBookKey(profile.key)))).then(rows => {
            current=d1Json(rows[0]?.positions);
            return d1Json(rows[0]?.packet) as BookReading | undefined;
          })
        : copyTradeFeed(profile)).catch(() => null);
      return binanceChangeReading(reading, book, current, previous?.snapshot);
    }
    if (!reading.snapshot) return failedChanges(previous?.snapshot);
    if (profile.okxCode) {
      const [current, history] = await Promise.all([positionFeed(profile, "current"), positionFeed(profile, "history")]);
      return okxChangeReading(reading, current, history);
    }
    return reading;
  });
}
