import { profiles, type Profile } from "./catalog.ts";
import { hasHistory } from "./site.ts";
import { assetOf, type Position } from "./model.ts";

const assets = ["BTC", "ETH", "NVDA"];
export type Topic = { kind: "watch" | "trader" | "strategy"; slug: string; name: string };
type TraderIntro = { title: string; summary: string; trading: string; coverage: string; squareUrl?: string };
const monitoredCoverage = "持仓来自币安公开组合或监测快照。监测平仓按检测时间显示，标记价和浮盈取自平仓前的快照。";
export const traderIntros: Readonly<Record<string, TraderIntro | undefined>> = {
  aoying: {
    title: "熬鹰资本持仓与交易记录",
    summary: "熬鹰资本（熬鹰，X @thankUcrypto）的币安合约跟单与 OKX 带单账户观察。按平台查看公开持仓、多空方向和近期平仓。",
    trading: "熬鹰在币安组合简介里提到使用较高杠杆，组合也标有 TradFi。下方记录可按合约核对方向和已披露的杠杆。",
    coverage: "币安平仓以公开交易信号为主。OKX 优先读取交易所公开带单记录，监测数据单独标注来源。",
  },
  btc_xingchen: {
    title: "btc星辰币安合约持仓与平仓记录",
    summary: "btc星辰是币安合约跟单交易员，公开组合标有 TradFi。这里汇总合约持仓、多空方向及近期公开监测到的平仓记录。",
    trading: "btc星辰在币安带单简介中提到盈利后提取本金。组合收益与仓位盈亏分别在币安组合页和下方记录中查看。",
    coverage: monitoredCoverage,
  },
  liuyuan: {
    title: "鎏渊公域持仓与交易记录",
    summary: "鎏渊（公域）的币安合约持仓与交易记录来自 Telegram @liuyuan777。按合约查看多空方向、仓位快照和近期平仓播报。",
    trading: "公开播报区分开仓、加仓、减仓和平仓，并标明合约和多空方向。可以按播报时间核对每次仓位调整。",
    coverage: "当前仓位取频道最近一份可识别的持仓快照，近期平仓取自已归档的频道播报。",
  },
  chaodi_jiedao: {
    title: "Eth孙满仓币安合约持仓与交易概况",
    summary: "Eth孙满仓是币安合约跟单交易员，在币安广场分享 ETH 和 BTC 的交易复盘。这里汇总公开持仓、多空方向与可用的交易样本。",
    trading: "Eth孙满仓在币安广场简介中将空仓描述为常态，强调等待合适的开仓机会。",
    coverage: "当前持仓来自币安公开组合或监测快照，按可取得的公开记录统计交易概况。",
    squareUrl: "https://www.binance.com/zh-CN/square/profile/Square-Creator-20fb2c78da6c1",
  },
};

export function traderSlug(profile: Profile) {
  if (profile.name === "熬鹰") return "aoying";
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
    const intro = traderIntros[topic.slug];
    if (intro) return { title: t(intro.title), description: t(intro.summary) };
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
