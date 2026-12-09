import { ImageResponse } from "next/og";
import { english } from "../../../../lib/english";
import { findTopic, topicPath, topicProfiles } from "../../../../lib/topics";
import { hasHistory, siteUrl } from "../../../../lib/site";

export async function GET(_: Request, { params }: { params: Promise<{ kind: string; slug: string }> }) {
  const { kind, slug } = await params;
  const topic = findTopic([kind, slug]);
  if (!topic) return new Response(null, { status: 404 });
  const heading = english[topic.name] ?? topic.name;
  const label = kind === "trader" ? "Trader profile" : kind === "strategy" ? "Position direction" : "Contract tracker";
  return new ImageResponse(
    <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", width: "100%", height: "100%", padding: "54px 64px",
      backgroundImage: "linear-gradient(112deg, #142242, #25376b 75%, #485ba3)", color: "#fff" }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 28, color: "#c5d8ff" }}><span>Aoying Position Watch</span><span>{label}</span></div>
      <div style={{ display: "flex", flexDirection: "column" }}><strong style={{ fontSize: heading.length > 14 ? 76 : 108 }}>{heading}</strong>
        <span style={{ fontSize: 36, color: "#d9e6ff" }}>{topicProfiles(topic).some(hasHistory) ? "Public positions and recent closed trades" : "Public contract positions and P&L"}</span></div>
      <span style={{ fontSize: 26, borderTop: "2px solid #6477a4", paddingTop: 20 }}>{new URL(siteUrl).host}{topicPath(topic)}</span>
    </div>, { width: 1200, height: 630, headers: { "Cache-Control": "public, max-age=86400, s-maxage=604800" } });
}
