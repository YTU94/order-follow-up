import { readConsensus } from "../../../lib/consensus.ts";
import { d1 } from "../../../lib/d1.ts";
import { publicStatement } from "../../../lib/d1-public.ts";
import { firstTouch, signalReturn, type TrackedSignal } from "../../../lib/consensus-tracking.ts";

async function tracking() {
  try {
    const sql = d1();
    if (!sql) throw Error("Signal archive unavailable");
    const [status, signals] = await sql.batch([publicStatement("consensusHeartbeat"), publicStatement("consensusTracking")]);
    const heartbeat = status.results[0];
    const updated = heartbeat?.finished_at ?? null;
    const fresh = heartbeat?.state === "fresh" && Date.now() - Date.parse(updated) < 180_000;
    const rows = signals.results.map(row => {
      const signal = { ...row, progress: JSON.parse(row.progress) } as TrackedSignal;
      return { ...signal, firstTouch: firstTouch(signal), returns: {
        "4h": signalReturn(signal,4), "12h": signalReturn(signal,12), "24h": signalReturn(signal,24),
      } };
    });
    return Response.json({ state: fresh ? "fresh" : "stale", snapshot: { updated, rows } },
      { headers: { "Cache-Control": "no-store", "CDN-Cache-Control": "public, s-maxage=20" } });
  } catch {
    return Response.json({ state: "unavailable", snapshot: null }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}

export async function GET(request: Request) {
  if (new URL(request.url).searchParams.get("tracking") === "1") return tracking();
  const reading = await readConsensus();
  return Response.json(reading, { headers: reading.state === "fresh"
    ? { "Cache-Control": "no-store", "CDN-Cache-Control": "public, s-maxage=20" } : { "Cache-Control": "no-store" } });
}
