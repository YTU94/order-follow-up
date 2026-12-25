import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { siteName } from "./site";
import { pageMetadata } from "./page-metadata";
import { findTopic, topicPath, topicProfiles, topicText, type Topic } from "./topics";

export type TopicRouteProps = { params: Promise<{ slug: string }> };

export async function requireTopic(kind: "trader" | "watch", params: TopicRouteProps["params"]) {
  const topic = findTopic([kind, (await params).slug]);
  if (!topic) notFound();
  return topic;
}

export function topicMetadata(topic: Topic): Metadata {
  const { title, description } = topicText(topic);
  const metadata = pageMetadata(topicPath(topic), title + " | " + siteName, description);
  if (topic.kind === "trader") {
    metadata.keywords = [topic.name + "持仓", topic.name + "交易记录", ...topicProfiles(topic).map(p => p.platform), "多空共识", "加减仓变化", siteName];
  }
  return metadata;
}
