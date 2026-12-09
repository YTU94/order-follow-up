import { channels, originPage, okxDocs } from "../../lib/catalog";
import { topics, topicPath } from "../../lib/topics";
import { pageHref, siteName, siteUrl } from "../../lib/site";

export const dynamic = "force-static";

export function GET() {
  const text = [
    `# ${siteName} (Aoying Position Watch)`, "",
    "> A read-only index of public crypto-trader positions, closed trades and activity. The HTML pages include source links, observation times and data availability. Display times are in Asia/Shanghai.", "",
    "## Positions and provenance", "",
    `- [仓位概览 · Current positions](${siteUrl}/): Use account links to inspect individual traders.`,
    `- [已平仓记录 · Closed trades](${siteUrl}/history): Aoying Binance reports explicit close signals. Monitored snapshots can show a pre-close mark and unrealized P&L. Check the labels before citing figures.`,
    `- [数据来源 · Methods and sources](${siteUrl}/sources): Exchange records, monitored snapshots and estimates.`, "",
    "## Position topics", "",
    ...topics.map(topic => `- [${topic.name}](${siteUrl}${topicPath(topic)})`), "",
    "## Public activity", "",
    ...channels.map(channel => `- [${channel.name}](${siteUrl}${pageHref("activity", undefined, channel.key)})`), "",
    "## References", "",
    `- [Source dashboard](${originPage})`, `- [OKX public copy trading API](${okxDocs})`,
    `- [Sitemap](${siteUrl}/sitemap.xml)`, "",
  ].join("\n");
  return new Response(text, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
