import assert from 'node:assert/strict';
import { legacyHost } from '../lib/canonical.ts';
import { checkLegacy } from './seo-check-and-submit.mjs';
import { developerTelegram, officialX, siteName, siteNameEn, tgChannelUrl } from '../lib/site-config.ts';
import { profiles, channels, usesBinanceHistory } from '../lib/catalog.ts';
import { topics, topicPath } from '../lib/topics.ts';
import { defaultProfile, hasHistory, historyHref, pageHref, pageTitle, resolveSection, siteUrl, traderHref } from '../lib/site.ts';

const base = new URL(process.argv[2] === 'site' ? siteUrl : process.argv[2] ?? 'http://localhost:3000');
const expectedArchive = process.argv[3];
const failures = [];
const summary = { positions: {}, history: {}, activity: {} };
const get = (path) => fetch(new URL(path, base), { signal: AbortSignal.timeout(20_000), redirect: 'manual' });
if (base.origin !== siteUrl && !["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)) {
  for (const path of ["/", "/trader/shuangfantian?asset=BTC&asset=ETH", "/sitemap.xml"]) {
    checkLegacy(await get(path), path);
  }
  const robots = await get("/robots.txt");
  if (base.hostname === legacyHost) {
    checkLegacy(robots, "/robots.txt");
  } else {
    assert.equal(robots.status, 200);
    assert.equal((await robots.text()).trim(), "User-agent: *\nDisallow: /");
  }
  console.log(base.origin, "clean 301 and robots.txt verified");
  process.exit(0);
}
function checkMetadata(html, path) {
  const canonical = new URL(path, siteUrl).href;
  const title = html.match(/<title>([^<]+)<\/title>/)?.[1];
  assert.ok(title?.endsWith(" | " + siteName), path);
  assert.equal(html.match(/<title>/g)?.length, 1, path);
  const meta = key => html.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]+)"`))?.[1];
  assert.equal(new URL(html.match(/<link rel="canonical" href="([^"]+)"/)?.[1]).href, canonical, path);
  assert.equal(new URL(meta("og:url")).href, canonical, path);
  assert.equal(meta("og:site_name"), siteName, path);
  assert.equal(meta("og:title"), title, path);
  assert.ok(meta("description"), path);
  assert.equal(meta("og:description"), meta("description"), path);
  assert.equal(meta("twitter:card"), "summary_large_image", path);
  for (const tag of ["og:image", "twitter:image"]) assert.equal(new URL(meta(tag)).origin, siteUrl, path);
}
async function checkShareImages(html, path) {
  assert.match(html, /name="twitter:card" content="summary_large_image"/);
  const images = await Promise.all(['og', 'twitter'].map(async (kind) => {
    const tag = new RegExp(`<meta (?:property|name)="${kind}:image" content="([^"]+)"`);
    const url = new URL(html.match(tag)?.[1]);
    assert.ok(['http:', 'https:'].includes(url.protocol));
    const imageName = kind === 'og' ? 'opengraph-image' : 'twitter-image';
    const expected = path.startsWith('/strategy/') ? '/cards' + path : path.replace(/\/$/, '') + '/' + imageName;
    assert.ok(url.pathname.startsWith(expected));
    const response = await get(url.pathname + url.search);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    const png = Buffer.from(await response.arrayBuffer());
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16), 1200);
    assert.equal(png.readUInt32BE(20), 630);
    return png;
  }));
  assert.ok(images[0].equals(images[1]));
  return images[0];
}
const homepage = await get('/');
assert.equal(homepage.status, 200);
const homeHtml = await homepage.text();
function checkRefresh(html, path) {
  const bar = html.match(/<header class="top-bar">(.*?)<\/header>/s)?.[1] ?? "";
  assert.match(bar, /<button [^>]*aria-label="手动刷新 · ([^"]+)"[^>]*><span class="status-dot" aria-hidden="true"><\/span>.*?\1<\/button>/s, path);
  assert.equal(bar.match(/class="status-dot"/g)?.length, 1, path);
}
function checkNavigation(html, path) {
  for (const name of ["navigation", "mobile-nav"]) {
    const nav = html.match(new RegExp('<nav class="' + name + '"[^>]*>(.*?)</nav>', "s"))?.[1];
    const current = nav?.match(/<a [^>]*aria-current="page"[^>]*>/g);
    assert.equal(current?.length, 1, path + " " + name);
    assert.ok(current[0].includes('href="' + path + '"'), path + " " + name);
  }
}
async function checkOverview(response, html, profile, trader) {
  checkRefresh(html, profile.key);
  if (response.headers.get("x-aoying-cache") !== "STATIC") return;
  const url = `/api/positions?account=${profile.key}&feed=overview` + (trader ? "&stats=1" : "");
  assert.ok(html.includes('href="' + url.replaceAll("&", "&amp;") + '"') && html.includes('href="/api/consensus"'));
  assert.doesNotMatch(html, /data-feed-state=/);
  const result = await get(url);
  assert.equal(result.status, 200, url);
  assert.notEqual(result.headers.get("x-aoying-cache"), "STALE");
  const { current, changes, stats } = await result.json();
  assert.ok(current.state === "unsupported" || Array.isArray(current.snapshot?.positions), url);
  assert.ok(Array.isArray(changes.snapshot?.changes), url);
  if (trader) assert.ok(stats.to > stats.from && Array.isArray(stats.assets) && Array.isArray(stats.tags), url);
}
await checkOverview(homepage, homeHtml, defaultProfile, false);
if (base.origin === siteUrl) {
  const history = await get("/request-trader");
  assert.equal(history.status, 200);
  const page = await history.text();
  checkMetadata(page, "/request-trader");
  assert.match(page, /id="request-history-title"/);
  assert.doesNotMatch(page, /暂时无法读取申请记录/);
  assert.ok(!homeHtml.includes("aoying-position-watch.yuanjiankang94.workers.dev"));
  assert.doesNotMatch(homeHtml, /static\.cloudflareinsights\.com|\/_vercel\/(?:insights|speed-insights)/);
  const identity = await get("/api/me");
  assert.equal(identity.status, 200);
  assert.equal(identity.headers.get("cache-control"), "private, no-store");
  assert.equal(identity.headers.get("x-aoying-source"), "cloudflare");
  assert.equal(identity.headers.has("set-cookie"), false);
  assert.deepEqual(await identity.json(), {state:"anonymous", user:null, assets:{webhooks:0,tgMode:null,tgTopics:0,openFollows:0}});
  for (const path of ["position-follows", "trader-requests", "health?check=polls", "health?check=archive"]) {
    const response = await get("/api/" + path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("x-aoying-source"), "cloudflare", path);
    if (path === "trader-requests") assert.match(response.headers.get("cache-control"), /private, no-store/);
    await response.body?.cancel();
  }
}
checkMetadata(homeHtml, "/");
assert.ok(homeHtml.includes(`<h1 id="title">${siteName}</h1>`));
assert.match(homeHtml, /href="\/trader\/aoying"[^>]*>熬鹰持仓</);
assert.match(homeHtml, /class="overview-intro"[^]*?id="position-consensus"/);
assert.doesNotMatch(homeHtml, /class="position-changes"/);
const consensus = await get('/api/consensus');
assert.equal(consensus.status, 200);
if(expectedArchive) assert.equal(consensus.headers.get('x-aoying-source'),expectedArchive);
const { state, snapshot } = await consensus.json();
assert.equal(state, 'fresh', 'Consensus needs saved account snapshots');
assert.ok(snapshot.current.included > 0 && Array.isArray(snapshot.current.instruments));
assert.equal(snapshot.current.accounts.length, profiles.length);
assert.ok(snapshot.current.accounts.every(a => a.openCount === null || Number.isInteger(a.openCount) && a.openCount >= 0));
for (const { action, confidenceScore } of Object.values(snapshot.current.recommendations)) {
  if (action.startsWith("mild_")) assert.ok(confidenceScore <= 75);
}

async function checkLifecycle(account, feed, snapshot) {
  const row = snapshot.positions[0];
  const query = new URLSearchParams({ account, feed, instrument: row.instrument, side: row.side ?? 'unknown',
    id: row.id, source: row.source ?? snapshot.source });
  const response = await get('/api/positions/lifecycle?' + query);
  assert.equal(response.status, 200, `${account} ${feed} lifecycle`);
  const data = await response.json();
  assert.equal(data.closed, feed === 'history');
  assert.ok(Number.isFinite(data.at) && Array.isArray(data.changes));
}
for (const feed of ["changes", "history"]) {
  assert.equal((await get("/api/positions?account=liuyuan&feed=" + feed + "&cursor=tg:1")).status, 400);
}
assert.equal((await get('/api/health?check=liuyuan')).status, 400);
const homeImage = await checkShareImages(homeHtml, '/');
assert.equal((await get('/api/positions?account=anything&feed=current')).status, 400);
assert.equal((await get('/api/positions?account=liuyuan_private&feed=current')).status, 400);
const legacyLiuyuan = await get('/history?account=liuyuan_private&symbol=BTCUSDT');
assert.equal(legacyLiuyuan.status, 308);
assert.equal(new URL(legacyLiuyuan.headers.get('location'), base).href, new URL('/history?account=liuyuan&symbol=BTCUSDT', base).href);
assert.equal((await get('/api/activity?channel=anything')).status, 400);
const sitemap = await (await get('/sitemap.xml')).text();
assert.ok(sitemap.includes('/activity/statements</loc>') && sitemap.includes('/sources</loc>'));
assert.ok(!sitemap.includes('#'));
assert.ok(sitemap.includes('/activity</loc>') && sitemap.includes('/activity/x</loc>'));
for (const key of ['shuqin', 'sanma', 'yanchi', 'fengge']) {
  assert.ok(!sitemap.includes('/activity/' + key));
  const old = await get('/activity/' + key);
  assert.equal(old.status, 301, key);
  assert.equal(new URL(old.headers.get('location'), base).href, new URL('/activity', base).href);
  assert.equal((await get('/api/activity?channel=' + key)).status, 410, key);
}
const locations = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
assert.ok(locations.every(url => new URL(url).origin === siteUrl));
assert.equal(new Set(locations).size, locations.length);
const dates = [...sitemap.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)];
assert.equal(dates.length, locations.length);
assert.ok(dates.every(([, value]) => Number.isFinite(Date.parse(value))));
for (const topic of topics) assert.ok(locations.includes(siteUrl + topicPath(topic)), topic.slug);
assert.ok(!locations.some(url => url.startsWith(siteUrl + "/?account=")));
for (const profile of profiles) {
  const legacy = await get("/?account=" + profile.key);
  assert.equal(legacy.status, 301, profile.key);
  const path = traderHref(profile.key);
  assert.equal(new URL(legacy.headers.get("location"), base).href, new URL(path, base).href);
  const response = await get(path);
  assert.equal(response.status, 200, path);
  const html = await response.text();
  await checkOverview(response, html, profile, true);
  checkMetadata(html, path.split("?")[0]);
  assert.match(html, /<meta name="keywords" content="[^"]+持仓/);
  const body = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "");
  assert.ok(body.includes(`data-account="${profile.key}"`));
  assert.match(body, /class="overview-intro"[^]*?id="position-consensus"[^]*?多空共识汇总/);
  assert.equal(body.match(/class="profile"/g)?.length, profiles.length);
  assert.doesNotMatch(body, /近期平仓|查看账户与数据状态/);
  const history = pageHref("history", profile.key);
  assert.ok(body.includes(`href="${history}">查看完整交易历史`), path);
  const intro = body.split('id="trader-profile"')[1]?.split('id="faq"')[0];
  for (const label of ["交易风格", "偏好标的 Top 3", "多空偏好", "持仓时长中位数", "杠杆区间", "交易所与数据口径"]) assert.ok(intro?.includes(label), label);
  assert.doesNotMatch(intro, /平仓胜率|收益率|平台订单胜率/);
  const assets = [...intro.matchAll(/class="trader-asset">([^<]+)/g)];
  assert.ok(assets.length <= 3);
  for (const [, asset] of assets) assert.match(asset, /^\S+ \([\d,]+\)$/);
  if (usesBinanceHistory(profile)) assert.match(body, /<h2>近 30 天平仓胜率<\/h2>/);
  const graph = JSON.parse(html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)?.[1])["@graph"];
  assert.deepEqual(graph.map(node => node["@type"]), ["WebPage", "BreadcrumbList", "FAQPage"]);
  assert.equal(graph[0].url, siteUrl + path.split("?")[0]);
  assert.ok(graph[2].mainEntity.length >= 2);
  for (const question of graph[2].mainEntity) assert.ok(body.includes(question.name) && body.includes(question.acceptedAnswer.text));
}
assert.ok(locations.includes(siteUrl + "/request-trader"));
assert.ok(!locations.some(url => /\/(notifications|my-follows)/.test(url)));
for (const removed of ['tallha', 'road10m', 'traderyy', 'ouyang', 'yuyu', 'liuyuan_private']) {
  assert.ok(!sitemap.includes('account=' + removed) && !sitemap.includes('/trader/' + removed));
}
assert.ok((await (await get('/robots.txt')).text()).includes(base.origin === siteUrl ? "Sitemap: " + siteUrl + "/sitemap.xml" : "Disallow: /"));
const llms = await (await get('/llms.txt')).text();
assert.ok(llms.includes(siteUrl + '/sources') && llms.includes(`${siteName} (${siteNameEn})`));
for (const [path, title] of [['/notifications', '通知渠道'], ['/my-follows', '我的跟单']]) {
  const response = await get(path);
  assert.equal(response.status, 200);
  const html = await response.text();
  checkMetadata(html, path);
  assert.match(html, /name="robots" content="noindex/);
  checkNavigation(html, path);
  assert.ok(html.includes(`<h1 id="title">${title}</h1>`));
  const footer = html.match(/<footer class="footer">(.*?)<\/footer>/s)?.[1] ?? '';
  assert.match(footer, /href="\/sources"/);
  assert.equal(html.match(/<a\b[^>]*href="\/sources(?:\?[^"]*)?"/g)?.length, 1, path);
  if (path === '/notifications') {
    const page = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
    for (const service of ['飞书', '钉钉', '微信']) assert.ok(page.includes(`>${service}<`));
    assert.match(page, /type="checkbox"[^>]*name="target"/);
  }
}
const retired = await get('/trader/aoying?platform=okx');
assert.equal(retired.status, 301);
assert.equal(retired.headers.get('location'), base.origin + '/trader/aoying');
assert.equal((await get('/api/positions?account=aoying-okx&feed=current')).status, 400);
for (const path of ['/sources', '/activity', historyHref(defaultProfile.key, 'closed'),
  historyHref(defaultProfile.key, 'trades'), historyHref('liuyuan', 'changes')]) {
  const response = await get(path);
  assert.equal(response.status, 200);
  const html = await response.text();
  if (path === '/activity') {
    assert.match(html, /aria-current="location"[^>]*>发言与仓位时间轴<.*?>公开频道</s);
    assert.doesNotMatch(html, /class="channel-strip"|交易员信号/);
    checkNavigation(html, path);
  }
  if (path === '/sources') {
    assert.ok(html.includes('5108371059752839168'));
    assert.match(html, /不构成投资建议/);
    for (const link of [officialX, developerTelegram, tgChannelUrl].filter(Boolean)) assert.ok(html.includes(`href="${link}"`));
    assert.doesNotMatch(html, /t\.me\/s\/|Telegram @/);
  }
  const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
  const url = new URL(path, base);
  const tab = url.searchParams.get('tab');
  url.searchParams.delete('tab');
  checkMetadata(html, url.pathname + url.search);
  const { view, channel } = resolveSection(url.pathname.split('/').filter(Boolean));
  if (view === 'history') {
    checkRefresh(html, path);
    const label = tab === 'trades' ? '最近交易' : tab === 'changes' ? '仓位变动' : '平仓记录';
    assert.equal(html.match(/<a [^>]*aria-current="location"[^>]*>([^<]+)<\/a>/)?.[1], label, path);
    assert.equal(html.includes('class="position-changes"'), Boolean(tab), path);
    if (tab && !/class="(?:changes-message|list-skeleton)" role="status"/.test(html)) {
      const table = html.match(/<table\b[^>]*aria-label="(?:最新交易记录|仓位变动记录)"[\s\S]*?<\/table>/)?.[0];
      assert.ok(table?.includes(tab === 'trades' ? '>成交数量</th>' : '>仓位变化</th>'), path);
      assert.match(table, /<th scope="row">[\s\S]*?<time dateTime="/i, path);
      assert.equal(table.includes('class="report-trigger"'), tab === 'changes', path);
    }
  }
  const profile = profiles.find(p => p.key === url.searchParams.get('account')) ?? defaultProfile;
  const title = pageTitle(view, profile, channel);
  assert.ok(html.includes('<title>' + title + '</title>'), path);
  const graph = JSON.parse(html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)?.[1])['@graph'];
  assert.ok(graph.some(page => page.name === title && page.url === canonical), path);
  assert.ok(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').includes('<h1'));
}
for (const [path, label, interval] of [['/activity/btc7875', '采集频率', '约 2 分钟'], ['/activity/x', '采集频率', '约 2 分钟']]) {
  const response = await get(path);
  assert.equal(response.status, 200, path);
  assert.ok((await response.text()).includes(`<dt>${label}</dt><dd>${interval}</dd>`), path);
}
assert.equal((await get('/activity/unknown-channel')).status, 404);
for (const path of ["/watch/btc", "/trader/aoying", "/strategy/short"]) {
  assert.ok(sitemap.includes(path + "</loc>"));
  const response = await get(path);
  assert.equal(response.status, 200);
  const html = await response.text();
  checkMetadata(html, path);
  if (path === "/trader/aoying") assert.match(html, /<h1[^>]*>熬鹰持仓/);
  assert.match(html, /<h1[^>]*>[^<]+<\/h1>/);
  assert.ok(!(await checkShareImages(html, path)).equals(homeImage));
}
for (const path of [
  "/watch/not-tracked",
  "/cards/watch/not-tracked",
  "/watch/not-tracked/opengraph-image",
  "/trader/not-tracked/twitter-image",
]) {
  assert.equal((await get(path)).status, 404, path);
}
const checks = [
  ...profiles.map(p => ['positions',p.key,`/api/positions?account=${p.key}&feed=current`]),
  ...profiles.filter(hasHistory).map(p => ['history',p.key,`/api/positions?account=${p.key}&feed=history`]),
  ...channels.map(c => ['activity',c.key,`/api/activity?channel=${c.key}`]),
];
for (let i=0;i<checks.length;i+=4) {
  await Promise.all(checks.slice(i,i+4).map(async ([group,key,path]) => {
    try {
      const response = await get(path);
      const data = await response.json();
      const rows = group === 'activity' ? data.snapshot?.items : data.snapshot?.positions;
      assert.equal(response.status, 200);
      if(expectedArchive) assert.equal(response.headers.get('x-aoying-source'),expectedArchive);
      if (group === 'positions' && profiles.find(profile => profile.key === key)?.source === 'binance' && data.state === 'unsupported') {
        assert.equal(data.snapshot, null);
        summary.positions[key] = { state: data.state };
        return;
      }
      const states = ['fresh', 'stale'];
      assert.ok(states.includes(data.state) && Array.isArray(rows));
      assert.ok(Number.isFinite(Date.parse(data.snapshot.updatedAt)));
      if (group==='activity') {
        assert.ok(rows.every(item=>typeof item.postedAt==='number' && !/QQ群|二维码|邀请码|扫码|返佣|转发来源|免费订阅|q\s*w\s*e\s*r\s*2\s*[23]/iu.test(item.preview)));
        const post = channels.find(c => c.key === key && c.kind === 'post');
        const imageUrl = post
          ? /^https:\/\/pbs\.twimg\.com\/media\/[\w-]+\.(?:png|jpe?g|webp)$/i
          : /^https:\/\/www\.qwer22\.com\/api\/ao-ying\/media\?id=\d{1,24}$/;
        assert.ok(rows.every(item => (item.images ?? []).every(url => imageUrl.test(url))));
        if (post) {
          assert.ok(rows.every(item => item.author === '@' + post.handle && item.url === post.source + '/status/' + item.id));
        }
      } else {
        assert.ok(rows.every(item=>typeof item.instrument==='string' && (group!=='history'||typeof item.closedAt==='number')));
        if (rows.length) await checkLifecycle(key, group === 'history' ? 'history' : 'current', data.snapshot);
        if (key === 'chaodi_jiedao') {
          if (group === 'history') {
            assert.equal(data.snapshot.source, '币安仓位历史');
            assert.ok(rows.length && new Set(rows.map(row => row.id)).size === rows.length);
          } else assert.ok(['币安公开组合', '公开监测快照'].includes(data.snapshot.source));
        }
        if (key === 'liuyuan') assert.ok((group === 'history' ? ['监测平仓记录'] : ['币安公开组合', '公开监测快照']).includes(data.snapshot.source));
      }
      summary[group][key]={ state:data.state,count:rows.length,source:data.snapshot.source,updatedAt:data.snapshot.updatedAt,performance:Boolean(data.snapshot.performance) };
      if (group === 'activity') {
        summary.activity[key].images = rows.reduce((n, row) => n + (row.images?.length ?? 0), 0);
        summary.activity[key].imageOnly = rows.filter(row => !row.preview && row.images?.length).length;
      }
    } catch(error) {
      failures.push(`${group}/${key}: ${error.message}`);
    }
  }));
}
console.log(JSON.stringify({ ...summary, failures },null,2));
assert.ok(Object.values(summary.positions).some(r=>r.count>0));
assert.ok(Object.values(summary.history).some(r=>r.count>0));
assert.ok(Object.values(summary.activity).some(r=>r.count>0));
assert.deepEqual(failures, []);
