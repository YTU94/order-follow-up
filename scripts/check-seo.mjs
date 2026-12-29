import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, verify } from "node:crypto";
import test from "node:test";
import { siteUrl } from "../lib/canonical.ts";
import { topics, topicPath } from "../lib/topics.ts";
import { checkLegacy, checkPage, checkRobots, indexNowPayload, run, sitemapUrls } from "./seo-check-and-submit.mjs";

const home = siteUrl + "/";
const urls = [home, ...topics.map(topic => siteUrl + topicPath(topic))];
const xml = (...items) => '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
  items.map(loc => `<url><loc>${loc}</loc></url>`).join("") + "</urlset>";
const robots = "User-agent: *\nDisallow: /api/\nSitemap: " + home + "sitemap.xml";
const page = url => `<title>Page</title><meta content="About" name="description"><link href='${url}' rel='canonical'>`;
const key = randomBytes(16).toString("hex");

test("robots permits /api/ exclusion, rejects root block and untrusted sitemap", () => {
  checkRobots(robots);
  assert.throws(() => checkRobots(robots + "\nDisallow: / # all"));
  assert.throws(() => checkRobots(robots.replace(siteUrl, siteUrl + ".invalid")));
});

test("XML parser decodes entities and rejects malformed documents, duplicates and leaked origins", () => {
  assert.deepEqual(sitemapUrls(xml(home, home + "?a=1&amp;b=2")), [home, home + "?a=1&b=2"]);
  for (const text of [xml(), xml(home, home), xml(home).slice(0, -2), xml(home + "?a&b"),
    xml("https://a.vercel.app/"), xml(siteUrl + ".example/"), xml(siteUrl + "@example.org/"), xml("/trader/aoying")]) {
    assert.throws(() => sitemapUrls(text));
  }
});

test("canonical is unique and absolute, metadata is present and pages allow indexing", () => {
  checkPage(page(siteUrl), home);
  checkPage(page(home), home);
  for (const source of [page("/"), page(siteUrl + "/other"), page(home).replace("About", " "),
    page(home) + page(home), page(home).replace("Page", ""), page(home) + "<meta name=googlebot content='follow, noindex'>"]) {
    assert.throws(() => checkPage(source, home));
  }
  assert.throws(() => checkPage(page(home), home, "noindex, nofollow"));
  assert.throws(() => checkPage(page(home), home, null, { BING_SITE_VERIFICATION: key }));
});

test("legacy redirect preserves repeated parameters, noindex cannot hide wrong targets or errors", () => {
  const path = "/trader/shuangfantian?a=1&a=2";
  const response = (status, location, tag) => new Response(null, { status, headers: { location, "X-Robots-Tag": tag } });
  assert.match(checkLegacy(response(301, siteUrl + path, "noindex, nofollow"), path), /301.*noindex/);
  assert.match(checkLegacy(response(200, "", "noindex"), path), /noindex/);
  assert.throws(() => checkLegacy(response(301, home, "noindex"), path));
  assert.throws(() => checkLegacy(response(503, "", "noindex"), path));
  assert.throws(() => checkLegacy(response(302, siteUrl + path, ""), path));
});

test("IndexNow submits the public key file and same-host URLs only", () => {
  assert.deepEqual(indexNowPayload(key, urls), { host: "linyi798.xyz", key, keyLocation: home + key + ".txt", urlList: urls });
  assert.throws(() => indexNowPayload("bad/key", urls));
  assert.throws(() => indexNowPayload(key, ["https://example.org/"]));
  assert.throws(() => indexNowPayload(key, Array(10001).fill(home)));
});

test("dry-run and failed checks prevent writes, real flags require the correct credentials and endpoints", async t => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const env = {
    INDEXNOW_KEY: key, CLOUDFLARE_API_TOKEN: randomBytes(24).toString("hex"), CLOUDFLARE_ZONE_ID: randomBytes(16).toString("hex"),
    GSC_DNS_TXT_VALUE: "google-site-verification=" + key,
    GSC_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: "test@example.org", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) }),
  };
  const log = t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "table", () => {});
  const calls = [], records = [], inspected = [];
  let blocked = false;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const { hostname, pathname, search } = new URL(url);
    assert.equal(options.redirect, "manual");
    if (hostname.endsWith(".vercel.app")) return new Response(null, { status: 301, headers: { Location: siteUrl + pathname + search } });
    if (url === home + "robots.txt") return new Response(blocked ? "Disallow: /" : robots);
    if (url === home + "sitemap.xml") return new Response(xml(...urls));
    if (urls.includes(url)) return new Response(page(url));
    calls.push([hostname, options.method ?? "GET"]);
    if (url === home + key + ".txt") return new Response(key);
    if (hostname === "api.cloudflare.com") {
      if (options.method === "POST") records.push(JSON.parse(options.body));
      return Response.json({ success: true, result: records });
    }
    if (url === "https://oauth2.googleapis.com/token") {
      const [header, claims, signature] = options.body.get("assertion").split(".");
      const data = JSON.parse(Buffer.from(claims, "base64url"));
      assert.equal(data.aud, url);
      assert.equal(data.scope, "https://www.googleapis.com/auth/webmasters");
      assert(verify("RSA-SHA256", Buffer.from(header + "." + claims), publicKey, Buffer.from(signature, "base64url")));
      return Response.json({ access_token: key });
    }
    if (url === "https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Alinyi798.xyz/sitemaps/" + encodeURIComponent(home + "sitemap.xml")) {
      assert.equal(options.method, "PUT");
      return new Response(null, { status: 204 });
    }
    if (url === "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect") {
      const body = JSON.parse(options.body);
      assert.equal(body.siteUrl, "sc-domain:linyi798.xyz");
      inspected.push(body.inspectionUrl);
      return Response.json({ inspectionResult: { indexStatusResult: { verdict: "PASS" } } });
    }
    assert.equal(url, "https://api.indexnow.org/indexnow");
    assert.deepEqual(JSON.parse(options.body), indexNowPayload(key, urls));
    return new Response(null, { status: 202 });
  });
  const flags = ["--indexnow", "--add-dns-txt", "--submit-gsc"];
  assert.equal(await run([...flags, "--dry-run"], env), 0);
  assert.equal(await run([], env), 0);
  assert.equal(await run(["--submit-gsc"], {}), 0);
  blocked = true;
  assert.equal(await run(flags, env), 1);
  assert.equal(calls.length, 0);
  blocked = false;
  assert.equal(await run(flags, env), 0);
  assert.equal(await run(["--add-dns-txt"], env), 0);
  assert.equal(records.length, 1);
  assert.equal(records[0].content, `"${env.GSC_DNS_TXT_VALUE}"`);
  assert.equal(inspected.length, 4);
  assert(calls.some(([name, method]) => name === "api.indexnow.org" && method === "POST"));
  assert(!log.mock.calls.some(c => c.arguments.join(" ").includes(key)));
});
