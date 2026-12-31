import { publicStatement } from "../d1-public.ts";
import { type Profile } from "../catalog.ts";
import { tradeBookKey, tradeTrace, type TradeBook } from "../copy-trades.ts";
import { requireD1, d1Json, d1Timestamp } from "../d1.ts";
import { binanceReplaySource, type Feed, type Position, type PositionChange, type Reading, type Source } from "../model.ts";
import { buildLifecycle, matchWindowMs, snapshotSource, type LifecycleTarget } from "../position-lifecycle.ts";
import { hasHistory } from "../site.ts";
import { dayMs } from "../beijing-day.ts";
import { jobKey } from "./store.ts";

// Resolve the row in the public archive first. The client never supplies quantities or time bounds.
export async function readPositionLifecycle(profile: Profile, feed: Feed,
  ref: Pick<Position, "instrument" | "side" | "id"> & { source: string }) {
  const sqlite = requireD1(), history = feed === "history";
  const [row] = await sqlite.query(publicStatement("lifecyclePosition", jobKey(profile.key), tradeBookKey(profile.key), history, profile.key, ref.source, ref.id));
  const progress = d1Json(row.progress);
  const current: Reading | undefined = progress?.current;
  const snapshot = current?.snapshot;
  const matches = (p: Position) => p.instrument === ref.instrument && p.side === ref.side;
  const candidates = snapshot?.positions.filter(matches) ?? [];
  if (!history && snapshot?.source !== ref.source) return null;
  // Monitored row IDs are array offsets and can change as other positions close.
  const offset = ref.source === "公开监测快照" && /^position-\d+$/.test(ref.id);
  const position: Position | undefined = history ? (d1Json(row.closed)) :
    offset && candidates.length === 1 ? candidates[0] : candidates.find(p => p.id === ref.id);
  if (!position || !matches(position)) return null;
  const at = history ? position.closedAt : Date.parse(snapshot!.updatedAt);
  if (!at || !Number.isFinite(at)) return null;
  const incomplete = hasHistory(profile) && (!progress?.history?.ready || progress.history.incomplete || progress.history.state === "stale");
  const target: LifecycleTarget = { ...position, at, source: history ? ref.source as Source : snapshot!.source,
    incomplete: incomplete || (!history && current?.state === "stale") };
  if (!position.side || (!history && candidates.length > 1 && target.source !== "OKX 公开接口")) {
    return buildLifecycle(target, []);
  }

  const trace = profile.platform === "币安" && row.book ? tradeTrace(position, at, d1Json(row.book) as TradeBook) : undefined;
  // Do not synthesize opens or trades from an estimate correction.
  if (!history && target.source === binanceReplaySource && position.sizeEvidence && position.sizeEvidence !== "verified") {
    return buildLifecycle({ ...target, incomplete: true }, position.sizeEvidence === "window" ? [] : trace?.changes ?? []);
  }
  if (trace?.openedAt) {
    target.openedAt = trace.openedAt;
    target.openingSource = trace.openingSource;
  }
  if (trace?.later.length) target.later = trace.later;
  const orders = trace?.changes ?? [];
  if (orders.length) {
    // Use the exchange sequence as a whole. A reported net change can cover several orders.
    if (history) {
      const close = orders[orders.length - 1];
      target.id = close.id;
      target.source = "币安最新交易记录";
      target.at = target.closedAt = close.at;
      target.quantity = close.before;
    }
    if (orders[0].before === 0) return buildLifecycle({ ...target, incomplete: false }, orders);
  }
  // OKX subpositions have their own IDs. Account-level net changes cannot be assigned to one subposition.
  const subPosition = target.source === "OKX 公开接口";
  const start = target.openedAt || at - 90 * dayMs;
  const from = new Date(start).toISOString();
  const until = new Date(at + (history ? matchWindowMs : 0)).toISOString();
  const events = (await sqlite.query(publicStatement("lifecycleEvents", profile.key, d1Timestamp(from), d1Timestamp(until), ref.instrument, position.side, subPosition, target.source, ref.id))).map(row => ({ source:row.source, closed_at:row.closed_at, change:d1Json(row.change) }));
  // A close without a published quantity still separates two lifecycles.
  const boundary = events.find(e => !e.change && e.closed_at && Number(e.closed_at) <= at);
  const since = boundary ? Number(boundary.closed_at) + 1 : 0;
  const changes = events.reverse().flatMap(e => e.change && e.change.at >= since
    ? [{ ...e.change, source: e.source } as PositionChange] : []);
  if (orders.length) {
    // Keep older evidence only where it joins the first confirmed order without a quantity gap.
    const earlier = changes.filter(c => c.at < orders[0].at - matchWindowMs);
    const prefix = earlier.at(-1)?.after === orders[0].before ? earlier : [];
    return buildLifecycle(target, [...prefix, ...orders]);
  }
  const result = buildLifecycle(target, changes);
  if (result.coverage === "complete") return result;

  // Sparse archives can contain quantity samples from before change collection was enabled.
  const sampleFrom = new Date(Math.max(start, since)).toISOString(), sampleUntil = new Date(at).toISOString();
  const samples = (await sqlite.query(publicStatement("lifecycleSamples", profile.key, snapshotSource(target.source), d1Timestamp(sampleFrom), d1Timestamp(sampleUntil), subPosition, ref.instrument, position.side, position.unit, subPosition, position.id))).map(row => ({ at: Date.parse(row.observed_at), sample: d1Json(row.sample) }));
  return buildLifecycle(target, changes, samples.map(({at,sample}) => ({ at, quantity: sample?.quantity ?? null })));
}
