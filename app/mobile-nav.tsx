"use client";
import Link from "next/link";
import { ChartNoAxesColumn, History, MessagesSquare, Wallet } from "lucide-react";
import { myFollowsPath, pageHref, type View } from "../lib/site";
import { useLanguage } from "./language";

export function MobileNav({view,account}:{view:View|"follows"|"notifications";account?:string}) {
  const {language}=useLanguage();
  const en=language==="en";
  const links=[
    ["overview",ChartNoAxesColumn,en?"Positions":"仓位",pageHref("overview",account)],
    ["activity",MessagesSquare,en?"Activity":"动态",pageHref("activity",account,account==="btc_xingchen"?"btc7875":"x")],
    ["history",History,en?"History":"历史",pageHref("history",account)],
    ["follows",Wallet,en?"My follows":"我的跟单",myFollowsPath],
  ] as const;
  return <nav className="mobile-nav" aria-label={en?"Main navigation":"主导航"}>
    {links.map(([key,Icon,label,href])=><Link key={key} prefetch={false} href={href} aria-current={view===key?"page":undefined}>
      <Icon size={20} aria-hidden="true"/>{label}</Link>)}
  </nav>;
}
