import { readArchiveReport } from "../../../lib/production-health.ts";
import { readBinanceCollectorHealth, readTraderArchiveHealth } from "../../../lib/trader-archive.ts";

function report<T extends { ok: boolean }>(body: T, status = body.ok ? 200 : 503) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  try {
    if (query.get("check") === "collectors") return report(await readBinanceCollectorHealth());
    if (query.get("check") === "traders") return report(await readTraderArchiveHealth(query.get("summary") === "1"));
    if (query.get("check") === "archive") {
      const day = new Date().toISOString().slice(0, 10);
      return report(await readArchiveReport(day) ?? { day, ok: false, state: "missing" });
    }
    // Production poll health is served by the Private Worker.
    return report({ ok: false }, 400);
  } catch {
    return report({ ok: false, state: "unavailable" });
  }
}
