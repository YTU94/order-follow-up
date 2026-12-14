import type { Metadata } from "next";
import { siteName } from "../../lib/site";
import { subscriptionTargets } from "../../lib/telegram/targets";
import NotificationSettings from "./notification-settings";
import "./notifications.css";

export const metadata: Metadata = {
  title: `通知渠道 | ${siteName}`,
  description: "配置 Discord、Bark 或飞书，接收公开仓位异动。",
  robots: { index: false },
  referrer: "no-referrer",
};

export default function NotificationsPage() {
  return <NotificationSettings targets={subscriptionTargets} />;
}
