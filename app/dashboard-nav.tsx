"use client";

import Link, { useLinkStatus } from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { Activity, Bell, History, LayoutGrid, Wallet } from "lucide-react";
import { myFollowsPath } from "../lib/site";
import { useLanguage } from "./language";

export const dashboardNav = [
  { key: "overview", label: "仓位概览", icon: LayoutGrid, mobile: ["仓位", "Positions"] },
  { key: "history", label: "交易历史", icon: History, mobile: ["交易历史", "History"] },
  { key: "activity", label: "公开动态", icon: Activity, mobile: ["动态", "Activity"] },
  { key: "notifications", label: "通知渠道", icon: Bell, href: "/notifications", mobile: ["通知", "Alerts"] },
  { key: "follows", label: "我的跟单", icon: Wallet, href: myFollowsPath, mobile: ["我的跟单", "My follows"] },
] as const;

export type DashboardView = typeof dashboardNav[number]["key"] | "sources" | "request-trader" | "admin";

function Pending() {
  const { pending } = useLinkStatus();
  const { t } = useLanguage();
  return pending && <span className="nav-pending" role="status">{t("正在读取")}</span>;
}

export function MenuLink({ href, current, auto, children }: {
  href: string; current?: boolean; auto?: boolean; children: ReactNode;
}) {
  const router = useRouter();
  const prepare = auto || current ? undefined : () => router.prefetch(href);
  return <Link href={href} prefetch={auto && !current ? undefined : false} onMouseEnter={prepare} onTouchStart={prepare} onFocus={prepare}
    aria-current={current ? "page" : undefined}>{children}<Pending /></Link>;
}
