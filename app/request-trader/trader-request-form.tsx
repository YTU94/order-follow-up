"use client";
import { Select } from "../select";
import { record, usageHeaders } from "../../lib/analytics/client";
import type { TraderRequestSummary } from "../../lib/trader-request-store";
import { siteName } from "../../lib/site";
import { SiteFooter } from "../dashboard-layout";

import { ArrowLeft, CircleCheck } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createElement, useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import type { AltchaWidgetElement } from "altcha";
import { Refresh } from "../feed-ui";
import { LanguageSwitch, useLanguage } from "../language";
import { VisitNotifications } from "../return-visit";

const endpoint = "/api/trader-requests";
const fields = {
  binance: { name: "traderName", label: "交易员名称", hint: "填写币安合约跟单页面显示的完整名称，例如「爽翻天」。" },
  okx: { name: "traderId", label: "交易员 ID", hint: "填入 OKX 公开带单主页的 uniqueCode。" },
} as const;
type Platform = keyof typeof fields;

const messages = {
  invalid_input: "请核对交易平台和交易员信息。",
  captcha_invalid: "人机验证已失效，请重新验证。",
  captcha_reused: "此次验证已使用，请重新验证。",
  trader_not_found: "未找到这个公开带单账户，请核对填写内容。",
  ambiguous_trader: "币安有多个同名公开带单账户，暂时无法按名称确认。",
  platform_unavailable: "交易平台暂时无法核验，请稍后重试。",
  service_unavailable: "暂时无法提交，请稍后重试。",
  invalid_origin: "请从本站重新打开申请页。",
  submitted: "申请已保存，等待收录。",
  duplicate: "已记录本次提名，提交次数已更新。",
  already_tracked: "这个交易员已加入追踪。",
} as const;

type Feedback = { message: string; success?: boolean; name?: string };

const submissionTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

export default function TraderRequestForm({ requests }: { requests: TraderRequestSummary[] | null }) {
  const { language, t } = useLanguage();
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const refresh = () => startTransition(() => router.refresh());
  const [platform, setPlatform] = useState<Platform>("binance");
  const field = fields[platform];
  const [loader, setLoader] = useState<"loading" | "ready" | "error">("loading");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>();
  const widget = useRef<AltchaWidgetElement>(null);
  const notice = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    let active = true;
    import("altcha/i18n").then(
      () => { if (active) setLoader("ready"); },
      () => { if (active) setLoader("error"); },
    );
    return () => { active = false; };
  }, [loadAttempt]);

  useEffect(() => {
    if (feedback) notice.current?.focus();
  }, [feedback]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const values = new FormData(event.currentTarget);
    const captcha = values.get("captcha");
    if (typeof captcha !== "string" || !captcha) {
      setFeedback({ message: "请先完成人机验证。" });
      return;
    }
    setFeedback(undefined);
    setPending(true);
    try {
      record("request_start","request");
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { ...usageHeaders(), "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ platform, [field.name]: String(values.get(field.name) ?? "").trim(), captcha }),
      });
      const result = await response.json() as { status?: unknown; error?: unknown; traderName?: unknown } | null;
      const status = result?.status;
      if (response.ok && (status === "submitted" || status === "duplicate" || status === "already_tracked")) {
        if (status !== "already_tracked") refresh();
        setFeedback({
          message: messages[status],
          success: true,
          name: typeof result?.traderName === "string" ? result.traderName : undefined,
        });
      } else {
        const code = result?.error;
        const message = typeof code === "string" && Object.hasOwn(messages, code)
          ? messages[code as keyof typeof messages] : messages.service_unavailable;
        setFeedback({ message });
      }
    } catch {
      setFeedback({ message: messages.service_unavailable });
    } finally {
      // The server may already have consumed the nonce even when the response was lost.
      widget.current?.reset();
      setPending(false);
    }
  }

  return <main className="trader-request-page">
    <title>{t("申请追踪交易员") + " | " + t(siteName)}</title>
    <header className="trader-request-nav">
      <Link prefetch={false} href="/" className="trader-request-back">
        <ArrowLeft size={17} aria-hidden="true" />{t("返回仓位概览")}
      </Link>
      <div className="top-actions"><LanguageSwitch /><VisitNotifications /></div>
    </header>
    <section className="panel trader-request-panel" aria-labelledby="trader-request-title">
      <h1 id="trader-request-title">{t("申请追踪交易员")}</h1>
      <p className="trader-request-intro">{t("提交币安或 OKX 的公开带单账户。核实后会保存为候选交易员。")}</p>
      <form onSubmit={submit} aria-busy={pending}>
        <fieldset disabled={pending || feedback?.success} className="trader-request-fields">
          <label htmlFor="request-platform">{t("交易平台")}
            <Select id="request-platform" value={platform} onChange={event => setPlatform(event.target.value as Platform)}>
              <option value="binance">{t("币安")}</option>
              <option value="okx">OKX</option>
            </Select>
          </label>
          <label htmlFor="request-trader">{t(field.label)}
            <input id="request-trader" name={field.name} required maxLength={80}
              inputMode="text"
              autoComplete="off" autoCapitalize="none" spellCheck={false} aria-describedby="trader-request-hint" />
            <span id="trader-request-hint" className="trader-request-hint">{t(field.hint)}</span>
          </label>
        </fieldset>
        {!feedback?.success && <div className="trader-request-actions">
          <div className="trader-request-verification" inert={pending}>
            {loader === "ready" ? createElement("altcha-widget", {
              ref: widget,
              challenge: endpoint,
              language: language === "en" ? "en" : "zh-cn",
              name: "captcha",
              configuration: '{"humanInteractionSignature":false}',
            }) : loader === "error" ? <>
              <p role="status">{t("人机验证未能加载。")}</p>
              <button type="button" className="button" onClick={() => {
                setLoader("loading");
                setLoadAttempt(attempt => attempt + 1);
              }}>{t("重新加载验证")}</button>
            </> : <p role="status">{t("正在加载人机验证…")}</p>}
          </div>
          <button type="submit" className="trader-request-submit" disabled={pending || loader !== "ready"}>
            {t(pending ? "正在提交…" : "提交申请")}
          </button>
        </div>}
        {feedback && <p ref={notice} tabIndex={-1} role={feedback.success ? "status" : "alert"}
          className={`trader-request-notice${feedback.success ? " success" : ""}`}>
          {feedback.success && <CircleCheck size={17} aria-hidden="true" />}
          <span>{t(feedback.message)}{feedback.name && <><br /><strong>{feedback.name}</strong></>}</span>
        </p>}
      </form>
    </section>
    <section className="panel request-history" aria-labelledby="request-history-title" aria-busy={refreshing}>
      <header>
        <h2 id="request-history-title">{t("历史申请记录")}</h2>
        <Refresh busy={refreshing} onClick={refresh} />
      </header>
      <table className="positions-table" aria-labelledby="request-history-title">
        <thead><tr>
          <th scope="col" className="request-platform">{t("交易平台")}</th>
          <th scope="col">{t("交易员")}</th>
          <th scope="col">{t("最近提交")} <span>UTC+8</span></th>
          <th scope="col">{t("提交次数")}</th>
        </tr></thead>
        <tbody>
          {requests?.length ? requests.map(row => {
            const exchange = row.platform === "binance" ? t("币安") : "OKX";
            return <tr key={row.platform + "/" + row.traderId}>
              <td className="request-platform">{exchange}</td>
              <th scope="row">
                <bdi>{row.name || row.traderId}</bdi>
                <small className="request-mobile-platform">{exchange}</small>
                {row.name && <small className="request-trader-id">{row.traderId}</small>}
              </th>
              <td><time dateTime={row.lastSubmittedAt}>{submissionTime.format(new Date(row.lastSubmittedAt))}</time></td>
              <td className="request-count numeric-cell">{row.submissionCount}</td>
            </tr>;
          }) : <tr><td className="request-history-message" colSpan={4}>
            <span role="status">{t(requests ? "暂无申请记录。" : "暂时无法读取申请记录，请刷新重试。")}</span>
          </td></tr>}
        </tbody>
      </table>
    </section>
    <SiteFooter />
  </main>;
}
