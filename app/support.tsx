"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Copy, Download, X } from "lucide-react";
import { trackEvent, type SupportSource } from "../lib/analytics/client";
import { support, supportOptions, type SupportMethod } from "../lib/support";
import { officialX } from "../lib/site-config";
import { OriginLink } from "./feed-ui";
import { useLanguage } from "./language";
import { Select } from "./select";
import "./support.css";

const { methods, chains } = supportOptions(support);
const labels = { binance_pay: support.binancePay.label, okx_pay: support.okxPay.label, usdt_chain: "USDT 链上" };

export function SupportButton({ source }: { source: SupportSource }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  if (!methods.length) return null;
  const nav = source === "sidebar" || source === "mobile_menu";
  return <>
    <button type="button" className={nav ? "support-coffee" : "support-link"} aria-haspopup="dialog"
      onClick={event => {
        const menu = event.currentTarget.closest<HTMLDetailsElement>(".mobile-more");
        if (menu) {
          menu.open = false;
          menu.querySelector("summary")?.focus();
        }
        setOpen(true);
        trackEvent({ event: "donate_modal_open", source });
      }}>
      {nav ? <><span aria-hidden="true">☕</span>{t("请作者喝杯咖啡")}</> :
        t(source === "register_card" ? "已有交易所账号？直接打赏支持 →" : "觉得好用？请作者喝杯咖啡 ☕")}
    </button>
    {open && createPortal(<SupportModal close={() => setOpen(false)} />, document.body)}
  </>;
}

function CopyButton({ method, value }: { method: SupportMethod; value: string }) {
  const { t } = useLanguage();
  const [status, setStatus] = useState<"copied" | "manual">();
  const chain = method === "usdt_chain";
  useEffect(() => {
    if (status !== "copied") return;
    const timer = setTimeout(() => setStatus(undefined), 2000);
    return () => clearTimeout(timer);
  }, [status]);
  async function copy() {
    trackEvent({ event: "donate_action", method, action: chain ? "copy_address" : "copy_id" });
    try {
      await navigator.clipboard.writeText(value);
      setStatus("copied");
    } catch {
      setStatus("manual");
    }
  }
  return <>
    <button className="button" type="button" onClick={copy} aria-live="polite">
      {status === "copied" ? t("已复制") + " ✓" : <><Copy size={15} />{t(chain ? "复制地址" : "复制 ID")}</>}
    </button>
    {status === "manual" && <span role="status">{t("复制失败，请选中上方内容手动复制。")}</span>}
  </>;
}

function ChainTransfer() {
  const { language, t } = useLanguage();
  const [index, setIndex] = useState(0);
  const { network, address } = chains[index];
  return <div className="support-transfer">
    <Select aria-label={t("转账网络")} value={index} onChange={event => setIndex(event.target.selectedIndex)}>
      {chains.map((chain, i) => <option key={chain.network} value={i}>{chain.network}</option>)}
    </Select>
    <strong className="support-warning" role="alert">{language === "en"
      ? `Use the ${network} network only. Funds sent over another network may be lost permanently.`
      : `请务必确认转账网络为 ${network}，选错网络将导致资产无法找回。`}</strong>
    <code>{address}</code>
    <div className="support-actions"><CopyButton key={index} method="usdt_chain" value={address} /></div>
  </div>;
}

function PayCode({ method }: { method: "binance_pay" | "okx_pay" }) {
  const { t } = useLanguage();
  const [zoom, setZoom] = useState(false);
  const [image, setImage] = useState<"loading" | "ready" | "failed">("loading");
  const binance = method === "binance_pay";
  const channel = binance ? support.binancePay : support.okxPay;
  const id = channel.payId.trim();
  const guide = binance ? "打开币安 App 扫一扫，手续费以确认页为准。" : "打开 OKX App 扫一扫，核对收款人后再转账。";
  return <div className="support-transfer">
    {image === "failed" ? <span className="support-qr" role="status">{t("二维码加载失败，请稍后重试。")}</span> :
      <button type="button" className="support-qr" aria-pressed={zoom} disabled={image !== "ready"}
        aria-label={t(zoom ? "缩小二维码" : "放大二维码")} onClick={() => {
          if (!zoom) trackEvent({ event: "donate_action", method, action: "zoom_qr" });
          setZoom(!zoom);
        }}>
        <img src={channel.qrImage} alt={t(channel.label) + " " + t("二维码")} hidden={image !== "ready"}
          onLoad={() => setImage("ready")} onError={() => setImage("failed")} />
        {image === "loading" && <span role="status">{t("正在读取")}</span>}
      </button>}
    {image === "ready" && <span>{t(guide)}</span>}
    {binance && support.binancePay.nickname && <strong>{t("收款昵称")} · {support.binancePay.nickname}</strong>}
    {id && <span>ID · <code>{id}</code></span>}
    {(image === "ready" || id) && <div className="support-actions">
      {image === "ready" && <a className="button" download href={channel.qrImage}
        onClick={() => trackEvent({ event: "donate_action", method, action: "save_qr" })}>
        <Download size={16} />{t("保存二维码")}
      </a>}
      {id && <CopyButton method={method} value={id} />}
    </div>}
    {image === "ready" && <small className="support-touch">{t("也可长按图片保存后在 App 内相册扫码。")}</small>}
  </div>;
}

function SupportModal({ close }: { close: () => void }) {
  const { t, language } = useLanguage();
  const dialog = useRef<HTMLDialogElement>(null);
  const [method, setMethod] = useState(methods[0]);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="report-dialog support-modal" aria-labelledby="support-title"
    onClose={event => { event.stopPropagation(); close(); }}
    onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
    <div className="support-content">
      <header className="report-heading">
        <h2 id="support-title">{t("支持「仓位观察」持续运行 ☕")}</h2>
        <button type="button" autoFocus aria-label={t("关闭")} onClick={() => dialog.current?.close()}><X size={19} /></button>
      </header>
      <p>{t("实时仓位采集、多空共识与秒级异动推送均由个人独立维护，无广告免费开放。如果本站帮到了你的交易，欢迎随心打赏。")}</p>
      <div className="segments" role="group" aria-label={t("打赏方式")}>
        {methods.map(key => <button type="button" key={key} aria-pressed={method === key} onClick={() => {
          if (key === method) return;
          setMethod(key);
          trackEvent({ event: "donate_method_switch", method: key });
        }}>
          {t(labels[key])}
          {key === "binance_pay" && <small>{t("0 手续费")}</small>}
        </button>)}
      </div>
      {method === "usdt_chain" ? <ChainTransfer /> : <PayCode key={method} method={method} />}
      <footer>{language === "en" ? "For priority trader requests or feedback after donating, send a screenshot to " :
        "打赏后如需优先新增关注交易员或反馈建议，欢迎带截图私信 "}
        <OriginLink href={officialX}>X @y_jianking</OriginLink>{language === "en" ? "." : "。"}
      </footer>
    </div>
  </dialog>;
}
