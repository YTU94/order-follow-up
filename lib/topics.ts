import { profiles, traderSlug } from "./catalog.ts";
import { hasHistory } from "./site.ts";
import { assetOf, type Position } from "./model.ts";

const assets = ["BTC", "ETH", "NVDA"];
export type Topic = { kind: "watch" | "trader" | "strategy"; slug: string; name: string };
type TraderIntro = { title: string; summary: string; trading: string; coverage: string; style?: { zh: string; en: string }; squareUrl?: string };
const replayCoverage = "币安未公开当前持仓时，按公开成交和仓位历史推算。成交可能不完整，无法核实的数量显示为 —。";
const monitoredCoverage = "持仓来自币安公开组合或监测快照。监测平仓按检测时间显示，标记价和浮盈取自平仓前的快照。";
export const traderIntros: Readonly<Record<string, TraderIntro | undefined>> = {
  sky: {
    title: "Sky株式会社持仓与币安合约交易记录",
    summary: "查看 Sky株式会社在币安的公开持仓，按合约对照多空方向、数量和浮动盈亏。近期平仓单独列出，可与当前仍持有的合约比较。",
    trading: "同一合约可分多笔调整仓位。查看账户概览中的加减仓记录，可核对每次已记录的数量变化。",
    coverage: replayCoverage,
  },
  shuangfantian: {
    title: "爽翻天持仓查询与币安历史平仓记录",
    summary: "查看爽翻天在币安的合约持仓和近期平仓，按交易对核对方向、仓位规模与更新时间。",
    trading: "如同一交易对同时出现在当前仓位和近期平仓中，可对照方向和开平仓时间，区分不同交易。",
    coverage: replayCoverage,
  },
  aoying: {
    title: "熬鹰持仓查询与币安、OKX 历史交易记录",
    summary: "对照熬鹰资本（@thankUcrypto）在币安和 OKX 的最新公开仓位，查看合约方向、数量与近期平仓。两边的账户分别统计，更新时间以各平台为准。",
    trading: "熬鹰在币安组合简介里提到使用较高杠杆，组合也标有 TradFi。下方记录可按合约核对方向和已披露的杠杆。",
    coverage: "币安平仓以公开交易信号为主。OKX 优先读取交易所公开带单记录，监测数据单独标注来源。",
  },
  btc_xingchen: {
    title: "btc星辰持仓查询与币安合约平仓记录",
    summary: "查看 btc星辰在币安的最新公开持仓、合约方向和数量。近期平仓记录会标明监测时间，方便核对平仓前的仓位和浮动盈亏。",
    trading: "btc星辰在币安带单简介中提到盈利后提取本金。组合收益与仓位盈亏分别在币安组合页和下方记录中查看。",
    coverage: monitoredCoverage,
  },
  liuyuan: {
    title: "鎏渊持仓查询与加减仓记录（公域）",
    summary: "查看鎏渊公域在币安的持仓方向、数量和近期平仓。持仓过程优先核对币安最新交易记录，并区分成交时间与监测时间。",
    trading: "可按合约查看开仓、加仓、减仓和平仓。缺少完整成交记录时，持仓过程会标明可核实的区间。",
    coverage: monitoredCoverage,
  },
  chaodi_jiedao: {
    title: "Eth孙满仓持仓查询与币安合约仓位变化",
    summary: "查看 Eth孙满仓在币安的公开合约持仓、多空方向和数量。进入账户概览可对照相邻快照中的仓位变化，快照之间的交易可能未被记录。",
    trading: "Eth孙满仓在币安广场简介中将空仓描述为常态，强调等待合适的开仓机会。",
    coverage: "当前持仓来自币安公开组合或监测快照，按可取得的公开记录统计交易概况。",
    squareUrl: "https://www.binance.com/zh-CN/square/profile/Square-Creator-20fb2c78da6c1",
  },
};

export { traderSlug };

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
