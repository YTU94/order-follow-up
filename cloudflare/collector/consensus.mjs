import { d1, statement as st } from "../../lib/d1.ts";
import { liveConsensus } from "../../lib/consensus.ts";
import { minute, closedBars, advanceSignal } from "../../lib/consensus-tracking.ts";
import { readBinance } from "../../lib/binance-reader.mjs";
import { dayMs } from "../../lib/beijing-day.ts";

// A continuous agreement is one episode, even if leverage, participants or score change.
export async function recordSignals({ current, history }, now, slot) {
  const entry = (Math.floor(now / minute) + 1) * minute;
  const directions = {}, signals = [];
  for (const item of current.instruments) {
    const asset = item.instrument;
    if (item.kind !== "long" && item.kind !== "short") continue;
    directions[asset] = item.kind;
    const recommendation = current.recommendations[asset];
    if (recommendation.confidenceScore == null) continue;
    const symbols = item.traders.filter(t => t.exchange === "币安" && /^[A-Z0-9_]{1,32}USD[TC]$/.test(t.contract))
      .map(t => t.contract).sort();
    if (!symbols.length) continue;
    const stats = Object.fromEntries(item.traders.map(t => [t.accountSlug, history[t.accountSlug]]));
    signals.push({ asset, symbol: symbols[0], direction: item.kind,
      decision: { version: 1, asOf: current.asOf, traders: item.traders, stats, recommendation } });
  }
  // Both operations run under the minute lease. Closing an episode does not cancel its observation window.
  await d1().batch([
    st`UPDATE consensus_signals SET ended_at=${now} WHERE ended_at IS NULL AND issued_at<${now}
       AND NOT EXISTS (SELECT 1 FROM json_each(${JSON.stringify(directions)}) WHERE key=asset AND value=direction)
       AND EXISTS (SELECT 1 FROM cf_jobs WHERE job='consensus' AND slot=${slot} AND owner='cloudflare'
         AND leased_until>strftime('%Y-%m-%dT%H:%M:%f000Z','now'))`,
    st`INSERT INTO consensus_signals(asset,symbol,direction,issued_at,entry_at,next_at,decision)
       SELECT j.value->>'asset',j.value->>'symbol',j.value->>'direction',${now},${entry},${entry},j.value->'decision'
       FROM json_each(${JSON.stringify(signals)}) j
       WHERE unixepoch()*1000<${entry}
         AND EXISTS (SELECT 1 FROM cf_jobs WHERE job='consensus' AND slot=${slot} AND owner='cloudflare'
           AND leased_until>strftime('%Y-%m-%dT%H:%M:%f000Z','now'))
         AND NOT EXISTS (SELECT 1 FROM consensus_signals s WHERE s.asset=j.value->>'asset'
           AND s.direction=j.value->>'direction' AND s.entry_at>${entry-dayMs})
       ON CONFLICT DO NOTHING`,
  ]);
}

export async function updateSignals(now, load) {
  const cutoff = Math.floor(now / minute) * minute;
  const sql = d1();
  const due = await sql.query(st`SELECT id, symbol, entry_at, next_at, progress, decision->>'$.recommendation.action' AS action,
      decision->>'$.recommendation.markPrice' AS mark, decision->>'$.recommendation.tp.price' AS tp,
      decision->>'$.recommendation.sl.price' AS sl FROM consensus_signals
    WHERE status='tracking' AND next_at<${cutoff}
      AND (next_at=entry_at OR next_at<=${cutoff-5*minute} OR ${cutoff}>=entry_at+86400000
        OR (next_at<entry_at+14400000 AND ${cutoff}>=entry_at+14400000)
        OR (next_at<entry_at+43200000 AND ${cutoff}>=entry_at+43200000))
    ORDER BY attempted_at,id LIMIT 8`);
  const updates = await Promise.all(due.map(async row => {
    const start = row.next_at;
    const end = Math.min(cutoff, start + 499 * minute, row.entry_at + dayMs);
    try {
      const bars = closedBars(await load({ op:"markBars", symbol:row.symbol, start, end }), start, end, now);
      const progress = advanceSignal({ ...row, progress:JSON.parse(row.progress) },row.mark,bars);
      return { id:row.id, start, end, progress, status:end === row.entry_at + dayMs ? "complete" : "tracking" };
    } catch (error) {
      console.warn("Signal marks delayed", row.symbol, error.message);
      return { id:row.id, start, status:now-row.entry_at >= 2*dayMs ? "incomplete" : "tracking" };
    }
  }));
  if (updates.length) await sql.batch(updates.map(u => st`UPDATE consensus_signals
    SET attempted_at=${now}, next_at=COALESCE(${u.end ?? null},next_at),
        progress=COALESCE(${u.progress ? JSON.stringify(u.progress) : null},progress), status=${u.status}
    WHERE id=${u.id} AND next_at=${u.start} AND status='tracking' AND attempted_at<${now}`));
  return updates.every(u=>u.progress);
}

export async function trackConsensus(env, slot) {
  let fresh = true;
  try {
    const snapshot = await liveConsensus();
    await recordSignals(snapshot, Date.now(), slot);
  } catch (error) {
    console.warn("Consensus snapshot skipped",error.message);
    fresh = false;
  }
  // Always follow existing symbols, including after the last trader has exited.
  const marks = await updateSignals(Date.now(), async query =>
    (await readBinance(env,query,fetch,AbortSignal.timeout(9000))).bars);
  return !marks ? "marks_delayed" : fresh ? "fresh" : "snapshot_delayed";
}
