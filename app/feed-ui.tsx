import { RefreshCw } from "lucide-react";

const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

export function timeText(value: number | string | null) {
  if (value === null) return "—";
  const time = new Date(value);
  return Number.isFinite(time.getTime()) ? clock.format(time) : "—";
}

export function statusOf(state?: string) {
  if (state === "fresh") return { tone: "green", text: "已同步" };
  if (state === "stale") return { tone: "amber", text: "上次快照" };
  if (state === "unavailable") return { tone: "amber", text: "数据暂不可用" };
  if (state === "unsupported") return { tone: "neutral", text: "原页查看" };
  return { tone: "blue", text: "正在读取" };
}

export function Status({ tone, text }: { tone: string; text: string }) {
  return <span className={`status ${tone}`}><span className="status-dot" />{text}</span>;
}

export function Refresh({ busy, onClick }: { busy: boolean; onClick: () => void }) {
  return <button type="button" className="button refresh" onClick={onClick} disabled={busy} aria-label="手动刷新">
    <RefreshCw size={16} className={busy ? "spin" : undefined} />刷新
  </button>;
}

export function OriginLink({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) {
  return <a href={href} target="_blank" rel="noopener noreferrer" className={className}>{children}</a>;
}
