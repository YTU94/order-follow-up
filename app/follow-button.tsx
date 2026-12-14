"use client";

import { ArrowUpRight, CircleCheck, Plus, Send, X } from "lucide-react";
import { createElement, useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { AltchaWidgetElement } from "altcha";
import { signFollowRequests, type FollowTarget } from "../lib/position-follow";
import { valueText } from "../lib/numbers";
import { pageHref } from "../lib/site";
import { timeText } from "./feed-ui";
import { useLanguage } from "./language";
import { followError, followKey, type SimulatedFollowWorkspace } from "./simulated-follows-state";

const endpoint = "/api/position-follows";
const messages: Record<string, string> = {
  invalid_input: "请核对 UID 和只读 API 凭证。",
  invalid_origin: "请从当前仓位重新打开核验。",
  captcha_invalid: "人机验证已失效，请重新验证。",
  captcha_reused: "此次验证已使用，请重新验证。",
  authorization_invalid: "交易所拒绝了授权，请检查 API Key、Secret、密码短语或 IP 限制。",
  authorization_expired: "签名时间已过期，请校准设备时间后重试。",
  read_only_required: "请使用只开通读取权限的 API Key。",
  uid_mismatch: "授权账户的 UID 与填写的 UID 不一致。",
  position_not_found: "此账户当前没有同合约、同方向的未平仓仓位。",
  target_unavailable: "该交易员仓位暂不可核验，请刷新看板后重试。",
  platform_unavailable: "交易平台暂时无法核验，请稍后重试。",
  service_unavailable: "仓位核验未能保存，请稍后重试。",
};

type Receipt = { quantity: string; entry: string; unit: string; verifiedAt: string };

function VerifiedFollowForm({ trader, target }: { trader: string; target: FollowTarget }) {
  const { language, t } = useLanguage();
  const widget = useRef<AltchaWidgetElement>(null);
  const secret = useRef<HTMLInputElement>(null);
  const passphrase = useRef<HTMLInputElement>(null);
  const apiKey = useRef<HTMLInputElement>(null);
  const notice = useRef<HTMLParagraphElement>(null);
  const [loader, setLoader] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<Receipt>();
  const okx = target.platform === "okx";

  useEffect(() => {
    let active = true;
    import("altcha/i18n").then(
      () => { if (active) setLoader("ready"); },
      () => { if (active) setLoader("error"); },
    );
    return () => { active = false; };
  }, [attempt]);
  useEffect(() => { if (error || receipt) notice.current?.focus(); }, [error, receipt]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const values = new FormData(event.currentTarget);
    const captcha = values.get("captcha");
    if (typeof captcha !== "string" || !captcha) {
      setError("请先完成人机验证。");
      return;
    }
    const uid = String(values.get("uid") ?? "").trim();
    setBusy(true);
    setError("");
    try {
      const timestamp = Date.now();
      const signatures = await signFollowRequests(target, timestamp, secret.current!.value.trim());
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", signal: AbortSignal.timeout(25_000),
        body: JSON.stringify({ trader, position: target.ref, uid, timestamp, signatures, captcha,
          apiKey: apiKey.current!.value.trim(), passphrase: passphrase.current?.value }),
      });
      const body = await response.json();
      if (response.ok && body.status === "verified") {
        setReceipt({ quantity: body.quantity, entry: body.entry, unit: body.unit, verifiedAt: body.verifiedAt });
      } else {
        setError(typeof body.error === "string" && Object.hasOwn(messages, body.error) ? messages[body.error] : messages.service_unavailable);
      }
    } catch {
      setError(messages.service_unavailable);
    } finally {
      widget.current?.reset();
      setBusy(false);
    }
  }

  return <div className="follow-advanced-body">
    {receipt ? <>
      <p className="follow-confirmed" ref={notice} tabIndex={-1} role="status"><CircleCheck size={18} aria-hidden="true" />{t("持仓已核实")}</p>
      <dl className="follow-receipt">
        <div><dt>{t("实际持仓量")}</dt><dd>{receipt.quantity} {t(receipt.unit)}</dd></div>
        <div><dt>{t("开仓均价")}</dt><dd>{receipt.entry}</dd></div>
        <div><dt>{t("核验时间")}</dt><dd><time dateTime={receipt.verifiedAt}>{timeText(receipt.verifiedAt, language)} UTC+8</time></dd></div>
      </dl>
    </> : <>
      <p className="follow-hint">{t("用本人账户创建仅有读取权限的 HMAC API Key。Secret 只在当前浏览器签名。")}</p>
      <form method="post" onSubmit={submit} aria-busy={busy} autoComplete="off">
        <fieldset className="follow-fields" disabled={busy}>
          <label>{t("交易所 UID")}<input name="uid" inputMode="numeric" pattern="[1-9][0-9]{0,24}" maxLength={25} required /></label>
          <label>{t("只读 API Key")}<input ref={apiKey} type="password" autoComplete="off" autoCapitalize="none" maxLength={128} required /></label>
          <label>API Secret<input ref={secret} type="password" autoComplete="off" autoCapitalize="none" maxLength={128} required /></label>
          {okx && <label>{t("API 密码短语")}<input ref={passphrase} type="password" autoComplete="off" maxLength={128} required /></label>}
        </fieldset>
        <div className="follow-proof" inert={busy}>
          {loader === "ready" ? createElement("altcha-widget", {
            ref: widget, challenge: endpoint, language: language === "en" ? "en" : "zh-cn", name: "captcha",
            configuration: '{"humanInteractionSignature":false}',
          }) : loader === "error" ? <button className="button" type="button" onClick={() => {
            setLoader("loading");
            setAttempt(attempt => attempt + 1);
          }}>{t("重新加载验证")}</button> : <p role="status">{t("正在加载人机验证…")}</p>}
        </div>
        {error && <p className="follow-error" ref={notice} tabIndex={-1} role="alert">{t(error)}</p>}
        <button className="button follow-submit" type="submit" disabled={busy || loader !== "ready"}>
          {t(busy ? "正在核验持仓…" : "核验并记录")}
        </button>
      </form>
    </>}
  </div>;
}

export function FollowBinding({ workspace, inline = false }: { workspace: SimulatedFollowWorkspace; inline?: boolean }) {
  const { t } = useLanguage();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { binding, bindingPending, status } = workspace;

  async function begin() {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await workspace.beginBinding(); }
    catch (failure) { setError(followError(failure)); }
    finally { setBusy(false); }
  }

  const label = workspace.data.telegramBound && !workspace.data.telegramActive ? "重新启用 Telegram 提醒" :
    inline && !workspace.data.telegramBound ? "一键绑定 Telegram" : "TG 一键找回记录";
  return <div className="follow-binding">
    {binding ? <div className="follow-pairing">
      <p>{t("核对 Telegram 中的验证码，再点「确认绑定或找回」。")}</p>
      <strong className="follow-pairing-code" aria-label={t("Telegram 验证码")}>{binding.confirmationCode}</strong>
      <a className="button follow-open-telegram" href={binding.url} target="_blank" rel="noreferrer">
        <Send size={14} aria-hidden="true" />{t("打开 Telegram")}
      </a>
      <span className="follow-hint" role="status">{t("确认后回到此页，记录将自动同步。")}</span>
    </div> : bindingPending ? <p className="follow-hint" role="status">{t("正在等待 Telegram 确认。")}</p> : null}
    {!binding && <button className="button follow-bind-button" type="button" onClick={() => void begin()} disabled={busy}>
      <Send size={14} aria-hidden="true" />{t(busy ? "正在准备链接…" : bindingPending ? "重新生成绑定链接" : label)}
    </button>}
    {error && <p className="follow-error" role="alert">{t(error)}</p>}
    {status && <p className="follow-hint" role="status">{t(status)}</p>}
  </div>;
}

function exchangeLinks(target: FollowTarget) {
  const okx = target.platform === "okx";
  const code = okx ? process.env.NEXT_PUBLIC_OKX_REFERRAL_CODE : process.env.NEXT_PUBLIC_BINANCE_REFERRAL_CODE;
  const trade = okx ? `https://www.okx.com/trade-swap/${target.instrument.toLowerCase()}` :
    `https://www.binance.com/en/futures/${target.instrument}`;
  if (!code || !/^[A-Za-z0-9_-]{1,64}$/.test(code)) return { trade };
  const registration = okx ? `https://www.okx.com/join/${code}` : `https://accounts.binance.com/en/register?ref=${code}`;
  return { trade, registration };
}

type FollowProps = {
  trader: string;
  target: FollowTarget;
  referencePrice: number | null;
  stale: boolean;
  workspace: SimulatedFollowWorkspace;
};

function SimulatedFollowDialog({ trader, target, referencePrice, stale, workspace, onClose, identityError, complete }: FollowProps & {
  onClose: () => void; identityError: string; complete: boolean;
}) {
  const { t } = useLanguage();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [saving, setSaving] = useState(false);
  const [notifyOnExit, setNotifyOnExit] = useState(true);
  const [advanced, setAdvanced] = useState(false);
  const [error, setError] = useState("");
  const exchange = target.platform === "okx" ? "OKX" : t("币安");
  const links = exchangeLinks(target);
  const watching = complete || workspace.data.follows.some(row => row.status === "OPEN" && row.traderId === trader &&
    row.symbol === target.instrument && row.side === target.side);
  const alertActive = workspace.data.telegramBound && workspace.data.telegramActive;

  useEffect(() => { dialog.current?.showModal(); }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const margin = Number(new FormData(event.currentTarget).get("virtualMargin"));
    setSaving(true);
    setError("");
    try { await workspace.create(trader, target.ref, margin, notifyOnExit); }
    catch (failure) { setError(followError(failure)); }
    finally { setSaving(false); }
  }

  return <dialog className="report-dialog follow-dialog simulation-dialog" ref={dialog} aria-labelledby={titleId} onClose={onClose}
    onCancel={event => { if (saving) event.preventDefault(); }}>
    <header className="report-heading">
      <h2 id={titleId}>{t("模拟跟单")}</h2>
      <button type="button" aria-label={t("关闭")} disabled={saving} onClick={() => dialog.current?.close()}><X size={18} aria-hidden="true" /></button>
    </header>
    <p className="follow-contract">{exchange} · {target.instrument} · {t(target.side === "long" ? "做多" : "做空")}</p>
    <div className="follow-price"><span>{t("参考价")}{stale ? ` · ${t("上次快照")}` : ""}</span><strong>{valueText(referencePrice)}</strong></div>
    {watching ? <div className="follow-saved">
      <p className="follow-confirmed" role="status"><CircleCheck size={18} aria-hidden="true" />{t("已记录模拟跟单")}</p>
      <a href={`${pageHref("overview", trader)}#my-follows`} onClick={() => dialog.current?.close()}>{t("查看我的跟单")}</a>
    </div> : <form onSubmit={submit} aria-busy={saving}>
      <fieldset className="follow-fields" disabled={saving}>
        <label>{t("虚拟本金（U）")}
          <input name="virtualMargin" type="number" inputMode="decimal" defaultValue="1000" min={0.01} max={100000000} step={0.01} required />
        </label>
        <label className="follow-notify">
          <input type="checkbox" checked={notifyOnExit} onChange={event => setNotifyOnExit(event.target.checked)} />
          <span>{t("大户平仓 TG 喊我跑")}<small>{t("交易员减仓 ≥50% 或平仓时提醒")}</small></span>
        </label>
      </fieldset>
      {(error || identityError) && <p className="follow-error" role="alert">{t(error || identityError)}</p>}
      {referencePrice === null && <p className="follow-hint">{t("此仓位暂缺参考价。")}</p>}
      <button className="button follow-primary" type="submit" disabled={saving || referencePrice === null}>
        {t(saving ? "正在记录…" : "记录模拟跟单")}
      </button>
    </form>}
    {!alertActive && (watching || notifyOnExit) && <div className="follow-connect">
      <p className="follow-hint">{t("绑定 Telegram 后才能收到逃顶提醒，也可跨设备找回记录。")}</p>
      <FollowBinding workspace={workspace} inline />
    </div>}
    <details className="follow-advanced" onToggle={event => setAdvanced(event.currentTarget.open)}>
      <summary>{t("高级版 · 核验真实持仓")}</summary>
      {advanced && <VerifiedFollowForm trader={trader} target={target} />}
    </details>
    <footer className="follow-links">
      <a href={links.trade} target="_blank" rel="noreferrer">
        {target.platform === "okx" ? t("去 OKX 下单") : t("去币安下单")}<ArrowUpRight size={14} aria-hidden="true" />
      </a>
      {links.registration && <a href={links.registration} target="_blank" rel="sponsored noreferrer">{t("注册链接（含返佣码）")}</a>}
    </footer>
  </dialog>;
}

export function FollowButton(props: FollowProps) {
  const { t, language } = useLanguage();
  const { trader, target, workspace } = props;
  const [open, setOpen] = useState(false);
  const [identityError, setIdentityError] = useState("");
  const key = followKey({ traderId: trader, symbol: target.instrument, side: target.side });
  const tracked = workspace.data.follows.some(row => row.status === "OPEN" && followKey(row) === key);
  const count = Math.max(workspace.counts?.get(key) ?? 0, Number(tracked));

  function activate() {
    setOpen(true);
    setIdentityError("");
    void workspace.ensure().catch(error => setIdentityError(followError(error)));
  }

  return <span className="follow-cta">
    <button type="button" className={`follow-trigger${tracked ? " follow-verified" : ""}`} aria-haspopup="dialog" onClick={activate}>
      {tracked ? <CircleCheck size={14} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}
      {t(tracked ? "已模拟跟单" : "我跟了")}
    </button>
    {count > 0 && <small className="follow-count">{language === "en" ? `${count} following` : `已有 ${count} 人跟了`}</small>}
    {open && <SimulatedFollowDialog {...props} identityError={identityError} complete={tracked} onClose={() => setOpen(false)} />}
  </span>;
}
