import type { Metadata } from "next";
import { pageMetadata } from "../../lib/page-metadata";
import { siteName } from "../../lib/site";
import { subscriptionTargets } from "../../lib/telegram/targets";
import NotificationSettings from "./notification-settings";
import "./notifications.css";

export const metadata: Metadata = {
  ...pageMetadata("/notifications", `通知渠道 | ${siteName}`,
    `通过 Telegram、飞书、钉钉、微信、Discord 或 Bark 订阅多位交易员的公开仓位异动。`),
  robots: { index: false },
  referrer: "no-referrer",
};

export default async function NotificationsPage({ searchParams }: {
  searchParams: Promise<{ target?: string | string[]; trader?: string | string[] }>;
}) {
  const { target, trader } = await searchParams;
  const initial = subscriptionTargets.find(item => item.slug === target)?.slug ??
    subscriptionTargets.find(item => item.kind === "trader" && item.slug === trader)?.slug;
  return <NotificationSettings key={initial} targets={subscriptionTargets} initial={initial} />;
}
