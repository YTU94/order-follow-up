function protocol(request: Request) {
  return request.headers.get("x-forwarded-proto") === "https" ? "https:" : new URL(request.url).protocol;
}

export function sameOrigin(request: Request) {
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  return request.headers.get("origin") === `${protocol(request)}//${host}`;
}

type Cookie = "login" | "session";

function secureCookies(request: Request) {
  return Boolean(process.env.VERCEL_ENV) || protocol(request) === "https:";
}

function cookieName(request: Request, kind: Cookie) {
  return `${secureCookies(request) ? "__Host-" : ""}pw_notification_${kind}`;
}

export function readNotificationCookie(request: Request, kind: Cookie) {
  const prefix = `${cookieName(request, kind)}=`;
  return request.headers.get("cookie")?.split(/;\s*/).find(cookie => cookie.startsWith(prefix))?.slice(prefix.length);
}

export function notificationCookie(request: Request, kind: Cookie, value: string, age: number) {
  return `${cookieName(request, kind)}=${value}; Max-Age=${age}; Path=/; HttpOnly; SameSite=Lax${secureCookies(request) ? "; Secure" : ""}`;
}

export function notificationJson(body: unknown, status = 200, cookies: string[] = []) {
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return Response.json(body, { status, headers });
}

export async function readNotificationInput(request: Request): Promise<Record<string, unknown> | null> {
  const maxBytes = 4096;
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json" ||
      Number(request.headers.get("content-length")) > maxBytes || !request.body) return null;
  const reader = request.body.getReader();
  const pieces: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return null;
      }
      pieces.push(value);
    }
    const body = JSON.parse(Buffer.concat(pieces).toString("utf8"));
    return body && typeof body === "object" && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}
