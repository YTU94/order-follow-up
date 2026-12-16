"use client";
import { number } from "../../lib/numbers";
import { Select } from "../select";
import { record, usageHeaders } from "../../lib/analytics/client";

import { ArrowLeft, Bell, Send } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Topic } from "../../lib/topics";
import { timeText } from "../feed-ui";
import { LanguageSwitch, useLanguage } from "../language";

const providers = {
  discord: { name: "Discord", example: "https://discord.com/api/webhooks/…" },
  bark: { name: "Bark", example: "https://api.day.app/…" },
  feishu: { name: "飞书", example: "https://open.feishu.cn/open-apis/bot/v2/hook/…" },
} as const;
type Provider = keyof typeof providers;
type DeliveryStatus = "sent" | "rejected" | "unknown";
type Channel = { id: string; provider: Provider; targetId: string; minChangePct: number;
  lastStatus: DeliveryStatus | null; lastStatusAt: string | null };
type Session = { signedIn: boolean; channels: Channel[]; loginPending?: boolean };
type Feedback = { text: readonly [string, string]; success?: boolean };

const errors: Record<string, Feedback["text"]> = {
  invalid_input: ["请核对监控对象、变动阈值和密钥。", "Check the target, threshold and secret."],
  invalid_destination: ["请填写所选渠道的官方 Webhook 地址。", "Enter an official webhook URL for the selected provider."],
  invalid_origin: ["请从本站重新打开通知设置。", "Reopen notification settings from this site."],
  login_required: ["请重新通过 Telegram 登录。", "Sign in again with Telegram."],
  login_pending: ["请先在 Telegram 机器人里点「开始」，再回来继续。", "Tap Start in Telegram, then return here to continue."],
  login_expired: ["授权已过期，请重新生成链接。", "Your sign-in link expired. Generate a new one."],
  channel_not_found: ["这个渠道已移除，请刷新后重试。", "This channel was removed. Refresh and try again."],
  test_rate_limited: ["测试发送过于频繁，请稍后重试。", "Please wait before sending another test."],
  poll_unavailable: ["暂时无法启动监控，请稍后重新保存。", "Monitoring could not start. Save again in a moment."],
  service_unavailable: ["通知服务暂不可用，请稍后重试。", "Notifications are temporarily unavailable. Try again shortly."],
};
const deliveryLabels = {
  sent: ["发送成功", "Delivered"],
  rejected: ["渠道拒收", "Rejected"],
  unknown: ["结果未确认", "Unconfirmed"],
} as const;
const testLabels = {
  sent: ["渠道已接受测试通知。", "The channel accepted the test notification."],
  rejected: ["测试被渠道拒收，请核对地址及签名设置。", "The channel rejected the test. Check the URL and signing settings."],
  unknown: ["暂未确认测试结果，请先查看渠道。", "The test result is unconfirmed. Check your channel first."],
} as const;
const path = "/api/notifications";

export default function NotificationSettings({ targets }: { targets: readonly Topic[] }) {
  const { language, t } = useLanguage();
  const say = (zh: string, en: string) => language === "en" ? en : zh;
  const providerName = (provider: Provider) => provider === "feishu" ? say("飞书", "Feishu") : providers[provider].name;
  const [session, setSession] = useState<Session>();
  const [loadError, setLoadError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loginUrl, setLoginUrl] = useState<string>();
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>();
  const [provider, setProvider] = useState<Provider>("discord");
  const [targetId, setTargetId] = useState("aoying");
  const [threshold, setThreshold] = useState("5");
  const [confirmRemoval, setConfirmRemoval] = useState<string>();
  const urlInput = useRef<HTMLInputElement>(null);
  const secretInput = useRef<HTMLInputElement>(null);
  const notice = useRef<HTMLParagraphElement>(null);
  const busy = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch(path, { cache: "no-store", signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error();
        return response.json() as Promise<Session>;
      })
      .then(result => { if (!controller.signal.aborted) setSession(result); })
      .catch(() => { if (!controller.signal.aborted) setLoadError(true); });
    return () => controller.abort();
  }, [loadAttempt]);

  useEffect(() => {
    if (feedback) notice.current?.focus();
  }, [feedback]);

  function clearCredentials() {
    if (urlInput.current) urlInput.current.value = "";
    if (secretInput.current) secretInput.current.value = "";
  }

  function edit(channelProvider: Provider) {
    const channel = session?.channels.find(item => item.provider === channelProvider);
    clearCredentials();
    setProvider(channelProvider);
    setTargetId(channel?.targetId ?? "aoying");
    setThreshold(String(channel?.minChangePct ?? 5));
    setConfirmRemoval(undefined);
  }

  async function request<T>(route: string, data: object): Promise<T | undefined> {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setFeedback(undefined);
    try {
      const response = await fetch(route, { method: "POST", cache: "no-store",
        headers: { ...usageHeaders(), "Content-Type": "application/json" }, body: JSON.stringify(data) });
      const result = await response.json();
      if (response.ok) return result as T;
      const code = result?.error;
      if (code === "login_required" || code === "login_expired") {
        clearCredentials();
        setLoginUrl(undefined);
        setSession({ signedIn: false, channels: [] });
      }
      setFeedback({ text: typeof code === "string" && Object.hasOwn(errors, code) ? errors[code] : errors.service_unavailable });
    } catch {
      setFeedback({ text: errors.service_unavailable });
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  async function startLogin() {
    const result = await request<{ url: string }>(path + "/login", { action: "start" });
    if (result?.url) {
      setLoginUrl(result.url);
      setSession({ signedIn: false, channels: [], loginPending: true });
    }
  }

  async function finishLogin() {
    const result = await request<{ signedIn: boolean }>(path + "/login", { action: "finish" });
    if (!result?.signedIn) return;
    setLoginUrl(undefined);
    setSession(undefined);
    setLoadAttempt(value => value + 1);
    setFeedback({ text: ["登录成功。", "You’re signed in."], success: true });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const url = String(values.get("url") ?? "").trim();
    const secret = String(values.get("secret") ?? "").trim();
    record("subscribe_start","notifications",{target:targetId,entry:"channel"});
    const result = await request<Session>(path, { action: "save", provider, url, targetId,
      minChangePct: Number(threshold), ...(secret && { secret }) });
    if (!result) return;
    clearCredentials();
    setSession(result);
    setFeedback({ text: ["通知设置已保存。", "Notification settings saved."], success: true });
  }

  async function remove(id: string) {
    const result = await request<Session>(path, { action: "remove", id });
    if (!result) return;
    setSession(result);
    setConfirmRemoval(undefined);
    setFeedback({ text: ["渠道已移除。", "Channel removed."], success: true });
  }

  async function test(id: string) {
    const result = await request<{ status: DeliveryStatus }>(path, { action: "test", id });
    if (result?.status && Object.hasOwn(testLabels, result.status)) {
      setFeedback({ text: testLabels[result.status], success: result.status === "sent" });
    }
  }

  async function logout() {
    const result = await request<Session>(path, { action: "logout" });
    if (!result) return;
    clearCredentials();
    setConfirmRemoval(undefined);
    setSession(result);
    setFeedback({ text: ["已退出登录。", "Signed out."], success: true });
  }

  const existing = session?.channels.find(channel => channel.provider === provider);
  const heading = say("通知渠道", "Notification channels");

  return <main className="notification-settings">
    <header className="notification-nav">
      <Link prefetch={false} href="/" className="notification-back">
        <ArrowLeft size={17} aria-hidden="true" />{t("返回仓位概览")}
      </Link>
      <LanguageSwitch />
    </header>
    <div className="notification-intro">
      <span className="notification-mark"><Bell size={23} aria-hidden="true" /></span>
      <div>
        <h1>{heading}</h1>
        <p>{say("用 Discord、Bark 或飞书接收公开仓位异动。", "Receive public position alerts in Discord, Bark or Feishu.")}</p>
      </div>
    </div>

    {feedback && <p className={`notification-feedback${feedback.success ? " success" : ""}`}
      ref={notice} tabIndex={-1} role={feedback.success ? "status" : "alert"}>{say(...feedback.text)}</p>}

    {loadError ? <section className="panel notification-panel">
      <p role="alert">{say(...errors.service_unavailable)}</p>
      <button className="button" type="button" onClick={() => {
        setLoadError(false);
        setLoadAttempt(value => value + 1);
      }}>{t("重试")}</button>
    </section> : !session ? <section className="panel notification-panel" aria-busy="true">
      <p role="status">{say("正在读取设置…", "Loading settings…")}</p>
    </section> : !session.signedIn ? <section className="panel notification-panel notification-login" aria-labelledby="notification-login-title">
      <h2 id="notification-login-title">{say("免费注册或登录", "Create a free account or sign in")}</h2>
      <p>{session.loginPending
        ? say("在 Telegram 机器人里点「开始」授权，再回到这个浏览器继续。", "Tap Start in Telegram to authorize, then return to this browser.")
        : say("使用 Telegram 账号登录，保存并管理你的通知设置。", "Use your Telegram account to save and manage your notifications.")}</p>
      <div className="notification-actions">
        {loginUrl ? <a className="button notification-primary" href={loginUrl} target="_blank" rel="noopener noreferrer">
          <Send size={16} aria-hidden="true" />{say("打开 Telegram", "Open Telegram")}
        </a> : <button type="button" className={`button${session.loginPending ? "" : " notification-primary"}`}
          disabled={pending} onClick={() => void startLogin()}>{session.loginPending ? say("重新获取授权链接", "Get a new sign-in link") : say("通过 Telegram 继续", "Continue with Telegram")}</button>}
        {session.loginPending && <button type="button" className="button" disabled={pending} onClick={() => void finishLogin()}>
          {say("完成授权，继续", "Finish sign-in")}
        </button>}
      </div>
    </section> : <div className="notification-grid">
      <section className="panel notification-panel" aria-labelledby="notification-channels-title">
        <div className="notification-panel-title">
          <h2 id="notification-channels-title">{say("已配置的渠道", "Configured channels")}</h2>
          <button type="button" className="notification-text" disabled={pending} onClick={() => void logout()}>{say("退出登录", "Sign out")}</button>
        </div>
        {session.channels.length ? <ul className="notification-channels">{session.channels.map(channel => {
          const target = targets.find(item => item.slug === channel.targetId);
          return <li key={channel.id}>
            <h3>{providerName(channel.provider)}</h3>
            <p>{t(target?.name ?? channel.targetId)} <span aria-hidden="true">·</span> {say("变动", "Change")} ≥ {number.format(channel.minChangePct)}%</p>
            {channel.lastStatus && <p>
              {say("上次通知", "Last notification")} <strong>{deliveryLabels[channel.lastStatus][language === "en" ? 1 : 0]}</strong>
              {channel.lastStatusAt && <time dateTime={channel.lastStatusAt}>{timeText(channel.lastStatusAt, language)}</time>}
            </p>}
            <div className="notification-actions">
              {confirmRemoval === channel.id ? <>
                <button type="button" className="button notification-danger" autoFocus disabled={pending} onClick={() => void remove(channel.id)}>
                  {say(`确认移除 ${providerName(channel.provider)}`, `Remove ${providerName(channel.provider)}`)}
                </button>
                <button type="button" className="notification-text" disabled={pending} onClick={() => setConfirmRemoval(undefined)}>{say("取消", "Cancel")}</button>
              </> : <>
                <button type="button" className="button" disabled={pending} onClick={() => void test(channel.id)}
                  aria-label={say(`向 ${providerName(channel.provider)} 发送测试`, `Send a test to ${providerName(channel.provider)}`)}>{say("发送测试", "Send test")}</button>
                <button type="button" className="notification-text" disabled={pending} onClick={() => {
                  edit(channel.provider);
                  urlInput.current?.focus();
                }} aria-label={say(`编辑 ${providerName(channel.provider)}`, `Edit ${providerName(channel.provider)}`)}>{say("编辑", "Edit")}</button>
                <button type="button" className="notification-text" disabled={pending} onClick={() => setConfirmRemoval(channel.id)}
                  aria-label={say(`移除 ${providerName(channel.provider)}`, `Remove ${providerName(channel.provider)}`)}>{say("移除", "Remove")}</button>
              </>}
            </div>
          </li>;
        })}</ul> : <p className="notification-empty">{say("添加一个渠道来接收通知。", "Add a channel to start receiving alerts.")}</p>}
      </section>

      <section className="panel notification-panel" aria-labelledby="notification-editor-title">
        <h2 id="notification-editor-title">{existing ? say("更新渠道", "Update channel") : say("添加渠道", "Add channel")}</h2>
        <form onSubmit={save} aria-busy={pending}>
          <fieldset className="notification-fields" disabled={pending}>
            <label>{say("服务", "Service")}
              <Select value={provider} onChange={event => edit(event.currentTarget.value as Provider)}>
                {(Object.keys(providers) as Provider[]).map(option => <option key={option} value={option}>{providerName(option)}</option>)}
              </Select>
            </label>
            <label className="notification-full">{provider === "bark" ? say("Bark 推送地址", "Bark push URL") : say("Webhook 地址", "Webhook URL")}
              <input type="password" name="url" ref={urlInput} required maxLength={1024} inputMode="url"
                autoComplete="off" autoCapitalize="none" spellCheck={false} aria-describedby="notification-url-hint" />
              <span id="notification-url-hint" className="notification-hint">
                <code>{providers[provider].example}</code>
                {existing && <span>{say("已保存的地址隐藏。更新设置时请重新填入。", "Your saved URL is hidden. Enter it again to update settings.")}</span>}
              </span>
            </label>
            {provider === "feishu" && <label className="notification-full">{say("签名密钥（选填）", "Signing secret (optional)")}
              <input type="password" name="secret" ref={secretInput} maxLength={256} autoComplete="off"
                autoCapitalize="none" spellCheck={false} aria-describedby="notification-secret-hint" />
              <span id="notification-secret-hint" className="notification-hint">{say("机器人开启签名校验时，请填入签名密钥。", "Enter the bot’s signing secret if signature verification is enabled.")}</span>
            </label>}
            <label>{say("监控对象", "Watch target")}
              <Select value={targetId} onChange={event => setTargetId(event.currentTarget.value)}>
                <optgroup label={t("交易员")}>{targets.filter(target => target.kind === "trader").map(target =>
                  <option key={target.slug} value={target.slug}>{t(target.name)}</option>)}</optgroup>
                <optgroup label={t("标的")}>{targets.filter(target => target.kind === "watch").map(target =>
                  <option key={target.slug} value={target.slug}>{target.name}</option>)}</optgroup>
              </Select>
            </label>
            <label>{say("仓位数量变动（%）", "Position size change (%)")}
              <input type="number" name="threshold" min={1} max={100} step={1} required value={threshold}
                onChange={event => setThreshold(event.currentTarget.value)} />
            </label>
          </fieldset>
          <div className="notification-save">
            <p>{say("达到变动阈值时发通知，每个渠道冷却 15 分钟。", "Alerts trigger at the threshold, with a 15-minute cooldown per channel.")}</p>
            <button type="submit" className="button notification-primary" disabled={pending}>{say("保存渠道", "Save channel")}</button>
          </div>
        </form>
      </section>
    </div>}
  </main>;
}
