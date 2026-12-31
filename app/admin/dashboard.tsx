"use client";

import { useEffect, useState } from "react";
import { ArrowUpRight, LockKeyhole, RefreshCw } from "lucide-react";
import type { AdminHealth } from "../../lib/admin/health";
import { DashboardHero, DashboardLayout } from "../dashboard-layout";
import { OriginLink, Status, timeText } from "../feed-ui";
import { useLanguage } from "../language";

type Probe = { path: string; status: number; ms: number };

async function request(action: string, body?: object) {
  const response = await fetch("/api/admin/" + action, body ?
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" });
  if (response.status === 401 && action !== "login") location.reload();
  if (!response.ok) throw response.status;
  return response.json();
}

export function Login() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const en = useLanguage().language === "en";
  return <main className="admin-login">
    <form className="panel" method="post" onSubmit={async event => {
      event.preventDefault();
      setBusy(true);
      setError("");
      try {
        await request("login", { secret: new FormData(event.currentTarget).get("secret") });
        location.reload();
      } catch (status) {
        setError(status === 401 ? (en ? "Incorrect passphrase" : "口令不正确") :
          status === 429 ? (en ? "Try again in a minute" : "尝试过多，请稍后再试") : (en ? "Sign-in unavailable" : "暂时无法登录"));
        setBusy(false);
      }
    }}>
      <h1><LockKeyhole size={21} />{en ? "System health" : "功能巡检"}</h1>
      <label htmlFor="secret">{en ? "Admin passphrase" : "管理员口令"}</label>
      <input id="secret" type="password" name="secret" autoComplete="current-password" required />
      {error && <p role="alert">{error}</p>}
      <button className="button" disabled={busy}>{en ? "Sign in" : "登录"}</button>
    </form>
  </main>;
}

export function AdminDashboard({ links }: { links: Record<string, string> }) {
  const { language, t } = useLanguage();
  const en = language === "en";
  const [health, setHealth] = useState<AdminHealth>();
  const [busy, setBusy] = useState("health");
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState("");
  const [probes, setProbes] = useState<Probe[]>([]);
  const [readFailed, setReadFailed] = useState(false);
  const time = (value: string | null) => timeText(value, language);

  async function refresh(force: boolean) {
    try {
      setHealth(await request(force ? "health?force=1" : "health"));
      setReadFailed(false);
    } catch { setReadFailed(true); }
  }
  useEffect(() => { void refresh(false).finally(() => setBusy("")); }, []);

  async function run(action: string, key?: string) {
    setBusy(key ?? action);
    setNotice("");
    try {
      if (action === "health") await refresh(true);
      if (action === "retry-account") {
        try {
          await request(action, { accountKey: key });
          setNotice(key + (en ? " synced" : " 已同步"));
        } finally { await refresh(true); }
      }
      if (action === "dry-run" || action === "send") {
        setPreview("");
        const result = await request("tg-test", { mode: action });
        setPreview(result.text ?? (en ? "Sent to the test channel" : "已发至测试频道"));
      }
      if (action === "smoke-check") {
        setProbes([]);
        setProbes((await request(action, {})).results);
      }
    } catch (status) {
      if (action === "send" || action === "dry-run") {
        setPreview(en ? "Test failed. Check the test channel and settings." : "测试失败，请核对测试频道及配置。");
      } else setNotice(status === 409 ? (en ? "Task busy or paused" : "任务运行中或已暂停，本次未重试") :
        (key ?? "") + (en ? " Request failed. Check the service." : " 操作失败，请检查服务状态。"));
    } finally { setBusy(""); }
  }

  const tg = health?.telegram;
  const writable = health?.d1_cutover.accepting_writes;
  const problems = health?.jobs.filter(j => j.stuck || j.failed || j.overdue) ?? [];
  const jobIssues = problems.length + (health?.missingJobs.length ?? 0);
  const error = readFailed || health && (!writable || jobIssues || tg?.lastError ||
    health.accounts.some(a => a.status === "error") || probes.some(p => p.status < 200 || p.status >= 300));
  const warning = !tg?.channelEnabled || health?.accounts.some(a => a.status === "warn" || a.lastError);
  const status = error ? <Status tone="admin-red" text={en ? "Issue" : "存在异常"} /> :
    !health ? <Status tone="blue" text={en ? "Checking" : "检查中"} /> :
    warning ? <Status tone="amber" text={en ? "Warning" : "需关注"} /> :
    <Status tone="green" text={en ? "Healthy" : "运行正常"} />;
  const refreshText = en ? "Refresh" : "刷新体检";

  return <DashboardLayout view="admin" actions={<>
    <span role="status">{status}</span>
    <button className="button refresh" disabled={!!busy} onClick={() => run("health")} aria-label={refreshText}>
      <RefreshCw size={16} className={busy === "health" ? "spin" : ""} />{refreshText}
    </button>
  </>}>
    <div className="admin">
      <div className="admin-head">
        <DashboardHero title={en ? "System health" : "功能巡检"} description={health && time(health.checkedAt)} />
        <div className="admin-actions">{Object.entries(links).map(([label, href]) =>
          <OriginLink key={label} href={href} className="button">{label}<ArrowUpRight size={14} /></OriginLink>)}</div>
      </div>
      {readFailed && <p role="alert">{en ? "Health check failed. Any displayed data is from the last check." : "体检失败，已有数据仅代表上次检查结果。"}</p>}
      {notice && <p role="status">{notice}</p>}

      {health && <section className="panel dashboard-section">
        <div className="panel-heading">
          <h2>{en ? "Trader collection" : "交易员采集"}</h2>
          <small>{en ? "Warning after 180s, error after 600s" : "超过 180 秒预警，超过 600 秒异常"}</small>
        </div>
        <table className="positions-table admin-accounts">
          <thead><tr><th scope="col">{en ? "Account" : "账户"}</th><th scope="col">{en ? "Source" : "采集渠道"}</th>
            <th scope="col">{en ? "Last success" : "最近成功"}</th><th scope="col">{en ? "Age" : "距今"}</th>
            <th scope="col">{en ? "Open" : "持仓数"}</th><th scope="col">{en ? "Action" : "操作"}</th></tr></thead>
          <tbody>{health.accounts.map(a => <tr key={a.accountKey}>
            <th scope="row">{t(a.name)}<small>{t(a.exchange)} · {a.accountKey}</small>
              {a.lastError && <small className="admin-issue">{a.lastError}</small>}</th>
            <td>{a.channel}</td><td>{time(a.lastSuccessAt)}</td>
            <td><span className={"admin-light " + a.status}>
              <span className="status-dot" /><span className="nav-pending">{a.status}</span>
              {a.lagSeconds === null ? "—" : a.lagSeconds + (en ? "s" : " 秒")}</span></td>
            <td>{a.openPositionCount ?? "—"}</td>
            <td><button className="button" disabled={!!busy || !writable} onClick={() => run("retry-account", a.accountKey)}
              aria-label={(en ? "Retry " : "重试 ") + a.accountKey}>
              {busy === a.accountKey ? "…" : en ? "Retry" : "重试"}</button></td>
          </tr>)}</tbody>
        </table>
      </section>}

      {health && <section className="panel admin-jobs">
        <div className="panel-heading">
          <h2>{en ? "Background jobs" : "后台任务"}</h2>
          <Status tone={writable ? "green" : "admin-red"} text={writable ? (en ? "D1 writable" : "D1 允许写入") : (en ? "D1 paused" : "D1 写入暂停")} />
        </div>
        {health.missingJobs.length > 0 && <p className="admin-issue">{en ? "Missing jobs " : "缺少任务 "}{health.missingJobs.join(", ")}</p>}
        <details open={jobIssues > 0}>
          <summary>{en ? `${health.jobs.length} jobs, ${jobIssues} issues` : `${health.jobs.length} 项任务，${jobIssues} 项异常`}</summary>
          <div className="admin-scroll" tabIndex={0} role="region" aria-label={en ? "Job details" : "任务明细"}>
            <table className="positions-table">
              <thead><tr><th scope="col">{en ? "Job" : "任务"}</th><th scope="col">Slot</th><th scope="col">{en ? "State" : "状态"}</th>
                <th scope="col">{en ? "Finished" : "上次结束"}</th><th scope="col">{en ? "Lease expiry" : "租约到期"}</th></tr></thead>
              <tbody>{health.jobs.map(j => <tr key={j.job} className={problems.includes(j) ? "admin-issue" : ""}>
                <th scope="row">{j.job}<small>{j.owner}</small></th><td>{j.slot}</td>
                <td>{j.stuck ? (en ? "Stuck" : "租约异常") : j.overdue ? (en ? "Overdue" : "调度超时") :
                  j.active ? (en ? "Running" : "运行中") : j.state ?? "—"}</td>
                <td>{time(j.finished_at)}</td><td>{time(j.leased_until)}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </details>
      </section>}

      <div className="admin-tools">
        <section className="panel">
          <h2>{en ? "Telegram channel" : "Telegram 频道"} {tg && <Status tone={tg.lastError ? "admin-red" : tg.channelEnabled ? "green" : "amber"}
            text={tg.channelEnabled ? (en ? "Enabled" : "已启用") : (en ? "Disabled" : "未启用")} />}</h2>
          {tg && <p>{tg.channelId ?? "—"} · {en ? "Last push " : "最近推送 "}{time(tg.lastPushAt)}</p>}
          {tg?.lastError && <p className="admin-issue">{tg.lastError}</p>}
          {tg?.boardStatus && <p className={["ok", "pending", "disabled"].includes(tg.boardStatus) ? undefined : "admin-issue"}>
            {en ? "Pinned board" : "置顶看板"} · {tg.boardStatus === "ok" ? (en ? "Active" : "正常") :
              tg.boardStatus === "disabled" ? (en ? "Disabled" : "未启用") : tg.boardStatus === "pending" ? (en ? "Pending" : "待首次更新") :
              tg.boardStatus === "overdue" ? (en ? "Overdue" : "更新超时") : tg.boardStatus}
            {" · "}{en ? "Last update " : "最近更新 "}{time(tg.boardUpdatedAt)}
          </p>}
          <div className="admin-actions">
            <button className="button" disabled={!!busy} onClick={() => run("dry-run")}>Dry-Run</button>
            <button className="button" disabled={!!busy || !writable} onClick={() => run("send")}>{en ? "Send test" : "发送测试"}</button>
          </div>
          {preview && <p role="status">{preview}</p>}
        </section>
        <section className="panel">
          <h2>{en ? "Pages and APIs" : "核心页面与接口"}</h2>
          <button className="button" disabled={!!busy} onClick={() => run("smoke-check")}>{busy === "smoke-check" ?
            (en ? "Checking…" : "探活中…") : (en ? "Run smoke check" : "一键探活")}</button>
          <div aria-live="polite">{probes.map(p => <div className="admin-probe" key={p.path}>
            <span>{p.path}</span><strong className={p.status >= 200 && p.status < 300 ? "ok" : "error"}>{p.status || (en ? "Failed" : "失败")}</strong>
            <span>{p.ms} ms</span>
          </div>)}</div>
        </section>
      </div>
    </div>
  </DashboardLayout>;
}
