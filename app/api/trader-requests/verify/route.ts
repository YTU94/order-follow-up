import { timingSafeEqual } from "node:crypto";
import { readSubmission } from "../../../../lib/submission.ts";
import { lookupSignature } from "../../../../lib/trader-request-relay.ts";
import { parseTraderTarget, verifyPublicTrader } from "../../../../lib/trader-request-verification.ts";

// Only the private Worker submits lookups. This endpoint never consumes a CAPTCHA or records a nomination.
export async function POST(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  const signature = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get("authorization") ?? "")?.[1];
  const input = signature && process.env.VERCEL_ENV === "production" ? await readSubmission(request) : null;
  const target = parseTraderTarget(input);
  const at = input?.at;
  const expected = target && typeof at === "number" && Number.isSafeInteger(at) && Math.abs(Date.now() - at) <= 30_000
    ? lookupSignature(target, at) : null;
  if (!signature || !expected || target?.platform !== "binance" ||
      !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
    return new Response(null, { status: 403, headers });
  }
  const result = await verifyPublicTrader(target);
  return Response.json(result, { status: result.state === "unavailable" ? 503 : 200, headers });
}
