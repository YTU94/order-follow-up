import { profiles } from "../../../lib/catalog.ts";
import { checkSubmissionProof, readSubmission, sameSubmissionOrigin, submissionChallenge, submissionKeys } from "../../../lib/submission.ts";
import { consumeTraderChallenge, saveTraderRequest } from "../../../lib/trader-request-store.ts";
import { parseTraderRequestIdentity, verifyTraderRequest } from "../../../lib/trader-request-verification.ts";

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET() {
  const keys = submissionKeys("trader-requests");
  if (!keys) return json({ error: "service_unavailable" }, 503);
  return json(await submissionChallenge(keys));
}

export async function POST(request: Request) {
  if (!sameSubmissionOrigin(request)) return json({ error: "invalid_origin" }, 403);
  const input = await readSubmission(request);
  const identity = parseTraderRequestIdentity(input?.platform, input?.traderId);
  if (!identity) return json({ error: "invalid_input" }, 400);
  const keys = submissionKeys("trader-requests");
  if (!keys) return json({ error: "service_unavailable" }, 503);
  const captcha = await checkSubmissionProof(input?.captcha, keys);
  if (!captcha) return json({ error: "captcha_invalid" }, 400);

  try {
    // Spend the proof before calling the exchange, including when the exchange rejects the ID.
    if (!await consumeTraderChallenge(captcha.signature, captcha.expiresAt)) return json({ error: "captcha_reused" }, 409);
    const result = await verifyTraderRequest(identity);
    if (result.state === "not_found") return json({ error: "trader_not_found" }, 404);
    if (result.state !== "verified") return json({ error: "platform_unavailable" }, 503);
    const tracked = profiles.some(profile => identity.platform === "okx" ? profile.okxCode === identity.traderId :
      profile.platform === "币安" && profile.url.endsWith(`/lead-details/${identity.traderId}`));
    if (tracked) return json({ status: "already_tracked", traderName: result.name });
    const saved = await saveTraderRequest({ ...identity, name: result.name });
    return json({ status: saved ? "submitted" : "duplicate", traderName: result.name }, saved ? 201 : 200);
  } catch (error) {
    console.warn("Trader tracking request failed", error instanceof Error ? error.name : "UnknownError");
    return json({ error: "service_unavailable" }, 503);
  }
}
