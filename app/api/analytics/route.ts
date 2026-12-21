import { device, enabled, identify, parseEvents, preference, saveBatch } from "../../../lib/analytics/server.ts";
import { notificationJson as json, readNotificationInput, sameOrigin } from "../../../lib/notifications/http.ts";

export async function POST(request: Request) {
  if (!sameOrigin(request)) return json({},403);
  if (!enabled()) return json({},404);
  const data = await readNotificationInput(request);
  if (!data) return json({},400);
  // Keep withdrawal available on the old origin without accepting new events there.
  if (process.env.CF_PRIVATE_SERVICE !== "1" && data.action !== "reject" && data.action !== "exclude")
    return json({}, 410);
  try {
    const type = device(request);
    if (data.action === "reject" || data.action === "exclude" || (type && data.action === "accept")) {
      const cookie = await preference(request, data.action);
      return json({},200,cookie ? [cookie] : []);
    }
    const key = identify(request);
    if (!key || !type) return json({},403);
    const batch = parseEvents(data);
    if (!batch) return json({},400);
    return json({},await saveBatch(key,type,batch) ? 200 : 429);
  } catch { return json({},503); }
}
