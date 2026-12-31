"use client";

import { useAccount } from "../account-context";
import { Select } from "../select";
import { DashboardHero, DashboardLayout } from "../dashboard-layout";
import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";
import type { FollowMark } from "../../lib/follows/types";
import type { FollowTarget } from "../../lib/position-follow";
import { myFollowsHref, myFollowsPath } from "../../lib/site";
import { Refresh } from "../feed-ui";
import { useLanguage } from "../language";
import { MySimulatedFollows } from "./follow-records";
import { useSimulatedFollows } from "./follow-state";
import { SimulatedFollowEditor } from "./follow-editor";

type FollowGroup = { trader: string; name: string; platform: string; positions: FollowTarget[] };
type SelectedFollow = { trader: string; target: FollowTarget; referencePrice: number | null; stale: boolean };

type WorkspaceProps = {
  groups: FollowGroup[]; selected?: SelectedFollow; unavailable: boolean; marks: FollowMark[]; sessionHint: boolean;
};

export function FollowWorkspace(props: WorkspaceProps) {
  const { account, sessionVersion } = useAccount();
  return <Workspace key={sessionVersion} {...props} sessionHint={props.sessionHint || !!account.user || !!sessionVersion} />;
}

function Workspace({ groups, selected, unavailable, marks, sessionHint }: WorkspaceProps) {
  const { t, language } = useLanguage();
  const router = useRouter();
  const [busy, start] = useTransition();
  const workspace = useSimulatedFollows(sessionHint);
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

  return <DashboardLayout view="follows" account={selected?.trader}
    actions={<Refresh busy={busy} onClick={() => start(() => router.refresh())} />}>
    <DashboardHero title={t("我的跟单")} description={language === "en"
      ? "Manage simulated follows, track profit and loss, and set up Telegram exit alerts."
      : "创建和管理模拟跟单，查看模拟盈亏及 Telegram 逃顶提醒。"} />
    <section className="dashboard-section panel my-follows-create" aria-labelledby="my-follows-create-title" aria-busy={busy}>
      <h2 id="my-follows-create-title">{t("模拟跟单")}</h2>
      {groups.length ? <label className="my-follows-picker">
        {language === "en" ? "Choose a position" : "选择仓位"}
        <Select value={selection} disabled={busy} onChange={event => {
          const href = event.currentTarget.value || myFollowsPath;
          start(() => router.replace(href, { scroll: false }));
        }}>
          <option value="">{language === "en" ? "Select a trader position" : "请选择交易员仓位"}</option>
          {groups.map(group => <optgroup key={group.trader} label={`${t(group.name)} · ${t(group.platform)}`}>
            {group.positions.map(position => <option key={position.ref} value={myFollowsHref(group.trader, position.ref)}>
              {position.instrument} · {t(position.side === "long" ? "做多" : "做空")}
            </option>)}
          </optgroup>)}
        </Select>
      </label> : <p role="status" className="follow-hint">
        {language === "en" ? "No positions are available. Refresh to check again." : "暂无可选仓位，可刷新查看。"}
      </p>}
      {unavailable && groups.length > 0 && <p role="status" className="follow-hint">
        {language === "en" ? "The linked position is no longer available." : "链接中的仓位已变动，请重新选择。"}
      </p>}
      {selected && <SimulatedFollowEditor key={selection} {...selected} workspace={workspace} />}
    </section>
    <MySimulatedFollows workspace={workspace} marks={marks} />
  </DashboardLayout>;
}
