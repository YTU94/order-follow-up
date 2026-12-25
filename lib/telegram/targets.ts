import { topics, topicPath } from "../topics.ts";

export const subscriptionTargets = topics.filter(t => t.kind !== "strategy");
export const subscriptionTargetIds = subscriptionTargets.map(t => t.slug);
export const allTradersTarget = "all_traders";
export const telegramTargetIds = [...subscriptionTargetIds, allTradersTarget];
export const targetById = (id: string) => subscriptionTargets.find(t => t.slug === id);
export function botLink(bot = process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME) {
  return bot && /^[a-z0-9_]{5,32}$/i.test(bot) ? `https://t.me/${bot}?start=from_channel` : null;
}
export function deepLink(id: string, bot = process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME) {
  return targetById(id) && bot && /^[a-z0-9_]{5,32}$/i.test(bot) ? `https://t.me/${bot}?start=sub_${id}` : null;
}
export function appLink(path: string) {
  const base = new URL(process.env.NEXT_PUBLIC_APP_URL!);
  const url = new URL(path, base);
  if (!path.startsWith("/") || url.origin !== base.origin || !["http:","https:"].includes(base.protocol)) throw new Error("Invalid website link");
  return url.href;
}
export function targetLink(id: string) {
  const target = targetById(id);
  if (!target) throw new Error("Unknown subscription target");
  return appLink(topicPath(target));
}
