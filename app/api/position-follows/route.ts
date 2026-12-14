import { profiles } from "../../../lib/catalog.ts";
import { currentFollowTarget, savePositionFollow } from "../../../lib/position-follow-store.ts";
import { followUid } from "../../../lib/position-follow.ts";
import { checkSubmissionProof, readSubmission, sameSubmissionOrigin, submissionChallenge, submissionKeys } from "../../../lib/submission.ts";
import { consumeTraderChallenge } from "../../../lib/trader-request-store.ts";
import { parseFollowAuthorization, verifyPositionFollow } from "../../../lib/verify-position-follow.ts";

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function GET() {
  const keys = submissionKeys("position-follows");
  return keys ? json(await submissionChallenge(keys)) : json({ error: "service_unavailable" }, 503);
}

export async function POST(request: Request) {
  if (!sameSubmissionOrigin(request)) return json({ error: "invalid_origin" }, 403);
  const input = await readSubmission(request);
  const profile = profiles.find(profile => profile.key === input?.trader);
  if (!input || !profile || !followUid(input.uid) || typeof input.position !== "string" || input.position.length > 100) {
    return json({ error: "invalid_input" }, 400);
  }
  const authorization = parseFollowAuthorization(profile.platform === "OKX" ? "okx" : "binance", input);
  if (!authorization) return json({ error: "invalid_input" }, 400);
  const keys = submissionKeys("position-follows");
  if (!keys) return json({ error: "service_unavailable" }, 503);
  const proof = await checkSubmissionProof(input.captcha, keys);
  if (!proof) return json({ error: "captcha_invalid" }, 400);

  try {
    if (!await consumeTraderChallenge(proof.signature, proof.expiresAt)) return json({ error: "captcha_reused" }, 409);
    const target = await currentFollowTarget(profile, input.position);
    if (!target) return json({ error: "target_unavailable" }, 409);
    const result = await verifyPositionFollow(target, input.uid, authorization);
    if ("error" in result) return json({ error: result.error }, result.error === "platform_unavailable" ? 503 : 422);
    const record = await savePositionFollow(profile, target, input.uid, result.amounts, new Date());
    return json({ status: "verified", ...record }, 201);
  } catch (error) {
    console.warn("Position verification failed", error instanceof Error ? error.name : "UnknownError");
    return json({ error: "service_unavailable" }, 503);
  }
}
