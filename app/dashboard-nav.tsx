"use client";

import Link, { useLinkStatus } from "next/link";
import { useState, type ReactNode } from "react";
import { Activity, Bell, History, LayoutGrid, Wallet } from "lucide-react";
import { myFollowsPath } from "../lib/site";
import { useLanguage } from "./language";

export const dashboardNav = [
  { key: "overview", label: "仓位概览", icon: LayoutGrid, mobile: ["仓位", "Positions"] },
  { key: "history", label: "历史记录", icon: History, mobile: ["历史", "History"] },
  { key: "activity", label: "公开动态", icon: Activity, mobile: ["动态", "Activity"] },
  { key: "notifications", label: "通知渠道", icon: Bell, href: "/notifications" },
  { key: "follows", label: "我的跟单", icon: Wallet, href: myFollowsPath, mobile: ["我的跟单", "My follows"] },
] as const;

function Pending() {
  const { pending } = useLinkStatus();
  const { t } = useLanguage();
  return pending && <span className="nav-pending" role="status">{t("正在读取")}</span>;
}

export function MenuLink({ href, current, warm = true, children }: {
  href: string; current?: boolean; warm?: boolean; children: ReactNode;
}) {
  const [intent, setIntent] = useState("");
  const prepare = warm ? () => setIntent(href) : undefined;
  return <Link href={href} prefetch={warm && intent === href} onPointerEnter={prepare} onFocus={prepare}
    aria-current={current ? "page" : undefined}>{children}<Pending /></Link>;
}
