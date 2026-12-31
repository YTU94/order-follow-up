"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, CircleCheck, Send, X } from "lucide-react";
import { postAccount } from "./account-client";
import { useLanguage } from "./language";
import { closeDialog, ModalDialog } from "./modal-dialog";

type Pairing = { confirmationCode: string; url: string; expiresIn: number };
type Props = { onSuccess: () => Promise<void>; onClose: () => void };

export function TelegramLoginDialog({ onSuccess, onClose }: Props) {
  const { t } = useLanguage();
  const close = useRef<HTMLButtonElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [binding, setBinding] = useState<Pairing>();
  const [qr, setQr] = useState("");
  const [error, setError] = useState("");
  const [welcome, setWelcome] = useState<{ displayName: string; merged?: { webhooks: number; follows: number; conflicts?: number } }>();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number, dismiss: number, expires = 0, checking = false, code = "";
    const check = async () => {
      if (checking || document.hidden || signal.aborted || !expires) return;
      checking = true;
      try {
        const result = await postAccount("bind-status", signal, code);
        if (signal.aborted) return;
        if (result.status === "bound") {
          expires = 0;
          setWelcome(result);
          await onSuccess();
          if (!signal.aborted) dismiss = window.setTimeout(() => close.current?.closest("dialog")?.close(), 1200);
          return;
        }
        if (result.status !== "pending" || Date.now() >= expires) {
          expires = 0;
          setError("绑定链接已过期，请重新打开 Telegram。");
          return;
        }
        timer = window.setTimeout(check, 2500);
      } catch {
        if (!signal.aborted) setError("登录暂时不可用，请重试。");
        expires = 0;
      } finally { checking = false; }
    };
    const visibility = () => { window.clearTimeout(timer); if (!document.hidden) void check(); };
    document.addEventListener("visibilitychange", visibility);
    async function start() {
      try {
        const data: Pairing = await postAccount("bind", signal);
        if (signal.aborted) return;
        if (!/^https:\/\/t\.me\/\w+\?start=bind_[\w-]{32}$/.test(data.url) || !/^\d{6}$/.test(data.confirmationCode)) throw Error();
        code = data.confirmationCode;
        setBinding(data);
        expires = Date.now() + data.expiresIn * 1000;
        timer = window.setTimeout(check, 2500);
        // A failed QR chunk must not disable the Telegram link or polling.
        void import("uqr").then(({ renderSVG }) => {
          if (!signal.aborted) setQr("data:image/svg+xml," + encodeURIComponent(renderSVG(data.url, { border: 4 })));
        }).catch(() => {});
      } catch {
        if (!signal.aborted) setError("登录暂时不可用，请重试。");
      }
    }
    // Let the first Strict Mode cleanup cancel the request before it creates a binding.
    queueMicrotask(() => { if (!signal.aborted) void start(); });
    return () => {
      controller.abort();
      window.clearTimeout(dismiss);
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [attempt, onSuccess]);

  return <ModalDialog className="telegram-login" aria-labelledby="tg-title" onClose={onClose}>
    <button ref={close} className="account-close" type="button" onClick={closeDialog} aria-label={t("关闭")}><X size={18} /></button>
    {welcome ? <div className="account-welcome" role="status">
      <CircleCheck size={46} /><h2 id="tg-title">{t("欢迎回来，{name}").replace("{name}", () => welcome.displayName === "Telegram 用户" ? t("Telegram 用户") : welcome.displayName)}</h2>
      {!!welcome.merged?.webhooks && <p>{t("已自动合并本机 {n} 个通知渠道").replace("{n}", String(welcome.merged.webhooks))}</p>}
      {!!welcome.merged?.follows && <p>{t("已自动合并本机 {n} 笔跟单记录").replace("{n}", String(welcome.merged.follows))}</p>}
      {!!welcome.merged?.conflicts && <p>{t("{n} 个同类渠道已保留云端配置，本机旧渠道已停用。").replace("{n}", String(welcome.merged.conflicts))}</p>}
    </div> : <>
      <h2 id="tg-title">{t("使用 Telegram 登录")}</h2>
      {error ? <><p role="alert">{t(error)}</p><button type="button" className="button" onClick={() => {
        setError(""); setQr(""); setBinding(undefined); setAttempt(n => n + 1);
      }}>{t("重试")}</button></> : !binding ? <p role="status">{t("正在准备链接…")}</p> : <>
        {qr && <div className="account-qr"><img src={qr} width="184" height="184" alt={t("Telegram 登录二维码")} />
          <p>{t("用手机扫描二维码，或在本机打开 Telegram。")}</p></div>}
        <div className="account-code">
          <strong className="follow-pairing-code" aria-label={t("Telegram 验证码")}>{binding.confirmationCode}</strong>
          <p>{t("仅在机器人显示相同的六位码时，点击「确认绑定或找回」。")}</p>
        </div>
        <a className="button account-primary" href={binding.url} target="_blank" rel="noreferrer">
          <Send size={16} />{t("打开 Telegram 授权")} <ArrowUpRight size={16} />
        </a>
        <p role="status">{t("等待确认，授权后自动登录。链接 5 分钟内有效。")}</p>
      </>}
    </>}
  </ModalDialog>;
}
