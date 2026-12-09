import { type Language, useLanguage } from "./language";
import { RefreshCw } from "lucide-react";

const options: Intl.DateTimeFormatOptions = {
  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
};
const clocks = { en: new Intl.DateTimeFormat("en-US", options), "zh-CN": new Intl.DateTimeFormat("zh-CN", options) };

export function timeText(value: number | string | null, language: Language) {
  if (value === null) return "—";
  const time = new Date(value);
  return Number.isFinite(time.getTime()) ? clocks[language].format(time) : "—";
}

export function statusOf(state?: string, telegramPositions = false) {
  if (state === "fresh") return { tone: "green", text: "已同步" };
  if (state === "quiet") return { tone: "neutral", text: "频道暂无更新" };
  if (telegramPositions && (state === "stale" || state === "unavailable")) return { tone: "amber", text: "同步延迟" };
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

export function OriginLink({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) {
  return <a href={href} target="_blank" rel="noopener noreferrer" className={className}>{children}</a>;
}
