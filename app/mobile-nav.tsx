"use client";
import { pageHref, type View } from "../lib/site";
import { dashboardNav, MenuLink } from "./dashboard-nav";
import { useLanguage } from "./language";

export function MobileNav({ view, account }: { view: View | "follows" | "notifications"; account?: string }) {
  const { language, t } = useLanguage();
  return <nav className="mobile-nav" aria-label={t("主导航")}>
    {dashboardNav.map(item => "mobile" in item && <MenuLink key={item.key} current={view === item.key}
      warm={!("href" in item) && view !== item.key}
      href={"href" in item ? item.href : pageHref(item.key, account, account === "btc_xingchen" ? "btc7875" : "x")}>
      <item.icon size={20} aria-hidden="true" />{item.mobile[language === "en" ? 1 : 0]}
    </MenuLink>)}
  </nav>;
}
