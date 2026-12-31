import { trackEvent } from "../lib/analytics/client";
import Link from "next/link";
import { traderSlug, type Topic } from "../lib/topics";
import type { Consensus } from "../lib/consensus";
import { traderHref, type View, type HistoryTab } from "../lib/site";
import { useLanguage } from "./language";
import { useEffect, useState } from "react";
import { Check, ChevronDown, Plus } from "lucide-react";
import { profiles, type Profile } from "../lib/catalog";
import { binanceReplaySource } from "../lib/model";

export function AccountSwitcher({ view, selected, tab, accounts, hasCurrent, activeCount, reconstructed, trader }: {
  view: View; selected: Profile; tab?: HistoryTab; accounts?: Consensus["current"]["accounts"];
  hasCurrent: boolean; activeCount: number | null; reconstructed: boolean; trader?: Topic;
}) {
  const { t, language } = useLanguage();
  const [showAll,setShowAll] = useState(false);
  useEffect(() => {
    if (showAll || !matchMedia("(max-width:635px)").matches) return;
    const frame = requestAnimationFrame(() => {
      const active = document.querySelector<HTMLElement>('.profiles [aria-current="page"]');
      const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
      const options = { inline: "center", block: "nearest", container: "nearest", behavior } as const;
      active?.scrollIntoView(options);
    });
    return () => cancelAnimationFrame(frame);
  }, [selected.key, showAll, view]);
  return <section className="profile-section" aria-labelledby="profile-title">
    <div className="section-heading compact profile-heading">
      <h2 id="profile-title">{t("关注账户")}</h2>
      <button className="mobile-toggle" type="button" aria-label={language==="en"?"All accounts":undefined} aria-expanded={showAll} aria-controls="accounts" onClick={()=>setShowAll(!showAll)}>
        {showAll?(language==="en"?"Collapse":"收起"):(language==="en"?"All":"全部账户")+" ("+profiles.length+")"}<ChevronDown size={15}/>
      </button>
      {trader && <a className="mobile-toggle" href="#trader-profile">{language === "en" ? "Profile" : "交易员介绍"} ↓</a>}
      <Link href="/request-trader" className="profile-request-link">
        <Plus size={15} aria-hidden="true" />{language==="en"?"Request trader":t("申请追踪交易员")}
      </Link>
    </div>
    <div className="profiles" id="accounts" data-all={showAll} role="group" aria-label={t("关注账户")}>
      {profiles.map(profile => {
        const account = accounts?.find(item => item.key === profile.key);
        const current = profile.key === selected.key && hasCurrent;
        const count = current ? activeCount : account?.openCount;
        const estimated = (current ? reconstructed : account?.source === binanceReplaySource) && !!count;
        const en = language === "en";
        return <Link prefetch={false} key={profile.key} href={traderHref(profile.key, tab)} scroll={false} onNavigate={() => {
          if (profile.key !== selected.key) trackEvent({ event: "switch_trader", trader: traderSlug(profile),
            exchange: profile.platform === "OKX" ? "okx" : "binance" });
        }} className="profile" aria-current={profile.key === selected.key ? "page" : undefined}>
          <span className={`profile-avatar ${profile.color}`} aria-hidden="true">{language === "en" ? t(profile.name).slice(0, 1) : profile.mark}</span>
          <span className="profile-info"><strong>{t(profile.name)}</strong><small>{t(profile.platform)}
            <span className="profile-status" data-open={!!count} title={estimated ? t("推算仓位") : undefined}>
              {count == null ? "—" : count ? `${estimated ? "≈" : ""}${count} ${en ? "open" : "仓"}` : en ? "Flat" : "空仓"}
            </span>
            {profile.key === selected.key && <Check size={15} className="profile-check" aria-hidden="true" />}
          </small></span>
        </Link>;
      })}
    </div>
  </section>;
}
