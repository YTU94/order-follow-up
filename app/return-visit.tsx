"use client";

import Link from "next/link";
import { Bell, CheckCheck, Trash2, X } from "lucide-react";
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { profiles } from "../lib/catalog";
import type { Packet } from "../lib/feed-page";
import type { ChangesPage } from "../lib/model";
import { inboxRows, visitPage } from "../lib/return-visit";
import { reportHref } from "../lib/site";
import { marketValue, timeText } from "./feed-ui";
import { useLanguage } from "./language";
import { clearVisit, currentVisits, loadVisit, markVisit, observeOverview, refreshVisits, serverVisits, subscribeVisits } from "./visit-inbox-store";
import "./return-visit.css";

export type VisitFeed = {
  reading: Packet<ChangesPage> | null; busy: boolean; load: (cursor?: string) => void;
};
type Props = { account?: string; feed?: VisitFeed };
const labels = { open: "开仓", add: "加仓", reduce: "减仓", close: "平仓" };

export function VisitNotifications(props: Props) {
  return process.env.NEXT_PUBLIC_RETURN_VISITS === "off" ? null : <Inbox {...props} />;
}

function Inbox({ account, feed }: Props) {
  const { language, t } = useLanguage();
  const accounts = useSyncExternalStore(subscribeVisits, currentVisits, serverVisits);
  const [open, setOpen] = useState(false);
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const reading = feed?.reading;
  const refresh = useEffectEvent(() => refreshVisits(account));

  useEffect(() => {
    function observe() {
      if (account && reading && !document.hidden) observeOverview(account, reading);
    }
    observe();
    document.addEventListener("visibilitychange", observe);
    return () => document.removeEventListener("visibilitychange", observe);
  }, [account, reading]);

  useEffect(() => {
    const first = window.setTimeout(refresh, 350);
    const poll = window.setInterval(refresh, 120_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearTimeout(first);
      clearInterval(poll);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  useEffect(() => {
    const box = panel.current;
    const trigger = box?.previousElementSibling;
    if (!open || !box || !trigger) return;
    const anchored = CSS.supports("position-area", "bottom span-left");
    const position = () => {
      const rect = trigger.getBoundingClientRect();
      // Native anchors follow the bell even after it scrolls off screen.
      const fixed = !anchored || rect.bottom + 6 < 8;
      box.toggleAttribute("data-fixed", fixed);
      if (!fixed) {
        box.style.removeProperty("top");
        box.style.removeProperty("right");
        return;
      }
      box.style.top = Math.max(8, Math.min(rect.bottom + 6, innerHeight - box.offsetHeight - 8)) + "px";
      box.style.right = Math.max(8, Math.min(innerWidth - rect.right, innerWidth - box.offsetWidth - 8)) + "px";
    };
    const observer = new ResizeObserver(position);
    observer.observe(box);
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position);
    };
  }, [open]);

  const groups = useMemo(() => profiles.flatMap(profile => {
    const entry = accounts[profile.key];
    if (!entry) return [];
    const page = entry.packet?.snapshot;
    return [{ profile, entry, page, data: page && visitPage(page, entry.visit, entry.previous) }];
  }), [accounts]);
  const rows = useMemo(() => inboxRows(groups), [groups]);
  const unread = rows.filter(row => row.unread).length;
  const recent = groups.reduce((sum, group) => sum + (group.data?.recent ?? 0), 0);
  const incomplete = groups.some(({ page, entry }) => !page || page.incomplete || entry.failed || entry.packet?.state !== "fresh");
  const partial = incomplete || groups.some(({ data }) => data?.moreUnread);
  const moreRecent = incomplete || groups.some(({ data }) => data?.moreRecent);
  const en = language === "en";
  const unreadText = !unread && partial ? t("未读数待确认") : en ? `${unread}${partial ? "+" : ""} unread` : `${unread}${partial ? "+" : ""} 条未读`;
  const badge = unread ? (unread > 99 ? "99+" : unread + (partial ? "+" : "")) : groups.some(({ data }) => data?.moreUnread) ? "…" : null;
  const pending = groups.some(({ entry }) => !entry.packet && !entry.failed) || (!groups.length && feed?.busy);
  const unavailable = !!account && !accounts[account] && !!reading && reading.state !== "fresh";

  function markAll() {
    for (const { profile, entry, page, data } of groups) {
      if (!data) continue;
      const complete = !data.moreUnread && !page?.incomplete && !entry.loading && !entry.failed && entry.packet?.state === "fresh";
      const shown = data.rows.filter(row => row.unread);
      if (shown.length) markVisit(profile.key, (complete ? data.rows : shown).map(row => row.change), complete ? data.latest : undefined);
    }
  }

  function clearAll() {
    for (const { profile, data } of groups) clearVisit(profile.key, data?.latest);
    closeButton.current?.focus({ preventScroll: true });
  }

  return <div className="visit-inbox">
    <button type="button" className="button inbox-trigger" popoverTarget={id} aria-haspopup="dialog" aria-controls={id}
      aria-expanded={open} aria-label={t("消息通知") + " · " + unreadText} title={t("消息通知")}>
      <Bell size={19} aria-hidden="true" />
      {badge && <span className="inbox-badge" aria-hidden="true">{badge}</span>}
    </button>
    <div id={id} ref={panel} popover="auto" role="dialog" aria-labelledby={id + "-title"} className="inbox-popover"
      onToggle={event => {
        const visible = event.newState === "open";
        setOpen(visible);
        if (visible) { refreshVisits(account); closeButton.current?.focus({ preventScroll: true }); }
      }}>
      <div className="inbox-header">
        <div><h2 id={id + "-title"}>{t("消息通知")}</h2>
          <p>{en ? `${recent}${moreRecent ? "+" : ""} since last visit` : `上次访问后 ${recent}${moreRecent ? "+" : ""} 条`} · {unreadText}</p></div>
        <button ref={closeButton} type="button" className="inbox-close" popoverTarget={id} popoverTargetAction="hide" aria-label={t("关闭")}>
          <X size={17} aria-hidden="true" /></button>
      </div>
      {open && <div className="inbox-body">
        {rows.length > 0 && <>
          <div className="inbox-tools"><span>{t("北京时间")}</span>
            <button type="button" disabled={!unread} onClick={markAll}><CheckCheck size={15} aria-hidden="true" />
              {t(partial ? "将所列消息标为已读" : "全部标为已读")}</button>
            <button type="button" className="inbox-clear" onClick={clearAll} title={t("清空此浏览器的消息记录")}>
              <Trash2 size={14} aria-hidden="true" />{t("清空消息")}</button>
          </div>
          <ol className="inbox-list">{rows.map(({ profile, change, id: rowId, unread: isUnread }) =>
            <li key={profile.key + "/" + rowId} data-unread={isUnread}>
              <Link prefetch={false} href={reportHref(profile.key, change.instrument, "changes")} onClick={() => {
                if (isUnread) markVisit(profile.key, [change]);
                panel.current?.hidePopover();
              }}>
                <span className="inbox-state">{t(isUnread ? "未读" : "已读")}</span>
                <span className="inbox-event">
                  <strong>{change.instrument}</strong>
                  <span className={`direction ${change.side}`}>{t(change.side === "long" ? "做多" : "做空")}</span>
                  <span className={`change-tag change-${change.kind}`}>{t(labels[change.kind])}</span>
                </span>
                <span className="change-size">
                  <span className="previous-size">{marketValue(change.before)} → </span>
                  <span className="current-size"><strong>{marketValue(change.after)}</strong> {t(change.unit)}</span>
                </span>
                <span className="inbox-meta">{t(profile.name)} · {t(profile.platform)}
                  <time dateTime={new Date(change.at).toISOString()}>{timeText(change.at, language)}</time>
                </span>
              </Link>
            </li>)}</ol>
        </>}
        {!rows.length && <p className="inbox-empty" role="status">{t(pending ? "正在读取仓位变动" :
          unavailable || groups.some(({ entry }) => entry.failed || entry.packet?.state === "stale") ? "暂无可显示的消息" : "暂无新的仓位变动")}</p>}
        {unavailable && <div className="inbox-notice">{t("仓位变动暂时无法读取")}
          <button type="button" disabled={feed?.busy} onClick={() => feed?.load()}>{t("重试")}</button></div>}
        {groups.map(({ profile, entry, page, data }) => {
          const status = entry.failed ? "仓位变动暂时无法读取" : entry.packet?.state === "stale" ? "上次快照" : page?.incomplete ? "记录不完整" : null;
          if (!status && !data?.older) return null;
          return <div className="inbox-notice" key={profile.key}><span>{t(profile.name)} · {t(profile.platform)}{status && " · " + t(status)}</span>
            {status && <button type="button" disabled={entry.loading || (profile.key === account && feed?.busy)}
              onClick={() => profile.key === account && feed ? feed.load() : void loadVisit(profile.key)}>{t("重试")}</button>}
            {data?.older && page?.nextCursor && <button type="button" disabled={entry.loading}
              onClick={() => void loadVisit(profile.key, page.nextCursor)}>{t("加载更早变动")}</button>}
          </div>;
        })}
      </div>}
    </div>
  </div>;
}
