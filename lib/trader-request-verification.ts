import { binanceVisibility } from "./binance.ts";

export type TraderRequestPlatform = "binance" | "okx";
type TraderRequestIdentity = { platform: TraderRequestPlatform; traderId: string };
type Verification = { state: "verified"; name?: string } | { state: "not_found" | "unavailable" };
type BinanceNameVerification = { state: "verified"; traderId: string; name: string } |
  { state: "not_found" | "unavailable" | "ambiguous" };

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

export function parseBinanceTraderName(input: unknown) {
  if (typeof input !== "string") return null;
  const name = input.trim().normalize("NFC");
  return name.length > 0 && name.length <= 80 && !/\p{Cc}/u.test(name) ? name : null;
}

export function parseTraderTarget(input: Record<string, unknown> | null) {
  if (input?.traderName === undefined) return parseTraderRequestIdentity(input?.platform, input?.traderId);
  const name = input.platform === "binance" ? parseBinanceTraderName(input.traderName) : null;
  return name ? { platform: "binance" as const, name } : null;
}

export type TraderTarget = NonNullable<ReturnType<typeof parseTraderTarget>>;

export async function verifyPublicTrader(target: TraderTarget, fetcher: typeof fetch = fetch) {
  if ("name" in target) return verifyBinanceTraderName(target.name, fetcher);
  return { ...await verifyTraderRequest(target, fetcher), traderId: target.traderId };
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

async function exchangeJson(url: URL, fetcher: typeof fetch, signal: AbortSignal, body?: object): Promise<unknown> {
  const response = await fetcher(url, {
    headers: body ? { Accept: "application/json", "Content-Type": "application/json" } : { Accept: "application/json" },
    ...(body && { method: "POST", body: JSON.stringify(body) }), redirect: "error", cache: "no-store", signal,
  });
  if (!response.ok || !response.headers.get("content-type")?.toLowerCase().includes("application/json")) return null;
  return response.json();
}

export async function verifyTraderRequest(identity: TraderRequestIdentity, fetcher: typeof fetch = fetch,
  signal = AbortSignal.timeout(5000)): Promise<Verification> {
  try {
    const payload = await exchangeJson(verificationUrl(identity), fetcher, signal);
    return identity.platform === "binance" ? verifyBinance(payload, identity.traderId) : verifyOkx(payload, identity.traderId);
  } catch {
    return unavailable;
  }
}

export async function verifyBinanceTraderName(name: string, fetcher: typeof fetch = fetch): Promise<BinanceNameVerification> {
  const nickname = parseBinanceTraderName(name);
  if (!nickname) return notFound;
  const url = new URL("https://www.binance.com/bapi/futures/v1/friendly/future/copy-trade/home-page/query-list");
  const signal = AbortSignal.timeout(7000);
  const pageSize = 20;
  const matches = new Set<string>();
  try {
    for (let pageNumber = 1; pageNumber <= 3; pageNumber++) {
      const payload = await exchangeJson(url, fetcher, signal, {
        pageNumber, pageSize, timeRange: "30D", dataType: "ROI", favoriteOnly: false,
        hideFull: false, nickname, order: "DESC", apiKeyOnly: false,
      }) as { code?: unknown; success?: unknown; data?: { total?: unknown; list?: unknown } } | null;
      const total = payload?.data?.total;
      const list = payload?.data?.list;
      if (payload?.code !== "000000" || payload.success !== true || typeof total !== "number" ||
          !Number.isSafeInteger(total) || total < 0 || !Array.isArray(list) ||
          list.length !== Math.min(pageSize, Math.max(0, total - (pageNumber - 1) * pageSize))) return unavailable;

      for (const row of list) {
        const foundName = parseBinanceTraderName(row?.nickname);
        if (foundName !== nickname || row.portfolioType === "PRIVATE") continue;
        const identity = parseTraderRequestIdentity("binance", row.leadPortfolioId);
        if (row.portfolioType !== "PUBLIC" || !identity) return unavailable;
        matches.add(identity.traderId);
      }
      if (matches.size > 1) return { state: "ambiguous" };
      if (pageNumber * pageSize < total) continue;
      const [traderId] = matches;
      if (!traderId) return notFound;
      const result = await verifyTraderRequest({ platform: "binance", traderId }, fetcher, signal);
      if (result.state !== "verified") return result;
      if (!result.name || parseBinanceTraderName(result.name) !== nickname) return unavailable;
      return { state: "verified", traderId, name: result.name };
    }
    // A partial search result cannot establish that a nickname is unique.
    return unavailable;
  } catch {
    return unavailable;
  }
}
