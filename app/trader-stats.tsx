import { number } from "../lib/numbers";
import type { TraderStats } from "../lib/topic-data";
import { traderSignalDays, traderStatsDays } from "../lib/trader-stats";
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

export function TraderStatsSummary({ stats }: { stats: TraderStats }) {
  const { t, language } = useLanguage();
  const en = language === "en";
  const directionSamples = stats.long + stats.short;
  const { leverage } = stats;
  const metrics = [
    { label: "常做标的", value: stats.assets.map(([asset, count]) => `${asset} (${number.format(count)})`).join(" · ") || "—", samples: stats.assetSamples },
    { label: "多空偏好", value: directionSamples ? `${t("多仓")} ${percent.format(stats.long / directionSamples)} · ${t("空仓")} ${percent.format(stats.short / directionSamples)}` : "—", samples: directionSamples },
    { label: "持仓时长中位数", value: stats.medianMs === null ? "—" : stats.medianMs < 60_000 ? t("少于 1 分钟") : durationText(stats.medianMs, language), samples: stats.durationSamples },
    { label: "杠杆区间", value: !leverage ? "—" : leverage.low === leverage.high ? `${number.format(leverage.low)}×` :
      `${number.format(leverage.low)}–${number.format(leverage.high)}×`, samples: leverage?.samples ?? 0 },
  ];

  return <section className="trader-stats" aria-labelledby="trader-stats-title">
    <h3 id="trader-stats-title">{t("公开交易概况")}</h3>
    <p>{en ? `Last ${traderStatsDays} days` : `近 ${traderStatsDays} 天`} · <time dateTime={new Date(stats.from).toISOString()}>{dateFormat.format(stats.from)}</time>
      {" – "}<time dateTime={new Date(stats.to).toISOString()}>{dateFormat.format(stats.to)}</time> UTC+8</p>
    <p>{en ? `Closed samples ${number.format(stats.closed)} · Latest holdings ${number.format(stats.current)}` :
      `平仓样本 ${number.format(stats.closed)} 笔 · 最新持仓 ${number.format(stats.current)} 笔`}</p>
    <dl className="trader-summary trader-stat-grid">
      {metrics.map(({ label, value, samples }) => <div key={label}>
        <dt>{t(label)}</dt><dd>{value}</dd>
        <dd><small>{en ? `${number.format(samples)} valid sample${samples === 1 ? "" : "s"}` : `有效样本 ${number.format(samples)} 笔`}</small></dd>
      </div>)}
    </dl>
    <p>{en ? `Assets, direction and leverage use public close records and the latest snapshot per account. Duration uses valid open and close times, including detection times for monitored closes and matching same-source size changes from the past ${traderSignalDays} days.` :
      `标的、多空和杠杆按平仓记录与每个账户的最新公开快照统计。时长使用有效开平仓时间，监测平仓取检测时间，也可用近 ${traderSignalDays} 天内同源且数量连续的播报配对。`}</p>
    {stats.partial && <p>{t("部分来源暂缺或同步延迟，统计基于已读取的公开记录。")}</p>}
  </section>;
}
