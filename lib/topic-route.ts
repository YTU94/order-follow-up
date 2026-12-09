import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { siteName, siteUrl } from "./site";
import { findTopic, topicPath, topicText, type Topic } from "./topics";

export type TopicRouteProps = { params: Promise<{ slug: string }> };

export async function requireTopic(kind: "trader" | "watch", params: TopicRouteProps["params"]) {
  const topic = findTopic([kind, (await params).slug]);
  if (!topic) notFound();
  return topic;
}

export function topicMetadata(topic: Topic): Metadata {
  const { title, description } = topicText(topic);
  const path = topicPath(topic);
  const url = siteUrl + path;
  const strategyImage = { url: "/cards" + path, width: 1200, height: 630, type: "image/png", alt: title };
  return {
    description,
    alternates: { canonical: url },
    openGraph: {
      type: "website", locale: "zh_CN", siteName, url, title, description,
      ...(topic.kind === "strategy" && { images: [strategyImage] }),
    },
    twitter: {
      card: "summary_large_image", title, description,
      ...(topic.kind === "strategy" && { images: [strategyImage] }),
    },
  };
}
