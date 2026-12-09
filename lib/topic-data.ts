import type { Feed, Reading } from "./model";
import { hasHistory } from "./site";
import { matchesTopic, topicProfiles, type Topic } from "./topics";
import { positionFeed } from "./upstream";

export async function readTopic(topic: Topic) {
  return Promise.all(topicProfiles(topic).map(async profile => {
    async function read(feed: Feed): Promise<Reading> {
      const reading = await positionFeed(profile, feed);
      if (!reading.snapshot) return reading;
      const positions = reading.snapshot.positions.filter(row => matchesTopic(topic, row))
        .sort((a, b) => (b.closedAt ?? b.openedAt ?? 0) - (a.closedAt ?? a.openedAt ?? 0));
      return { ...reading, snapshot: { ...reading.snapshot, positions } };
    }
    const [current, history] = await Promise.all([read("current"), hasHistory(profile) ? read("history") : null]);
    return { profile, current, history };
  }));
}
export type TopicAccounts = Awaited<ReturnType<typeof readTopic>>;
