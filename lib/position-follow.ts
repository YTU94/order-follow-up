import type { Profile } from "./catalog.ts";
import { assetOf, binanceReplaySource, type Position } from "./model.ts";

export type FollowPlatform = "binance" | "okx";
export type FollowTarget = {
  platform: FollowPlatform;
  instrument: string;
  side: "long" | "short";
  ref: string;
};

export function followInstrument(platform: Profile["platform"], symbol: string) {
  const pair = /^([A-Z0-9_]{1,32})(USDT|USDC)$/.exec(symbol);
  const swap = /^[A-Z0-9]{1,32}-[A-Z0-9]{2,12}-SWAP$/.test(symbol);
  if (platform === "OKX") return swap ? symbol : pair && `${pair[1]}-${pair[2]}-SWAP`;
  return pair && symbol;
}

export function followTarget(platform: Profile["platform"], position: Pick<Position, "side" | "closedAt" | "quantity" | "instrument" | "openedAt" | "source">): FollowTarget | null {
  if (position.source === binanceReplaySource || !position.side || position.closedAt !== null || !(Number(position.quantity) > 0)) return null;
  const instrument = followInstrument(platform, position.instrument);
  if (!instrument) return null;
  return {
    platform: platform === "OKX" ? "okx" : "binance", instrument, side: position.side,
    ref: `${instrument}:${position.side}:${position.openedAt ?? ""}`,
  };
}

export function followUnit(target: FollowTarget) {
  return target.platform === "okx" ? "张" : assetOf(target.instrument);
}

export function followUid(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{0,24}$/.test(value);
}

export const followRequestWindow = 10_000;

export function exchangeFollowRequests(target: FollowTarget, timestamp: number) {
  if (target.platform === "okx") {
    const at = new Date(timestamp).toISOString();
    const request = (path: string) => ({ url: "https://www.okx.com" + path, message: at + "GET" + path });
    return {
      identity: request("/api/v5/account/config"),
      positions: request("/api/v5/account/positions?instType=SWAP&instId=" + target.instrument),
    };
  }
  const request = (domain: "api" | "fapi", path: string, params = new URLSearchParams()) => {
    params.set("timestamp", String(timestamp));
    params.set("recvWindow", String(followRequestWindow));
    const message = params.toString();
    return { url: `https://${domain}.binance.com${path}?${message}`, message };
  };
  return {
    identity: request("api", "/api/v3/account", new URLSearchParams({ omitZeroBalances: "true" })),
    permissions: request("api", "/sapi/v1/account/apiRestrictions"),
    positions: request("fapi", "/fapi/v3/positionRisk", new URLSearchParams({ symbol: target.instrument })),
  };
}

export async function signFollowRequests(target: FollowTarget, timestamp: number, secret: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const requests = exchangeFollowRequests(target, timestamp);
  async function sign(message: string) {
    const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(message)));
    return target.platform === "okx" ? btoa(String.fromCharCode(...bytes)) :
      Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  }
  const [identity, positions, permissions] = await Promise.all([
    sign(requests.identity.message), sign(requests.positions.message), requests.permissions && sign(requests.permissions.message),
  ]);
  return { identity, positions, permissions };
}
