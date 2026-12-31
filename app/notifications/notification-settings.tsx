"use client";
import { feishuKeyword, tgChannelUrl } from "../../lib/site-config";
import { number } from "../../lib/numbers";
import { defaultDingTalkKeyword, maxDingTalkKeywordLength } from "../../lib/notifications/dingtalk";
import type { NotificationProvider as Provider, WebhookResult } from "../../lib/notifications/providers";
import { record, trackEvent, usageHeaders } from "../../lib/analytics/client";

import { botLink, deepLink } from "../../lib/telegram/targets";
import { Send, Check, Radio, MessagesSquare, Bot, ArrowUpRight } from "lucide-react";
import { DashboardHero, DashboardLayout } from "../dashboard-layout";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Topic } from "../../lib/topics";
import { timeText } from "../feed-ui";
import { useLanguage } from "../language";
import { SupportButton } from "../support";

const providers = {
  feishu: { name: ["飞书", "Feishu"], example: "https://open.feishu.cn/open-apis/bot/v2/hook/…" },
  dingtalk: { name: ["钉钉", "DingTalk"], example: "https://oapi.dingtalk.com/robot/send?access_token=…" },
  pushplus: { name: ["微信", "WeChat"], example: "PushPlus" },
  discord: { name: ["Discord", "Discord"], example: "https://discord.com/api/webhooks/…" },
  bark: { name: ["Bark", "Bark"], example: "https://api.day.app/…" },
} as const satisfies Record<Provider, { name: readonly [string, string]; example: string }>;
const services = Object.keys(providers) as Provider[];
type Channel = { notifyLifecycle?: boolean; notifyPositionChange?: boolean; id: string; provider: Provider; keyword?: string | null; targetIds: string[]; minChangePct: number;
  lastStatus: WebhookResult["status"] | null; lastStatusAt: string | null };
type Session = { signedIn: boolean; channels: Channel[]; loginPending?: boolean };
type Feedback = { text: readonly [string, string]; success?: boolean; saved?: boolean };

const errors: Record<string, Feedback["text"]> = {
  invalid_input: ["请核对监控对象、变动阈值和密钥。", "Check the target, threshold and secret."],
  invalid_destination: ["请核对渠道地址、令牌或签名密钥。", "Check the webhook URL, token or signing secret."],
  invalid_keyword: [`钉钉关键词请填写单行文本，最多 ${maxDingTalkKeywordLength} 个字符。`, `Use a single line of up to ${maxDingTalkKeywordLength} characters for the DingTalk keyword.`],
  invalid_origin: ["请从本站重新打开通知设置。", "Reopen notification settings from this site."],
  login_required: ["会话已变更，请允许本站使用 Cookie 并刷新。", "Session changed. Allow cookies for this site and refresh."],
  login_pending: ["请先在 Telegram 机器人里点「开始」，再回来继续。", "Tap Start in Telegram, then return here to continue."],
  login_expired: ["授权已过期，请重新生成链接。", "Your sign-in link expired. Generate a new one."],
  channel_not_found: ["这个渠道已移除，请刷新后重试。", "This channel was removed. Refresh and try again."],
  test_rate_limited: ["测试发送过于频繁，请稍后重试。", "Please wait before sending another test."],
  service_unavailable: ["通知服务暂不可用，请稍后重试。", "Notifications are temporarily unavailable. Try again shortly."],
};
const deliveryLabels = {
  sent: ["渠道已接受", "Accepted"],
  rejected: ["渠道拒收", "Rejected"],
  unknown: ["结果未确认", "Unconfirmed"],
} as const;
const testLabels = {
  sent: ["渠道已接受测试通知。", "The channel accepted the test notification."],
  rejected: ["渠道拒收，请核对地址、令牌和签名设置。", "Test rejected. Check the URL, token and signing settings."],
  keyword_mismatch: ["钉钉未匹配到关键词。请将订阅中的自定义关键词改为机器人安全设置中的任一关键词，保存后重试。", "No DingTalk keyword matched. Enter a keyword from the bot’s security settings, save the subscription and try again."],
  unknown: ["暂未确认测试结果，请先查看渠道。", "The test result is unconfirmed. Check your channel first."],
} as const;
const path = "/api/notifications";

export default function NotificationSettings({ targets, initial }: { targets: readonly Topic[]; initial?: string }) {
  const { language, t } = useLanguage();
  const say = (zh: string, en: string) => language === "en" ? en : zh;
  const providerName = (provider: Provider) => providers[provider].name[language === "en" ? 1 : 0];
  const traders = targets.filter(item => item.kind === "trader");
  const assets = targets.filter(item => item.kind === "watch");
  const [session, setSession] = useState<Session>();
  const [loadError, setLoadError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loginUrl, setLoginUrl] = useState<string>();
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>();
  const [provider, setProvider] = useState<Provider>("feishu");
  const [keyword, setKeyword] = useState(defaultDingTalkKeyword);
  const [targetIds, setTargetIds] = useState([initial ?? "aoying"]);
  const [threshold, setThreshold] = useState("10");
  const [notifyLifecycle, setLifecycle] = useState(true);
  const [notifyPositionChange, setPositionChange] = useState(true);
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
      .then(result => {
        if (controller.signal.aborted) return;
        setSession(result);
        const service = services.find(key => !result.channels.some(item => item.provider === key)) ?? services[0];
        edit(service, result, true);
      })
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

  function edit(channelProvider: Provider, account = session, preselect = false) {
    const channel = account?.channels.find(item => item.provider === channelProvider);
    clearCredentials();
    setProvider(channelProvider);
    setKeyword(channel?.keyword ?? defaultDingTalkKeyword);
    const saved = channel?.targetIds;
    if (preselect && saved && initial && traders.some(item => item.slug === initial) && traders.some(item => item.slug === saved[0])) {
      setTargetIds([...new Set([...saved, initial])]);
    } else {
      setTargetIds(saved ?? [initial ?? "aoying"]);
    }
    setThreshold(String(channel?.minChangePct ?? 10));
    setLifecycle(channel?.notifyLifecycle !== false);
    setPositionChange(channel?.notifyPositionChange !== false);
    setConfirmRemoval(undefined);
  }

  async function request<T>(route: string, data: object): Promise<T | undefined> {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setFeedback(undefined);
    try {
      const response = await fetch(route, { method: "POST", cache: "no-store",
        headers: { ...usageHeaders(), "Content-Type": "application/json" }, body: JSON.stringify({ ...data, device: !session?.signedIn }) });
      const result = await response.json();
      if (response.ok) return result as T;
      const code = result?.error;
      if (code === "login_required" || code === "login_expired") {
        clearCredentials();
        setLoginUrl(undefined);
        setSession(undefined);
        setLoadAttempt(value => value + 1);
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
      setSession(current => current && { ...current, loginPending: true });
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
    if (!session?.signedIn && navigator.cookieEnabled === false) {
      setFeedback({ text: errors.login_required });
      return;
    }
    const values = new FormData(event.currentTarget);
    const url = String(values.get("url") ?? "").trim();
    const secret = String(values.get("secret") ?? "").trim();
    for (const target of targetIds) record("subscribe_start","notifications",{target,entry:"channel"});
    const result = await request<Session>(path, { action: "save", provider, id: existing?.id, targetIds,
      ...(provider === "pushplus" ? { token: url } : { url }),
      ...(provider === "dingtalk" && { keyword }),
      notifyLifecycle, notifyPositionChange, minChangePct: notifyPositionChange ? Number(threshold) : existing?.minChangePct ?? 10, ...(secret && { secret }) });
    if (!result) return;
    edit(provider, result);
    setSession(result);
    setFeedback({ text: ["通知设置已保存。", "Notification settings saved."], success: true, saved: true });
  }

  async function remove(id: string) {
    const result = await request<Session>(path, { action: "remove", id });
    if (!result) return;
    setSession(result);
    if (existing?.id === id) edit(provider, result);
    setConfirmRemoval(undefined);
    setFeedback({ text: ["渠道已移除。", "Channel removed."], success: true });
  }

  async function test(id: string) {
    const result = await request<WebhookResult>(path, { action: "test", id });
    const label = result?.reason ?? result?.status;
    if (label && Object.hasOwn(testLabels, label)) {
      setFeedback({ text: testLabels[label], success: label === "sent" });
    }
  }

  async function logout() {
    const result = await request<Session>(path, { action: "logout" });
    if (!result) return;
    clearCredentials();
    setConfirmRemoval(undefined);
    setSession(undefined);
    setLoadAttempt(value => value + 1);
    setFeedback({ text: ["已返回本浏览器的订阅。", "Back to browser subscriptions."], success: true });
  }

  const existing = session?.channels.find(channel => channel.provider === provider);
  const needsAddress = !existing || existing.keyword === null;

  const byAsset = assets.some(asset => targetIds.includes(asset.slug));
  const wechat = provider === "pushplus";

  const telegram = [
    { icon: Radio, title: say("TG 异动频道", "TG alerts channel"), href: tgChannelUrl, location: "notifications_channel",
      description: say("单向播报关键异动和每日多空共识战报，减少打扰。", "Key position changes and daily consensus reports. Broadcasts only.") },
    { icon: MessagesSquare, title: say("TG 交流群（讨论组）", "TG discussion group"), href: process.env.NEXT_PUBLIC_TG_GROUP_URL, location: null,
      description: say("讨论行情、交流策略，提名想追踪的交易员。", "Discuss markets, share strategies and nominate traders to track.") },
    { icon: Bot, title: say("TG 机器人（Bot）", "TG bot"), href: initial ? deepLink(initial) : botLink(), location: "notifications_bot",
      description: say("私聊机器人，按交易员或标的定制提醒。", "Chat privately with the bot to customize alerts by trader or asset.") },
  ] as const;

  return <DashboardLayout view="notifications">
    <DashboardHero title={say("通知渠道", "Notification channels")}
      description={say("通过 Telegram、飞书、钉钉、微信、Discord 或 Bark 订阅多位交易员的仓位异动。", "Follow position changes from multiple traders via Telegram, Feishu, DingTalk, WeChat, Discord or Bark.")} />
    <div className="dashboard-section notification-settings">
      <nav className="panel telegram-links" aria-label={say("Telegram 订阅方式", "Telegram subscriptions")}>
        {telegram.map(({ icon: Icon, title, description, href, location }, index) => <div key={title}>
          <h2><Icon size={18} aria-hidden="true" />
            {href ? <a href={href} target="_blank" rel="noopener noreferrer"
              onClick={() => location && trackEvent({ event: "tg_subscribe_click", location })}>{title}<ArrowUpRight size={15} aria-hidden="true" /></a> : title}
            {index === 0 && href && <span>{say("推荐", "Recommended")}</span>}
          </h2>
          <p>{description}</p>
          {!href && <small>{say("暂未配置", "Not configured")}</small>}
        </div>)}
      </nav>
      {feedback && <p className={`notification-feedback${feedback.success ? " success" : ""}`}
        ref={notice} tabIndex={-1} role={feedback.success ? "status" : "alert"}>{say(...feedback.text)}
        {feedback.saved && <SupportButton source="notify_toast" />}
      </p>}

      <div className="notification-grid">
        <section className="panel notification-panel" aria-labelledby="notification-editor-title">
          <h2 id="notification-editor-title">{existing ? say("编辑订阅", "Edit subscription") : say("添加订阅", "Add subscription")}</h2>
          <form onSubmit={save} aria-busy={pending || !session}>
            <fieldset className="notification-fields" disabled={pending || !session}>
              <div className="notification-options notification-full" role="group" aria-label={say("通知渠道", "Notification channel")}>
                {services.map(key => <button key={key} type="button" aria-pressed={provider === key} onClick={() => provider !== key && edit(key, session, true)}>
                  {providerName(key)}
                  {session?.channels.some(item => item.provider === key) && <Check size={14} aria-label={say("已配置", "Configured")} />}
                </button>)}
              </div>
              <label className="notification-full">{wechat ? say("PushPlus 消息令牌", "PushPlus message token") :
                provider === "bark" ? say("Bark 推送地址", "Bark push URL") : say("Webhook 地址", "Webhook URL")}
                <input type="password" name="url" ref={urlInput} required={needsAddress} maxLength={wechat ? 128 : 1024}
                  inputMode={wechat ? "text" : "url"} autoComplete="off" autoCapitalize="none" spellCheck={false}
                  placeholder={!needsAddress ? say("留空保留原配置", "Leave blank to keep settings") : wechat ? "Token" : providers[provider].example}
                  aria-describedby="notification-url-hint" />
              </label>
              <p id="notification-url-hint" className="notification-full notification-hint">{wechat ? <>
                {say("关注「pushplus 推送加」公众号并完成实名验证，在 ", "Follow the PushPlus WeChat account, verify your identity and copy a token from ")}
                <a href="https://www.pushplus.plus/" target="_blank" rel="noopener noreferrer">{say("PushPlus 官网", "PushPlus")}</a>
                {say(" 获取消息令牌。通知内容将通过该服务转发。", ". Messages are relayed by PushPlus.")}
              </> : provider === "bark" ? say("使用 api.day.app 官方推送地址。", "Use the official api.day.app push URL.") :
                provider === "discord" ? say("在频道的「整合」中复制 Webhook 地址。", "Copy the webhook URL from the channel’s Integrations settings.") :
                existing?.keyword === null ? say("无法读取原配置，请重新填写钉钉机器人设置。", "Could not read the saved settings. Re-enter the DingTalk bot details.") :
                provider === "dingtalk" ? say("请使用已有群自定义机器人的 Webhook。钉钉可能限制新建此类机器人。", "Use an existing group bot webhook. DingTalk may restrict new custom bots.") :
                say("在群设置中添加自定义机器人，复制 Webhook 地址。", "Add a custom bot in the group settings and copy its webhook URL.")}</p>
              {provider === "dingtalk" && <label>{say("自定义关键词", "Custom keyword")}
                <input type="text" name="keyword" value={keyword} onChange={event => setKeyword(event.currentTarget.value)}
                  maxLength={maxDingTalkKeywordLength} placeholder={defaultDingTalkKeyword} autoComplete="off"
                  autoCapitalize="none" spellCheck={false} aria-describedby="notification-keyword-hint" />
                <span id="notification-keyword-hint" className="notification-hint">{say("填写机器人安全设置中的一个关键词，留空默认使用 DT。", "Enter one keyword from the bot’s security settings. Leave blank to use DT.")}</span>
              </label>}
              {(provider === "feishu" || provider === "dingtalk") && <label className={provider === "feishu" ? "notification-full" : undefined}>{say("签名密钥（选填）", "Signing secret (optional)")}
                <input type="password" name="secret" ref={secretInput} maxLength={256} autoComplete="off"
                  autoCapitalize="none" spellCheck={false} aria-describedby="notification-secret-hint" />
                <span id="notification-secret-hint" className="notification-hint">{provider === "dingtalk"
                  ? say("仅用关键词时留空。开启加签时请同时填写地址和密钥。", "Leave blank for keyword-only bots. For signed webhooks, enter both URL and secret.")
                  : say(`加签机器人需同时填写地址和密钥。关键词校验请添加「${feishuKeyword}」。`, `For signed webhooks, enter both URL and secret. For keyword checks, allow “${feishuKeyword}”.`)}</span>
              </label>}
              <div className="notification-full notification-panel-title">
                <div className="segments" role="group" aria-label={say("监控对象", "Watch target")}>
                  <button type="button" aria-pressed={!byAsset} onClick={() => byAsset && setTargetIds([traders[0].slug])}>{say("交易员 · 多选", "Traders · multiple")}</button>
                  <button type="button" aria-pressed={byAsset} onClick={() => !byAsset && setTargetIds([assets[0].slug])}>{t("标的")}</button>
                </div>
                {!byAsset && <button type="button" className="notification-text" onClick={() =>
                  setTargetIds(targetIds.length === traders.length ? [] : traders.map(item => item.slug))}>
                  {targetIds.length === traders.length ? say("清空", "Clear") : say("全选", "Select all")}
                </button>}
              </div>
              <div className="notification-options notification-full">
                {(byAsset ? assets : traders).map(target => <label key={target.slug}>
                  <input type={byAsset ? "radio" : "checkbox"} name="target" value={target.slug} checked={targetIds.includes(target.slug)}
                    onChange={event => setTargetIds(byAsset ? [target.slug] : event.currentTarget.checked ?
                      [...targetIds, target.slug] : targetIds.filter(id => id !== target.slug))} />
                  {t(target.name)}
                </label>)}
              </div>
              {!targetIds.length && <span className="notification-full" role="alert">{t("请至少选择一个监控对象。")}</span>}
              <div className="notification-full notification-events" role="group" aria-label={say("通知事件", "Alert types")}>
                <label><input type="checkbox" checked={notifyLifecycle} onChange={event => setLifecycle(event.currentTarget.checked)} />
                  {say("头仓 / 清仓 / 反手即时推（推荐，0 冷却、小单必推）", "Instant opens, closes and reversals (recommended, no cooldown or minimum size)")}</label>
                <label><input type="checkbox" checked={notifyPositionChange} onChange={event => setPositionChange(event.currentTarget.checked)} />
                  {say("同标的加减仓变动通知", "Size increases and decreases per instrument")}</label>
                {!notifyLifecycle && !notifyPositionChange && <span role="alert">{say("请至少选择一种通知。", "Choose at least one alert type.")}</span>}
              </div>
              {notifyPositionChange && <label className="notification-full">{say("单标的持仓变动阈值（%）", "Position change per instrument (%)")}
                <input type="number" name="threshold" min={1} max={100} step={1} required value={threshold}
                  aria-describedby="threshold-hint" onChange={event => setThreshold(event.currentTarget.value)} />
                <span id="threshold-hint" className="notification-hint">{say("按该标的相对上次通知的数量增减幅度计算，不影响头仓必推。", "Measured from the quantity in the last alert for this instrument. Opening alerts ignore this threshold.")}</span>
              </label>}
            </fieldset>
            <div className="notification-save">
              <p>{say("头仓/清仓/反手 0 冷却即时推送；同标的加减仓独立冷却 2 分钟（大幅加减仓自动突破冷却）。", "Opens, closes and reversals are instant. Size changes have a 2-minute cooldown per instrument and side. Large changes bypass it.")}</p>
              <button type="submit" className="button notification-primary" disabled={pending || !session || !targetIds.length || (!notifyLifecycle && !notifyPositionChange)}>{say("保存订阅", "Save subscription")}</button>
            </div>
          </form>
        </section>

        {loadError ? <section className="panel notification-panel">
          <p role="alert">{say(...errors.service_unavailable)}</p>
          <button className="button" type="button" onClick={() => {
            setLoadError(false);
            setLoadAttempt(value => value + 1);
          }}>{t("重试")}</button>
        </section> : !session ? <section className="panel notification-panel" aria-busy="true">
          <p role="status">{say("正在读取设置…", "Loading settings…")}</p>
        </section> :
        <section className="panel notification-panel" aria-labelledby="notification-channels-title">
          <div className="notification-panel-title">
            <h2 id="notification-channels-title">{say("我的订阅", "My subscriptions")}</h2>
            {session.signedIn && <button type="button" className="notification-text" disabled={pending} onClick={() => void logout()}>{say("退出登录", "Sign out")}</button>}
          </div>
          <p className="notification-scope">{session.signedIn
            ? say("正在管理 Telegram 账号下的订阅。", "Managing your Telegram account subscriptions.")
            : say("无需登录。清除 Cookie 会失去管理权限，推送仍会继续。请先移除渠道。", "No login needed. Clearing cookies removes access but leaves alerts active. Remove channels first.")}</p>
          {session.channels.length ? <ul className="notification-channels">{session.channels.map(channel => {
            const names = channel.targetIds.map(id => t(targets.find(item => item.slug === id)?.name ?? id));
            return <li key={channel.id}>
              <h3>{providerName(channel.provider)}</h3>
              <p>{names.join(say("、", ", "))}
                {channel.notifyLifecycle !== false && say(" · 头仓 / 清仓 / 反手", " · Opens / closes / reversals")}
                {channel.notifyPositionChange !== false && <> {say("· 加减仓", "· Size change")} ≥ {number.format(channel.minChangePct)}%</>}</p>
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
          })}</ul> : <p className="notification-empty">{say("还没有订阅。保存渠道后可发送测试通知。", "No subscriptions yet. Save a channel to send a test.")}</p>}
          {!session.signedIn && <div className="notification-login">
            <h3>{say("已有 Telegram 账号", "Existing Telegram account")}</h3>
            <p>{session.loginPending
              ? say("在 Telegram 机器人里点「开始」授权，再回到这个浏览器继续。", "Tap Start in Telegram to authorize, then return to this browser.")
              : say("登录后可管理原有账号的渠道，退出后可回到本浏览器的订阅。", "Sign in to manage your existing channels. Sign out to return to browser subscriptions.")}</p>
            <div className="notification-actions">
              {loginUrl ? <a className="button notification-primary" href={loginUrl} target="_blank" rel="noopener noreferrer">
                <Send size={16} aria-hidden="true" />{say("打开 Telegram", "Open Telegram")}
              </a> : <button type="button" className="button"
                disabled={pending} onClick={() => void startLogin()}>{session.loginPending ? say("重新获取授权链接", "Get a new sign-in link") : say("Telegram 登录", "Sign in with Telegram")}</button>}
              {session.loginPending && <button type="button" className="button" disabled={pending} onClick={() => void finishLogin()}>
                {say("完成授权，继续", "Finish sign-in")}
              </button>}
            </div>
          </div>}
        </section>}
      </div>
    </div>
  </DashboardLayout>;
}
