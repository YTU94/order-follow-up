import { storeMarketData } from "../../../lib/market-storage.ts";
import { round2 } from "../../../lib/numbers.ts";
import { conversion } from "../../../lib/analytics/server.ts";
import { profiles } from "../../../lib/catalog.ts";
import { currentSession, upgradeSession, followSessionCookie } from "../../../lib/follows/identity.ts";
import { followMarks, simulatedEntry } from "../../../lib/follows/market.ts";
import { markForFollow } from "../../../lib/follows/quotes.ts";
import { closeSimulatedFollow, createSimulatedFollow, emptyFollowOverview, followId, followOverview,
  simulatedFollowForClose } from "../../../lib/follows/store.ts";
import { notificationJson as json, readNotificationInput, sameOrigin } from "../../../lib/notifications/http.ts";
import { savedPositions } from "../../../lib/saved-positions.ts";

async function overview(request: Request, id: string, cursor?: string, renew = true) {
  const data = await followOverview(id, cursor);
  return json(storeMarketData(data), 200, data.signedIn && renew ? [followSessionCookie(request, id)] : []);
}

export async function GET(request: Request) {
  const cursor = new URL(request.url).searchParams.get("before") ?? undefined;
  if (cursor !== undefined && !followId(cursor)) return json({ error: "invalid_input" }, 400);
  try {
    const { account, legacy, legacyProfile } = await currentSession(request);
    if (!account) return json(legacyProfile ? { signedIn: true, telegramBound: true,
      telegramActive: legacyProfile.telegramActive, follows: [] } : emptyFollowOverview);
    return await overview(request, account.id, cursor, !legacy);
  } catch {
    return json({ error: "service_unavailable" }, 503);
  }
}

async function createFollow(request: Request, userId: string, input: Record<string, unknown>) {
  const { traderId, positionRef, virtualMargin = 1000, notifyOnExit = true } = input;
  const profile = profiles.find(profile => profile.key === traderId);
  if (!profile || typeof positionRef !== "string" || !/^[A-Z0-9_-]{2,50}:(long|short):\d{0,16}$/.test(positionRef) ||
      typeof virtualMargin !== "number" || !Number.isFinite(virtualMargin) || virtualMargin < 0.01 || virtualMargin > 100_000_000 ||
      typeof notifyOnExit !== "boolean") return json({ error: "invalid_input" }, 400);

  const cached = await savedPositions();
  const target = simulatedEntry(cached[profile.key], profile, positionRef);
  if (!target) return json({ error: "target_unavailable" }, 409);
  const saved = await createSimulatedFollow(userId, { traderId: profile.key, ref: positionRef, ...target,
    margin: round2(virtualMargin), notify: notifyOnExit });
  if (!saved) return json({ error: "login_required" }, 401);
  if (saved.createdId) conversion(request,"follow_success",String(saved.createdId),profile.key);
  return overview(request, userId);
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return json({ error: "invalid_origin" }, 403);
  const input = await readNotificationInput(request);
  try {
    const session = await currentSession(request);
    const userId = session.legacy ? (await upgradeSession(session))?.account.id : session.account?.id;
    if (!userId) return json({ error: "login_required" }, 401);
    if (input?.action === "create") return await createFollow(request, userId, input);
    if (input?.action !== "close" || !followId(input.id)) return json({ error: "invalid_input" }, 400);
    const saved = await simulatedFollowForClose(userId, input.id);
    if (!saved) return json({ error: "follow_not_found" }, 404);
    if (saved.status === "OPEN") {
      const mark = markForFollow({ traderId: saved.trader_id, symbol: saved.symbol, side: saved.side }, followMarks(await savedPositions()));
      await closeSimulatedFollow(userId, input.id, mark && !mark.stale ? mark.price : null);
    }
    return await overview(request, userId);
  } catch {
    console.warn("Simulated follow operation could not be completed");
    return json({ error: "service_unavailable" }, 503);
  }
}
