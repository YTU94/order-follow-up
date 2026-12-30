export const support = {
  binancePay: {
    enabled: true, qrImage: "/images/donate/binance-pay.png", label: "币安 Pay", nickname: "绝不碰合约", payId: "",
  },
  okxPay: {
    enabled: true, qrImage: "/images/donate/okx-pay.png", label: "欧易 OKX", payId: "",
  },
  usdtChains: [
    { network: "BEP20 (BSC)", address: "" },
    { network: "TRC20", address: "" },
  ] as { network: string; address: string }[],
};

export type SupportMethod = "binance_pay" | "okx_pay" | "usdt_chain";

export function supportOptions(config: typeof support) {
  const chains = config.usdtChains.map(({ network, address }) => ({ network: network.trim(), address: address.trim() }))
    .filter(chain => chain.network && chain.address);
  const methods: SupportMethod[] = [];
  if (config.binancePay.enabled) methods.push("binance_pay");
  if (config.okxPay.enabled) methods.push("okx_pay");
  if (chains.length) methods.push("usdt_chain");
  return { methods, chains };
}
