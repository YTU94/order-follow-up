import { encode } from "uqr";
import { siteName, siteNameEn, siteUrl } from "./site.ts";
import { beijingDate } from "./beijing-day.ts";

export type Report = {
  account: string; title: string; label: string; value: string; detail: string;
  source: string; timeLabel: string; at: number | string; href: string; tone?: "gain" | "loss";
  caption?: string;
  consensus?: {
    yesterday: boolean; range: string; comparison: string; column: string;
    metrics: { label: string; count: number; tone: string }[];
    rows: { name: string; mix: string; note: string; kind: string }[];
  };
};

export async function renderReport(report: Report, language: "en" | "zh-CN") {
  const canvas = document.createElement("canvas");
  canvas.width = 1200;
  const rows = report.consensus?.rows.slice(0, 12) ?? [];
  canvas.height = Math.max(720, 564 + 50 * rows.length);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  const en = language === "en";
  const font = 'system-ui, "PingFang SC", "Microsoft YaHei", sans-serif';
  function line(text: string, x: number, y: number, size: number, color: string, width = 1090, weight = 500) {
    ctx!.font = `${weight} ${size}px ${font}`;
    ctx!.fillStyle = color;
    ctx!.fillText(text, x, y, width);
  }
  const background = ctx.createLinearGradient(0, 0, 1200, canvas.height);
  background.addColorStop(0, "#142242"); background.addColorStop(1, "#334c84");
  ctx.fillStyle = background; ctx.fillRect(0, 0, 1200, canvas.height);
  ctx.fillStyle = "#9bb7ff"; ctx.fillRect(56, 49, 7, 34);
  line(en ? siteNameEn : siteName, 79, 78, 31, "#fff", 550, 700);
  ctx.textAlign = "right";
  line(report.account, 1144, 78, 29, "#d5e4ff", 480);
  ctx.textAlign = "left";
  if (report.consensus) {
    const { metrics, comparison, column } = report.consensus;
    const colors: Record<string, string> = { positive: "#a0e9cc", negative: "#ffb8c6", split: "#ffda9c" };
    line(report.title, 56, 155, 45, "#fff", 535, 700);
    ctx.textAlign = "right";
    line(report.detail, 1144, 151, 25, "#e5efff", 535);
    ctx.textAlign = "left";
    line(report.label, 56, 201, 25, "#d5e4ff", 580);
    ctx.textAlign = "right";
    line(comparison, 1144, 201, 25, "#d5e4ff", 480);
    ctx.textAlign = "left";
    metrics.forEach(({ label, count, tone }, i) => {
      const width = 1088 / metrics.length;
      line(label + "  " + count, 56 + width * i, 258, 33, colors[tone] ?? "#fff", width - 14, 700);
    });
    if (rows.length) {
      const total = report.consensus.rows.length;
      const limit = total > rows.length ? " (" + rows.length + "/" + total + ")" : "";
      line((en ? "Asset" : "标的") + limit, 56, 318, 25, "#c7d7ff", 270);
      line(en ? "Traders" : "持仓人数", 340, 318, 25, "#c7d7ff", 335);
      line(column, 760, 318, 25, "#c7d7ff", 384);
      rows.forEach((row, i) => {
        const top = 339 + i * 50;
        ctx.fillStyle = "#ffffff26"; ctx.fillRect(56, top, 1088, 1);
        line(row.name, 56, top + 35, 28, "#fff", 260, 700);
        const color = row.kind === "long" ? colors.positive : row.kind === "short" ? colors.negative : colors[row.kind];
        line(row.mix, 340, top + 35, 27, color ?? "#fff", 390, 600);
        line(row.note, 760, top + 35, 26, "#e5efff", 384);
      });
    } else {
      line(report.value, 56, 347, 32, "#fff", 1088, 600);
    }
  } else {
    line(report.title, 56, 183, 48, "#fff", 1090, 700);
    line(report.label, 56, 262, 30, "#d5e4ff");
    const color = report.tone === "gain" ? "#9ce4c6" : report.tone === "loss" ? "#ffb6b4" : "#fff";
    line(report.value, 50, 380, 94, color, 1090, 750);
    line(report.detail, 56, 455, 29, "#ecf3ff");
  }
  const footer = canvas.height - 227;
  ctx.fillStyle = "#647aa3"; ctx.fillRect(56, footer, 1088, 2);
  const time = new Intl.DateTimeFormat(language, { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(new Date(report.at));
  line(report.source, 56, report.consensus ? footer + 42 : 552, 25, "#e5efff", 850);
  line(report.timeLabel + " · " + time + "  UTC+8", 56, report.consensus ? footer + 120 : 602, 27, "#fff", 830);
  if (report.consensus) line(report.consensus.range, 56, footer + 81, 25, "#fff", 830);
  line(new URL(siteUrl).host, 56, footer + 172, 25, "#b8cbee", 830);
  const target = new URL(report.href, siteUrl);
  target.searchParams.set("utm_source", report.consensus ? "consensus_report" : "position_card");
  target.searchParams.set("utm_medium", "qr");
  const qr = encode(target.href, { ecc: "M", border: 4 });
  const scale = Math.floor(180 / qr.data.length);
  const side = scale * qr.data.length, left = 1144 - side, top = canvas.height - 37 - side;
  ctx.fillStyle = "#fff"; ctx.fillRect(left, top, side, side);
  ctx.fillStyle = "#0a172c";
  qr.data.forEach((row, y) => row.forEach((dark, x) => { if (dark) ctx.fillRect(left + x * scale, top + y * scale, scale, scale); }));
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(result =>
    result ? resolve(result) : reject(new Error("PNG unavailable")), "image/png"));
  const at = new Date(report.at);
  const date = report.consensus ? beijingDate(at.getTime()) : at.toISOString().slice(0, 10);
  const prefix = report.consensus ? `position-consensus-${report.consensus.yesterday ? "yesterday" : "today"}` : "position-watch";
  return new File([blob], `${prefix}-${date}.png`, { type: "image/png" });
}
