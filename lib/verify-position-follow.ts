import { exchangeFollowRequests, followRequestWindow, type FollowPlatform, type FollowTarget } from "./position-follow.ts";

export type FollowError = "authorization_invalid" | "authorization_expired" | "read_only_required" | "uid_mismatch" |
  "position_not_found" | "platform_unavailable";

class ExchangeRejected extends Error {
  readonly code: FollowError;
  constructor(code: FollowError) {
    super(code);
    this.code = code;
  }
}

export function parseFollowAuthorization(platform: FollowPlatform, input: Record<string, unknown>) {
  const { apiKey, passphrase, signatures, timestamp } = input;
  const okx = platform === "okx";
  const values = signatures as Record<string, unknown> | null;
  const signaturePattern = okx ? /^[A-Za-z0-9+/]{43}=$/ : /^[a-f0-9]{64}$/;
  const signature = (value: unknown): value is string => typeof value === "string" && signaturePattern.test(value);
  if (typeof apiKey !== "string" || !/^[A-Za-z0-9_-]{12,128}$/.test(apiKey) ||
      typeof timestamp !== "number" || !Number.isSafeInteger(timestamp) || !signature(values?.identity) ||
      !signature(values?.positions) || (!okx && !signature(values?.permissions)) ||
      (okx && (typeof passphrase !== "string" || !/^[!-~]{1,128}$/.test(passphrase)))) return null;
  return { apiKey, timestamp, passphrase: okx ? passphrase as string : "",
    identity: values.identity, positions: values.positions, permissions: values.permissions as string | undefined };
}

function readOnlyBinance(permissions: Record<string, unknown>) {
  return permissions.enableReading === true && permissions.enableWithdrawals === false && permissions.enableFutures === false &&
    Object.entries(permissions).every(([name, value]) => !/^(?:enable|permits)/.test(name) ||
      name === "enableReading" || name === "enableFixReadOnly" || value === false);
}

function okxRows(payload: Record<string, unknown>) {
  if (payload.code === "0" && Array.isArray(payload.data)) return payload.data as Record<string, unknown>[];
  if (payload.code === "50102") throw new ExchangeRejected("authorization_expired");
  if (["50103", "50104", "50105", "50106", "50110", "50111", "50113", "50119"].includes(String(payload.code))) {
    throw new ExchangeRejected("authorization_invalid");
  }
  throw new ExchangeRejected("platform_unavailable");
}

type Amount = { quantity: string; entry: string };
type Authorization = NonNullable<ReturnType<typeof parseFollowAuthorization>>;
const decimalAmount = /^\d{1,24}(?:\.\d{1,24})?$/;

export async function verifyPositionFollow(target: FollowTarget, uid: string, auth: Authorization):
  Promise<{ amounts: Amount[] } | { error: FollowError }> {
  const elapsed = Date.now() - auth.timestamp;
  if (elapsed >= followRequestWindow || elapsed < -999) return { error: "authorization_expired" };
  const requests = exchangeFollowRequests(target, auth.timestamp);
  const okx = target.platform === "okx";

  async function get(url: string, signature: string) {
    const headers = new Headers({ Accept: "application/json" });
    if (okx) {
      headers.set("OK-ACCESS-KEY", auth.apiKey);
      headers.set("OK-ACCESS-SIGN", signature);
      headers.set("OK-ACCESS-TIMESTAMP", new Date(auth.timestamp).toISOString());
      headers.set("OK-ACCESS-PASSPHRASE", auth.passphrase);
    } else {
      headers.set("X-MBX-APIKEY", auth.apiKey);
    }
    const response = await fetch(okx ? url : `${url}&signature=${signature}`, {
      headers, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(4200),
    });
    if (response.status === 418 || response.status === 429 || response.status === 451 || response.status >= 500) {
      console.warn("Position exchange unavailable", target.platform, response.status);
      throw new ExchangeRejected("platform_unavailable");
    }
    // Binance's UID is a JSON int64. Keep the digits even if they exceed Number's precision.
    const payload = JSON.parse(await response.text(), function (key, value, context?: { source?: string }) {
      return key === "uid" && typeof value === "number" ? context?.source ?? String(value) : value;
    });
    if (payload?.code === -1021) throw new ExchangeRejected("authorization_expired");
    if (!response.ok) throw new ExchangeRejected("authorization_invalid");
    return payload;
  }

  try {
    const [identity, permissions] = await Promise.all([
      get(requests.identity.url, auth.identity),
      requests.permissions && auth.permissions ? get(requests.permissions.url, auth.permissions) : undefined,
    ]);
    const account = okx ? okxRows(identity)?.[0] : identity;
    if (account?.uid !== uid) return { error: "uid_mismatch" };
    if (okx ? account.perm !== "read_only" : !permissions || !readOnlyBinance(permissions)) {
      return { error: "read_only_required" };
    }

    const result = await get(requests.positions.url, auth.positions);
    const rows = okx ? okxRows(result) : result;
    if (!Array.isArray(rows) || rows.length > 100) return { error: "platform_unavailable" };
    const amounts: Amount[] = [];
    for (const row of rows) {
      if ((okx ? row?.instId : row?.symbol) !== target.instrument) continue;
      const rawSide = okx ? row.posSide : row.positionSide;
      const rawQuantity = okx ? row.pos : row.positionAmt;
      if (typeof rawQuantity !== "string") return { error: "platform_unavailable" };
      const quantity = rawQuantity.replace(/^-/, "");
      const side = rawSide === "net" || rawSide === "BOTH" ? (rawQuantity.startsWith("-") ? "short" : "long") :
        typeof rawSide === "string" ? rawSide.toLowerCase() : null;
      if (side !== target.side) continue;
      const entry = okx ? row.avgPx : row.entryPrice;
      if (!decimalAmount.test(quantity)) return { error: "platform_unavailable" };
      if (Number(quantity) === 0) continue;
      if (typeof entry !== "string" || !decimalAmount.test(entry) || Number(entry) <= 0) return { error: "platform_unavailable" };
      amounts.push({ quantity, entry });
    }
    return amounts.length ? { amounts } : { error: "position_not_found" };
  } catch (error) {
    return { error: error instanceof ExchangeRejected ? error.code : "platform_unavailable" };
  }
}
