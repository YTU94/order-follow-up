"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { ImageDown, X } from "lucide-react";
import { trackEvent, type ReportContext } from "../lib/analytics/client";
import type { Report } from "../lib/report-image";
import { useLanguage, type Language } from "./language";
import { SupportButton } from "./support";

function ReportPreview({ report, language, close }: { report: Report; language: Language; close: () => void }) {
  const { t } = useLanguage();
  const dialog = useRef<HTMLDialogElement>(null);
  const [image, setImage] = useState<{ file: File; url: string } | null>(null);
  const [message, setMessage] = useState("");
  useEffect(() => {
    dialog.current?.showModal();
    let active = true, url = "";
    import("../lib/report-image").then(module => module.renderReport(report, language)).then(file => {
      if (!active) return;
      url = URL.createObjectURL(file);
      setImage({ file, url });
    }).catch(() => { if (active) setMessage("图片生成失败，请关闭后重试。"); });
    return () => { active = false; if (url) URL.revokeObjectURL(url); };
  }, [report, language]);
  async function share(copy: boolean) {
    if (!image) return;
    try {
      if (copy) {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": image.file })]);
        setMessage("图片已复制");
      } else await navigator.share({ files: [image.file] });
    } catch (e) {
      if (!(e instanceof Error && e.name === "AbortError")) setMessage("请下载 PNG 后分享。");
    }
  }
  async function copyCaption(caption: string) {
    try {
      await navigator.clipboard.writeText(caption);
      setMessage("文案已复制");
    } catch {
      setMessage("可选中下方文案手动复制。");
    }
  }
  return <dialog className="report-dialog" ref={dialog} aria-label={t("战报预览")} onClose={close}>
    <div className="report-heading"><h2>{t("战报预览")}</h2><button type="button" autoFocus onClick={() => dialog.current?.close()} aria-label={t("关闭")}><X size={20} /></button></div>
    {image ? <><img className="report-preview" src={image.url} alt={[report.account, report.title, report.label, report.value, report.detail, report.source].join(" · ")} />
      <div className="report-actions"><a className="button" href={image.url} download={image.file.name}>{t("下载 PNG")}</a>
        {typeof ClipboardItem !== "undefined" && typeof navigator.clipboard?.write === "function" && <button type="button" className="button" onClick={() => void share(true)}>{t("复制图片")}</button>}
        {navigator.canShare?.({ files: [image.file] }) && <button type="button" className="button" onClick={() => void share(false)}>{t("分享图片")}</button>}
        {report.caption && <button type="button" className="button" onClick={() => void copyCaption(report.caption!)}>{t("复制发布文案")}</button>}
      </div></> : !message && <p role="status">{t("正在生成图片")}</p>}
    {report.caption && <details className="report-caption"><summary>{t("发布文案")}</summary>
      <textarea readOnly rows={4} value={report.caption} aria-label={t("发布文案")} />
    </details>}
    {message && <p role="status">{t(message)}</p>}
    {image && report.consensus?.yesterday === false && <SupportButton source="report_toast" />}
  </dialog>;
}

type Selection = { report: Report; language: Language };
const SelectReport = createContext<((selection: Selection) => void) | null>(null);

export function ReportProvider({ children }: { children: React.ReactNode }) {
  const [selected, setSelected] = useState<Selection | null>(null);
  return <SelectReport.Provider value={setSelected}>{children}
    {selected && <ReportPreview {...selected} close={() => setSelected(null)} />}
  </SelectReport.Provider>;
}

export function ReportButton({ report, label, context }: { report: Report; label?: string; context?: ReportContext }) {
  const { t, language } = useLanguage();
  const select = useContext(SelectReport);
  const action = label ?? t("生成战报");
  return <button type="button" className="report-trigger" title={action} aria-haspopup="dialog" aria-label={`${action} · ${report.title}`}
    onClick={() => {
      if (context) trackEvent({ event: "generate_report", ...context });
      select?.({ report, language });
    }}><ImageDown aria-hidden="true" size={15} />{action}</button>;
}
