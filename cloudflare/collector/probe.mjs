// Preflight only. No database, notification credentials, cron or parameterized destinations.
import { timingSafeEqual } from "node:crypto";
import { channels, profiles } from "../../lib/catalog.ts";
import { hasHistory } from "../../lib/site.ts";
import { archiveActivity, collectBinanceArchive, collectPositions } from "../../lib/upstream.ts";
import { scope } from "./runtime.mjs";

export default {
  async fetch(request, env) {
    const key = Buffer.from(env.PROBE_KEY ?? "");
    const value = Buffer.from(request.headers.get("X-Probe") ?? "");
    if (key.length < 32 || value.length !== key.length || !timingSafeEqual(key, value) ||
        request.method !== "GET" || env.DATABASE_URL || env.CF_COLLECTOR_DATABASE_URL || env.TELEGRAM_BOT_TOKEN)
      return new Response(null, { status: 404 });
    const id = new URL(request.url).pathname.slice(1);
    const profile = profiles.find(p => p.key === id);
    const channel = channels.find(c => "activity/" + c.key === id);
    if (!profile && !channel) return new Response(null, { status: 404 });
    return scope.run(new Map(), async () => {
      const result = {};
      if (profile?.source === "binance") {
        const url = "https://www.binance.com/bapi/futures/v1/friendly/future/copy-trade/lead-portfolio/detail?portfolioId=" + profile.url.split("/").at(-1);
        const response = await fetch(url, { headers: { Accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(4000) });
        result.status = response.status;
        await response.body?.cancel();
        if (!response.ok) return Response.json(result);
      }
      if (profile) {
        const [current, history] = await Promise.all([
          collectPositions(profile, "current"),
          !hasHistory(profile) ? null : profile.key === "aoying-binance"
            ? collectBinanceArchive().catch(() => ({ state: "unavailable" })) : collectPositions(profile, "history"),
        ]);
        Object.assign(result, { current: current.state, source: current.snapshot?.source, history: history?.state });
      } else {
        const reading = await archiveActivity(channel);
        result.activity = reading.state;
      }
      return Response.json(result, { headers: { "Cache-Control": "no-store" } });
    });
  },
};
