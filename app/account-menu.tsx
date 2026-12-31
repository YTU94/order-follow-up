"use client";

import { useId, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { ArrowUpRight, Bell, Bot, ChevronDown, ChevronRight, LogOut, Send, UserRound, Wallet, X } from "lucide-react";
import { botLink } from "../lib/telegram/targets";
import { useAccount } from "./account-context";
import { useLanguage } from "./language";
import { closeDialog, ModalDialog } from "./modal-dialog";

export function AccountDot() {
  const { account } = useAccount();
  if (account.state === "anonymous") return null;
  return <span className={"account-dot" + (account.user?.telegramActive ? " active" : "")} aria-hidden="true" />;
}

function Avatar() {
  const { account: { user } } = useAccount();
  return <span className="account-avatar" aria-hidden="true">{user?.avatarInitial || <UserRound size={18} />}</span>;
}

function useName() {
  const { account: { user, state } } = useAccount();
  const { t } = useLanguage();
  if (user) return user.username || user.firstName ? user.displayName : t("Telegram 用户");
  return state === "guest" ? t("游客 · 未同步") : t("未登录");
}

function AccountPanel({ dismiss }: { dismiss: () => void }) {
  const { t } = useLanguage();
  const { account: { user, assets }, login, logout } = useAccount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const name = useName();
  const bot = botLink();
  const mode = assets.tgMode === "all" ? t("全量开启") : assets.tgMode === "selected" ?
    t("{n} 个专题").replace("{n}", String(assets.tgTopics)) : t("已关闭");
  const links = [
    { Icon: Bell, label: t("Webhook 订阅"), count: t("{n} 个").replace("{n}", String(assets.webhooks)), href: "/notifications" },
    { Icon: Bot, label: t("TG 机器人推送"), count: mode, href: "/notifications" },
    { Icon: Wallet, label: t("进行中跟单"), count: t("{n} 笔").replace("{n}", String(assets.openFollows)), href: "/my-follows" },
  ];
  async function signOut() {
    setBusy(true);
    setError(false);
    try { await logout(); dismiss(); }
    catch { setError(true); setBusy(false); }
  }
  return <>
    <div className="account-person"><Avatar /><div>
      <strong dir="auto" title={name}>{name}</strong>
      {user?.username && user.firstName && <small dir="auto" title={user.firstName}>{user.firstName}</small>}
    </div></div>
    {user ? <>
      {user.telegramActive ? <span className="account-health"><AccountDot />{t("TG 推送正常")}</span> :
        <a className="account-health offline" href={bot || "/notifications"} target="_blank" rel="noreferrer">
          <AccountDot />{t("Bot 未激活 · 去开启")} <ArrowUpRight size={14} /></a>}
      <div className="account-assets">{links.map(({ Icon, href, label, count }) =>
        <Link key={label} prefetch={false} href={href} onClick={dismiss}>
          <Icon size={16} /><span>{label}</span><strong>{count}</strong><ChevronRight size={15} />
        </Link>)}</div>
      <p>{t("退出不会删除云端推送和跟单记录。换设备后用同一 Telegram 账号登录即可管理。")}</p>
      <button type="button" className="button account-logout" disabled={busy} aria-busy={busy} onClick={signOut}>
        <LogOut size={16} />{t("退出登录")}</button>
      {error && <p role="alert">{t("退出失败，请重试。")}</p>}
    </> : <>
      <p>{t("当前 {hooks} 个通知渠道 / {follows} 笔跟单仅保存在本浏览器，清除 Cookie 后将失去管理权限。")
        .replace("{hooks}", String(assets.webhooks)).replace("{follows}", String(assets.openFollows))}</p>
      <p>{t("云端已有同类渠道或配置无法读取时，本机设置会保留，退出后仍可管理。")}</p>
      <button type="button" className="button account-primary" onClick={() => { dismiss(); login(); }}>
        <Send size={16} />{t("用 Telegram 登录并同步云端")}</button>
    </>}
  </>;
}

export function MobileAccount() {
  const { t } = useLanguage();
  const { account: { state, assets }, login, failed, refreshAccount } = useAccount();
  const name = useName();
  const [panel, setPanel] = useState(false);
  return <>
    <button className="account-card" type="button" onClick={() => {
      if (failed) void refreshAccount();
      else if (state === "anonymous") login();
      else setPanel(true);
    }}>
      <Avatar /><span><strong dir="auto">{name}</strong>
        <small>{state === "anonymous" ? t("同步通知和跟单记录") :
          t("{hooks} 个渠道 · {follows} 笔跟单").replace("{hooks}", String(assets.webhooks)).replace("{follows}", String(assets.openFollows))}</small>
        <b>{failed ? t("重新读取账号") : state === "anonymous" ? t("TG 登录") : t("管理账号")}</b>
      </span><ChevronRight size={18} />
    </button>
    {panel && createPortal(<ModalDialog className="account-panel account-sheet" aria-label={t("管理账号")} onClose={() => { setPanel(false); document.querySelector<HTMLButtonElement>(".more-trigger")?.focus(); }}>
      <button type="button" className="account-close" aria-label={t("关闭")} onClick={closeDialog}><X size={18} /></button>
      <AccountPanel dismiss={() => setPanel(false)} />
    </ModalDialog>, document.body)}
  </>;
}

export function DesktopAccount() {
  const { t } = useLanguage();
  const { account: { state, user }, login, failed, refreshAccount } = useAccount();
  const id = useId();
  const name = useName();
  if (failed || state === "anonymous") return <button type="button" className="button account-trigger"
    onClick={failed ? refreshAccount : login}><Send size={15} />{failed ? t("重新读取账号") : t("TG 登录")}</button>;
  return <>
    <button className="button account-trigger" type="button" popoverTarget={id} aria-haspopup="dialog" aria-label={t("管理账号") + " · " + name}>
      {user && <Avatar />}<AccountDot /><span className="account-label" dir="auto">{name}</span><ChevronDown size={14} />
    </button>
    <div className="account-panel account-popover" popover="auto" id={id} role="dialog" aria-label={t("管理账号")}>
      <AccountPanel dismiss={() => document.getElementById(id)?.hidePopover()} />
    </div>
  </>;
}
