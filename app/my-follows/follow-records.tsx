"use client";

import { useState } from "react";
import { profiles } from "../../lib/catalog";
import { markForFollow, simulatedPnl } from "../../lib/follows/quotes";
import type { FollowMark, SimulatedFollow } from "../../lib/follows/types";
import { money, percent, valueText } from "../../lib/numbers";
import type { Report } from "../../lib/report-image";
import { myFollowsPath } from "../../lib/site";
import { marketValue, timeText } from "../feed-ui";
import { useAccount, useAccountName } from "../account-context";
import { useLanguage } from "../language";
import { ReportButton } from "../report-button";
import { FollowBinding } from "./follow-editor";
import { followError, type SimulatedFollowWorkspace } from "./follow-state";
import "./follow-records.css";

export function MySimulatedFollows({ workspace, marks }: { workspace: SimulatedFollowWorkspace; marks: FollowMark[] }) {
  const { language, t } = useLanguage();
  const { account } = useAccount();
  const name = useAccountName();
  const text = (zh: string, en: string) => language === "en" ? en : zh;
  const [tab, setTab] = useState<SimulatedFollow["status"]>("OPEN");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const { follows, nextCursor } = workspace.data;
  const rows = follows.map(follow => {
    const mark = follow.status === "OPEN" ? markForFollow(follow, marks) : undefined;
    return { follow, mark, pnl: simulatedPnl(follow, mark) };
  });
  const active = rows.filter(row => row.follow.status === "OPEN");
  const history = rows.filter(row => row.follow.status === "CLOSED");
  const displayed = tab === "OPEN" ? active : history;
  const reportRows = active.length ? active : history;
  const priced = reportRows.filter(row => row.pnl && (row.follow.status === "CLOSED" || !row.mark?.stale));
  const total = priced.reduce((sum, row) => sum + (row.pnl?.amount ?? 0), 0);
  const title = text("跟单记录", "Follow records");
  const coverage = text(`纳入盈亏 ${priced.length}/${reportRows.length} 笔`, `${priced.length}/${reportRows.length} priced`);
  const counts = text(`进行中 ${active.length} · 已结束 ${history.length}`, `${active.length} open · ${history.length} closed`);
  const report: Report = {
    account: text("模拟记录", "Simulation"),
    title: text("我的跟单战报", "My simulated follow report"),
    label: active.length ? text("模拟浮动盈亏", "Simulated unrealized P&L") : text("模拟已实现盈亏", "Simulated realized P&L"),
    value: priced.length ? `${valueText(total, money, true)} U` : text("暂无报价", "No priced records"),
    detail: `${counts} · ${coverage}${nextCursor ? text(" · 已加载记录", " · Loaded records") : ""}`,
    source: text("按公开标记价估算 · 不计杠杆、手续费及资金费", "Public mark estimates · No leverage, fees or funding"),
    timeLabel: text("生成时间", "Generated at"),
    at: Date.now(),
    href: myFollowsPath,
    tone: priced.length && total ? total > 0 ? "gain" : "loss" : undefined,
  };

  async function run(action: string, operation: () => Promise<unknown>) {
    setBusy(action);
    setError("");
    try { await operation(); }
    catch (reason) { setError(t(followError(reason))); }
    finally { setBusy(null); }
  }

  return <section className="panel my-follows" id="my-follows" aria-labelledby="my-follows-title" aria-busy={workspace.loading || Boolean(busy)}>
    <div className="panel-heading my-follows-heading">
      <div><h2 id="my-follows-title">{title}</h2>
        <p>{account.user ? t("正在管理 {name}（Telegram）的云端跟单").replace("{name}", () => name)
          : text("用公开标记价估算模拟盈亏。", "Simulated P&L uses public mark prices.")}</p>
      </div>
      <div className="my-follows-actions">
        <FollowBinding workspace={workspace} />
        {rows.length > 0 && <ReportButton report={report} label={text("生成我的跟单战报", "Generate my follow report")} />}
      </div>
    </div>
    {error && <p className="my-follows-feedback negative" role="alert">{error}</p>}
    {rows.length > 0 && <div className="segments my-follows-tabs" role="group" aria-label={text("跟单状态", "Follow status")}>
      <button type="button" aria-pressed={tab === "OPEN"} onClick={() => setTab("OPEN")}>{text("进行中", "Open")} {active.length}</button>
      <button type="button" aria-pressed={tab === "CLOSED"} onClick={() => setTab("CLOSED")}>{text("已结束", "Closed")} {history.length}</button>
      {nextCursor && <small>{text("已加载记录", "Loaded records")}</small>}
    </div>}
    {!displayed.length && <p className={workspace.loading ? "list-skeleton" : "my-follows-feedback"} role="status">{workspace.loading ? text("正在读取跟单记录…", "Loading your follows…") :
      tab === "CLOSED" ? text("暂无已结束的模拟跟单。", "No closed simulations yet.") :
      text("在上方选择仓位，开始一笔模拟跟单。", "Choose a position above to start a simulation.")}</p>}
    {displayed.length > 0 && <ul className="my-follows-list">
      {displayed.map(({ follow, mark, pnl }) => {
        const profile = profiles.find(profile => profile.key === follow.traderId);
        const open = follow.status === "OPEN";
        const price = open ? mark?.price : follow.exitPrice;
        const tone = pnl?.amount ? pnl.amount > 0 ? "positive" : "negative" : "";
        return <li key={follow.id} className="my-follow-row">
          <div className="my-follow-contract">
            <strong>{follow.symbol}</strong>
            <span className={`direction ${follow.side}`}>{follow.side === "long" ? text("多", "Long") : text("空", "Short")}</span>
            <small>{[profile?.name, profile && t(profile.platform), timeText(open ? follow.createdAt : follow.closedAt, language)].filter(Boolean).join(" · ")}</small>
            {open && follow.notifyOnExit && <small>{account.user?.telegramActive ? text("已开启逃顶提醒", "Exit alerts enabled") : text("绑定 Telegram 后接收提醒", "Connect Telegram to receive alerts")}</small>}
          </div>
          <dl className="my-follow-values">
            <div><dt>{text("模拟本金", "Virtual margin")}</dt><dd>{marketValue(follow.virtualMargin)} U</dd></div>
            <div><dt>{text("参考开仓价", "Entry estimate")}</dt><dd>{marketValue(follow.entryPrice)}</dd></div>
            <div><dt>{open ? text("标记价", "Mark price") : text("平仓价", "Exit price")}</dt>
              <dd>{marketValue(price ?? null)}</dd>
              {mark && <small>{mark.stale ? `${text("上次报价", "Last quote")} · ` : ""}{timeText(mark.at, language)} UTC+8</small>}
              {!open && price === null && <small>{text("未记录结算价", "No exit price recorded")}</small>}
            </div>
            <div><dt>{open ? text("模拟浮盈亏", "Unrealized P&L") : text("模拟盈亏", "Realized P&L")}</dt>
              <dd className={tone}>{pnl ? <>{marketValue(pnl.amount, money, true)} U</> : "—"}</dd>
              {pnl && <small className={tone}>{percent.format(pnl.ratio)}</small>}
            </div>
          </dl>
          {open && <button className="button my-follow-close" type="button" disabled={Boolean(busy)}
            aria-label={`${text("结束模拟", "End simulation")} · ${follow.symbol}`}
            onClick={() => void run(follow.id, () => workspace.close(follow.id))}>
            {busy === follow.id ? text("正在结束…", "Ending…") : text("结束模拟", "End simulation")}
          </button>}
        </li>;
      })}
    </ul>}
    {nextCursor && <div className="panel-bottom"><button className="button" type="button" disabled={Boolean(busy)}
      onClick={() => void run("page", workspace.more)}>{busy === "page" ? text("正在加载…", "Loading…") : text("加载更多记录", "Load more records")}</button></div>}
  </section>;
}
