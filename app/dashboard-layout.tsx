"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronDown, Clock3, Radio, Send, Sparkles } from "lucide-react";
import { developerTelegram, officialX, tgChannelHandle, tgChannelUrl } from "../lib/site-config";
import { trackEvent } from "../lib/analytics/client";
import { pageHref, siteName } from "../lib/site";
import { PrivacyButton } from "./analytics-preferences";
import { OriginLink } from "./feed-ui";
import { LanguageSwitch, useLanguage } from "./language";
import { MobileNav } from "./mobile-nav";
import { SupportButton } from "./support";
import { VisitNotifications, type VisitFeed } from "./return-visit";

import { dashboardNav, MenuLink } from "./dashboard-nav";

export function DashboardHero({ title, description, children }: {
  title: string; description: ReactNode; children?: ReactNode;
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

export function SiteFooter({ account }: { account?: string }) {
  const { t } = useLanguage();
  return <footer className="footer">
    <span>{t(siteName)} · <Clock3 size={15} aria-hidden="true" /> {t("时间为北京时间")}</span>
    <div className="footer-links">
      <MenuLink auto href={pageHref("sources", account)}>{t("数据来源")}</MenuLink>
      <PrivacyButton />
    </div>
  </footer>;
}

export function DashboardLayout({ view, account, actions, children, visitFeed }: {
  view: typeof dashboardNav[number]["key"] | "sources" | "admin"; account?: string; actions?: ReactNode; children: ReactNode; visitFeed?: VisitFeed;
}) {
  const { t, language } = useLanguage();
  const label = view === "admin" ? (language === "en" ? "System health" : "功能巡检") : view === "sources" ? "数据来源" : dashboardNav.find(item => item.key === view)!.label;
  const channel = tgChannelUrl && <OriginLink href={tgChannelUrl} onClick={() => trackEvent({ event: "tg_subscribe_click", location: "sidebar" })}>
    <span className="owner-icon" aria-hidden="true"><Radio size={16} /></span>
    <span>{language === "en" ? "TG alerts channel" : "TG 异动频道"}<small>{tgChannelHandle}</small></span>
  </OriginLink>;

  return <div className="app-shell">
    <a className="skip-link" href="#content">{t("跳到主要内容")}</a>
    <aside className="sidebar">
      <Link prefetch={false} href="/" className="brand" aria-label={t(siteName + "首页")}>
        <span className="brand-mark"><Sparkles size={22} strokeWidth={1.8} /></span><span>{t(siteName)}<small>{t("交易员监控台")}</small></span>
      </Link>
      <nav className="navigation" aria-label={t("主导航")}>
        {dashboardNav.map(item => <MenuLink key={item.key} auto={item.key === "notifications"}
          href={"href" in item ? item.href : pageHref(item.key, account)} current={view === item.key}>
          <item.icon size={19} strokeWidth={1.85} aria-hidden="true" />{t(item.label)}
        </MenuLink>)}
      </nav>
      <nav className="owner-links" aria-label={t("官方入口")}>
        {channel}
        <SupportButton source="sidebar" />
        <OriginLink href={officialX}><span className="owner-icon" aria-hidden="true">𝕏</span><span>{t("官方 X")}<small>@y_jianking</small></span></OriginLink>
        <OriginLink href={developerTelegram}><span className="owner-icon" aria-hidden="true"><Send size={15} /></span><span>{t("联系开发者")}<small>@linyi017</small></span></OriginLink>
      </nav>
    </aside>

    <main id="content" className="main" tabIndex={-1}>
      <header className="top-bar">
        <details className="mobile-more"><summary>{language === "en" ? "Menu" : "更多"} <ChevronDown size={14} /></summary>
          <nav>
            <MenuLink href="/">{t(siteName + "首页")}</MenuLink>
            <MenuLink auto href="/notifications" current={view === "notifications"}>{t("通知渠道")}</MenuLink>
            {channel}
            <OriginLink href={officialX}>{t("官方 X")}</OriginLink>
            <OriginLink href={developerTelegram}>{t("联系开发者")}</OriginLink>
            <SupportButton source="mobile_menu" />
          </nav>
        </details>
        <div className="breadcrumb"><span>{t("监控台")}</span><span className="divider">/</span><strong>{t(label)}</strong></div>
        <div className="top-actions"><LanguageSwitch />{actions}{view !== "admin" && <VisitNotifications account={visitFeed ? account : undefined} feed={visitFeed} />}</div>
      </header>

      <div className={view === "activity" ? "content activity-content" : "content"}>
        {(view === "notifications" || view === "follows") && <title>{t(label) + " | " + t(siteName)}</title>}
        {children}
        <SiteFooter account={account} />
      </div>
    </main>
    <MobileNav view={view} account={account} />
  </div>;
}
