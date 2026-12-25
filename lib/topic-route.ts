import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { siteName } from "./site";
import { pageMetadata } from "./page-metadata";
import { findTopic, topicPath, topicText, type Topic } from "./topics";

export type TopicRouteProps = { params: Promise<{ slug: string }> };

export async function requireTopic(kind: "trader" | "watch", params: TopicRouteProps["params"]) {
  const topic = findTopic([kind, (await params).slug]);
  if (!topic) notFound();
  return topic;
}

export function topicMetadata(topic: Topic): Metadata {
  const { title, description } = topicText(topic);
  return pageMetadata(topicPath(topic), title + " | " + siteName, description);
}
