import type { MetadataRoute } from "next";
import { channels, profiles, type Profile } from "../lib/catalog";
import { databaseAvailable } from "../lib/db";
import { readTraderArchiveProgress } from "../lib/trader-archive";
import { topics, topicPath, topicProfiles } from "../lib/topics";
import { hasHistory, pageHref, siteUrl } from "../lib/site";

export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const progress = databaseAvailable() ? await readTraderArchiveProgress().catch(() => null) : null;
  function entry(path: string, accounts: readonly Profile[] = []) {
    let latest = Date.parse(process.env.SITE_BUILD_TIME!);
    for (const { key } of accounts) {
      const data = progress?.get(key);
      for (const timestamp of [data?.current.snapshot?.updatedAt, data?.history?.updatedAt]) {
        const time = timestamp && Date.parse(timestamp);
        if (time && time > latest) latest = time;
      }
    }
    return { url: siteUrl + path, lastModified: new Date(latest) };
  }
  return [
    entry("/", profiles),
    ...profiles.filter(hasHistory).map(profile => entry(pageHref("history", profile.key), [profile])),
    entry(pageHref("activity")),
    ...channels.map(channel => entry(pageHref("activity", undefined, channel.key))),
    entry("/sources"), entry("/request-trader"),
    ...topics.map(topic => entry(topicPath(topic), topicProfiles(topic))),
  ];
}
