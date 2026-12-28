// Read-only acceptance for one new trader. Run from the repository with Node 24.
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { profiles, usesBinanceHistory } from "../lib/catalog.ts";
import { restoreMarketData } from "../lib/market-storage.ts";
import { binanceReplaySource, positionCoverage } from "../lib/model.ts";
import { hasHistory, siteUrl } from "../lib/site.ts";

async function get(path) {
  const response = await fetch(new URL(path, siteUrl), { cache:"no-store", redirect:"error", signal:AbortSignal.timeout(20000) });
  assert.ok(response.ok, path + " HTTP " + response.status);
  return restoreMarketData(await response.json());
}

export function checkSample(profile, account, tasks, now = Date.now()) {
  const job = profile.source === "binance" ? profile.key : "binance/" + profile.key;
  const task = tasks.find(row => row.job === job);
  const clocks = { checkedAt:account?.checkedAt, sampledAt:account?.sampledAt };
  assert.ok(account?.ready && account.snapshots && account.currentState === "fresh", JSON.stringify(account));
  assert.ok(!account.backfillPending && (!hasHistory(profile) || account.history === "fresh"), "History not ready");
  if (profile.platform === "币安") {
    assert.deepEqual(task?.problems, []);
    clocks.bookAt = task.bookAt;
    if (usesBinanceHistory(profile)) clocks.historyAt = task.historyAt;
  }
  if (hasHistory(profile)) clocks.historyCheckedAt = account.historyCheckedAt;
  for (const [key, at] of Object.entries(clocks)) {
    const age = now - Date.parse(at);
    assert.ok(age >= -60000 && age < (key === "historyAt" ? 10 : 6) * 60000, key + " " + at);
  }
  if (profile.source === "binance" && account.source !== "币安公开组合") {
    assert.ok(profile.reconstructPositions && account.source === binanceReplaySource, "Unexpected source");
    const c = account.coverage;
    assert.ok(c?.completeOrders && c.completePeriods && !c.missingPrices && !c.pending &&
      c.orders === c.orderTotal && c.periods === c.periodTotal, "Incomplete replay " + JSON.stringify(c));
  }
  return clocks;
}

export function advanced(first, next) {
  return Object.keys(first).every(key => Date.parse(next[key]) > Date.parse(first[key]));
}

export function checkPositions(snapshot, coverage) {
  const rows = snapshot.positions;
  const summary = positionCoverage(rows);
  if (snapshot.source !== binanceReplaySource) return summary;
  for (const [field,value] of Object.entries(summary)) assert.equal(coverage[field],value,field);
  assert.equal(new Set(rows.map(r => r.instrument + ":" + r.side)).size,rows.length,"Duplicate direction");
  for (const r of rows) {
    assert.ok(["verified","window","cost","peak","unknown"].includes(r.sizeEvidence),r.instrument + " missing evidence");
    assert.ok(r.price > 0 && (r.sizeEvidence === "unknown" ? r.quantity === null : r.quantity > 0),r.instrument);
    if (r.sizeEvidence === "peak" || r.sizeEvidence === "cost" || r.quantity === null) assert.equal(r.entry,null);
    if (!r.quantity || !r.entry) assert.equal(r.pnl,null);
    if (!r.leverage || !r.quantity) assert.equal(r.margin,null);
    if (r.sizeEvidence === "window") assert.ok(!r.openedAt && !r.leverage);
  }
  return summary;
}

async function verify(profile, once) {
  const key = profile.key;
  async function sample() {
    const [{ accounts }, { tasks }] = await Promise.all([get("/api/health?check=traders"),get("/api/health?check=collectors")]);
    const account = accounts[key];
    const clocks = checkSample(profile, account, tasks);
    console.log(JSON.stringify({key, clocks, coverage:account.coverage}));
    return {account, clocks};
  }
  const first = await sample();
  let latest = first;
  const deadline = Date.now() + 10 * 60000;
  while (!once && !advanced(first.clocks, latest.clocks)) {
    assert.ok(Date.now() < deadline, "Sampling or history did not advance");
    await wait(60000);
    latest = await sample();
  }
  const { account } = latest;
  const feed = (name,cursor) => get("/api/positions?" + new URLSearchParams({ account:key,feed:name,...(cursor && {cursor}) }));
  const [overview, current, changes] = await Promise.all([feed("overview"),feed("current"),feed("changes")]);
  for (const reading of [current,overview.current,changes,overview.changes]) assert.equal(reading.state,"fresh");
  assert.ok(!changes.snapshot.incomplete && !changes.snapshot.tradesStale, "Incomplete changes");
  const snapshot = current.snapshot;
  assert.equal(snapshot.source,account.source);
  assert.equal(overview.current.snapshot.source,account.source);
  const rows = snapshot.positions;
  const identity = list => list.map(p=>[p.instrument,p.side,p.id,p.quantity,p.entry,p.openedAt,p.sizeEvidence]);
  assert.deepEqual(identity(overview.current.snapshot.positions),identity(rows),"Overview mismatch");
  const positions = checkPositions(snapshot,account.coverage);
  const evidence = rows.map(p => [p.instrument,p.side,p.quantity,p.sizeEvidence ?? snapshot.source]);
  for (const p of rows) {
    const query = new URLSearchParams({account:key,feed:"current",instrument:p.instrument,side:p.side ?? "unknown",
      id:p.id,source:p.source ?? snapshot.source});
    const life = await get("/api/positions/lifecycle?" + query);
    assert.ok(!life.closed && Array.isArray(life.changes) && Number.isFinite(life.at),p.instrument);
    if (account.source === binanceReplaySource) assert.equal(life.final,p.quantity,p.instrument);
  }
  const ids = new Set(), cursors = new Set();
  if (hasHistory(profile)) {
    let cursor;
    do {
      const page = await feed("history",cursor);
      assert.equal(page.state,"fresh");
      for (const row of page.snapshot.positions) {
        const id = [row.source ?? page.snapshot.source,row.id].join("/");
        assert.ok(row.id && row.closedAt && !ids.has(id),"Missing or duplicate close " + id);
        ids.add(id);
      }
      cursor = page.snapshot.nextCursor;
      assert.ok(!cursors.has(cursor) && cursors.size <= account.closes + 1,"History cursor error");
      cursors.add(cursor);
    } while (cursor);
    if (usesBinanceHistory(profile)) assert.equal(ids.size,account.closes,"Archive close count mismatch");
  }
  const fields = Object.fromEntries(["quantity","entry","price","openedAt","leverage","margin","pnl"]
    .map(field=>[field,rows.filter(row=>row[field] != null).length]));
  console.log(JSON.stringify({key,mode:once ? "single" : "advanced",source:account.source,collection:"healthy",positions,evidence,lastSettlement:snapshot.lastSettlement,fields,closes:ids.size}));
}

if (import.meta.main) {
  const [, ,key,option] = process.argv;
  const profile = profiles.find(p=>p.key === key);
  assert.ok(profile && (!option || option === "--once") && process.argv.length <= 4,"node scripts/verify-trader.mjs <key> [--once]");
  await verify(profile,option === "--once");
}
