import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beijingDate } from "./beijing-day";
import type { Consensus } from "./consensus";
import { reportRows } from "./telegram/channel-report";
import { ImageResponse } from "next/og";
import { hasHistory, siteName, siteUrl } from "./site";
import { topicProfiles, type Topic } from "./topics";

export const shareImageSize = { width: 1200, height: 630 };
export const shareImageType = "image/png";

// shortcut: these fonts cover the current share text and roster, regenerate the subsets when adding glyphs.
const fontDir = join(process.cwd(), "app/fonts");
const fonts = Promise.all([
  readFile(join(fontDir, "share-regular.ttf")).then(data => ({ name: "Noto Sans SC", data, weight: 400 as const })),
  readFile(join(fontDir, "share-bold.ttf")).then(data => ({ name: "Noto Sans SC", data, weight: 700 as const })),
]);

type Cover = { title: string; subtitle: string; label: string; showBrand?: boolean };

export async function shareImage({ title, subtitle, label, showBrand }: Cover, headers?: HeadersInit) {
  return new ImageResponse(
    <div style={{
      display: "flex", flexDirection: "column", justifyContent: "space-between", width: "100%", height: "100%",
      padding: "60px 70px 50px", fontFamily: "Noto Sans SC", color: "#f3f7ff",
      backgroundImage: "linear-gradient(112deg, #0d172c 8%, #172849 60%, #2d3d75 100%)",
    }}>
      <div style={{
        display: "flex", position: "absolute", right: 52, top: 76, width: 390, height: 410, borderRadius: 28,
        border: "1px solid #5b72aa50", backgroundColor: "#4560a225",
      }}>
        {[82, 162, 242, 322].map(top => (
          <div key={top} style={{ position: "absolute", top, left: 26, right: 26, height: 1, backgroundColor: "#9cb6f035" }} />
        ))}
        <div style={{ display: "flex", position: "absolute", left: 31, right: 31, bottom: 35, alignItems: "flex-end", justifyContent: "space-between" }}>
          {[58, 101, 88, 143, 128, 185, 223, 199, 273].map((height, index) => (
            <div key={height} style={{
              width: 24, height, borderRadius: 5,
              backgroundImage: index < 5 ? "linear-gradient(#6587d27a, #6587d210)" : "linear-gradient(#94aaffaa, #6a83d730)",
            }} />
          ))}
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 17, fontSize: 25, color: "#cddafa" }}>
        <div style={{
          display: "flex", alignItems: "flex-end", justifyContent: "center", gap: 4, width: 54, height: 54,
          paddingBottom: 13, borderRadius: 15, backgroundImage: "linear-gradient(140deg, #557aeb, #8b68d8)",
        }}>
          {[12, 19, 27].map(height => <div key={height} style={{ width: 5, height, borderRadius: 2, backgroundColor: "#f2f5ff" }} />)}
        </div>
        {showBrand && <span>{siteName}</span>}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 15 }}>
        <strong style={{ fontSize: 80, fontWeight: 700, lineHeight: 1.2 }}>{title}</strong>
        <span style={{ fontSize: 34, color: "#ccd9f6" }}>{subtitle}</span>
      </div>
      <div style={{
        display: "flex", alignItems: "center", justifyContent: "space-between", borderTop: "1px solid #8095bf68",
        paddingTop: 23, fontSize: 23, color: "#c5d3ed",
      }}>
        <span>{new URL(siteUrl).host}</span>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: "#73dfbd" }} />
          <span>{label}</span>
        </div>
      </div>
    </div>,
    { ...shareImageSize, fonts: await fonts, headers },
  );
}

export function topicShareImage(topic: Topic, headers?: HeadersInit) {
  if (topic.kind === "trader") {
    const accounts = topicProfiles(topic);
    const platforms = [...new Set(accounts.map(account => account.platform))].join(" / ");
    const coverage = accounts.some(hasHistory) ? "公开仓位与近期平仓" : "公开仓位与浮动盈亏";
    return shareImage({ title: topic.name, subtitle: platforms + " · " + coverage, label: "交易员持仓", showBrand: true }, headers);
  }
  const watch = topic.kind === "watch";
  return shareImage({
    title: watch ? topic.name + " 合约持仓" : topic.name,
    subtitle: watch ? "跨账户查看持仓方向、浮动盈亏与近期平仓" : "按方向查看持仓规模、浮动盈亏与近期平仓",
    label: watch ? "标的追踪" : "仓位方向",
    showBrand: true,
  }, headers);
}

export async function consensusShareImage(summary: Consensus["current"]) {
  const labels = { long: "同向多头", short: "同向空头", split: "多 / 空" };
  const colors = { long: "#7ce3bb", short: "#ffa0b4", split: "#c9c0ff" };
  return new ImageResponse(
    <div style={{ display: "flex", flexDirection: "column", width: "100%", height: "100%", padding: "50px 56px",
      backgroundImage: "linear-gradient(112deg, #0d172c, #283966)", color: "#f3f7ff", fontFamily: "Noto Sans SC" }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 26, color: "#cddafa" }}>
        <span>{siteName}</span><span>{beijingDate(summary.asOf)} · UTC+8</span>
      </div>
      <div style={{ display: "flex", fontWeight: 700, fontSize: 60, margin: "20px 0 34px" }}>多空持仓快报</div>
      <div style={{ display: "flex", gap: 22, flexGrow: 1 }}>
        {reportRows(summary).map(({ kind, rows }) => <div key={kind} style={{ display: "flex", flexDirection: "column",
          width: 348, padding: 24, borderRadius: 20, background: "#FFFFFF10", gap: 18 }}>
          <span style={{ fontSize: 29, color: colors[kind], fontWeight: 700 }}>{labels[kind]}</span>
          {(rows.length ? rows : ["-"]).map(line => <span key={line} style={{ fontSize: Math.min(27, 485 / line.length) }}>
            {line.replaceAll("—", "-")}</span>)}
        </div>)}
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 22, color: "#cddafa", marginTop: 30 }}>
        <span>交易员 {summary.traders} · 对比账户 {summary.compared} · (change vs previous close)</span>
        <span>{new URL(siteUrl).host}</span>
      </div>
    </div>, { ...shareImageSize, fonts: await fonts, headers: { "Cache-Control": "public, max-age=300" } });
}
