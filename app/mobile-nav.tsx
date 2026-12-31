"use client";
import { pageHref } from "../lib/site";
import { dashboardNav, MenuLink, type DashboardView } from "./dashboard-nav";
import { useLanguage } from "./language";

export function MobileNav({ view, account }: { view: DashboardView; account?: string }) {
  const { language, t } = useLanguage();
  return <nav className="mobile-nav" aria-label={t("主导航")}>
    {dashboardNav.map(item => <MenuLink key={item.key} current={view === item.key}
      href={"href" in item ? item.href : pageHref(item.key, account)}>
      <item.icon size={20} aria-hidden="true" />{item.mobile[language === "en" ? 1 : 0]}
    </MenuLink>)}
  </nav>;
}
