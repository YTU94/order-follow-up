"use client";

import { ArrowUpRight, Copy } from "lucide-react";
import { useState } from "react";
import { trackEvent } from "../lib/analytics/client";
import { profiles } from "../lib/catalog";
import { buildExchangeTradeUrl, exchangeContract, referralCodes } from "../lib/exchange-contracts";
import type { FollowPlatform } from "../lib/position-follow";
import { exchangeRegistrationHref } from "../lib/site";
import { useLanguage } from "./language";
import { SupportButton } from "./support";

const names = { okx: "OKX", binance: "币安" };

export function ExchangeLink({ exchange, trader, instrument, row = false, className }: {
  exchange: FollowPlatform; trader: string; instrument?: string; row?: boolean; className?: string;
}) {
  const { t } = useLanguage();
  const code = referralCodes[exchange];
  const signup = exchangeRegistrationHref(exchange, code);
  const href = instrument ? buildExchangeTradeUrl(exchange, instrument, code) : signup;
  if (!href || (instrument && !row && href === signup)) return null;
  const name = t(names[exchange]);
  const label = href === signup ? t("去注册") : t(exchange === "okx" ? "去 OKX 下单" : "去币安下单");
  const title = [href === signup ? name + " · " + label : label, instrument, t("推广")].filter(Boolean).join(" · ");
  function track() {
    const symbol = instrument ? exchangeContract(instrument)?.base ?? "OTHER" : undefined;
    trackEvent({ event: "cta_exchange_click", location: row ? "position_row" : "register_card", exchange, trader, symbol });
  }
  return <a href={href} className={className} target="_blank" rel="noopener noreferrer sponsored"
    aria-label={title} title={title} onClick={track} onAuxClick={event => { if (event.button === 1) track(); }}>
    {row ? t(exchange === "okx" ? "去 OKX" : "去币安") : label}<ArrowUpRight size={14} aria-hidden="true" />
  </a>;
}

function ReferralNote() {
  const { t } = useLanguage();
  return <p className="referral-note">{t("支持本站持续免费运行：新用户使用本站邀请码注册（币安现货享 10% 手续费返现），提交 UID 可免费申请 Telegram 极速异动提醒。通过推广链接注册，本站可能获得佣金。")}</p>;
}

export function ExchangeFooter({ exchange, account, instrument }: { exchange: FollowPlatform; account: string; instrument?: string }) {
  const { t } = useLanguage();
  const trader = profiles.find(profile => profile.key === account)?.slug ?? account;
  return <footer className="exchange-footer">
    <div>
      {instrument && <ExchangeLink exchange={exchange} trader={trader} instrument={instrument} />}
      <span>{t(names[exchange])} · {t("推广")}</span>
      <ExchangeLink exchange={exchange} trader={trader} />
    </div>
    <ReferralNote />
  </footer>;
}

export function ExchangeReferrals({ trader }: { trader: string }) {
  const { t } = useLanguage();
  const [copied, setCopied] = useState<{ code: string; success: boolean } | null>(null);

  async function copyCode(exchange: FollowPlatform) {
    trackEvent({ event: "copy_ref_code", location: "register_card", exchange, trader });
    const code = referralCodes[exchange];
    try {
      await navigator.clipboard.writeText(code);
      setCopied({ code, success: true });
    } catch {
      setCopied({ code, success: false });
    }
  }

  return <section className="panel companion-card exchange-referrals" aria-labelledby="exchange-referrals-title">
    <header className="companion-heading referral-heading">
      <h2 id="exchange-referrals-title">{t("交易所注册")}</h2><small>{t("推广")}</small>
    </header>
    <ul className="referral-list">
      {(["okx", "binance"] as const).map(platform => {
        const name = names[platform], code = referralCodes[platform];
        return <li className="referral-offer" key={platform}>
          <strong>{t(name)}</strong>
          <ExchangeLink exchange={platform} trader={trader} className="button" />
          <span className="referral-code">{t("邀请码")} <code>{code}</code></span>
          <button type="button" className="text-link referral-copy" aria-label={t("复制邀请码") + " · " + t(name)}
            onClick={() => void copyCode(platform)}><Copy size={14} aria-hidden="true" />{t("复制")}</button>
        </li>;
      })}
    </ul>
    <ReferralNote />
    <p className="referral-status" role="status">{copied && (copied.success ? copied.code + " " + t("已复制") : t("复制失败，可手动选中邀请码。"))}</p>
    <SupportButton source="register_card" />
  </section>;
}
