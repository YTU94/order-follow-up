import { feishuKeyword, siteName } from "../site-config.ts";
import type { NotificationOptions } from "./policy.ts";
import { createHmac } from "node:crypto";
import { positionAlertContent, positionDetailsLabel, type Alert } from "../telegram/events.ts";
import { appLink } from "../telegram/targets.ts";
import { dingTalkKeyword } from "./dingtalk.ts";

export const notificationProviders = ["discord", "bark", "feishu", "dingtalk", "pushplus"] as const;
export type NotificationProvider = typeof notificationProviders[number];
export type NotificationCredentials = NotificationOptions & { url: string; secret?: string; token?: string; keyword?: string };
type WebhookItem = { event: Alert; keyword?: string };
type DeliveryStatus = "sent" | "rejected" | "unknown";
export type WebhookResult = { status: DeliveryStatus; retryAfter?: number; reason?: "keyword_mismatch" };

const markdownText = (value: string) => value.replace(/[\r\n\u2028\u2029]+/g, " ").replace(/[\\`*_~[\]<>]/g, "\\$&");

const discordPath = /^\/api(?:\/v10)?\/webhooks\/(\d{17,20}\/[A-Za-z0-9_-]{30,128})$/;
const barkPath = /^\/([A-Za-z0-9_-]{12,128})(?:\/[^/]*){0,3}$/;
const feishuPath = /^\/open-apis\/bot\/v2\/hook\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const dingTalkUrl = /^https:\/\/oapi\.dingtalk\.com\/robot\/send\?access_token=[a-zA-Z0-9_-]{20,128}$/;
const hosts = { discord: "discord.com", bark: "api.day.app", feishu: "open.feishu.cn" } as const;

export function parseNotificationCredentials(provider: unknown, input: unknown, signingSecret?: unknown): NotificationCredentials | null {
  if (typeof input !== "string" || input.length > 1024) return null;
  const value = input.trim();
  if (signingSecret != null && typeof signingSecret !== "string") return null;
  const secret = signingSecret?.trim();
  if (secret && (!(provider === "feishu" || provider === "dingtalk") || !/^[ -~]{1,256}$/.test(secret))) return null;
  if (provider === "pushplus") {
    return /^[a-zA-Z0-9_-]{16,128}$/.test(value) ? { url: "https://www.pushplus.plus/send", token: value } : null;
  }
  if (provider === "dingtalk") return dingTalkUrl.test(value) ? { url: value, ...(secret ? { secret } : {}) } : null;
  if (provider !== "discord" && provider !== "bark" && provider !== "feishu") return null;
  // Reject URL inputs the URL parser would normalize, especially userinfo, ports and dot segments.
  const parsed = /^https:\/\/([^/?#]+)(\/[^?#\\\u0000-\u001f\u007f]*)$/.exec(value);
  if (!parsed || parsed[1] !== hosts[provider] || /(?:^|\/)\.{1,2}(?:\/|$)/.test(parsed[2])) return null;
  const path = parsed[2];
  if (provider === "discord") {
    const webhook = discordPath.exec(path)?.[1];
    return webhook ? { url: `https://${hosts.discord}/api/v10/webhooks/${webhook}` } : null;
  }
  if (provider === "bark") {
    const deviceKey = barkPath.exec(path)?.[1];
    return deviceKey ? { url: `https://${hosts.bark}/${deviceKey}` } : null;
  }
  return feishuPath.test(path) ? { url: value, ...(secret ? { secret } : {}) } : null;
}

async function sendWebhook(provider: NotificationProvider, credentials: NotificationCredentials,
  message: { title: string; body: string; link: string; events?: WebhookItem[] }): Promise<WebhookResult> {
  // Revalidate persisted destinations in the sender to keep every outbound request within the provider allowlist.
  const config = parseNotificationCredentials(provider, provider === "pushplus" ? credentials.token : credentials.url, credentials.secret);
  if (!config) return { status: "rejected" };
  let destination = config.url;
  const content = `${message.title}\n${message.body}\n${message.link}`;
  let payload: object;
  if (provider === "discord") {
    destination += "?wait=true";
    payload = { content, allowed_mentions: { parse: [] }, flags: 4 };
  } else if (provider === "bark") {
    destination = `https://${hosts.bark}/push`;
    payload = { device_key: new URL(config.url).pathname.slice(1), title: message.title, body: message.body,
      url: message.link, group: siteName };
  } else if (provider === "dingtalk") {
    const keyword = dingTalkKeyword(credentials.keyword);
    if (!keyword) return { status: "rejected" };
    if (config.secret) {
      const timestamp = Date.now();
      const sign = createHmac("sha256", config.secret).update(`${timestamp}\n${config.secret}`).digest("base64");
      destination += `&timestamp=${timestamp}&sign=${encodeURIComponent(sign)}`;
    }
    const event = message.events?.[0].event;
    const tag = `【${keyword}】`;
    const title = tag + (event ? `${positionAlertContent(event).subject} · ${event.action} · ${event.symbol}` : message.title);
    const link = (url: string) => url.replaceAll("(", "%28").replaceAll(")", "%29");
    if (message.events?.some(item => !dingTalkKeyword(item.keyword))) return { status: "rejected" };
    const text = message.events ? message.events.map(({event: item, keyword}) => {
      const alert = positionAlertContent(item);
      return [`### ${markdownText(alert.heading || alert.icon + " " + alert.title)}`,
        `**${markdownText(alert.subject)}** 【${markdownText(dingTalkKeyword(keyword)!)}】`,
        alert.fields.map(([label, value]) => `- **${label}** ${markdownText(value)}`).join("\n"),
        `[${positionDetailsLabel}](${link(appLink(item.detailUrl))})`].join("\n\n");
    }).join("\n\n---\n\n") :
      `### ${markdownText(title)}\n\n${markdownText(message.body)}\n\n[打开通知设置](${link(message.link)})`;
    payload = { msgtype: "markdown", markdown: { title, text } };
  } else if (provider === "pushplus") {
    payload = { token: config.token, channel: "wechat", template: "txt", title: message.title, content: `${message.body}\n${message.link}` };
  } else {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const sign = config.secret && createHmac("sha256", `${timestamp}\n${config.secret}`).digest("base64");
    payload = { ...(sign ? { timestamp, sign } : {}), msg_type: "text", content: { text: content + "\n" + feishuKeyword } };
  }
  try {
    const response = await fetch(destination, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload), redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!response.ok) {
      const seconds = Number(response.headers.get("retry-after"));
      await response.body?.cancel().catch(() => {});
      if (response.status === 429) return { status: "rejected", retryAfter: Math.max(15, Math.min(3600, Math.ceil(seconds) || 60)) };
      return { status: response.status >= 500 ? "unknown" : "rejected" };
    }
    const data = await response.json();
    if (provider === "discord") return { status: typeof data?.id === "string" ? "sent" : "unknown" };
    const code = provider === "dingtalk" ? data?.errcode : data?.code ?? (provider === "feishu" ? data?.StatusCode : undefined);
    const accepted = provider === "bark" || provider === "pushplus" ? code === 200 : code === 0;
    if (provider === "feishu" && code === 11232) return { status: "rejected", retryAfter: 60 };
    // DingTalk also uses 310000 for signature and IP restrictions.
    if (provider === "dingtalk" && code === 310000 && typeof data.errmsg === "string" &&
        /keywords? not in content|关键[词字]不在消息内容中/i.test(data.errmsg)) {
      return { status: "rejected", reason: "keyword_mismatch" };
    }
    return { status: accepted ? "sent" : Number.isInteger(code) ? "rejected" : "unknown" };
  } catch {
    // Transport errors can arrive after a provider has already accepted a notification.
    return { status: "unknown" };
  }
}

export function sendWebhookTest(provider: NotificationProvider, credentials: NotificationCredentials) {
  return sendWebhook(provider, credentials, {
    title: `${siteName} · 测试通知`, body: "通知渠道已连通。", link: appLink("/notifications"),
  });
}

export function sendPositionWebhook(provider: NotificationProvider, credentials: NotificationCredentials, event: Alert, more: WebhookItem[] = []) {
  const { heading, fields, subject } = positionAlertContent(event);
  return sendWebhook(provider, credentials, {
    title: heading || `${subject} · ${event.action} · ${event.symbol}`,
    body: fields.map(([label, value]) => `${label} ${value}`).join("\n"),
    link: appLink(event.detailUrl), events: [{event, keyword: credentials.keyword}, ...more],
  });
}
