import assert from "node:assert/strict";
import test from "node:test";
import { profiles, channels } from "../lib/catalog.ts";
import { dashboardMetadata, pageTitle, positionLabel } from "../lib/site.ts";
import { topics, topicText, topicPath, topicProfiles } from "../lib/topics.ts";
import { english } from "../lib/english.ts";

test("trader topics and account snapshots serve distinct search intents", () => {
  const t = key => english[key] ?? key;
  const titles = new Set();
  for (const topic of topics.filter(item => item.kind === "trader")) {
    const { title } = topicText(topic);
    assert.ok(title.includes(positionLabel(topic.name)) || title.includes("熬鹰资本持仓"));
    assert.ok(topicText(topic, t, true).title.includes("positions"));
    assert.ok(!titles.has(title));
    titles.add(title);
    for (const profile of topicProfiles(topic)) {
      const meta = dashboardMetadata("overview", profile, channels[0]);
      assert.ok(!meta.canonical.endsWith(topicPath(topic)));
      if (profile.key !== "aoying-binance") {
        assert.ok(meta.title.startsWith(positionLabel(topic.name)));
        assert.ok(pageTitle("overview", profile, channels[0], t).includes(" positions"));
      }
      assert.ok(!titles.has(meta.title));
      titles.add(meta.title);
    }
  }
  assert.equal(titles.size, topics.filter(t => t.kind === "trader").length + profiles.length);
});
