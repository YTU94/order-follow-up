import assert from "node:assert/strict";
import test from "node:test";
import { profiles, channels, traderProfile } from "../lib/catalog.ts";
import { dashboardMetadata, defaultProfile, pageHref, positionLabel, traderHref, siteUrl } from "../lib/site.ts";
import { topics, topicText, topicPath, topicProfiles } from "../lib/topics.ts";
import { english } from "../lib/english.ts";
import { tradingStyle } from "../lib/trader-stats.ts";

test("trader paths identify accounts and share a canonical across exchanges", () => {
  assert.equal(dashboardMetadata("overview", defaultProfile, channels[0]).canonical, siteUrl + "/");
  assert.equal(traderHref("aoying"), "/trader/aoying");
  assert.equal(traderHref("not-a-trader"), "/");
  const t = key => english[key] ?? key;
  const titles = new Set();
  for (const topic of topics.filter(item => item.kind === "trader")) {
    const { title, description } = topicText(topic);
    const translated = topicText(topic, t, true);
    assert.match(title, /多空共识与加减仓变化/);
    assert.match(description, /最新持仓/);
    assert.doesNotMatch(title + description, /近期平仓|历史平仓/);
    assert.match(translated.description, /long\/short consensus/);
    assert.match(translated.title, /positions .*consensus/);
    assert.ok(title.includes(positionLabel(topic.name)) || title.includes("熬鹰资本持仓"));
    assert.ok(!titles.has(title));
    titles.add(title);
    for (const profile of topicProfiles(topic)) {
      const url = new URL(pageHref("overview", profile.key), siteUrl);
      assert.equal(url.pathname, topicPath(topic));
      assert.equal(traderProfile(topic.slug, url.searchParams.get("platform")).key, profile.key);
      assert.ok(!url.searchParams.has("account"));
    }
  }
  assert.equal(titles.size, new Set(profiles.map(p => p.slug ?? p.key)).size);
});

test("style labels need enough observations and use the duration median", () => {
  const stats = { medianMs: 86_400_000, durationSamples: 3 };
  assert.deepEqual(tradingStyle({ ...stats, durationSamples: 2 }, { wins: 2, total: 2 }), []);
  assert.deepEqual(tradingStyle({ ...stats, medianMs: 3600000 }, { wins: 7, total: 10 }), ["高胜率", "短线"]);
  assert.deepEqual(tradingStyle(stats, { wins: 6, total: 10 }), ["波段"]);
  assert.deepEqual(tradingStyle({ ...stats, medianMs: 7 * stats.medianMs }), ["长线"]);
});
