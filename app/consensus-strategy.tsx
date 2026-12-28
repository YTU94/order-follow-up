"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { Info, X } from "lucide-react";
import type { Recommendation } from "../lib/consensus-recommendation";
import { costPrice, reachedLevel } from "../lib/consensus-view";
import { fullNumber, percent, percentagePoints, sharePercent } from "../lib/numbers";
import { useLanguage } from "./language";

export const labels = {
  strong_long: "做多", mild_long: "轻仓做多", strong_short: "做空", mild_short: "轻仓做空",
  conflict_watch: "分歧观望", insufficient: "观望",
};
const sources = { exchange_public: "公开挂单", history: "近30日平仓统计推算", hard_stop: "保守硬止损" };

function Parameters({ r }: { r: Recommendation }) {
  const { t } = useLanguage();
  const range = [...new Set(r.traderLeverageRange)].map(n => fullNumber.format(n)).join("–");
  return <dl className="strategy-params">
    <div><dt>{t("仓位参考")}</dt><dd><b>{t(r.suggestedPosition)}</b>
      <small>{r.avgPositionRatio == null ? t("含推算仓位，占比未公开") :
        <>{t("高手均值")} {r.ratioEstimated && "≈"}{(r.avgPositionRatio * 100).toFixed(1)}%
          {r.hasMissingPositionRatio && " · " + t("部分未公开")}</>}</small>
    </dd></div>
    <div><dt>{t("杠杆参考")}</dt><dd><b>{r.suggestedLeverage ? "≤ " + r.suggestedLeverage + "×" : "—"}</b>
      {r.traderLeverageRange && <small className={r.highLeverageWarning ? "risk" : ""}>
        {t("高手")} {range}× · {t(r.historicalLeverage ? "含历史参考" : "当前杠杆")}
        {r.highLeverageWarning && " · " + t("高杠杆")}</small>}
    </dd></div>
    <div><dt>{t("止盈 / 止损参考")}{(r.tp?.pct != null || r.sl?.pct != null) && <small>{t("相对开仓均价")}</small>}</dt><dd>
      {!r.tp && !r.sl ? t("需结合盘面自设") : (["tp", "sl"] as const).map(key => {
        const level = r[key];
        return <div key={key}><b className={key === "tp" ? "positive" : "negative"}>{key.toUpperCase()} </b>
          {level ? <>{costPrice(level.price)} {level.pct != null && "(" + percent.format(level.pct) + ")"}
            <small className={level.source === "hard_stop" ? "risk" : ""}>{t(sources[level.source])}</small>
            {reachedLevel(r, key) && <small className="risk">{t("标记价已达该水平，新仓需重设")}</small>}</> :
            t("需结合盘面自设")}</div>;
      })}
    </dd></div>
  </dl>;
}

function Reasons({ r, mix, yesterday }: { r?: Recommendation; mix: string; yesterday: boolean }) {
  const { t, language } = useLanguage();
  const en = language === "en";
  const watch = r?.confidenceScore == null;
  const conflict = r?.action === "conflict_watch";
  const deviation = r?.deviationPct;
  const factors = r && [
    r.small && (en ? `${r.small} below 2% weighted less` : `${r.small} 人低于 2% 降权`),
    r.large && (en ? `${r.large} above 10% weighted more` : `${r.large} 人超过 10% 加权`),
    r.hasMissingPositionRatio && t("未公开占比按中性权重计"),
    !r.small && !r.large && !r.hasMissingPositionRatio && t("仓位权重中性"),
    r.avgLeverage && t("平均杠杆") + " " + fullNumber.format(r.avgLeverage) + "×",
    r.highLeverageWarning && t("仅限轻仓"),
  ].filter(Boolean).join(" · ");
  return <>
    <h4>{t("推荐依据")}</h4>
    <ul>
      <li>{mix} · {t("跨平台去重")}
        {r && !watch && r.covered < r.participants && (en ? ` · ${r.covered} with history` : ` · ${r.covered} 人有平仓样本`)}</li>
      {conflict ? <li>{t("存在反向或双向持仓，方向未形成共识。")}</li> :
        r?.smoothedRate != null ? <li>{t("近30日平滑胜率")} {sharePercent.format(r.smoothedRate)}
          {en ? ` (${r.wins} wins in ${r.total} closes)` : `（${r.wins} 胜 / ${r.total} 笔）`}</li> :
          <li>{t(yesterday ? "昨日明细或平仓样本不足" : "近期完整平仓样本不足")}</li>}
      {watch && !conflict && <li>{t("同向人数或有效证据不足，暂不入场。")}</li>}
      {r && !watch && <>
        <li className={r.highLeverageWarning ? "risk" : ""}>{factors}</li>
        <li>{deviation == null ? t("暂无有效偏离度") : <>
          {t(yesterday ? "日末标记价" : "标记价格")} {costPrice(r.markPrice)} · {t("较均价")} {costPrice(r.avgEntry)}
          {" "}{percentagePoints.format(deviation)}%{r.chasing && <b className="risk"> · {t("慎追，已降档")}</b>}</>}</li>
      </>}
    </ul>
    {r?.holdRiskWarning && <p className="risk">{t("参与交易员历史止损样本少（偏扛单风格），务必自设硬止损")}</p>}
  </>;
}

export function ConsensusStrategy({ name, mix, recommendation: r, yesterday }: {
  name: string; mix: string; recommendation?: Recommendation; yesterday: boolean;
}) {
  const { t } = useLanguage();
  const id = useId();
  const tip = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pinned = useRef(false);
  const [open, setOpen] = useState(false);
  const action = r?.action ?? "insufficient";
  const label = t(labels[action]);
  const score = r?.confidenceScore != null ? r.confidenceScore + t("分") : "—";
  useLayoutEffect(() => {
    if (!open) return;
    const card = tip.current!, button = trigger.current!;
    function place() {
      const { top, bottom, right } = button.getBoundingClientRect();
      const { offsetWidth: width, offsetHeight: height } = card;
      const below = innerHeight - bottom;
      const y = below < height + 10 && top > below ? top - height : bottom;
      card.style.left = Math.max(10, Math.min(right - width, innerWidth - width - 10)) + "px";
      card.style.top = Math.max(10, Math.min(y, innerHeight - height - 10)) + "px";
    }
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    const observer = new ResizeObserver(place);
    observer.observe(card);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [open]);
  return <div className="strategy" data-action={action} onPointerLeave={e => {
    if (e.pointerType === "mouse" && !pinned.current) tip.current?.hidePopover?.();
  }}>
    <span className="strategy-pill">{label} · {score}</span>
    <button type="button" className="strategy-info" ref={trigger} popoverTarget={id} popoverTargetAction="show"
      aria-label={name + " · " + t("策略参考")} aria-haspopup="dialog" aria-expanded={open} aria-controls={id}
      // Closing a card can expose another info button under a stationary pointer.
      onPointerMove={e => { if (e.pointerType === "mouse" && !open) tip.current?.showPopover?.(); }}
      onClick={e => { e.stopPropagation(); pinned.current = true; }}><Info size={16} aria-hidden="true" /></button>
    <div id={id} role="dialog" aria-labelledby={id + "-title"} ref={tip} popover="auto" className="strategy-popup"
      onToggle={e => {
        setOpen(e.newState === "open");
        if (e.newState === "closed") pinned.current = false;
      }}>
      {open && <>
        <div className="strategy-head">
          <h3 id={id + "-title"}>{name} · {label}</h3>
          <span className="strategy-pill">{t("共识置信评分")} {score}</span>
          <button type="button" popoverTarget={id} popoverTargetAction="hide" aria-label={t("关闭")}>
            <X size={16} aria-hidden="true" /></button>
        </div>
        {r?.confidenceScore != null ? <Parameters r={r}/> : <p>{t("空仓观望")}</p>}
        <Reasons r={r} mix={mix} yesterday={yesterday}/>
        <footer>{t("评分衡量共识强度，不代表获胜概率。65 分起可评为强信号，仍受样本、杠杆和追单限制。仅供参考，不构成投资建议。")}</footer>
      </>}
    </div>
  </div>;
}
