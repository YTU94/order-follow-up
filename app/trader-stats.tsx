import { Fragment } from "react";
import { marketValue, OriginLink } from "./feed-ui";
import type { TraderStats } from "../lib/topic-data";
import { traderSignalDays, traderStatsDays } from "../lib/trader-stats";
import { topicPath, topicProfiles, topicText, traderIntros, type Topic } from "../lib/topics";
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

export function TraderStatsSummary({ stats, topic }: { stats?: TraderStats | null; topic: Topic }) {
  const { t, language } = useLanguage();
  const en = language === "en";
  const intro = traderIntros[topic.slug];
  const { title, description } = topicText(topic, t, en);
  const url = siteUrl + topicPath(topic);
  const coverage = t(intro?.coverage ?? "优先使用交易平台公开的跟单记录。开仓时间优先取平台仓位历史，其次用成交数量与持仓核对。无法确认时保留缺失标记。");
  const faq = [
    [t("数据多久更新一次？"), t("通常每分钟检查一次仓位，每 4 分钟检查一次交易历史，每 2 分钟检查一次 X 动态。来源或缓存可能延迟，请以各账户的更新时间为准。")],
    [t("仓位是如何确定的？"), coverage],
    [en ? "How are style and asset preferences measured?" : "如何判断交易风格和偏好标的？",
      en ? `Assets are ranked by closes. Direction and leverage also include current positions. Holding time uses reported or observed times, including matched changes from the past ${traderSignalDays} days. With at least 3 samples, a median below 1 day indicates short term, 1 to under 7 days swing, and 7 days or more long term. High win rate requires at least 10 fully closed positions and 70% wins.` :
        `标的按平仓次数排名，多空和杠杆另计最新持仓。时长取开平仓时间、监测时间或近 ${traderSignalDays} 天内同源且数量连续的播报配对。至少 3 笔有效时长才按中位数分类。短线不足 1 天，波段为 1 天至不足 7 天，长线为 7 天及以上。高胜率要求完整平仓至少 10 笔且胜率不低于 70%。`],
    [t("如何计算胜率和收益率？"), t("平仓胜率按近 30 天盈利的完整平仓笔数占比计算，监测浮盈不计入。平台订单胜率和收益率以交易所公布的口径为准。")],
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
  const pending = t(stats === null ? "数据暂不可用" : "正在读取");
  const style = intro?.style?.[en ? "en" : "zh"];
  return <section id="trader-profile" className="panel topic-section" aria-labelledby="trader-intro-title">
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(/</g, "\\u003c") }} />
    <header><h2 id="trader-intro-title">{t(topic.name)} · {t("交易员介绍")}</h2></header>
    <dl className="trader-summary">
      <div><dt>{t("交易风格")}</dt><dd>{style ?? (!stats ? pending : stats.tags.length
        ? stats.tags.map(tag => <span className="trader-tag" key={tag}>{t(tag)}</span>) : t("样本不足"))}</dd>{intro && <dd>{t(intro.trading)}</dd>}</div>
      <div><dt>{t("交易所与数据口径")}</dt><dd>{coverage}</dd>
        <dd className="source-links">{topicProfiles(topic).map(profile => <OriginLink key={profile.key} href={profile.url}>
          {t(profile.platform)} {t("带单主页")}
        </OriginLink>)}{intro?.squareUrl && <OriginLink href={intro.squareUrl}>{t("币安广场")}</OriginLink>}</dd></div>
    </dl>
    {stats ? <SampleStats stats={stats} /> : <dl className="trader-summary trader-stat-grid">
      {["偏好标的 Top 3", "多空偏好", "持仓时长中位数", "杠杆区间"].map(label =>
        <div key={label}><dt>{t(label)}</dt><dd>{pending}</dd></div>)}
    </dl>}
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
      <Fragment key={asset}>{i > 0 && " · "}<span className="trader-asset">{`${asset} (${count.toLocaleString("en-US")})`}</span></Fragment>) : "—", samples: stats.assetSamples },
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
    {stats.partial && <p>{t("部分来源暂缺或同步延迟，统计基于已读取的公开记录。")}</p>}
  </section>;
}
