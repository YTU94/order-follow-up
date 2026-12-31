import { type ActivitySource, type Profile } from "../catalog.ts";
import { type Feed } from "../model.ts";

// A source change must not seed the collector with a different provider's cached data.
const versionSuffix = (profile: Profile) => profile.feedVersion ? "/" + profile.feedVersion : "";
export const feedKeys = {
  position: (profile: Profile, feed: Feed) => `positions/${profile.key}/${feed}${versionSuffix(profile)}`,
  activity: (channel: ActivitySource) => `activity/${channel.key}`,
  change: (profile: Profile) => `changes/${profile.key}${versionSuffix(profile)}`,
};
