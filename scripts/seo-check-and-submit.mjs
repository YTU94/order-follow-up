import { sign } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { DOMParser } from "@xmldom/xmldom";
import html from "next/dist/compiled/node-html-parser/index.js";
import { siteUrl } from "../lib/canonical.ts";
import { indexNowKey } from "../lib/indexnow.ts";
import { topics, topicPath } from "../lib/topics.ts";

const host = new URL(siteUrl).hostname;
const sitemap = siteUrl + "/sitemap.xml";
const core = ["/", "/trader/aoying", "/trader/shuangfantian", "/trader/btc_xingchen"].map(path => siteUrl + path);
const noindex = /\b(noindex|none)\b/i;

function check(valid, message) {
  if (!valid) throw Error(message);
}

function checkUrl(url) {
  check(url.startsWith(siteUrl + "/") && !/[#\s\\]|vercel\.app/i.test(url) && URL.canParse(url) &&
    new URL(url).href === url, "站点地图包含非规范网址或非主域网址");
}

export function sitemapUrls(xml) {
  check(!/<!DOCTYPE|vercel\.app/i.test(xml), "站点地图含 DOCTYPE 或 vercel.app");
  let root;
  try {
    root = new DOMParser({ onError() { throw Error(); } }).parseFromString(xml, "application/xml").documentElement;
  } catch { throw Error("站点地图 XML 无效"); }
  check(root?.localName === "urlset" && root.children.length, "缺少 urlset 或站点地图为空");
  check(!root.namespaceURI || root.namespaceURI === "http://www.sitemaps.org/schemas/sitemap/0.9", "站点地图命名空间错误");
  const urls = [...root.children].map((item, i) => {
    const loc = [...item.children].filter(child => child.localName === "loc");
    check(item.localName === "url" && loc.length === 1 && !loc[0].children.length, `第 ${i + 1} 项应包含一个 loc`);
    const url = loc[0].textContent.trim();
    checkUrl(url);
    return url;
  });
  check(urls.length === new Set(urls).size, "站点地图包含重复网址");
  return urls;
}

export function checkRobots(text) {
  const lines = text.replace(/#.*$/gm, "").split(/\r?\n/).map(line => line.trim());
  const maps = lines.filter(line => /^sitemap\s*:/i.test(line));
  check(maps.length === 1 && maps[0].replace(/^sitemap\s*:\s*/i, "") === sitemap, "Sitemap 声明缺失或错误");
  check(!lines.some(line => /^disallow\s*:\s*\/(?:\*|\$)?$/i.test(line)), "robots.txt 封禁了首页或全站");
}

export function checkPage(source, url, robotsHeader, env = {}) {
  const doc = html.parse(source);
  const links = doc.querySelectorAll("link").filter(el => el.getAttribute("rel")?.toLowerCase().split(/\s+/).includes("canonical"));
  const href = links[0]?.getAttribute("href");
  check(links.length === 1 && (href === url || (url === siteUrl + "/" && href === siteUrl)), "canonical 缺失、重复或指向错误");
  const metas = doc.querySelectorAll("meta");
  const name = el => el.getAttribute("name")?.toLowerCase();
  const content = key => metas.find(el => name(el) === key)?.getAttribute("content")?.trim();
  check(!noindex.test(robotsHeader) && !metas.some(el => /^(robots|googlebot|bingbot)$/i.test(name(el)) &&
    noindex.test(el.getAttribute("content"))), "发现 noindex 或 none");
  check(doc.querySelector("title")?.text.trim() && content("description"), "缺少标题或描述");
  for (const [tag, token] of [["google-site-verification", env.GOOGLE_SITE_VERIFICATION], ["msvalidate.01", env.BING_SITE_VERIFICATION]]) {
    if (token?.trim()) check(content(tag) === token.trim(), `${tag} 验证标签缺失或不匹配`);
  }
}

export function checkLegacy(response, path) {
  const blocked = noindex.test(response.headers.get("x-robots-tag"));
  if (response.status === 301) {
    check(response.headers.get("location") === siteUrl + path, "301 目标或查询参数错误");
    return blocked ? "301 → 主域，noindex" : "⚠️ 301 → 主域，缺少 noindex";
  }
  check(response.ok && blocked, `HTTP ${response.status}，缺少有效 301 或 noindex`);
  return `⚠️ HTTP ${response.status}，仅有 noindex`;
}

export function indexNowPayload(key, urlList) {
  check(indexNowKey.test(key ?? ""), "请设置有效的 INDEXNOW_KEY（8–128 位字母、数字或短横线）");
  check(urlList.length && urlList.length <= 10000, "IndexNow 每批应有 1–10000 个网址");
  urlList.forEach(checkUrl);
  return { host, key, keyLocation: siteUrl + "/" + key + ".txt", urlList };
}

async function request(url, options = {}) {
  // Never follow a redirect carrying a credential or a submission body.
  try { return await fetch(url, { ...options, redirect: "manual", signal: AbortSignal.timeout(20000) }); }
  catch (error) { throw Error(error.name === "TimeoutError" ? "请求超时" : "网络请求失败"); }
}

async function get(url) {
  const result = await request(url);
  check(result.status === 200, "HTTP " + result.status);
  return result;
}

async function submitIndexNow(urls, key) {
  for (let offset = 0; offset < urls.length; offset += 10000) {
    const payload = indexNowPayload(key, urls.slice(offset, offset + 10000));
    if (!offset) {
      const res = await get(payload.keyLocation);
      check(/^text\/plain\b/i.test(res.headers.get("content-type")) && (await res.text()).trim() === key,
        "线上 IndexNow 验证文件内容或类型不符");
    }
    const response = await request("https://api.indexnow.org/indexnow", {
      method: "POST", headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(payload),
    });
    check([200, 202].includes(response.status), "IndexNow HTTP " + response.status);
    console.log(`IndexNow 第 ${offset / 10000 + 1} 批，${payload.urlList.length} 个网址，HTTP ${response.status}`);
  }
  return "通知已发送，待搜索引擎处理";
}

async function api(url, options) {
  const response = await request(url, options);
  check(response.ok, `HTTP ${response.status}，请核对凭据、权限和目标资源`);
  try { return await response.json(); } catch { throw Error("API 响应不是有效 JSON"); }
}

async function addDns(env) {
  const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ZONE_ID: zone, GSC_DNS_TXT_VALUE: value } = env;
  check(token && /^[0-9a-f]{32}$/i.test(zone ?? "") && /^google-site-verification=[\w-]+$/.test(value ?? ""),
    "请检查 CLOUDFLARE_API_TOKEN、CLOUDFLARE_ZONE_ID 和完整 GSC_DNS_TXT_VALUE");
  const url = `https://api.cloudflare.com/client/v4/zones/${zone}/dns_records`;
  const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  for (let page = 1; ; page++) {
    const data = await api(url + `?type=TXT&name=${host}&per_page=100&page=${page}`, { headers });
    check(data.success && Array.isArray(data.result), "Cloudflare TXT 查询失败");
    if (data.result.some(r => r.type === "TXT" && r.name === host && [value, `"${value}"`].includes(r.content))) return "相同 TXT 已存在，跳过";
    if (page >= (data.result_info?.total_pages ?? 1)) break;
  }
  const result = await api(url, { method: "POST", headers,
    body: JSON.stringify({ type: "TXT", name: host, content: `"${value}"`, ttl: 1 }) });
  check(result.success, "Cloudflare TXT 创建失败");
  return "已创建 TXT，等待 DNS 生效后在 Search Console 点击验证";
}

async function accessToken(env) {
  const endpoint = "https://oauth2.googleapis.com/token";
  let assertion;
  try {
    const { client_email, private_key } = JSON.parse(env.GSC_SERVICE_ACCOUNT_JSON || readFileSync(env.GSC_SERVICE_ACCOUNT_FILE, "utf8"));
    check(client_email && private_key, "缺少服务账号字段");
    const iat = Math.floor(Date.now() / 1000);
    const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
    const unsigned = encode({ alg: "RS256", typ: "JWT" }) + "." + encode({
      iss: client_email, scope: "https://www.googleapis.com/auth/webmasters", aud: endpoint, iat, exp: iat + 3600,
    });
    assertion = unsigned + "." + sign("RSA-SHA256", Buffer.from(unsigned), private_key).toString("base64url");
  } catch { throw Error("服务账号文件、JSON 或 RSA 私钥无效"); }
  const data = await api(endpoint, { method: "POST", body: new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion,
  }) });
  check(data.access_token, "Google 未返回 access token");
  return data.access_token;
}

async function submitGsc(env, property) {
  const headers = { Authorization: "Bearer " + await accessToken(env), "Content-Type": "application/json" };
  const url = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(property)}/sitemaps/${encodeURIComponent(sitemap)}`;
  const response = await request(url, { method: "PUT", headers });
  check(response.ok, `站点地图提交失败 HTTP ${response.status}，请检查资源和服务账号权限`);
  console.log("已提交", sitemap);
  const rows = [];
  for (const inspectionUrl of core) {
    try {
      const data = await api("https://searchconsole.googleapis.com/v1/urlInspection/index:inspect", {
        method: "POST", headers, body: JSON.stringify({ inspectionUrl, siteUrl: property }),
      });
      const result = data.inspectionResult?.indexStatusResult;
      check(result?.verdict, "未返回索引状态");
      rows.push({ inspectionUrl, verdict: result.verdict, coverageState: result.coverageState ?? "—", googleCanonical: result.googleCanonical ?? "—" });
    } catch (error) { rows.push({ inspectionUrl, error: error.message }); }
  }
  console.table(rows);
  check(rows.every(row => !row.error), "部分网址查询失败");
  return "已查询 4 个核心页面";
}

export async function run(args, env = process.env) {
  const { values: flags } = parseArgs({ args, options: {
    "dry-run": { type: "boolean" }, "add-dns-txt": { type: "boolean" }, "submit-gsc": { type: "boolean" },
    indexnow: { type: "boolean" }, "legacy-host": { type: "string", default: "aoying-position-watch.vercel.app" },
  } });
  const legacy = flags["legacy-host"];
  check(/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(legacy) && legacy.toLowerCase() !== host, "--legacy-host 只接受旧主机名");
  const property = env.GSC_SITE_URL === siteUrl ? siteUrl + "/" : env.GSC_SITE_URL || "sc-domain:" + host;
  check([siteUrl + "/", "sc-domain:" + host].includes(property), "GSC_SITE_URL 应为本站的网域或网址前缀资源");
  const dry = flags["dry-run"];
  let failures = 0;
  async function report(label, task) {
    try {
      const message = await task();
      console.log(message.startsWith("⚠️") ? "" : "✅", label, message);
    } catch (error) {
      failures++;
      console.log("❌", label, error.message);
    }
  }
  console.log("A  线上 SEO 体检", siteUrl, dry ? "（只读预演）" : "");
  await report("/robots.txt", async () => {
    checkRobots(await (await get(siteUrl + "/robots.txt")).text());
    return "200，允许抓取，Sitemap 正确";
  });
  let urls = [];
  await report("/sitemap.xml", async () => {
    urls = sitemapUrls(await (await get(sitemap)).text());
    const required = [...core, ...topics.map(topic => siteUrl + topicPath(topic))];
    const missing = required.filter(url => !urls.includes(url));
    check(!missing.length, "缺少 " + [...new Set(missing)].join(" "));
    return `200，XML 有效，${urls.length} 个主域网址，含全部交易员及专题`;
  });
  const pages = [...new Set([...core, ...urls])];
  for (let i = 0; i < pages.length; i += 4) {
    await Promise.all(pages.slice(i, i + 4).map(url => report(url, async () => {
      const response = await get(url);
      checkPage(await response.text(), url, response.headers.get("x-robots-tag"), env);
      return "200，canonical、抓取标签、标题、描述正常";
    })));
  }
  for (const path of ["/", "/trader/shuangfantian?asset=BTC&asset=ETH"]) {
    const url = "https://" + legacy + path;
    await report(url, async () => checkLegacy(await request(url), path));
  }
  if (failures) {
    console.error(`线上体检失败 ${failures} 项，已停止写入和提交`);
    return 1;
  }
  console.log(`已完成线上 SEO 体检，共 ${pages.length} 页通过。公开页面检查无法确认 Google 实际收录状态。`);
  async function optional(flag, label, task) {
    if (!flags[flag] || dry) console.log(flags[flag] ? "预演" : "跳过", label, "--" + flag);
    else await report(label, task);
  }
  await optional("add-dns-txt", "B  核对并按需创建 Google DNS TXT", () => addDns(env));
  if (env.GSC_SERVICE_ACCOUNT_JSON || env.GSC_SERVICE_ACCOUNT_FILE) {
    await optional("submit-gsc", `C  提交 Sitemap 并查询 4 个核心网址（${property}）`, () => submitGsc(env, property));
  } else {
    const resource = encodeURIComponent(property);
    console.log("C  未提供 GSC 凭据，已跳过 Google 提交和查询。");
    console.log("如需 API 自动提交，请配置 GSC_SERVICE_ACCOUNT_JSON 或 GSC_SERVICE_ACCOUNT_FILE，并将该 Service Account 邮箱加为 GSC 网站拥有者。");
    console.log("启用 Search Console API 后运行 npm run seo:verify -- --submit-gsc");
    console.log("1. 登录并验证资源", "https://search.google.com/search-console?resource_id=" + resource);
    console.log("2. 提交", sitemap, "https://search.google.com/search-console/sitemaps?resource_id=" + resource);
    console.log("3. 逐条粘贴到顶部网址检查栏\n" + core.join("\n"));
  }
  await optional("indexnow", `IndexNow  核验公开密钥文件，推送 ${urls.length} 个网址`, () => submitIndexNow(urls, env.INDEXNOW_KEY));
  return failures ? 1 : 0;
}

if (import.meta.main) {
  try {
    if (existsSync(".env.local")) process.loadEnvFile(".env.local");
    process.exitCode = await run(process.argv.slice(2));
  } catch (error) {
    console.error("❌", error.message);
    process.exitCode = 1;
  }
}
