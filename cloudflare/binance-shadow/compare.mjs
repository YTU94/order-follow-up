import { usesBinanceHistory } from "../../lib/catalog.ts";
import { binanceHistory, binanceHistoryPage, binancePerformance, binancePositions, binanceReconstructedPositions, binanceVisibility } from "../../lib/binance.ts";
import { binancePageLimit, binancePeriods, binanceTrades, tradeBookKey } from "../../lib/copy-trades.ts";
import { fromTicks, restoreMarketData } from "../../lib/market-storage.ts";
import { publicStatement } from "../../lib/d1-public.ts";
import { readBinance } from "../../lib/binance-reader.mjs";

const envelope = data => ({ code:"000000", success:true, data });

function pages(data, profile, orders) {
  const replay = usesBinanceHistory(profile);
  const total = data?.[0]?.total;
  const count = replay ? Math.max(1, Math.min(binancePageLimit(profile), Math.ceil(total / 200))) : 1;
  if (!Array.isArray(data) || data.length !== count) throw Error("incomplete pages");
  const rows = [];
  for (const [index, part] of data.entries()) {
    const page = binanceHistoryPage(envelope(part), 200, index+1);
    if (page.total !== total) throw Error("changing total");
    const batch = orders ? binanceTrades(envelope(part),profile.reconstructPositions) : binancePeriods(envelope(part), replay);
    if (orders && batch[0]?.at > rows.at(-1)?.at) throw Error("out of order");
    if (!orders && batch.length !== page.list.length) throw Error("invalid period");
    rows.push(...batch);
  }
  if (!orders && replay && data.length > 1) {
    const ids = data.flatMap(p => p.list.map(r => r.positionId));
    if (new Set(ids).size !== ids.length || ids.includes(undefined)) throw Error("overlapping pages");
  }
  return rows;
}

// Decode only compared fields.
function value(row, key) {
  const units = row._units?.[key];
  return units ? fromTicks(units) : row[key];
}

function difference(actual, expected, keys) {
  if (!Array.isArray(expected)) throw Error("missing baseline");
  let equal = 0;
  const length = Math.min(actual.length, expected.length);
  for (let i = 0; i < length; i++) {
    const row = actual[i], other = expected[i];
    if (keys.every(k => row[k] === value(other,k))) equal++;
  }
  const match = equal === actual.length && equal === expected.length;
  // Also count identical rows across a shifted page, without collapsing duplicate fills.
  if (equal !== length) {
    const counts = new Map();
    const key = row => JSON.stringify(keys.map(k => value(row,k)));
    for (const row of expected) {
      const id = key(row);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    equal = 0;
    for (const row of actual) {
      const id = key(row);
      const left = counts.get(id);
      if (left) { counts.set(id, left - 1); equal++; }
    }
  }
  return { actual:actual.length, expected:expected.length, equal, match };
}

const tradeKeys = ["instrument","side","at","increase","quantity","price","realizedPnl"];
const periodKeys = ["instrument","side","openedAt","closedAt","closedVolume","updatedAt","entry","leverage"];
const positionKeys = ["instrument","side","quantity","entry","leverage","estimatedLeverage","openedAt","firstIncreaseAt"];
const sorted = rows => [...rows].sort((a,b) => (a.instrument+a.side).localeCompare(b.instrument+b.side));

export function compare(profile, sample, baseline, progress, now = Date.now()) {
  const id = profile.url.split("/").at(-1);
  if (sample.id !== id || sample.size !== 200) throw Error("wrong portfolio or sample size");
  const visible = binanceVisibility(envelope(sample.detail), id);
  if (!visible.publicProfile) throw Error("private");
  const at = new Date(sample.sampledAt).toISOString();
  const performance = binancePerformance(envelope(sample.performance), at);
  const saved = baseline?.snapshot;
  const current = progress?.current;
  if (!saved || !Number.isSafeInteger(saved.checkedAt) || !current?.snapshot) throw Error("missing baseline");
  const replay = !!profile.reconstructPositions;
  const trades = pages(sample.orders, profile, true);
  const periods = pages(sample.periods, profile, false);
  const book = { trades, periods, checkedAt:sample.sampledAt, orderTotal:sample.orders[0].total, periodTotal:sample.periods[0].total, completePeriods:periods.length === sample.periods[0].total };
  const orders = difference(trades, saved.trades, tradeKeys);
  const history = difference(periods, saved.periods, periodKeys);
  const source = current.snapshot;
  // Four monitored accounts have a different primary source when Binance hides positions.
  let positions = null;
  if (visible.positions || replay) {
    const live = visible.positions ? binancePositions(envelope(sample.positions),at,visible.account) :
      binanceReconstructedPositions(book,visible.account,sample.marks);
    if (live.snapshot.source === source.source) {
      positions = difference(sorted(live.snapshot.positions),sorted(source.positions),positionKeys);
      positions.priced = live.snapshot.positions.filter(p => p.price !== null).length;
      positions.knownSize = live.snapshot.positions.filter(p => p.quantity !== null).length;
    }
  }
  const old = source.performance;
  const official = old?.source === performance.source && old.days === 30 && Number.isFinite(old.rate);
  const roiAge = now - Date.parse(old?.updatedAt);
  const roiFresh = old?.state === "fresh" && roiAge >= 0 && roiAge <= 360000;
  const roi = { actualPct:+(performance.rate*100).toFixed(2), expectedPct:official ? +(old.rate*100).toFixed(2) : null,
    baselineAt:official ? old.updatedAt : null };
  roi.deltaPp = official ? +(roi.actualPct-roi.expectedPct).toFixed(2) : null;
  const age = now - saved.checkedAt;
  const bookFresh = baseline.state === "fresh" && age >= 0 && age <= 360000;
  const currentAge = now - Date.parse(source.updatedAt);
  const currentFresh = current.state === "fresh" && currentAge >= 0 && currentAge <= 360000;
  const fullAt = saved.fullAt ? new Date(saved.fullAt).toISOString() : null;
  const aligned = orders.match && history.match && (positions ? positions.match : !replay && !visible.positions);
  return { key:profile.key, at, bookAt:new Date(saved.checkedAt).toISOString(), currentAt:source.updatedAt,
    fullAt, bookFresh, currentFresh, orders, history, positions, roi,
    totals:[sample.orders[0].total, sample.periods[0].total], replay, visible:visible.positions,
    state:!bookFresh || !currentFresh ? "stale" : !aligned ? "different" : !official ? "missing_roi" :
      !roiFresh ? "stale" : positions && positions.priced < positions.actual ? "missing_price" :
      roi.deltaPp !== 0 ? "roi_delta" : "match" };
}

export async function compareAccount(env, profile, mode = "full") {
  const start = Date.now();
  const id = profile.url.split("/").at(-1);
  const sample = mode === "history" ? await readBinance(env,{op:"history",id,pageNumber:1}) :
    await readBinance(env,{op:"snapshot",id,size:mode === "incremental" ? 20 : 200});
  const book = tradeBookKey(profile.key);
  const progress = "job/trader-position-archive/" + profile.key;
  const keys = mode === "full" ? [book,progress] : [book];
  const rows = await env.D1_ARCHIVE.query(publicStatement("traderProgressBatch", JSON.stringify(keys)));
  const packet = key => JSON.parse(rows.find(r => r.feed_key === key)?.packet);
  const baseline = packet(book);
  let result;
  if (mode === "full") {
    result = compare(profile,sample,baseline,restoreMarketData(packet(progress)));
  } else {
    const saved = baseline?.snapshot;
    if (!saved) throw Error("missing baseline");
    const at = new Date(sample.sampledAt).toISOString();
    const age = Date.now() - saved.checkedAt;
    const fresh = baseline.state === "fresh" && age >= 0 && age <= 360000;
    const history = mode === "history";
    const payload = envelope(history ? sample.history : sample.orders[0]);
    const page = binanceHistoryPage(payload,history ? 100 : 20);
    if (history && usesBinanceHistory(profile)) binanceHistory(payload,at,1);
    const rows = history ? binancePeriods(payload,usesBinanceHistory(profile)) : binanceTrades(payload,profile.reconstructPositions);
    if (history && rows.length !== page.list.length) throw Error("invalid period");
    const diff = history ? difference(rows,saved.periods.slice(0,100),periodKeys) :
      difference(rows,saved.trades.slice(0,20),tradeKeys);
    result = { key:profile.key, at, bookAt:new Date(saved.checkedAt).toISOString(),
      [history ? "history" : "orders"]:diff, state:!fresh ? "stale" : diff.match ? "match" : "different" };
  }
  return { ...result, mode, ms:Date.now()-start };
}
