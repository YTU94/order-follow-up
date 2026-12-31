import { logFailure } from "../log-failure.ts";
import { readTraderArchiveHealth } from "../trader-archive.ts";
import { profiles } from "../catalog.ts";
import { notificationJson as json, readNotificationInput, sameOrigin } from "../notifications/http.ts";
import { siteUrl } from "../site-config.ts";
import { isAdmin, loginCookie, type AdminEnv } from "./auth.ts";
import type { AdminHealth } from "./health.ts";

type PrivateApi = {
  adminHealth(force: boolean): Promise<AdminHealth>;
  retryAccount(key: string): Promise<string>;
  testChannel(): Promise<boolean>;
};

const paths = ["/trader/shuangfantian", "/sitemap.xml", "/robots.txt",
  "/api/positions?account=shuangfantian&feed=current", "/api/consensus"];

async function probe(path: string) {
  const start = Date.now();
  let status = 0;
  try {
    const result = await fetch(siteUrl + path, { redirect: "manual", signal: AbortSignal.timeout(8000), cache: "no-store" });
    status = result.status;
    await result.body?.cancel();
  } catch (error) { logFailure("admin_probe_failed", path.split("?")[0], error); }
  return { path, status, ms: Date.now() - start };
}

export const testText = "【仓位观察】Telegram 推送自检，仅用于验证消息投递。";

export async function adminApi(request: Request, env: AdminEnv, service?: PrivateApi) {
  const url = new URL(request.url);
  const path = url.pathname;
  const secret = env.ADMIN_SECRET;
  const fail = (status: number, error: string, cause?: unknown) => {
    if (status >= 500) logFailure(error, secret?.trim() ? path : "/api/admin", cause);
    return json({ error }, status);
  };
  if (!secret?.trim()) return fail(503, "admin_disabled");
  const login = path === "/api/admin/login";
  if (!login && !await isAdmin(request.headers, env)) return fail(401, "unauthorized");
  try {
    if (path === "/api/admin/health") {
      if (request.method !== "GET" && request.method !== "HEAD") return fail(405, "method");
      if (!service) return fail(503, "service_unavailable");
      if (url.searchParams.get("counts") === "1") return json(await readTraderArchiveHealth(false));
      // Share only the projection between isolates. Never cache a session or a client response.
      const force = url.searchParams.get("force") === "1";
      const cache = await globalThis.caches?.open?.("poswatch-admin-health-v1").catch(() => undefined);
      const key = url.origin + "/.aoying-admin/health";
      if (cache && !force) {
        const hit = await cache.match(key).then(r => r?.json()).catch(() => null);
        if (hit && Date.now() - Date.parse(hit.checkedAt) < 30000) return json(hit);
      }
      const data = await service.adminHealth(force);
      if (cache) await cache.put(key, Response.json(data, { headers: { "Cache-Control": "max-age=30" } })).catch(error => logFailure("admin_cache_write_failed", path, error));
      return json(data);
    }
    if (request.method !== "POST") return fail(405, "method");
    if (!sameOrigin(request)) return fail(403, "origin");
    if (path === "/api/admin/smoke-check") return json({ results: await Promise.all(paths.map(probe)) });
    const body = await readNotificationInput(request);
    if (login) {
      const cookie = loginCookie(secret, body?.secret);
      return cookie ? json({ ok: true }, 200, [cookie]) : fail(401, "unauthorized");
    }
    if (path === "/api/admin/tg-test") {
      if (body?.mode === "dry-run") return json({ text: testText });
      if (body?.mode !== "send") return fail(400, "invalid_mode");
      if (!service || !await service.testChannel()) return fail(503, "test_unavailable");
      return json({ sent: true });
    }
    if (path === "/api/admin/retry-account") {
      const profile = profiles.find(p => p.key === body?.accountKey);
      if (!profile) return fail(400, "invalid_account");
      if (!service) return fail(503, "service_unavailable");
      const state = await service.retryAccount(profile.key);
      if (state !== "fresh" && state !== "skipped") logFailure("admin_retry_failed", path);
      return json({ state }, state === "fresh" ? 200 : state === "skipped" ? 409 : 502);
    }
    return fail(404, "unknown_action");
  } catch (error) { return fail(503, "service_unavailable", error); }
}
