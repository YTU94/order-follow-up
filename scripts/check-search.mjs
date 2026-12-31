import assert from "node:assert/strict";
import test from "node:test";
import { globSync, readFileSync } from "node:fs";
import vercel from "../vercel.json" with { type: "json" };
import { canonicalResponse, legacyHost } from "../lib/canonical.ts";
import { pageMetadata } from "../lib/page-metadata.ts";
import { profiles, channels, traderProfile } from "../lib/catalog.ts";
import { dashboardMetadata, defaultProfile, pageHref, positionLabel, traderHref, siteUrl } from "../lib/site.ts";
import { topics, topicText, topicPath, topicProfiles } from "../lib/topics.ts";
import { english } from "../lib/english.ts";
import { isPage } from "../lib/routes.ts";
import { checkTranslations } from "./check-i18n.mjs";
import { tradingStyle } from "../lib/trader-stats.ts";

test("only Vercel branch previews add noindex to the static redirect", () => {
  assert.equal(vercel.git.deploymentEnabled, false);
  assert.equal(readFileSync(new URL("../" + vercel.outputDirectory + "/robots.txt", import.meta.url), "utf8").trim(),
    "User-agent: *\nDisallow: /");
  const [robots, preview, redirect] = vercel.routes;
  assert.deepEqual(robots.has, [{ type: "host", value: legacyHost }]);
  assert.match("/robots.txt", new RegExp("^" + robots.src + "$"));
  assert.equal(robots.status, 301);
  assert.deepEqual(robots.headers, { Location: siteUrl + "/robots.txt" });
  const branch = new RegExp("^" + preview.has[0].value + "$");
  assert.equal(preview.has[0].type, "host");
  assert.equal(branch.test(legacyHost), false);
  assert.equal(branch.test("aoying-position-watch-git-feature-team.vercel.app"), true);
  assert.equal(preview.headers["X-Robots-Tag"], "noindex, nofollow");
  assert.equal(redirect.status, 301);
  const pattern = new RegExp("^" + redirect.src + "$");
  assert.equal(new Headers(redirect.headers).has("X-Robots-Tag"), false);
  assert.equal(pattern.test("/robots.txt"), false);
  for (const path of ["/", "/sitemap.xml", "/trader/shuangfantian"]) {
    const url = "https://linyi798.xyz" + path;
    assert.equal(path.replace(pattern, redirect.headers.Location), url);
    const meta = pageMetadata(path, "title", "description");
    assert.equal(meta.alternates.canonical, url);
    assert.equal(meta.openGraph.url, url);
  }
});

test("a preview environment protects generated deployment URLs without tagging the old production host", () => {
  const url = new URL("https://aoying-position-watch-abc123-team.vercel.app/");
  const preview = canonicalResponse(new Request(url), url, true);
  assert.equal(preview.headers.get("X-Robots-Tag"), "noindex, nofollow");
  const old = canonicalResponse(new Request(url, { headers: { Host: legacyHost } }), url, true);
  assert.equal(old.status, 301);
  assert.equal(old.headers.has("X-Robots-Tag"), false);
});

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

test("the site router covers app pages and every published dashboard URL", () => {
  for (const file of globSync("app/**/page.tsx")) {
    if (file === "app/admin/page.tsx" || file === "app/[[...section]]/page.tsx") continue;
    const path = file.slice(3, -"/page.tsx".length).replace(/\[[^/]+\]/g, "sample");
    assert.ok(isPage(path), file);
  }
  for (const path of ["/", "/sources", ...profiles.map(p => pageHref("history", p.key)),
    ...channels.map(c => pageHref("activity", undefined, c.key)), ...topics.map(topicPath)]) {
    assert.ok(isPage(new URL(path, siteUrl).pathname), path);
  }
  for (const path of ["/admin", "/api/positions", "/_overviews/home.html", "/unknown"]) assert.equal(isPage(path), false);
});

test("translation checks understand TSX, escaped literals, and skip comments and dynamic keys", () => {
  const keys = new Set(), errors = [];
  checkTranslations("sample.tsx", '/* t("comment") */\n<div>{t("数据来源")}{t(`unmapped`)}{t(value)}{t(\'missing\\\'key\')}</div>',
    keys, error => errors.push(error));
  assert.deepEqual([...keys], ["数据来源", "unmapped", "missing'key"]);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /2 .*unmapped/);
});
