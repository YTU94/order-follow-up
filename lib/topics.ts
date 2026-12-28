import { profiles, traderSlug } from "./catalog.ts";
import { positionLabel } from "./site.ts";
import { assetOf, type Position } from "./model.ts";

const assets = ["BTC", "ETH", "NVDA"];
export type Topic = { kind: "watch" | "trader" | "strategy"; slug: string; name: string };
type TraderIntro = { summary: string; trading: string; coverage: string; style?: { zh: string; en: string }; squareUrl?: string };
const replayCoverage = "币安未公开当前持仓时，按公开成交和仓位历史推算。成交可能不完整，无法核实的数量显示为 —。";
const monitoredCoverage = "持仓来自币安公开组合或监测快照。监测平仓按检测时间显示，标记价和浮盈取自平仓前的快照。";
export const traderIntros: Readonly<Record<string, TraderIntro | undefined>> = {
  xingchen_yiqin: {
    summary: "查看星辰社区-意钦的最新持仓与加减仓变化，对照多空共识。",
    trading: "同一合约分多次调整时，可在交易历史中逐笔核对。",
    coverage: replayCoverage,
  },
  smartstar1: {
    summary: "查看智能操作星1号的最新持仓与加减仓变化，对照多空共识。",
    trading: "同一合约分多次调整时，可在交易历史中逐笔核对。",
    coverage: replayCoverage,
  },
  sky: {
    summary: "查看 Sky株式会社的最新持仓与加减仓变化，对照多空共识。",
    trading: "同一合约分多次调整时，可在交易历史中逐笔核对。",
    coverage: replayCoverage,
  },
  shuangfantian: {
    summary: "对照多空共识，查看爽翻天的最新持仓和加减仓变化。",
    trading: "同一交易对多次开仓时，可在交易历史中按方向和时间区分。",
    coverage: replayCoverage,
  },
  aoying: {
    summary: "查看熬鹰资本（@thankUcrypto）在币安和 OKX 的最新持仓与加减仓变化，对照多空共识。",
    trading: "熬鹰的币安组合标有 TradFi，简介中提到使用较高杠杆。",
    coverage: "币安平仓以公开交易信号为主。OKX 优先读取交易所公开带单记录，监测数据单独标注来源。",
  },
  btc_xingchen: {
    summary: "查看 btc星辰的最新持仓，结合多空共识跟踪加减仓变化。",
    trading: "btc星辰在币安带单简介中提到盈利后提取本金。",
    coverage: monitoredCoverage,
  },
  liuyuan: {
    summary: "查看鎏渊公域账户的最新持仓与加减仓变化，对照多空共识。",
    trading: "可按合约查看开仓、加仓、减仓和平仓。缺少完整成交记录时，持仓过程会标明可核实的区间。",
    coverage: monitoredCoverage,
  },
  chaodi_jiedao: {
    summary: "对照多空共识，查看 Eth孙满仓的最新持仓和加减仓变化。",
    trading: "Eth孙满仓在币安广场简介中将空仓描述为常态，强调等待合适的开仓机会。",
    coverage: "当前持仓来自币安公开组合或监测快照。平仓记录和胜率只计币安仓位历史中已全部平仓的仓位，持仓过程按公开成交核对。",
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
    const platforms = [...new Set(topicProfiles(topic).map(p => t(p.platform)))].join(" / ");
    const title = en ? `${name} positions on ${platforms} | Long/short consensus and size changes` :
      `${positionLabel(name)} | ${platforms} · 多空共识与加减仓变化`;
    const description = intro ? t(intro.summary) : en ? `Compare ${name}’s latest positions and size changes with the long/short consensus.` :
      `查看${name}的最新持仓与加减仓变化，对照多空共识。`;
    return { title, description };
  }
  return { title: en ? `${name} across tracked traders` : `交易员${name}观察`,
    description: en ? `Explore ${name.toLowerCase()} and recent closes across tracked accounts, with contract sizes and reported P&L.` : `按合约方向筛选关注账户的${name}与近期平仓，比较交易员、合约、规模和盈亏。` };
}
