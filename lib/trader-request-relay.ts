import { verifyLookup } from "./binance-reader.mjs";
import { createHmac } from "node:crypto";
import { parseBinanceTraderName, parseTraderRequestIdentity, verifyPublicTrader, type TraderTarget } from "./trader-request-verification.ts";

// Bind a short-lived proof to just the public lookup. The shared D1 credential never leaves the service.
export function lookupSignature(target: TraderTarget, at: number) {
  const key = process.env.D1_RELAY_KEY;
  if (!key || !/^[0-9a-f]{64}$/.test(key)) return null;
  return createHmac("sha256", key).update("trader-lookup/v1\n" + at + "\n" + JSON.stringify(target)).digest("hex");
}

export async function verifySubmittedTrader(target: TraderTarget) {
  if (target.platform !== "binance" || process.env.CF_PRIVATE_SERVICE !== "1") return verifyPublicTrader(target);

  if (process.env.BN_LOOKUP_MODE === "reader") return verifyLookup(process.env, target);

  // Binance rejects both search and detail requests from Workers. Use the existing Binance collector host.
  const unavailable = { state: "unavailable" } as const;
  const at = Date.now();
  const signature = lookupSignature(target, at);
  if (!signature) return unavailable;
  try {
    const response = await fetch("https://aoying-position-watch.vercel.app/api/trader-requests/verify", {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + signature },
      body: JSON.stringify({ platform: "binance", at, ...("name" in target ? { traderName: target.name } : { traderId: target.traderId }) }),
    });
    if (!response.ok) return unavailable;
    const result = await response.json() as { state?: string; traderId?: unknown; name?: unknown };
    if (result?.state === "not_found" || result?.state === "ambiguous") return { state: result.state } as const;
    const identity = parseTraderRequestIdentity("binance", result?.traderId);
    const name = parseBinanceTraderName(result?.name);
    if (result?.state !== "verified" || !identity || ("name" in target ? name !== target.name : identity.traderId !== target.traderId)) {
      return unavailable;
    }
    return { state: "verified", traderId: identity.traderId, name: name ?? undefined } as const;
  } catch {
    return unavailable;
  }
}
