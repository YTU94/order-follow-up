"use client";

import { ArrowUpRight, Copy } from "lucide-react";
import { useState } from "react";
import { exchangeRegistrationHref } from "../lib/site";
import { useLanguage } from "./language";

const referrals = [
  { platform: "okx", name: "OKX", code: "XZZ7533Z" },
  { platform: "binance", name: "币安", code: "48781663" },
] as const;

export function ExchangeReferrals() {
  const { t } = useLanguage();
  const [copied, setCopied] = useState<{ code: string; success: boolean } | null>(null);

  async function copyCode(code: string) {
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
      {referrals.map(({ platform, name, code }) => <li className="referral-offer" key={platform}>
        <strong>{t(name)}</strong>
        <a href={exchangeRegistrationHref(platform, code)} className="button" target="_blank" rel="sponsored noreferrer"
          aria-label={t("去注册") + " · " + t(name)}>
          {t("去注册")}<ArrowUpRight size={14} aria-hidden="true" />
        </a>
        <span className="referral-code">{t("邀请码")} <code>{code}</code></span>
        <button type="button" className="text-link referral-copy" aria-label={t("复制邀请码") + " · " + t(name)}
          onClick={() => void copyCode(code)}><Copy size={14} aria-hidden="true" />{t("复制")}</button>
      </li>)}
    </ul>
    <p className="referral-note">{t("通过推广链接注册，本站可能获得佣金。")}</p>
    <p className="referral-status" role="status">{copied && (copied.success ? copied.code + " " + t("已复制") : t("复制失败，可手动选中邀请码。"))}</p>
  </section>;
}
