import { db } from "../../../lib/db.ts";
import { d1, statement as st } from "../../../lib/d1.ts";
import { readArchiveReport, readPoll } from "../../../lib/production-health.ts";
import { subscriptionTargetIds } from "../../../lib/telegram/targets.ts";
import { readBinanceCollectorHealth, readTraderArchiveHealth } from "../../../lib/trader-archive.ts";

function report<T extends { ok: boolean }>(body: T, status = body.ok ? 200 : 503) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  try {
    if (query.get("check") === "collectors") return report(await readBinanceCollectorHealth());
    if (query.get("check") === "traders") return report(await readTraderArchiveHealth());
    if (query.get("check") === "archive") {
      const day = new Date().toISOString().slice(0, 10);
      return report(await readArchiveReport(day) ?? { day, ok: false, state: "missing" });
    }
    if (query.get("check") !== "polls") return report({ ok: false }, 400);
    const deployment = process.env.VERCEL_DEPLOYMENT_ID;
    const sha = query.get("sha");
    if (!deployment || !sha || sha !== process.env.VERCEL_GIT_COMMIT_SHA) {
      return report({ ok: false, state: "deployment_mismatch" }, 409);
    }
    const [x, poll] = await Promise.all([readPoll(deployment, "x"), readPoll(deployment, "telegram")]);
    const sqlite = d1();
    const [subscribers] = await (sqlite ? sqlite.query(st`SELECT EXISTS (SELECT 1 FROM trader_subscriptions s JOIN telegram_subscribers u USING(chat_id)
      WHERE u.is_active AND s.target_id IN (SELECT value FROM json_each(${JSON.stringify(subscriptionTargetIds)}))) AS active`) : db()`SELECT EXISTS (
      SELECT 1 FROM trader_subscriptions s JOIN telegram_subscribers u USING(chat_id)
      WHERE u.is_active AND s.target_id=ANY(${subscriptionTargetIds}::text[])
    ) AS active`);
    const telegram = subscribers.active ? poll : "idle";
    return report({ ok: (x === "fresh" || x === "stale") && (telegram === "active" || telegram === "idle"), x, telegram });
  } catch {
    return report({ ok: false, state: "unavailable" });
  }
}
