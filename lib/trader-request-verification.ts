import { binanceVisibility } from "./binance.ts";

export type TraderRequestPlatform = "binance" | "okx";
type TraderRequestIdentity = { platform: TraderRequestPlatform; traderId: string };
type Verification = { state: "verified"; name?: string } | { state: "not_found" | "unavailable" };

const unavailable = { state: "unavailable" } as const;
const notFound = { state: "not_found" } as const;
const verified = { state: "verified" } as const;

export function parseTraderRequestIdentity(platform: unknown, traderId: unknown): TraderRequestIdentity | null {
  if ((platform !== "binance" && platform !== "okx") || typeof traderId !== "string") return null;
  const id = traderId.trim();
  const valid = platform === "binance"
    ? /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= 9_223_372_036_854_775_807n
    : /^(?:[A-Za-z0-9]{16}|[A-Za-z0-9]{18})$/.test(id);
  return valid ? { platform, traderId: id } : null;
}

function verificationUrl({ platform, traderId }: TraderRequestIdentity) {
  if (platform === "binance") {
    const url = new URL("https://www.binance.com/bapi/futures/v1/friendly/future/copy-trade/lead-portfolio/detail");
    url.searchParams.set("portfolioId", traderId);
    return url;
  }
  const url = new URL("https://www.okx.com/api/v5/copytrading/public-stats");
  url.search = new URLSearchParams({ instType: "SWAP", uniqueCode: traderId, lastDays: "1" }).toString();
  return url;
}

function verifyBinance(payload: unknown, traderId: string): Verification {
  const body = payload as { code?: unknown; success?: unknown; data?: Record<string, unknown> } | null;
  if (body?.code === "11012030" && body.success === false) return notFound;
  if (body?.code !== "000000" || body.success !== true) return unavailable;
  const portfolioType = body.data?.portfolioType;
  if (portfolioType !== "PUBLIC" && portfolioType !== "PRIVATE") return unavailable;
  if (!binanceVisibility(body, traderId).publicProfile) return notFound;
  const nickname = body.data?.nickname ?? body.data?.nickName;
  const name = typeof nickname === "string" ? nickname.trim().slice(0, 80) : "";
  return name ? { state: "verified", name } : verified;
}

function verifyOkx(payload: unknown, traderId: string): Verification {
  const body = payload as { code?: unknown; data?: unknown } | null;
  if (body?.code === "59269") return notFound;
  if (body?.code !== "0" || !Array.isArray(body.data)) return unavailable;
  const hasStats = body.data.some(row => row && typeof row === "object" &&
    (row.uniqueCode === undefined || row.uniqueCode === traderId) &&
    typeof row.winRatio === "string" && typeof row.profitDays === "string" && typeof row.lossDays === "string");
  return hasStats ? verified : unavailable;
}

export async function verifyTraderRequest(identity: TraderRequestIdentity, fetcher: typeof fetch = fetch): Promise<Verification> {
  try {
    const response = await fetcher(verificationUrl(identity), {
      headers: { Accept: "application/json" }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000),
    });
    if (!response.ok || !response.headers.get("content-type")?.toLowerCase().includes("application/json")) return unavailable;
    const payload: unknown = await response.json();
    return identity.platform === "binance" ? verifyBinance(payload, identity.traderId) : verifyOkx(payload, identity.traderId);
  } catch {
    return unavailable;
  }
}
