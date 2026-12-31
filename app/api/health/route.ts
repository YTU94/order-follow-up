import { logFailure } from "../../../lib/log-failure.ts";
import { readArchiveReport } from "../../../lib/production-health.ts";
import { readBinanceCollectorHealth, readTraderArchiveHealth } from "../../../lib/trader-archive.ts";

function report<T extends { ok: boolean }>(body: T, status = body.ok ? 200 : 503) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {
  const check = new URL(request.url).searchParams.get("check");
  try {
    let data;
    if (check === "collectors") data = await readBinanceCollectorHealth();
    else if (check === "traders") data = await readTraderArchiveHealth(true);
    else if (check === "archive") {
      const day = new Date().toISOString().slice(0, 10);
      data = await readArchiveReport(day) ?? { day, ok: false, state: "missing" };
    } else return report({ ok: false }, 400);
    if (!data.ok) console.warn({ event: "health_unhealthy", path: "/api/health", error: check });
    return report(data);
  } catch (error) {
    logFailure("health_read_failed", "/api/health", error);
    return report({ ok: false, state: "unavailable" });
  }
}
