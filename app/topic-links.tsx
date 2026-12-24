"use client";

import { positionLabel } from "../lib/site";
import Link from "next/link";
import { topics, topicPath } from "../lib/topics";
import { useLanguage } from "./language";

const groups = { watch: "标的", trader: "交易员", strategy: "持仓方向" } as const;

export function TopicLinks() {
  const { t } = useLanguage();
  return <nav id="topics" className="topic-links panel" aria-label={t("持仓专题")}>
    <h2>{t("持仓专题")}</h2>
    {(["watch", "trader", "strategy"] as const).map(kind => <div key={kind}>
      <strong>{t(groups[kind])}</strong>
      <span>{topics.filter(topic => topic.kind === kind).map(topic =>
        <Link prefetch={false} key={topic.slug} href={topicPath(topic)}>{kind === "trader" ? positionLabel(topic.name, t) : t(topic.name)}</Link>)}</span>
    </div>)}
  </nav>;
}
