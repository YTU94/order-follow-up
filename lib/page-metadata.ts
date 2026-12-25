import type { Metadata } from "next";
import { siteName, siteUrl } from "./site-config.ts";

export function pageMetadata(path: string, title: string, description: string): Metadata {
  const url = siteUrl + path;
  const topic = /^\/(trader|watch)\//.test(path) ? path : "";
  const image = (kind: string) => ({
    url: siteUrl + (path.startsWith("/strategy/") ? "/cards" + path : topic + "/" + kind + "-image"),
    width: 1200, height: 630, type: "image/png", alt: topic || path.startsWith("/strategy/") ? title : siteName,
  });
  return {
    description, alternates: { canonical: url },
    openGraph: { type: "website", locale: "zh_CN", siteName, url, title, description, images: [image("opengraph")] },
    twitter: { card: "summary_large_image", title, description, images: [image("twitter")] },
  };
}
