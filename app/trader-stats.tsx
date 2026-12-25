import { Fragment } from "react";
import { marketValue, OriginLink, timeText } from "./feed-ui";
import type { TopicAccounts, TraderStats } from "../lib/topic-data";
import { traderSignalDays, traderStatsDays, tradingStyle } from "../lib/trader-stats";
import { percent as returns, sharePercent } from "../lib/numbers";
import { topicPath, topicText, traderIntros, type Topic } from "../lib/topics";
import { siteName, siteUrl } from "../lib/site";
import { useLanguage, type Language } from "./language";

const dateFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });

function durationText(ms: number, language: Language) {
  const [unit, length] = ms >= 86_400_000 ? ["day", 86_400_000] as const :
    ms >= 3_600_000 ? ["hour", 3_600_000] as const : ["minute", 60_000] as const;
  return new Intl.NumberFormat(language, { style: "unit", unit, maximumFractionDigits: 1 }).format(ms / length);
}

export function TraderStatsSummary({ stats, accounts, topic }: { stats: TraderStats; accounts: TopicAccounts; topic: Topic }) {
  const { t, language } = useLanguage();
  const en = language === "en";
  const intro = traderIntros[topic.slug];
  const { title, description } = topicText(topic, t, en);
  const url = siteUrl + topicPath(topic);
  const coverage = t(intro?.coverage ?? "优先使用交易平台公开的跟单记录。开仓时间优先取平台仓位历史，其次用成交数量与持仓核对。无法确认时保留缺失标记。");
  const faq = [
    [t("数据多久更新一次？"), t("通常每分钟检查一次仓位，每 4 分钟检查一次交易历史，每 2 分钟检查一次 X 动态。来源或缓存可能延迟，请以各账户的更新时间为准。")],
    [t("仓位是如何确定的？"), coverage],
    [t("如何计算胜率和收益率？"), t("平仓胜率按盈利笔数占完整平仓或已结算样本的比例计算。监测浮盈不计入，平台订单胜率另列。收益率取交易所公布的近 30 天数据，缺失时显示 —。")],
  ];
  const graph = [
    { "@type": "WebPage", "@id": url, url, name: title + " | " + t(siteName), description, inLanguage: language,
      breadcrumb: { "@id": url + "#breadcrumbs" }, hasPart: { "@id": url + "#faq" } },
    { "@type": "BreadcrumbList", "@id": url + "#breadcrumbs", itemListElement: [
      { "@type": "ListItem", position: 1, name: t(siteName), item: siteUrl + "/" },
      { "@type": "ListItem", position: 2, name: title, item: url },
    ] },
    { "@type": "FAQPage", "@id": url + "#faq", mainEntity: faq.map(([name, text]) => ({
      "@type": "Question", name, acceptedAnswer: { "@type": "Answer", text },
    })) },
  ];
  const closed = accounts.length === 1 && accounts[0].current.state === "fresh" ? accounts[0].current.snapshot.closed30d : undefined;
  const tags = tradingStyle(stats, closed);
  const style = intro?.style?.[en ? "en" : "zh"];
  return <section id="trader-profile" className="panel topic-section" aria-labelledby="trader-intro-title">
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(/</g, "\\u003c") }} />
    <header><h2 id="trader-intro-title">{t(topic.name)} · {t("交易员介绍")}</h2></header>
    <dl className="trader-summary">
      <div><dt>{t("交易风格")}</dt><dd>{style ?? (tags.length
        ? tags.map(tag => <span className="trader-tag" key={tag}>{t(tag)}</span>) : t("样本不足"))}</dd>{intro && <dd>{t(intro.trading)}</dd>}</div>
      <div><dt>{t("交易所与数据口径")}</dt><dd>{coverage}</dd>
        <dd className="source-links">{accounts.map(({ profile }) => <OriginLink key={profile.key} href={profile.url}>
          {t(profile.platform)} {t("带单主页")}
        </OriginLink>)}{intro?.squareUrl && <OriginLink href={intro.squareUrl}>{t("币安广场")}</OriginLink>}</dd></div>
    </dl>
    {accounts.map(({ profile, current }) => {
      const snapshot = current.snapshot;
      const performance = snapshot?.performance?.days === traderStatsDays ? snapshot.performance : undefined;
      const wins = snapshot?.closed30d ?? stats.settled[profile.key];
      const orders = performance?.winOrders;
      return <dl key={profile.key} className="trader-summary trader-stat-grid">
        <div><dt>{t(profile.platform)}</dt><dd>{snapshot ? t(snapshot.source) : t("数据暂不可用")}</dd>
          <dd><small>{current.state === "stale" && t("上次快照") + " · "}{timeText(snapshot?.updatedAt ?? null, language)}</small></dd></div>
        <div><dt>{t("近 30 天平仓胜率")}</dt><dd>{wins?.total ? sharePercent.format(wins.wins / wins.total) : "—"}</dd>
          <dd><small>{wins?.total ? <>{wins.wins}/{wins.total} · {snapshot?.closed30d ? timeText(snapshot.closed30d.updatedAt, language) : en ? "Settled sample" : "已结算样本"}</> : t("完整平仓数据暂缺")}</small></dd></div>
        <div><dt>{t("近 30 天收益率")}</dt><dd>{performance ? returns.format(performance.rate) : "—"}</dd>
          {performance && <dd><small>{performance.state === "stale" && t("上次快照") + " · "}{timeText(performance.updatedAt, language)}</small></dd>}</div>
        {orders && orders.total > 0 && <div><dt>{en ? "Exchange order win rate" : "平台订单胜率"}</dt><dd>{sharePercent.format(orders.wins / orders.total)}</dd>
          <dd><small>{orders.wins}/{orders.total}</small></dd></div>}
      </dl>;
    })}
    <SampleStats stats={stats} />
    <div id="faq">{faq.map(([question, answer]) => <details className="topic-coverage" key={question}>
      <summary>{question}</summary><p>{answer}</p>
    </details>)}</div>
  </section>;
}

function SampleStats({ stats }: { stats: TraderStats }) {
  const { t, language } = useLanguage();
  const en = language === "en";
  const directionSamples = stats.long + stats.short;
  const { leverage } = stats;
  const metrics = [
    { label: "偏好标的 Top 3", value: stats.assets.length ? stats.assets.map(([asset, count], i) =>
      <Fragment key={asset}>{i > 0 && " · "}{asset} ({marketValue(count)})</Fragment>) : "—", samples: stats.assetSamples },
    { label: "多空偏好", value: directionSamples ? `${t("多仓")} ${percent.format(stats.long / directionSamples)} · ${t("空仓")} ${percent.format(stats.short / directionSamples)}` : "—", samples: directionSamples },
    { label: "持仓时长中位数", value: stats.medianMs === null ? "—" : stats.medianMs < 60_000 ? t("少于 1 分钟") : durationText(stats.medianMs, language), samples: stats.durationSamples },
    { label: "杠杆区间", value: !leverage ? "—" :
      <>{marketValue(leverage.low)}{leverage.low !== leverage.high && <>–{marketValue(leverage.high)}</>}×</>, samples: leverage?.samples ?? 0 },
  ];

  return <section className="trader-stats" aria-labelledby="trader-stats-title">
    <h3 id="trader-stats-title">{t("公开交易概况")}</h3>
    <p>{en ? `Last ${traderStatsDays} days` : `近 ${traderStatsDays} 天`} · <time dateTime={new Date(stats.from).toISOString()}>{dateFormat.format(stats.from)}</time>
      {" – "}<time dateTime={new Date(stats.to).toISOString()}>{dateFormat.format(stats.to)}</time> UTC+8</p>
    <p>{en ? <>Closed samples {marketValue(stats.closed)} · Latest holdings {marketValue(stats.current)}</> :
      <>平仓样本 {marketValue(stats.closed)} 笔 · 最新持仓 {marketValue(stats.current)} 笔</>}</p>
    <dl className="trader-summary trader-stat-grid">
      {metrics.map(({ label, value, samples }) => <div key={label}>
        <dt>{t(label)}</dt><dd>{value}</dd>
        <dd><small>{en ? <>{marketValue(samples)} valid sample{samples === 1 ? "" : "s"}</> : <>有效样本 {marketValue(samples)} 笔</>}</small></dd>
      </div>)}
    </dl>
    <p>{en ? `Assets are ranked by closes. Direction and leverage also include latest holdings. Duration uses valid open and close times, including detection times for monitored closes and matching same-source size changes from the past ${traderSignalDays} days.` :
      `标的按平仓次数排名，多空和杠杆另计各账户最新持仓。时长使用有效开平仓时间，监测平仓取检测时间，也可用近 ${traderSignalDays} 天内同源且数量连续的播报配对。`}</p>
    <p>{en ? "With at least 3 durations, median holds under 1 day indicate short term, 1 to under 7 days swing, and 7 days or more long term. High win rate requires at least 10 fully closed positions and 70% wins." :
      "至少有 3 笔有效时长才按中位数标记风格。短线不足 1 天，波段为 1 天至不足 7 天，长线为 7 天及以上。高胜率要求完整平仓至少 10 笔且胜率不低于 70%。"}</p>
    {stats.partial && <p>{t("部分来源暂缺或同步延迟，统计基于已读取的公开记录。")}</p>}
  </section>;
}
