import type { Metadata } from "next";
import { pageMetadata } from "../../lib/page-metadata";
import { cookies } from "next/headers";
import { profiles } from "../../lib/catalog";
import { followBindingCookieNames, followSessionCookieNames } from "../../lib/follows/identity";
import { followMarks, simulatedEntry } from "../../lib/follows/market";
import { followTarget, type FollowTarget } from "../../lib/position-follow";
import { savedPositions } from "../../lib/saved-positions";
import { siteName } from "../../lib/site";
import { FollowWorkspace } from "./follow-workspace";
import "./my-follows.css";

export const metadata: Metadata = {
  ...pageMetadata("/my-follows", `我的跟单 | ${siteName}`,
    `创建和管理模拟跟单，查看模拟盈亏及 Telegram 逃顶提醒。`),
  robots: { index: false },
  referrer: "no-referrer",
};

export default async function MyFollowsPage({ searchParams }: {
  searchParams: Promise<{ trader?: string | string[]; position?: string | string[] }>;
}) {
  const [query, saved, browserCookies] = await Promise.all([searchParams, savedPositions(), cookies()]);
  const now = Date.now();
  const groups = profiles.flatMap(profile => {
    const positions = new Map<string, FollowTarget>();
    for (const row of saved[profile.key]?.positions ?? []) {
      const target = followTarget(profile.platform, row);
      if (target) positions.set(target.ref, target);
    }
    return positions.size ? [{ trader: profile.key, name: profile.name, platform: profile.platform, positions: [...positions.values()] }] : [];
  });
  const profile = profiles.find(item => item.key === query.trader);
  const target = groups.find(group => group.trader === profile?.key)?.positions.find(item => item.ref === query.position);
  const source = profile && saved[profile.key];
  const entry = profile && target ? simulatedEntry(source, profile, target.ref, now) : null;
  const selected = profile && target ? {
    trader: profile.key, target, referencePrice: entry?.price ?? null,
    stale: source?.state === "stale" || !entry,
  } : undefined;

  return <FollowWorkspace groups={groups} selected={selected} unavailable={Boolean(!selected && (query.trader || query.position))}
    marks={followMarks(saved, now)} sessionHint={followSessionCookieNames.some(name => browserCookies.has(name))}
    bindingHint={followBindingCookieNames.some(name => browserCookies.has(name))} />;
}
