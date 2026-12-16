"use client";
import { PrivacyButton } from "./analytics-preferences";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";
import { liuyuanChannelUrl } from "../lib/catalog";
import type { TopicAccounts, TraderStats } from "../lib/topic-data";
import { siteName, myFollowsPath, pageHref } from "../lib/site";
import { topicText, traderIntros, type Topic } from "../lib/topics";
import { LanguageSwitch, useLanguage } from "./language";
import { OriginLink, Refresh, Status, statusOf, timeText } from "./feed-ui";
import { PositionsTable } from "./positions-table";
import { SubscribeLink } from "./subscribe-link";
import { TopicLinks } from "./topic-links";
import { TraderStatsSummary } from "./trader-stats";

export function TopicView({ topic, accounts, stats }: { topic: Topic; accounts: TopicAccounts; stats?: TraderStats }) {
  const { t, language } = useLanguage();
  const router = useRouter();
  const [busy, start] = useTransition();
  useEffect(() => {
    const refresh = () => { if (!document.hidden) start(() => router.refresh()); };
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [router]);
  const { title, description } = topicText(topic, t, language === "en");
  const intro = topic.kind === "trader" ? traderIntros[topic.slug] : undefined;
  const positions = accounts.flatMap(account => account.current.snapshot?.positions ?? []);
  const sides = (["long", "short", null] as const).map(side => ({
    side, count: positions.filter(p => p.side === side).length, label: t(side === "long" ? "多仓" : side === "short" ? "空仓" : "方向未披露"),
  })).filter(item => item.count);
  return <main id="content" className="topic-page">
    <title>{title + " | " + t(siteName)}</title>
    <header className="topic-top"><nav aria-label={t("主导航")}><Link href="/">{t(siteName)}</Link><span> / </span><Link href="/#topics">{t("持仓专题")}</Link><span> / </span>
      <Link prefetch={false} href={myFollowsPath}>{t("我的跟单")}</Link></nav>
      <div className="top-actions"><LanguageSwitch /><Refresh busy={busy} onClick={() => start(() => router.refresh())} /></div></header>
    <section className="topic-intro"><h1>{title}</h1><p>{description}</p>{topic.kind !== "strategy" && <SubscribeLink targetId={topic.slug} />}</section>
    {intro && <section className="panel topic-section" aria-labelledby="trader-intro-title">
      <header><h2 id="trader-intro-title">{t("交易员介绍")}</h2></header>
      <dl className="trader-summary">
        <div><dt>{t("交易特点")}</dt><dd>{t(intro.trading)}</dd></div>
        <div><dt>{t("记录口径")}</dt><dd>{t(intro.coverage)}</dd></div>
      </dl>
      <div className="source-links">
        {accounts.map(({ profile }) => <OriginLink key={profile.key} href={profile.url}>
          {t(profile.platform)} {t("带单主页")}
        </OriginLink>)}
        {topic.slug === "liuyuan" && <OriginLink href={liuyuanChannelUrl}>{t("查看 Telegram 频道")}</OriginLink>}
        {intro.squareUrl && <OriginLink href={intro.squareUrl}>{t("币安广场")}</OriginLink>}
      </div>
      {stats && <TraderStatsSummary stats={stats} />}
    </section>}
    {sides.length > 0 && <figure className="side-chart"><figcaption>{t("公开持仓方向分布")}</figcaption>
      <div className="side-chart-bar" aria-hidden="true">{sides.map(s => <i key={s.label} data-side={s.side} style={{ flexGrow: s.count }} />)}</div>
      <div className="side-chart-legend">{sides.map(s => <span key={s.label}>{s.label} · {s.count} {t("笔")}</span>)}</div></figure>}
    {(["current", "history"] as const).map(feed => {
      const history = feed === "history";
      const available = accounts.filter(account => account[feed]?.snapshot);
      const matches = available.filter(account => account[feed]!.snapshot!.positions.length);
      const participating = accounts.filter(account => account[feed]);
      return <section className="panel topic-section" key={feed}>
        <header><h2>{t(history ? "近期平仓" : "当前仓位")}</h2><p>{language === "en" ?
          `Available account snapshots: ${available.length} / ${participating.length}` : `已读取 ${available.length} / ${participating.length} 个账户快照`}
          {history && " · " + t("每个账户最近一页")}</p></header>
        {matches.map(({ profile, [feed]: reading }) => {
          const snapshot = reading!.snapshot!;
          return <article key={profile.key}><div className="topic-account"><div>
            <Link prefetch={false} href={pageHref(history ? "history" : "overview", profile.key)}>{t(profile.name)} · {t(profile.platform)} ↗</Link>
            <small>{t(snapshot.source)} · <time dateTime={snapshot.updatedAt}>{timeText(snapshot.updatedAt, language)} UTC+8</time></small></div>
            <Status {...statusOf(reading!.state, !history && profile.source === "telegram")} /></div>
            <PositionsTable rows={snapshot.positions.slice(0, 8)} history={history} snapshot={snapshot} profile={profile}
              canFollow={reading!.state==="fresh" || reading!.state==="quiet"}
              stale={reading!.state === "stale" || reading!.state === "quiet"} />
            {snapshot.positions.length > 8 && <Link className="topic-more" href={pageHref(history ? "history" : "overview", profile.key)}>{t("查看账户全部记录")} ↗</Link>}
          </article>;
        })}
        {!matches.length && <p className="topic-empty">{t(!participating.length ? "原始来源未提供结构化记录" :
          available.length ? "已读取的快照中暂无匹配记录。" : "来源暂不可用，请稍后刷新。")}</p>}
        <details className="topic-coverage"><summary>{t("查看账户与数据状态")}</summary>
          <ul>{accounts.map(({ profile, [feed]: reading }) => <li key={profile.key}><Link href={pageHref(history ? "history" : "overview", profile.key)}>{t(profile.name)} · {t(profile.platform)}</Link>
            <span>{t(statusOf(reading?.state ?? "unsupported", !history && profile.source === "telegram").text)}{reading?.snapshot && " · " + timeText(reading.snapshot.updatedAt, language) + " UTC+8"}</span></li>)}</ul>
        </details></section>;
    })}
    <TopicLinks /><footer className="footer"><span>{t("时间为北京时间")}</span><div className="footer-links"><Link href="/sources">{t("数据来源")}</Link><PrivacyButton /></div></footer>
  </main>;
}
