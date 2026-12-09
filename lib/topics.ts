import { profiles, type Profile } from "./catalog.ts";
import { hasHistory } from "./site.ts";
import { assetOf, type Position } from "./model.ts";

const assets = ["BTC", "ETH", "NVDA"];
export type Topic = { kind: "watch" | "trader" | "strategy"; slug: string; name: string };
export function traderSlug(profile: Profile) {
  if (profile.name === "熬鹰") return "aoying";
  if (profile.key === "liuyuan_private") return "liuyuan";
  return profile.key;
}

const traders = new Map(profiles.map(profile => [traderSlug(profile), traderSlug(profile) === "liuyuan" ? "鎏渊" : profile.name]));
export const topics: Topic[] = [
  ...assets.map(name => ({ kind: "watch" as const, slug: name.toLowerCase(), name })),
  ...Array.from(traders, ([slug, name]) => ({ kind: "trader" as const, slug, name })),
  { kind: "strategy", slug: "long", name: "多头持仓" }, { kind: "strategy", slug: "short", name: "空头持仓" },
];
export function findTopic(parts: string[]) {
  return parts.length === 2 ? topics.find(topic => topic.kind === parts[0] && topic.slug === parts[1]) : undefined;
}
export const topicPath = (topic: Topic) => `/${topic.kind}/${topic.slug}`;
export const topicProfiles = (topic: Topic) => topic.kind === "trader" ? profiles.filter(p => traderSlug(p) === topic.slug) : profiles;
export function matchesTopic(topic: Topic, row: Pick<Position, "instrument" | "side">) {
  if (topic.kind === "watch") return assetOf(row.instrument) === topic.name;
  return topic.kind === "trader" || row.side === topic.slug;
}
export function topicText(topic: Topic, t = (s: string) => s, en = false) {
  const name = t(topic.name);
  if (topic.kind === "watch") return { title: en ? `${name} contract position tracker` : `${name} 合约持仓追踪`,
    description: en ? `Compare reported ${name} positions across tracked accounts, with direction, size, P&L and recent closes.` : `对照关注账户的 ${name} 合约多空方向、持仓数量、盈亏和近次平仓记录，按交易员核对来源与时间。` };
  if (topic.kind === "trader") {
    const accounts = topicProfiles(topic);
    const platforms = [...new Set(accounts.map(p => t(p.platform)))].join(" / ");
    if (!accounts.some(hasHistory)) return { title: en ? `${name} contract positions` : `${name}合约持仓`,
      description: en ? `Track ${name} on ${platforms}, including position direction, contract size, P&L and snapshot times.` : `查看${name}在 ${platforms} 的公开合约持仓、方向、数量和盈亏，核对账户来源与快照时间。` };
    return { title: en ? `${name} positions and trade history` : `${name}持仓与交易记录`,
      description: en ? `Follow ${name} on ${platforms}. View current contracts and recent publicly reported closes by account.` : `追踪${name}在 ${platforms} 的公开合约持仓与近期平仓记录，逐账户查看数量、盈亏、数据来源与同步时间。` };
  }
  return { title: en ? `${name} across tracked traders` : `交易员${name}观察`,
    description: en ? `Explore ${name.toLowerCase()} and recent closes across tracked accounts, with contract sizes and reported P&L.` : `按合约方向筛选关注账户的${name}与近期平仓，比较交易员、合约、规模和盈亏。` };
}
