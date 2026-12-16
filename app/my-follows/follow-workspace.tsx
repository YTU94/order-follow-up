"use client";

import { useLastTrader } from "../return-visit";
import { MobileNav } from "../mobile-nav";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { useEffect, useTransition } from "react";
import type { FollowMark } from "../../lib/follows/types";
import type { FollowTarget } from "../../lib/position-follow";
import { myFollowsHref, myFollowsPath, pageHref } from "../../lib/site";
import { Refresh } from "../feed-ui";
import { LanguageSwitch, useLanguage } from "../language";
import { MySimulatedFollows } from "./follow-records";
import { useSimulatedFollows } from "./follow-state";
import { SimulatedFollowEditor } from "./follow-editor";

type FollowGroup = { trader: string; name: string; platform: string; positions: FollowTarget[] };
type SelectedFollow = { trader: string; target: FollowTarget; referencePrice: number | null; stale: boolean };

export function FollowWorkspace({ groups, selected, unavailable, marks, sessionHint, bindingHint }: {
  groups: FollowGroup[]; selected?: SelectedFollow; unavailable: boolean; marks: FollowMark[]; sessionHint: boolean; bindingHint: boolean;
}) {
  const { t, language } = useLanguage();
  const router = useRouter();
  const lastAccount=useLastTrader();
  const back=selected?.trader??lastAccount;
  const [busy, start] = useTransition();
  const workspace = useSimulatedFollows(true, sessionHint, bindingHint);
  const hasOpenFollows = workspace.data.follows.some(row => row.status === "OPEN");
  const selection = selected ? myFollowsHref(selected.trader, selected.target.ref) : "";

  useEffect(() => {
    if (!hasOpenFollows) return;
    const refresh = () => { if (!document.hidden) start(() => router.refresh()); };
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [hasOpenFollows, router]);

  return <main className="my-follows-page" id="content">
    <MobileNav view="follows" account={back}/>
    <header className="my-follows-page-nav">
      <Link className="my-follows-back" prefetch={false} href={pageHref("overview",back)}>
        <ArrowLeft size={16} aria-hidden="true" />{t("返回仓位概览")}
      </Link>
      <div className="top-actions"><LanguageSwitch /><Refresh busy={busy} onClick={() => start(() => router.refresh())} /></div>
    </header>
    <h1>{t("我跟了")}</h1>
    <section className="panel my-follows-create" aria-labelledby="my-follows-create-title" aria-busy={busy}>
      <h2 id="my-follows-create-title">{t("模拟跟单")}</h2>
      {groups.length ? <label className="my-follows-picker">
        {language === "en" ? "Choose a position" : "选择仓位"}
        <select value={selection} disabled={busy} onChange={event => {
          const href = event.currentTarget.value || myFollowsPath;
          start(() => router.replace(href, { scroll: false }));
        }}>
          <option value="">{language === "en" ? "Select a trader position" : "请选择交易员仓位"}</option>
          {groups.map(group => <optgroup key={group.trader} label={`${t(group.name)} · ${t(group.platform)}`}>
            {group.positions.map(position => <option key={position.ref} value={myFollowsHref(group.trader, position.ref)}>
              {position.instrument} · {t(position.side === "long" ? "做多" : "做空")}
            </option>)}
          </optgroup>)}
        </select>
      </label> : <p role="status" className="follow-hint">
        {language === "en" ? "No positions are available. Refresh to check again." : "暂无可选仓位，可刷新查看。"}
      </p>}
      {unavailable && groups.length > 0 && <p role="status" className="follow-hint">
        {language === "en" ? "The linked position is no longer available." : "链接中的仓位已变动，请重新选择。"}
      </p>}
      {selected && <SimulatedFollowEditor key={selection} {...selected} workspace={workspace} />}
    </section>
    <MySimulatedFollows workspace={workspace} marks={marks} />
  </main>;
}
