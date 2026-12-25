import { timingSafeEqual } from "node:crypto";
import { profiles } from "../../lib/catalog.ts";
import { compareAccount } from "./compare.mjs";

const accounts = profiles.filter(p => p.platform === "币安");
export const interval = 600_000;

function enabled(env, now) {
  const start = Number(env.SHADOW_START), end = Number(env.SHADOW_END);
  return env.SHADOW_MODE === "compare" && env.D1_ARCHIVE && !env.D1_DB && !env.D1_COLLECTOR &&
    !env.PRIVATE_API && !env.TELEGRAM_BOT_TOKEN && !env.DATABASE_URL && !env.D1_RELAY_KEY &&
    Number.isSafeInteger(start) && Number.isSafeInteger(end) && start <= now && now < end &&
    end-start <= 72 * 3600_000 && /^[a-f0-9]{64}$/.test(env.BN_READER_KEY ?? "");
}

async function run(env, profile, mode) {
  try { return await compareAccount(env,profile,mode); }
  catch (error) {
    const status = /^reader HTTP (\d{3})$/.exec(error.message ?? "");
    return { key:profile.key, state:"failed", mode, status:status ? Number(status[1]) : null };
  }
}

export default {
  async fetch(request,env) {
    const auth = Buffer.from(request.headers.get("authorization") ?? "");
    const required = Buffer.from("Bearer " + env.SHADOW_TOKEN);
    if (!enabled(env,Date.now()) || !/^[a-f0-9]{64}$/.test(env.SHADOW_TOKEN ?? "") ||
        request.method !== "POST" || auth.length !== required.length || !timingSafeEqual(auth,required))
      return new Response(null, { status:404 });
    const path = new URL(request.url).pathname;
    const [,action,key] = path.split("/");
    const mode = new Map([["compare","full"],["incremental","incremental"],["history","history"]]).get(action);
    const profile = mode && path === "/" + action + "/" + key && accounts.find(p => p.key === key);
    if (!profile) return new Response(null, { status:404 });
    const result = await run(env,profile,mode);
    return Response.json(result,{ status:result.state === "failed" ? 502 : 200,headers:{"cache-control":"no-store"} });
  },
  async scheduled(event,env) {
    if (!enabled(env,event.scheduledTime) || !enabled(env,Date.now()) || event.cron !== "*/10 * * * *") return;
    const slot = Math.floor(event.scheduledTime / interval);
    const result = await run(env,accounts[slot % accounts.length],"full");
    console.log({ event:"binance_shadow", slot, ...result });
  },
};
