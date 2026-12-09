import { encode } from "uqr";
import { siteUrl } from "./site";

export type Report = {
  account: string; title: string; label: string; value: string; detail: string;
  source: string; timeLabel: string; at: number | string; href: string; tone?: "gain" | "loss";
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
  line(report.title, 56, 183, 48, "#fff", 1090, 700);
  line(report.label, 56, 262, 30, "#d5e4ff");
  const color = report.tone === "gain" ? "#9ce4c6" : report.tone === "loss" ? "#ffb6b4" : "#fff";
  line(report.value, 50, 380, 94, color, 1090, 750);
  line(report.detail, 56, 455, 29, "#ecf3ff");
  ctx.fillStyle = "#647aa3"; ctx.fillRect(56, 493, 1088, 2);
  const time = new Intl.DateTimeFormat(language, { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(new Date(report.at));
  line(report.source, 56, 552, 25, "#e5efff", 850);
  line(report.timeLabel + " · " + time + "  UTC+8", 56, 602, 27, "#fff", 830);
  line(new URL(siteUrl).host, 56, 665, 25, "#b8cbee", 830);
  const target = new URL(report.href, siteUrl);
  target.searchParams.set("utm_source", "position_card");
  target.searchParams.set("utm_medium", "qr");
  const qr = encode(target.href, { ecc: "M", border: 4 });
  const scale = Math.floor(180 / qr.data.length);
  const side = scale * qr.data.length, left = 1144 - side, top = 683 - side;
  ctx.fillStyle = "#fff"; ctx.fillRect(left, top, side, side);
  ctx.fillStyle = "#0a172c";
  qr.data.forEach((row, y) => row.forEach((dark, x) => { if (dark) ctx.fillRect(left + x * scale, top + y * scale, scale, scale); }));
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(result =>
    result ? resolve(result) : reject(new Error("PNG unavailable")), "image/png"));
  return new File([blob], `position-watch-${new Date(report.at).toISOString().slice(0, 10)}.png`, { type: "image/png" });
}
