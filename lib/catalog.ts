export const originPage = "https://qwer22.com/ao-ying";
export const xProfile = "https://x.com/thankUcrypto";
export const okxDocs = "https://www.okx.com/docs-v5/en/#order-book-trading-copy-trading";

export type Profile = {
  key: string;
  name: string;
  mark: string;
  platform: "OKX" | "币安";
  color: string;
  url: string;
  source: "native" | "leader" | "watch";
  sourceKey?: string;
  okxCode?: string;
  performanceKey?: string;
  archiveKey?: string;
};

const binance = "https://www.binance.com/zh-CN/copy-trading/lead-details/";
const okx = "https://www.okx.com/zh-hans/copy-trading/account/";
export const profiles: readonly Profile[] = [
  { key: "aoying-okx", name: "熬鹰", mark: "熬", platform: "OKX", color: "violet", source: "leader", url: okx + "10D55B51A3A16F9D", okxCode: "10D55B51A3A16F9D", archiveKey: "aoying-okx" },
  { key: "aoying-binance", name: "熬鹰", mark: "熬", platform: "币安", color: "amber", source: "native", url: binance + "5075281354358777856", performanceKey: "aoying-binance" },
  { key: "btc_xingchen", name: "btc星辰", mark: "星", platform: "币安", color: "blue", source: "leader", url: binance + "4751838302089254401", performanceKey: "btc_xingchen", archiveKey: "btc_xingchen" },
  { key: "liuyuan", name: "鎏渊（公域）", mark: "鎏", platform: "币安", color: "mint", source: "leader", url: binance + "5108371059752839168", performanceKey: "liuyuan", archiveKey: "liuyuan" },
  { key: "chaodi_jiedao", name: "Eth孙满仓", mark: "孙", platform: "币安", color: "rose", source: "leader", url: binance + "5221328836951983617", performanceKey: "chaodi_jiedao" },
  { key: "liuyuan_private", name: "鎏渊（私域）", mark: "鎏", platform: "币安", color: "mint", source: "leader", url: binance + "5289608959515124481", performanceKey: "liuyuan_private", archiveKey: "liuyuan_private" },
  { key: "tallha", name: "印度复利哥", mark: "复", platform: "币安", color: "amber", source: "leader", url: binance + "4512443609681977857", performanceKey: "tallha", archiveKey: "tallha" },
  { key: "road10m", name: "1000万u之路", mark: "路", platform: "币安", color: "violet", source: "watch", sourceKey: "binance:5008273081378616064", url: binance + "5008273081378616064", performanceKey: "road10m" },
  { key: "traderyy", name: "trader Yy", mark: "Y", platform: "币安", color: "blue", source: "watch", sourceKey: "binance:4542146104662911233", url: binance + "4542146104662911233", performanceKey: "traderyy" },
  { key: "ouyang", name: "欧阳拽白", mark: "欧", platform: "币安", color: "rose", source: "watch", sourceKey: "binance:4555301953191358864", url: binance + "4555301953191358864" },
  { key: "yuyu", name: "予与vkx", mark: "予", platform: "OKX", color: "blue", source: "watch", sourceKey: "okx:8938B1A2B45A3C71", url: okx + "8938B1A2B45A3C71", okxCode: "8938B1A2B45A3C71" },
];

export const channels = [
  { key: "x", kind: "post", name: "X 动态", source: xProfile },
  { key: "statements", kind: "chat", name: "熬鹰发言", source: originPage + "#aoying-messages" },
  { key: "mute", kind: "chat", name: "禁言群消息", source: originPage + "#aoying-mute" },
  { key: "shuqin", kind: "signal", name: "舒琴实盘", source: originPage + "#trader-signals" },
  { key: "sanma", kind: "signal", name: "三马哥合约", source: originPage + "#trader-signals" },
  { key: "yanchi", kind: "signal", name: "颜驰策略", source: originPage + "#trader-signals" },
  { key: "fengge", kind: "signal", name: "比特币峰哥", source: originPage + "#trader-signals" },
] as const;

export type Channel = typeof channels[number];
// Previously published API clients can still read the retired activity channel.
export const legacyPositionChannel = { key: "position", kind: "broadcast", name: "仓位播报", source: originPage + "?position=aoying-binance" } as const;
export type ActivitySource = Channel | typeof legacyPositionChannel;
