import { conversion } from "../../../lib/analytics/server.ts";
import { profiles } from "../../../lib/catalog.ts";
import { checkSubmissionProof, readSubmission, sameSubmissionOrigin, submissionChallenge, submissionKeys } from "../../../lib/submission.ts";
import { consumeTraderChallenge, saveTraderRequest } from "../../../lib/trader-request-store.ts";
import { parseBinanceTraderName, parseTraderRequestIdentity, verifyBinanceTraderName, verifyTraderRequest } from "../../../lib/trader-request-verification.ts";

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
  const name = input?.platform === "binance" ? parseBinanceTraderName(input.traderName) : null;
  const identity = input?.traderName === undefined ? parseTraderRequestIdentity(input?.platform, input?.traderId) : null;
  const target = name ? { platform: "binance" as const, name } : identity;
  if (!target) return json({ error: "invalid_input" }, 400);
  const keys = submissionKeys("trader-requests");
  if (!keys) return json({ error: "service_unavailable" }, 503);
  const captcha = await checkSubmissionProof(input?.captcha, keys);
  if (!captcha) return json({ error: "captcha_invalid" }, 400);

  try {
    // Spend the proof before calling the exchange, including when the name or ID is rejected.
    if (!await consumeTraderChallenge(captcha.signature, captcha.expiresAt)) return json({ error: "captcha_reused" }, 409);
    const result = "name" in target ? await verifyBinanceTraderName(target.name) :
      { ...await verifyTraderRequest(target), traderId: target.traderId };
    if (result.state === "not_found") return json({ error: "trader_not_found" }, 404);
    if (result.state === "ambiguous") return json({ error: "ambiguous_trader" }, 409);
    if (result.state !== "verified") return json({ error: "platform_unavailable" }, 503);
    const confirmed = { platform: target.platform, traderId: result.traderId };
    const tracked = profiles.some(profile => confirmed.platform === "okx" ? profile.okxCode === confirmed.traderId :
      profile.platform === "币安" && profile.url.endsWith(`/lead-details/${confirmed.traderId}`));
    if (tracked) return json({ status: "already_tracked", traderName: result.name });
    const count = await saveTraderRequest({ ...confirmed, name: result.name });
    const first = count === 1;
    if (first) conversion(request, "request_success", confirmed.platform + "/" + confirmed.traderId);
    return json({ status: first ? "submitted" : "duplicate", traderName: result.name }, first ? 201 : 200);
  } catch (error) {
    console.warn("Trader tracking request failed", error instanceof Error ? error.name : "UnknownError");
    return json({ error: "service_unavailable" }, 503);
  }
}
