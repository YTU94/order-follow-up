import { siteUrl as defaultSiteUrl } from "./canonical.ts";
export { defaultSiteUrl };

export function siteOrigin(value = process.env.SITE_URL) {
  const url = new URL(value?.trim() || defaultSiteUrl);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username || url.password || url.href !== url.origin + "/") {
    throw new Error("SITE_URL must be an HTTPS origin without credentials, path, query or fragment");
  }
  return url.origin;
}

export const siteUrl = siteOrigin();
export const siteName = process.env.SITE_NAME_ZH?.trim() || "仓位观察";
export const siteNameEn = process.env.SITE_NAME_EN?.trim() || "PosWatch";
// Existing Feishu bots check this exact keyword before accepting a message.
export const feishuKeyword = "持仓观察";
export const officialX = "https://x.com/y_jianking";
export const developerTelegram = "https://t.me/linyi017";

export function publicTelegramUrl(value = "") {
  return /^https:\/\/t\.me\/[a-z][a-z0-9_]{4,31}\/?$/i.test(value) ? value : "";
}
export const tgChannelUrl = publicTelegramUrl(process.env.TG_CHANNEL_URL ?? "https://t.me/poswatch_live");
export const tgChannelHandle = tgChannelUrl && "@" + tgChannelUrl.split("/")[3];
