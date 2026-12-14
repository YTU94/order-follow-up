import { encode } from "uqr";
import { siteUrl } from "./site.ts";

export type Report = {
  account: string; title: string; label: string; value: string; detail: string;
  source: string; timeLabel: string; at: number | string; href: string; tone?: "gain" | "loss";
  caption?: string;
  consensus?: {
    long: number; short: number; longLabel: string; shortLabel: string; evening: boolean;
    instruments: { name: string; mix: string }[]; range: string; empty: string;
  };
};

export async function renderReport(report: Report, language: "en" | "zh-CN") {
  const canvas = document.createElement("canvas");
  canvas.width = 1200;
  canvas.height = 720;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  const en = language === "en";
  const font = 'system-ui, "PingFang SC", "Microsoft YaHei", sans-serif';
  function line(text: string, x: number, y: number, size: number, color: string, width = 1090, weight = 500) {
    ctx!.font = `${weight} ${size}px ${font}`;
    ctx!.fillStyle = color;
    ctx!.fillText(text, x, y, width);
  }
  const background = ctx.createLinearGradient(0, 0, 1200, 720);
  background.addColorStop(0, "#142242"); background.addColorStop(1, "#334c84");
  ctx.fillStyle = background; ctx.fillRect(0, 0, 1200, 720);
  ctx.fillStyle = "#9bb7ff"; ctx.fillRect(56, 49, 7, 34);
  line(en ? "Aoying Position Watch" : "熬鹰仓位观察", 79, 78, 31, "#fff", 550, 700);
  ctx.textAlign = "right";
  line(report.account, 1144, 78, 29, "#d5e4ff", 480);
  ctx.textAlign = "left";
  if (report.consensus) {
    const { long, short, longLabel, shortLabel, instruments, empty } = report.consensus;
    const total = long + short;
    line(report.title, 56, 158, 48, "#fff", 1090, 700);
    line(report.label, 56, 207, 26, "#d5e4ff", 1090);
    if (total) {
      line(longLabel, 56, 280, 52, "#a0e9cc", 300, 700);
      ctx.textAlign = "right";
      line(shortLabel, 1144, 280, 52, "#ffb8c6", 300, 700);
      ctx.textAlign = "left";
      const longWidth = Math.round(1088 * long / total);
      ctx.fillStyle = "#70d9ad"; ctx.fillRect(56, 305, longWidth, 15);
      ctx.fillStyle = "#f597a9"; ctx.fillRect(56 + longWidth, 305, 1088 - longWidth, 15);
    } else {
      line(empty, 56, 279, 43, "#fff", 1088, 680);
      ctx.fillStyle = "#647aa3"; ctx.fillRect(56, 305, 1088, 15);
    }
    instruments.forEach(({ name, mix }, i) => {
      const left = 56 + i * 368;
      line(name, left, 377, 32, "#fff", 340, 700);
      line(mix, left, 414, 27, "#d5e4ff", 340);
    });
    line(report.detail, 56, 459, 25, "#ecf3ff");
  } else {
    line(report.title, 56, 183, 48, "#fff", 1090, 700);
    line(report.label, 56, 262, 30, "#d5e4ff");
    const color = report.tone === "gain" ? "#9ce4c6" : report.tone === "loss" ? "#ffb6b4" : "#fff";
    line(report.value, 50, 380, 94, color, 1090, 750);
    line(report.detail, 56, 455, 29, "#ecf3ff");
  }
  ctx.fillStyle = "#647aa3"; ctx.fillRect(56, 493, 1088, 2);
  const time = new Intl.DateTimeFormat(language, { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(new Date(report.at));
  line(report.source, 56, report.consensus ? 535 : 552, 25, "#e5efff", 850);
  line(report.timeLabel + " · " + time + "  UTC+8", 56, report.consensus ? 613 : 602, 27, "#fff", 830);
  if (report.consensus) line(report.consensus.range, 56, 574, 25, "#fff", 830);
  line(new URL(siteUrl).host, 56, 665, 25, "#b8cbee", 830);
  const target = new URL(report.href, siteUrl);
  target.searchParams.set("utm_source", report.consensus ? "consensus_report" : "position_card");
  target.searchParams.set("utm_medium", "qr");
  const qr = encode(target.href, { ecc: "M", border: 4 });
  const scale = Math.floor(180 / qr.data.length);
  const side = scale * qr.data.length, left = 1144 - side, top = 683 - side;
  ctx.fillStyle = "#fff"; ctx.fillRect(left, top, side, side);
  ctx.fillStyle = "#0a172c";
  qr.data.forEach((row, y) => row.forEach((dark, x) => { if (dark) ctx.fillRect(left + x * scale, top + y * scale, scale, scale); }));
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(result =>
    result ? resolve(result) : reject(new Error("PNG unavailable")), "image/png"));
  const at = new Date(report.at);
  const date = report.consensus ? new Date(at.getTime() + 8 * 60 * 60_000) : at;
  const prefix = report.consensus ? `position-consensus-${report.consensus.evening ? "pm" : "am"}` : "position-watch";
  return new File([blob], `${prefix}-${date.toISOString().slice(0, 10)}.png`, { type: "image/png" });
}
