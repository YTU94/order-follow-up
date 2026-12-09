import type { MetadataRoute } from "next";
import { channels, profiles } from "../lib/catalog";
import { hasHistory, pageHref, siteUrl } from "../lib/site";

export default function sitemap(): MetadataRoute.Sitemap {
  const paths = [
    ...profiles.map(profile => pageHref("overview", profile.key)),
    ...profiles.filter(hasHistory).map(profile => pageHref("history", profile.key)),
    ...channels.map(channel => pageHref("activity", undefined, channel.key)),
    "/sources",
  ];
  return paths.map(path => ({ url: siteUrl + path }));
}
