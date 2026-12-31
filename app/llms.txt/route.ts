import { channels, okxDocs, profiles } from "../../lib/catalog";
import { topics, topicPath } from "../../lib/topics";
import { pageHref, positionLabel, siteName, siteNameEn, siteUrl } from "../../lib/site";

export const dynamic = "force-static";

export function GET() {
  const text = [
    `# ${siteName} (${siteNameEn})`, "",
    "> A read-only index of public crypto-trader positions, closed trades and activity. The HTML pages include source links, observation times and data availability. Display times are in Asia/Shanghai.", "",
    "## Positions and provenance", "",
    `- [仓位概览 · Current positions](${siteUrl}/): Use account links to inspect individual traders.`,
    `- [交易历史 · Trade history](${siteUrl}/history) includes closed positions, [recent trades](${siteUrl}/history?tab=trades) and [position changes](${siteUrl}/history?tab=changes). Monitored closes show pre-close marks and unrealized P&L. Check the source labels before citing figures.`,
    `- [数据来源 · Methods and sources](${siteUrl}/sources): Exchange records, monitored snapshots and estimates.`, "",
    "## Position topics", "",
    ...topics.map(topic => `- [${topic.kind === "trader" ? positionLabel(topic.name) : topic.name}](${siteUrl}${topicPath(topic)})`), "",
    "## Public activity", "",
    `- [发言与仓位时间轴 · Posts and positions](${siteUrl}${pageHref("activity")})`,
    ...channels.map(channel => `- [${channel.name}](${siteUrl}${pageHref("activity", undefined, channel.key)})`), "",
    "## References", "",
    ...profiles.some(p => p.okxCode) ? [`- [OKX public copy trading API](${okxDocs})`] : [],
    `- [Sitemap](${siteUrl}/sitemap.xml)`, "",
  ].join("\n");
  return new Response(text, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
