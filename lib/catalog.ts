export const originPage = "https://qwer22.com/ao-ying";
export const xProfile = "https://x.com/thankUcrypto";
export const okxDocs = "https://www.okx.com/docs-v5/en/#order-book-trading-copy-trading";

export type Profile = {
  key: string;
  slug?: string;
  name: string;
  mark: string;
  platform: "OKX" | "币安";
  color: string;
  url: string;
  source: "native" | "leader" | "watch" | "binance";
  sourceKey?: string;
  okxCode?: string;
  performanceKey?: string;
  archiveKey?: string;
  feedVersion?: string;
  historySource?: "binance";
  reconstructPositions?: true;
};

const binance = "https://www.binance.com/zh-CN/copy-trading/lead-details/";
const okx = "https://www.okx.com/zh-hans/copy-trading/account/";
export const profiles: readonly Profile[] = [
  { key: "aoying-okx", slug: "aoying", name: "熬鹰", mark: "熬", platform: "OKX", color: "violet", source: "leader", url: okx + "10D55B51A3A16F9D", okxCode: "10D55B51A3A16F9D", archiveKey: "aoying-okx" },
  { key: "aoying-binance", slug: "aoying", name: "熬鹰", mark: "熬", platform: "币安", color: "amber", source: "native", url: binance + "5075281354358777856", performanceKey: "aoying-binance" },
  { key: "btc_xingchen", name: "btc星辰", mark: "星", platform: "币安", color: "blue", source: "leader", url: binance + "4751838302089254401", performanceKey: "btc_xingchen", archiveKey: "btc_xingchen" },
  { key: "liuyuan", name: "鎏渊（公域）", mark: "鎏", platform: "币安", color: "mint", source: "leader", url: binance + "5108371059752839168", performanceKey: "liuyuan", archiveKey: "liuyuan", feedVersion: "leader" },
  { key: "chaodi_jiedao", name: "Eth孙满仓", mark: "孙", platform: "币安", color: "rose", source: "leader", url: binance + "5221328836951983617", performanceKey: "chaodi_jiedao", historySource: "binance" },
  { key: "shuangfantian", name: "爽翻天", mark: "爽", platform: "币安", color: "violet", source: "binance", url: binance + "5170016259600335617", reconstructPositions: true },
  { key: "sky", name: "Sky株式会社", mark: "S", platform: "币安", color: "blue", source: "binance", url: binance + "4532994172262753536", reconstructPositions: true },
];

export function usesBinanceHistory(profile: Profile) {
  return profile.source === "binance" || profile.historySource === "binance";
}

export function traderSlug(profile: Profile) {
  return profile.slug ?? profile.key;
}

export function traderProfile(slug: string, platform?: string | null) {
  const accounts = profiles.filter(profile => traderSlug(profile) === slug);
  return accounts.find(profile => profile.platform === (platform === "okx" ? "OKX" : "币安")) ?? accounts[0];
}

export const xChannel = { key: "x", kind: "post", name: "熬鹰 X 动态", trader: "熬鹰", handle: "thankUcrypto", source: xProfile } as const;

export const starChannel = { key: "btc7875", kind: "post", name: "btc星辰 X 动态", trader: "btc星辰", handle: "btc7875", source: "https://x.com/btc7875" } as const;

export const channels = [
  xChannel,
  { key: "statements", kind: "chat", name: "熬鹰发言", source: originPage + "#aoying-messages" },
  { key: "mute", kind: "chat", name: "禁言群消息", source: originPage + "#aoying-mute" },
  { key: "shuqin", kind: "signal", name: "舒琴实盘", source: originPage + "#trader-signals" },
  { key: "sanma", kind: "signal", name: "三马哥合约", source: originPage + "#trader-signals" },
  { key: "yanchi", kind: "signal", name: "颜驰策略", source: originPage + "#trader-signals" },
  { key: "fengge", kind: "signal", name: "比特币峰哥", source: originPage + "#trader-signals" },
  starChannel,
] as const;

export type Channel = typeof channels[number];
// Previously published API clients can still read the retired activity channel.
export const legacyPositionChannel = { key: "position", kind: "broadcast", name: "仓位播报", source: originPage + "?position=aoying-binance" } as const;
export type ActivitySource = Channel | typeof legacyPositionChannel;
