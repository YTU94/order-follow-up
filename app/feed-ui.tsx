import { type Language, useLanguage } from "./language";
import { RefreshCw } from "lucide-react";
import { fullMoney, fullNumber, money, number, valueText } from "../lib/numbers";

const options: Intl.DateTimeFormatOptions = {
  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
};
const clocks = { en: new Intl.DateTimeFormat("en-US", options), "zh-CN": new Intl.DateTimeFormat("zh-CN", options) };

export function marketValue(value: number | string | null, format = number, signed = false) {
  const amount = typeof value === "string" ? Number(value) : value;
  const text = valueText(amount, format, signed);
  if (!/[MB]$/.test(text)) return typeof value === "string" ? value : text;
  return <abbr title={valueText(amount, format === money ? fullMoney : fullNumber, signed)}>{text}</abbr>;
}

export function timeText(value: number | string | null, language: Language) {
  if (value === null) return "—";
  const time = new Date(value);
  return Number.isFinite(time.getTime()) ? clocks[language].format(time) : "—";
}

export function statusOf(state?: string) {
  if (state === "fresh") return { tone: "green", text: "已同步" };
  if (state === "stale") return { tone: "amber", text: "上次快照" };
  if (state === "unavailable") return { tone: "amber", text: "数据暂不可用" };
  if (state === "unsupported") return { tone: "neutral", text: "原页查看" };
  return { tone: "blue", text: "正在读取" };
}

export function Status({ tone, text }: { tone: string; text: string }) {
  const { t } = useLanguage();
  return <span className={`status ${tone}`}><span className="status-dot" />{t(text)}</span>;
}

export function Refresh({ busy, onClick }: { busy: boolean; onClick: () => void }) {
  const { t } = useLanguage();
  return <button type="button" className="button refresh" onClick={onClick} disabled={busy} aria-label={t("手动刷新")}>
    <RefreshCw size={16} className={busy ? "spin" : undefined} />{t("刷新")}
  </button>;
}

export function OriginLink({ href, children, className, onClick }: { href: string; children: React.ReactNode; className?: string; onClick?: () => void }) {
  return <a href={href} target="_blank" rel="noopener noreferrer" className={className} onClick={onClick}>{children}</a>;
}
