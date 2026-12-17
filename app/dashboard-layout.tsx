"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Activity, Bell, ChevronDown, Clock3, Database, History, LayoutGrid, Send, Sparkles, Wallet } from "lucide-react";
import { myFollowsPath, pageHref } from "../lib/site";
import { PrivacyButton } from "./analytics-preferences";
import { OriginLink } from "./feed-ui";
import { LanguageSwitch, useLanguage } from "./language";
import { MobileNav } from "./mobile-nav";

export const dashboardNav = [
  { key: "overview", label: "仓位概览", icon: LayoutGrid },
  { key: "history", label: "历史记录", icon: History },
  { key: "activity", label: "公开动态", icon: Activity },
  { key: "sources", label: "数据来源", icon: Database },
  { key: "notifications", label: "通知渠道", icon: Bell, href: "/notifications" },
  { key: "follows", label: "我的跟单", icon: Wallet, href: myFollowsPath },
] as const;

export function DashboardHero({ title, description, children }: {
  title: string; description: string; children?: ReactNode;
}) {
  return <section className="hero" aria-labelledby="title">
    <div className="hero-copy">
      <h1 id="title">{title}</h1>
      <p>{description}</p>
      {children}
    </div>
    <div className="hero-art" aria-hidden="true"><i className="orbit orbit-1" /><i className="orbit orbit-2" /><i className="orbit orbit-3" /><i className="orbit orbit-4" /><i className="spark spark-1" /><i className="spark spark-2" /></div>
  </section>;
}

export function DashboardLayout({ view, account, actions, children }: {
  view: typeof dashboardNav[number]["key"]; account?: string; actions?: ReactNode; children: ReactNode;
}) {
  const { t, language } = useLanguage();
  const label = dashboardNav.find(item => item.key === view)!.label;

  return <div className="app-shell">
    <a className="skip-link" href="#content">{t("跳到主要内容")}</a>
    <aside className="sidebar">
      <Link prefetch={false} href={pageHref("overview", account)} className="brand" aria-label={t("仓位观察首页")}>
        <span className="brand-mark"><Sparkles size={22} strokeWidth={1.8} /></span><span>{t("仓位观察")}<small>{t("交易员监控台")}</small></span>
      </Link>
      <nav className="navigation" aria-label={t("主导航")}>
        {dashboardNav.map(item => <Link prefetch={false} key={item.key}
          href={"href" in item ? item.href : pageHref(item.key, account)} aria-current={view === item.key ? "page" : undefined}>
          <item.icon size={19} strokeWidth={1.85} aria-hidden="true" />{t(item.label)}
        </Link>)}
      </nav>
      <nav className="owner-links" aria-label={t("站长联系方式")}>
        <OriginLink href="https://x.com/y_jianking"><span className="owner-icon" aria-hidden="true">𝕏</span><span>{t("关注我的 X")}<small>@y_jianking</small></span></OriginLink>
        <OriginLink href="https://t.me/linyi017"><span className="owner-icon" aria-hidden="true"><Send size={15} /></span><span>{t("Telegram 联系我")}<small>@linyi017</small></span></OriginLink>
      </nav>
      <Link className="side-footer" href="/sources"><Database size={14} /><span>{t("数据来源与口径")}</span></Link>
    </aside>

    <main id="content" className="main" tabIndex={-1}>
      <header className="top-bar">
        <details className="mobile-more"><summary>{language === "en" ? "Menu" : "更多"} <ChevronDown size={14} /></summary>
          <nav>
            <Link prefetch={false} href="/notifications" aria-current={view === "notifications" ? "page" : undefined}>{t("通知渠道")}</Link>
            <Link prefetch={false} href={pageHref("sources", account)} aria-current={view === "sources" ? "page" : undefined}>{t("数据来源")}</Link>
            <OriginLink href="https://x.com/y_jianking">{t("关注我的 X")}</OriginLink>
            <OriginLink href="https://t.me/linyi017">{t("Telegram 联系我")}</OriginLink>
          </nav>
        </details>
        <div className="breadcrumb"><span>{t("监控台")}</span><span className="divider">/</span><strong>{t(label)}</strong></div>
        <div className="top-actions"><LanguageSwitch />{actions}</div>
      </header>

      <div className={view === "activity" ? "content activity-content" : "content"}>
        {children}
        <footer className="footer"><span><Clock3 size={15} /> {t("时间为北京时间")}</span><div className="footer-links"><Link prefetch={false} href={pageHref("sources", account)}>{t("数据来源")}</Link><PrivacyButton /></div></footer>
      </div>
    </main>
    <MobileNav view={view} account={account} />
  </div>;
}
