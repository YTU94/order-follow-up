"use client";
import { SiteFooter } from "./dashboard-layout";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";
import type { TopicAccounts, TraderStats } from "../lib/topic-data";
import { positionLabel, siteName, myFollowsPath, traderHref } from "../lib/site";
import { topicText, type Topic } from "../lib/topics";
import { LanguageSwitch, useLanguage } from "./language";
import { VisitNotifications } from "./return-visit";
import { Refresh, Status, statusOf, timeText } from "./feed-ui";
import { PositionsTable } from "./positions-table";
import { SubscribeLink } from "./subscribe-link";
import { TopicLinks } from "./topic-links";
import { TraderStatsSummary } from "./trader-stats";

export function TopicView({ topic, accounts }: { topic: Topic; accounts: TopicAccounts }) {
  const { t, language } = useLanguage();
  const router = useRouter();
  const [busy, start] = useTransition();
  const { title, description } = topicText(topic, t, language === "en");
  return <main id="content" className="topic-page">
    <title>{title + " | " + t(siteName)}</title>
    <header className="topic-top"><nav aria-label={t("主导航")}><Link href="/">{t(siteName)}</Link><span> / </span><Link href="/#topics">{t("持仓专题")}</Link><span> / </span>
      <Link prefetch={false} href={myFollowsPath}>{t("我的跟单")}</Link></nav>
      <div className="top-actions"><LanguageSwitch /><Refresh busy={busy} onClick={() => start(() => router.refresh())} /><VisitNotifications /></div></header>
    <section className="topic-intro"><h1>{title}</h1><p>{description}</p>{topic.kind !== "strategy" && <SubscribeLink targetId={topic.slug} />}</section>
    <TopicDetails topic={topic} accounts={accounts} />
    <TopicLinks />
    <SiteFooter />
  </main>;
}

export function TopicDetails({ topic, accounts, stats, selected, expanded }: {
  topic: Topic; accounts: TopicAccounts; stats?: TraderStats; selected?: string; expanded?: "current" | "history";
}) {
  const { t, language } = useLanguage();
  const router = useRouter();
  const interval = stats ? 240_000 : 60_000;
  useEffect(() => {
    const refresh = () => { if (!document.hidden) router.refresh(); };
    const timer = window.setInterval(refresh, interval);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [router, interval]);
  const positions = accounts.flatMap(account => account.current.snapshot?.positions ?? []);
  const sides = (["long", "short", null] as const).map(side => ({
    side, count: positions.filter(p => p.side === side).length, label: t(side === "long" ? "多仓" : side === "short" ? "空仓" : "方向未披露"),
  })).filter(item => item.count);
  return <>
    {stats && <TraderStatsSummary stats={stats} topic={topic} accounts={accounts} />}
    {sides.length > 0 && <figure className="side-chart"><figcaption>{t("公开持仓方向分布")}</figcaption>
      <div className="side-chart-bar" aria-hidden="true">{sides.map(s => <i key={s.label} data-side={s.side} style={{ flexGrow: s.count }} />)}</div>
      <div className="side-chart-legend">{sides.map(s => <span key={s.label}>{s.label} · {s.count} {t("笔")}</span>)}</div></figure>}
    {(["current", "history"] as const).map(feed => {
      const history = feed === "history";
      const visible = feed === expanded ? accounts.filter(({ profile }) => profile.key !== selected) : accounts;
      if (!visible.length) return null;
      const available = visible.filter(account => account[feed]?.snapshot);
      const matches = available.filter(account => account[feed]!.snapshot!.positions.length);
      const participating = visible.filter(account => account[feed]);
      return <section className="panel topic-section" key={feed}>
        <header><h2>{!history && topic.kind === "trader" ? positionLabel(topic.name, t) : t(history ? "近期平仓" : "当前仓位")}</h2><p>{language === "en" ?
          `Available account snapshots: ${available.length} / ${participating.length}` : `已读取 ${available.length} / ${participating.length} 个账户快照`}
          {history && " · " + t("每个账户最近一页")}</p></header>
        {matches.map(({ profile, [feed]: reading }) => {
          const snapshot = reading!.snapshot!;
          return <article key={profile.key}><div className="topic-account"><div>
            <Link prefetch={false} href={traderHref(profile.key, history ? "closed" : undefined)}>{t(profile.name)} · {t(profile.platform)} ↗</Link>
            <small>{t(snapshot.source)} · <time dateTime={snapshot.updatedAt}>{timeText(snapshot.updatedAt, language)} UTC+8</time></small></div>
            <Status {...statusOf(reading!.state)} /></div>
            <PositionsTable rows={snapshot.positions.slice(0, 8)} history={history} snapshot={snapshot} profile={profile}
              canFollow={reading!.state==="fresh"}
              stale={reading!.state === "stale"} />
            {snapshot.positions.length > 8 && <Link className="topic-more" href={traderHref(profile.key, history ? "closed" : undefined)}>{t("查看账户全部记录")} ↗</Link>}
          </article>;
        })}
        {!matches.length && <p className="topic-empty">{t(!participating.length ? "原始来源未提供结构化记录" :
          available.length ? "已读取的快照中暂无匹配记录。" : "来源暂不可用，请稍后刷新。")}</p>}
        <details className="topic-coverage"><summary>{t("查看账户与数据状态")}</summary>
          <ul>{visible.map(({ profile, [feed]: reading }) => <li key={profile.key}><Link href={traderHref(profile.key, history ? "closed" : undefined)}>{t(profile.name)} · {t(profile.platform)}</Link>
            <span>{t(statusOf(reading?.state ?? "unsupported").text)}{reading?.snapshot && " · " + timeText(reading.snapshot.updatedAt, language) + " UTC+8"}</span></li>)}</ul>
        </details></section>;
    })}
  </>;
}
