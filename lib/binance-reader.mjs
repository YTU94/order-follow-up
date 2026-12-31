import { createHmac, randomBytes } from "node:crypto";
import { verifyPublicTrader } from "./trader-request-verification.ts";

export async function readBinance(env, query, send = fetch, signal) {
  const lookup = query.op === "search" || query.op === "detail";
  const key = lookup ? env.BN_LOOKUP_KEY : env.BN_READER_KEY;
  if (!/^[a-f0-9]{64}$/.test(key ?? "")) throw Error("reader not configured");
  const nonce = randomBytes(16).toString("hex"), at = Date.now();
  const body = JSON.stringify({ ...query, at, nonce });
  const sig = createHmac("sha256",key).update("binance-reader/v1\n" + body).digest("hex");
  const endpoint = new URL(env.BN_READER_URL?.trim() || "https://aoying-binance-reader.vercel.app/api/binance");
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.hash) throw Error("invalid reader URL");
  const response = await send(endpoint.href, {
    method:"POST", redirect:"error", cache:"no-store", body, signal:signal ?? AbortSignal.timeout(lookup ? 6500 : 29000),
    headers:{ "Content-Type":"application/json", Authorization:"Bearer " + sig },
  });
  if (!response.ok) throw Error("reader HTTP " + response.status);
  if (!response.headers.get("content-type")?.includes("application/json")) throw Error("invalid reader response");
  const result = await response.json();
  if (result?.version !== 1 || result.op !== query.op || result.nonce !== nonce ||
      !Number.isSafeInteger(result.sampledAt) || Math.abs(result.sampledAt - at) > 30000 ||
      (!lookup && result.id !== query.id) ||
      (query.op === "markBars" && (result.symbol !== query.symbol || result.start !== query.start || result.end !== query.end)) ||
      (query.op === "history" && result.pageNumber !== (query.pageNumber ?? 1)) ||
      (query.op === "snapshot" && result.size !== (query.size ?? 200))) throw Error("reader response mismatch");
  return result;
}

// Use the existing pagination, ambiguity and identity checks without recording a nomination.
export function verifyLookup(env, target, send = fetch) {
  const exchange = async (url, options) => {
    let data;
    if (options.body) {
      const { nickname, pageNumber } = JSON.parse(options.body);
      const result = await readBinance(env, { op:"search", name:nickname, pageNumber }, send, options.signal);
      if (result.pageNumber !== pageNumber) throw Error("wrong page");
      data = result.search;
    } else {
      const id = new URL(url).searchParams.get("portfolioId");
      const result = await readBinance(env, { op:"detail", id }, send, options.signal);
      if (result.detail === null) return Response.json({ code:"11012030", success:false });
      data = result.detail;
    }
    return Response.json({ code:"000000", success:true, data });
  };
  return verifyPublicTrader(target, exchange);
}

export function verifySubmittedTrader(target) {
  return target.platform === "binance" && process.env.CF_PRIVATE_SERVICE === "1"
    ? verifyLookup(process.env, target) : verifyPublicTrader(target);
}
