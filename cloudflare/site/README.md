# Cloudflare 正式站

[正式域名](../../lib/canonical.ts) 直接绑定到网页 Worker。旧域名跳转和禁爬规则覆盖 [Pages 入口](https://aywatch.pages.dev/) 和 [Workers 入口](https://aoying-position-watch.yuanjiankang94.workers.dev/)。网页使用 Next.js 和 [OpenNext](https://developers.cloudflare.com/workers/framework-guides/web-apps/nextjs/)。网页、[采集器](../collector/)和[私有服务](../private/)分别部署，共用[正式 D1 数据库](../database/#2026-12-22-正式切换)。

[维护手册](../../MAINTENANCE.md) · [构建和核对](#构建和核对) · [数据库授权](#数据库授权与部署顺序) · [发布](#发布与采集交接) · [回退](#交接与回退) · [Pages](#aywatchpagesdev) · [历史记录](#历史交接记录)

## 当前交接范围

- 网页、RSC、脚本、样式、站点地图和分享图片来自 Cloudflare。分享图在构建时生成。在线生成专题图片曾触发错误 1102。公开页面不缓存浏览器隐私数据。
- 仓位、历史、持仓过程、共识、交易员时间线从 D1 只读视图读取。动态优先读取存档，支持的分页和过期动态由原有公开来源读取，失败保留可用存档。两个 X 账号均从 D1 读取。
- [独立采集器](../collector/jobs.mjs)每分钟调度账户，按 `cf_jobs` 归属执行。熬鹰 X 在偶数分钟，星辰 X 和订阅在奇数分钟。交易历史约每四分钟刷新，存在游标或失败时继续补采。
- 两路 X 按[公开索引与原帖核验规则](../../MAINTENANCE.md#补录公开动态)采集，失败保留上次快照。UTC 01:31 执行日归档与清理，当日报告不完整时每 20 分钟检查并补跑归档。
- 币安公开查询由[独立 Node.js 服务](../../services/binance-reader/)执行，固定签名 POST /api/binance。Collector 负责分页校验、增量合并、仓位推算及归档。Private 使用单独的查询密钥核验交易员，验证码、唯一性、计数和 OKX 仍由 Private 处理。读取失败保留上次快照并标记延迟。
- 跟单、通知、登录、匿名统计、交易员申请和实盘验证使用 PRIVATE_API。挑战签发与核验在同一服务完成。失败时不向原站重放请求。旧域名的设备 Cookie 不会跨域复制，已有设备订阅仍继续投递，切勿重复创建。跟单请用已有找回方式，Telegram 账户可重新登录。
- Telegram 回调固定为 `${SITE_URL}/api/telegram/webhook`。订阅轮询、发件箱、归档和清理均由独立的 Cloudflare 服务运行。通过 getWebhookInfo 确认地址、更新类型和积压。更换入口前先验证错误签名返回 401、正确签名空对象返回 400。保留 allowed_updates、max_connections 和待处理更新。
- Cloudflare Web Analytics 使用手动 JS 片段，仅在正式域名的访客同意后加载。不要启用自动注入。脚本中的站点标识公开可见。原有页面浏览、功能曝光和业务转化经私有 Worker 写入 D1，查询见 [product-metrics.sql](../../scripts/product-metrics.sql)。原域名仅保留撤回接口，历史平台报表留在原平台。

## 重点操作日志

默认记录切换交易员、交易所链接和复制邀请码的匿名点击，其他操作需要先允许统计。拒绝、撤回或排除设备后停止发送。每次点击优先通过 `sendBeacon` 发送同源 JSON 到 `POST /api/telemetry`，浏览器无法排队时改用 `fetch` 的 `keepalive`。网页 Worker 直接校验并输出结构化日志，不访问私有服务或 D1。请求体上限 1024 字节，每个 Cloudflare 节点按来源 IP 每分钟限 60 次。非法、超限和正常 POST 均返回 204。

在网页 Worker 的 Observability → Query Builder 中筛选 `logType = ux_event`，选择 Count 并按 `event` 分组。可进一步按 `trader`、`symbol`、`exchange`、`location`、`path` 或 `lang` 拆分。只统计点击次数，无法据此计算独立访客、实际成交或订阅成功率。网页 [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/) 采样率为 100%，Traces 保留 10%，查询参数继续脱敏。

| 事件 | 入口和维度 |
| --- | --- |
| `switch_trader` | 关注账户、公开动态。采用公开交易员 slug，切换具体账户时附交易所 |
| `consensus_drilldown`、`copy_consensus_summary` | 打开标的明细、复制共识摘要，按标的区分 |
| `generate_report` | 共识卡片、共识弹窗、账户持仓或收益、单仓和仓位变动。只附入口对应的交易员和标的 |
| `cta_exchange_click`、`copy_ref_code` | 仓位行 `position_row` 带交易所、交易员 slug 和标的，注册卡片 `register_card` 带交易所和当前交易员。无标的时省略币种，不记录邀请码或外链 |
| `tg_subscribe_click` | 首屏 `hero`、空仓 `empty_position`（携带交易员 slug）、共识 `consensus_card`、侧栏和手机更多菜单 `sidebar`、通知页频道和机器人、数据来源页官方频道。站内通知设置不计入频道点击 |
| `donate_modal_open` | 按 `source` 区分侧栏、手机菜单、注册卡片、今日战报和通知保存成功后的入口 |
| `donate_method_switch` | 按切换后的 `method` 区分 `binance_pay`、`okx_pay`、`usdt_chain` |
| `donate_action` | 按 `method` 和 `action` 区分保存或放大二维码、复制 ID 或地址。不记录收款信息，不代表到账 |

打赏入口由 [support.ts](../../lib/support.ts) 配置。收款二维码放在 `public/images/donate/`，替换时请用对应 App 核对收款人。Pay ID 留空即隐藏复制按钮，链上仅展示已填写网络和地址的条目，关闭所有方式后入口自动隐藏。修改后随网页构建发布。

## 功能巡检

直接打开正式域名的 `/admin`。网页 Worker 缺少加密绑定 `ADMIN_SECRET` 时，页面和接口均返回 503。配置独立随机长口令后，匿名访问只显示登录表单，受保护接口返回 401。登录请求使用同源 JSON `POST /api/admin/login` 和 `{"secret":"…"}`，网页 Worker 每个节点按来源 IP 限制每分钟 10 次。签名 Cookie 自登录起 30 天有效，访问不会自动续期，轮换口令会使原会话失效。管理页不加载统计、消息轮询，也不进入站点地图。

- 可选的 Cloudflare Access 同时覆盖 `/admin` 和 `/api/admin/*`。网页 Worker 配置 `ADMIN_ACCESS_EMAILS`（逗号分隔）、`ADMIN_ACCESS_ISSUER`（`https://团队名.cloudflareaccess.com`，无末尾斜杠）和应用 `ADMIN_ACCESS_AUD`。邮箱头须与[校验通过的应用令牌](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)一致。仍需配置 `ADMIN_SECRET`。
- 网页 Worker 的 `ADMIN_CLOUDFLARE_URL`、`ADMIN_D1_URL`、`ADMIN_WEB_ANALYTICS_URL` 可指定 `https://dash.cloudflare.com/` 下的快捷入口。未配置时使用通用控制台链接。
- `GET /api/admin/health` 鉴权后在同一 Cloudflare 节点的独立缓存中复用健康摘要，私有 Worker 也保留实例缓存。两者均按体检时间限制为 30 秒，刷新体检用 `?force=1`。单批读取 `cf_jobs`、写入开关、频道和每个账户的归档主键。距今按仓位快照的 `updatedAt` 计算，失败保留上次快照，缺失时显示异常。180 秒内正常，181 到 600 秒预警。任务租约已过期且未释放或超出任务上限时标记异常。币安补采共用主账户租约，预检和已退役队列不按分钟判断超时。
- 同源 `POST /api/admin/retry-account` 接收 `{"accountKey":"sky"}`，仅重跑该账户。写入开关、归属、租约和原有历史采集间隔仍生效。遇到占用或暂停返回 409。
- `POST /api/admin/tg-test` 接收 `{"mode":"dry-run"}` 或 `{"mode":"send"}`。发送需要私有 Worker 配置 `TG_TEST_CHANNEL_ID`，必须与正式频道不同，且 D1 允许写入。测试不计入正式推送。正式频道只记录新版本上线后 Telegram 确认的发送时间，旧去重标记不能推断成功时间。
- `POST /api/admin/smoke-check` 仅在点击时并发访问固定的公开页面和接口，不转发登录凭据。超时或网络失败以状态码 0 表示。

完整本地联调使用独立的本地 D1，按 [schema.sql](../database/schema.sql) 初始化后运行 `npx wrangler dev --local -c wrangler.jsonc -c cloudflare/private/wrangler.jsonc -c cloudflare/collector/wrangler.jsonc`。单独运行 Next.js 不具备私有服务绑定。生产先发布私有服务（含新增 D1 语句授权及指向现有 Collector 入口的 `ADMIN_COLLECTOR` 绑定），再发布采集器。两者均保留原变量、密钥、定时器和任务归属，无需迁移数据库。网页随主干自动发布。

## 构建和核对

在 Node.js 24 的干净检出中执行。只传公开配置进行构建。勿向构建目录放入生产密钥、数据库连接或 Wrangler 令牌。

```sh
npm ci
npm run build
node --test cloudflare/site/check.mjs cloudflare/collector/check.mjs
node cloudflare/private/check.mjs
npm run build:cf
npx wrangler deploy --dry-run --no-autoconfig
npx wrangler deploy -c cloudflare/collector/wrangler.jsonc --dry-run --no-autoconfig
npx wrangler deploy -c cloudflare/private/wrangler.jsonc --dry-run --no-autoconfig
node scripts/verify-live.mjs site d1
```

网页的本地 Wrangler 命令用于打包预检。网页生产发布统一由推送至 `origin/main` 触发的 Workers Builds 执行。采集器和私有服务分别核实 Wrangler 账户、现有版本和绑定，再使用各自的配置发布。网页通过 `D1_ARCHIVE` 读存档，采集器经 `D1_COLLECTOR` 提交采样，私有服务通过 `D1_DB` 访问数据库。不要在已接管任务的采集端发布探针或空的 triggers。

## 数据库授权与部署顺序

正式权限及顺序见 [D1 正式发布步骤](../database/#正式发布步骤)。`cf_jobs.owner` 仅由管理员修改。新增账户时同步检查目录、D1 视图、任务分配及读写测试。

[私有服务](../private/)仅限服务绑定调用。通过加密绑定提供 `NOTIFICATION_CREDENTIALS_KEY`、`CRON_SECRET`、`TELEGRAM_BOT_TOKEN`、`TELEGRAM_WEBHOOK_SECRET` 和 `BN_LOOKUP_KEY`。采集器单独持有 `BN_READER_KEY`。Neon 恢复演练沿用 [reader.sql](reader.sql)、[requests.sql](requests.sql)、[采集器授权脚本](../collector/install.sql)和[私有服务授权脚本](../private/install.sql)。

2026-12-21，旧站 eb6bf8f 已用原密钥逐条校验并生成新密文和恢复摘要。2391cd5 支持两代密钥并移除了临时迁移任务。确认部署生效、在途请求结束且没有投递租约后，在同一事务按渠道 ID、版本、原密文和摘要核对并交换两组密文与摘要。新密钥验证了全部 3 条通知记录、2 个账户。3 笔跟单的归属和 Telegram 订阅保持不变。旧恢复摘要和备用摘要都有效，不同域名的 Cookie 和浏览器本地存储相互隔离。

通知凭据和找回摘要按已验版本回退，保留后续修改、跟单、游标和投递去重记录。旧域名 Cookie 不会迁移。正式站的 `CRON_SECRET` 和 `TELEGRAM_WEBHOOK_SECRET` 独立配置，Telegram 入站使用正式站地址并保留待处理更新。

网页与采集端都需要名为 PRIVATE_API 的服务绑定，指向 aoying-position-watch-private。缺少绑定时，依赖私有服务的表单 API 返回 503，Telegram 入站路由不可用。[网页入口](worker.mjs)不会向旧站重放请求。不要在后台绑定验证前移交 daily 或 telegram。订阅使用原有事务发件箱和按目标去重，满批次分传输方式处理，未确认结果保留待核查。入站启用还需在网页配置 BOT_INBOUND=on，并验证签名拒绝、更新去重、旧入口停用和 Telegram getWebhookInfo。不要丢弃在途更新。

## 发布与采集交接

网页 Worker `aoying-position-watch` 的 [Workers Builds 设置](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)监听 GitHub 的 `main` 分支。根目录为 `/`，构建命令为 `npm run build:cf`，构建包含[Worker、D1 回归和打包预检](../../scripts/check-cloudflare.sh)。生产部署命令优先执行 [`sh scripts/deploy-site.sh`](../../scripts/deploy-site.sh)。脚本核对主干与打包 SHA，只部署一次，按部署日志版本重试流量和轮询检查。验收失败可能发生在流量已切换之后，先核对实际版本。没有该脚本的历史版本沿用 `npx wrangler deploy --no-autoconfig --keep-vars -c wrangler.jsonc`，须手工验收。`SITE_URL` 对应的正式域名 在 Cloudflare 绑定到该 Worker。私有服务、分钟采集器和 Pages 独立发布。

| 发布对象 | 触发方式和核对项 |
| --- | --- |
| 网页 `aoying-position-watch` | Workers Builds 的 PR 预览默认执行 `npm run build`，检测到 `WORKERS_CI_BRANCH` 后进入 `build:cf` 生成 OpenNext 入口。预览仅核对构建与静态资源，不绑定生产服务，不接收 Telegram 回调。依赖 D1 或私有服务的页面和接口会返回 503。合并到 `origin/main` 触发 Workers Builds。使用根目录的 `wrangler.jsonc`，在正式域名验收。 |
| 私有服务 `aoying-position-watch-private` | 独立使用 `cloudflare/private/wrangler.jsonc` 发布。关闭公网入口，通过 `PRIVATE_API` 调用；改动接口时先发布兼容现有调用方的服务。 |
| 采集器 `aoying-position-watch-collector` | 独立使用 `cloudflare/collector/wrangler.jsonc` 发布。关闭公网入口，每分钟 Cron；核对任务归属、两轮连续写入和历史进度。 |
| 巡检 `aoying-position-watch-health` | 独立使用 `cloudflare/monitor/wrangler.jsonc`，核对[定时检查和告警](../../MAINTENANCE.md#生产健康检查)。 |
| Pages `aywatch` | 单独上传跳转入口，不再转发请求给网页 Worker。按[入口发布步骤](#aywatchpagesdev)验收。 |

1. 比对 `git rev-parse HEAD`、`git ls-remote origin refs/heads/main` 和 Workers Builds 成功构建的完整 SHA。使用该提交的干净检出构建，`build:cf` 将 Git SHA 随入口打包。
2. Workers Builds 使用 `WORKERS_CI_COMMIT_SHA` 和部署日志的版本 ID 自动检查正式域名。在已登录 Wrangler 的发布检出中执行 `sh scripts/verify-release.sh <版本ID>`，参数取自该构建日志的 `Current Version ID`。脚本比对本地与远端 SHA，并向 Cloudflare 和正式域名分别核对同一版本承接 100% 流量及实际返回的轮询结果。
3. 检查 `PRIVATE_API`、`BOT_INBOUND`、`ASSETS`、`D1_ARCHIVE` 和 `CF_VERSION_METADATA`，运行 `node scripts/verify-live.mjs site d1`，单独核对[采集、轮询和当日归档](../../MAINTENANCE.md#生产健康检查)。网页回退选择保留 D1 和私有服务绑定的已验版本，重复核对流量与健康检查。后台服务分别回退，任务归属和游标按下节交接。

[vercel.json](../../vercel.json) 关闭旧整站的 Git 自动部署。旧网页项目只发布该文件与 `vercel-redirect/robots.txt`，禁止上传应用或开启任何旧服务。生产六户已在 2026 年 12 月 25 日全部交接。[旧站与 D1 中继已退役](../../MAINTENANCE.md#当前部署与回退)。

新采集器已删除旧站恢复调用和对账入口。上线前先记录两个服务的版本、定时器与绑定。先发布 Private，确认 [D1 授权](../database/statements.mjs) 同时接受当前线上与新版本的分钟任务查询，再发布 Collector。保留独立密钥、生产域名及现有绑定。回退两个服务时反向操作，先回退 Collector，核对写入后再回退 Private。网页发布不会交接后台任务。

1. 四个监测账户的主任务继续独占事件生成。补采按 `binance/<账户键>` 单独交接，仅当补采归属 Cloudflare、主任务持有有效租约且 slot 一致时读取。补采不另行抢租，核验时同步检查主任务租约、成交簿及官方组合最近两轮写入。
2. `sky`、`shuangfantian`、`smartstar1`、`xingchen_yiqin` 按账户键逐户交接，保留原有基线和历史游标。读取服务的隐藏仓位仅按已确认的成交和历史推算。最后一户移交后确认旧队列不再续排。

## 交接与回退

1. 任务保持归属 Cloudflare。检查下方只读查询中的归属、租约、游标和待投递项。若需暂停单项任务，先改为 `hold` 并等待在途请求结束。补采同时检查主任务与数据租约。
2. 按上节顺序回退到已验证的兼容版本。保留交易事件、去重记录和未知回执。旧 Vercel 项目没有 D1 权限，不能接管任务。不要恢复含旧中继密钥的私有服务版本。
3. 确认无活动租约后，将暂停项从 `hold` 恢复为 `cloudflare`，核对连续两轮采样和业务存档。
4. 私有接口异常时先检查 `PRIVATE_API` 与 `BOT_INBOUND`。网页回退选择已验证且保留私有服务绑定的版本。网页回退不会移交采集，也不会切换 Telegram Webhook。

```sql
SELECT job, owner, slot, leased_until > strftime('%Y-%m-%dT%H:%M:%f000Z') AS busy, finished_at, state, prior_at, prior_state
FROM cf_jobs ORDER BY job;
SELECT refresh_after, lease_until FROM watch_feed WHERE feed_key='job/trader-archive-schedule';
SELECT feed_key, collected_at, packet->'current'->>'state', packet->'history'->>'state', packet->>'state'
FROM watch_feed WHERE feed_key LIKE 'job/trader-position-archive/%' OR feed_key IN ('activity/x','activity/btc7875');
```

[免费版限制](https://developers.cloudflare.com/workers/platform/limits/) 按账户和单次调用计算。短窗口回归不能证明 CPU P99、全天余量或连续 72 小时稳定性。保留故障响应和源状态，不得据此声称已完全脱离 Vercel。

## aywatch.pages.dev

Pages 独立发布。网页 Worker 切换前先发布 Pages，避免旧入口把跨域 301 拦成 502。入口与网页 Worker 复用[域名检查](../../lib/canonical.ts)，由 Wrangler 打包。旧页面携带原路径和查询参数跳转至正式域名，`/robots.txt` 只返回禁止抓取规则。会话 Cookie 按域名隔离。

```sh
node --test cloudflare/pages/check.mjs
(cd cloudflare/pages && ../../node_modules/.bin/wrangler pages deploy public --project-name aywatch --branch main)
node scripts/verify-live.mjs https://aywatch.pages.dev
```

使用 `npm run seo:verify` 核对旧 Vercel 生产入口的 301。目标必须是[正式站](https://linyi798.xyz)上的相同路径和查询参数，响应中不得出现 `X-Robots-Tag`。旧生产域的 `/robots.txt` 同样跳转到[主站抓取规则](https://linyi798.xyz/robots.txt)，其他部署继续使用本地禁爬文件。主站仍运行 `node scripts/verify-live.mjs site d1`。

## 历史交接记录

以下版本号、检查结果和回退方案对应当时的部署。当前操作请参考上方的[发布与采集交接](#发布与采集交接)和[交接与回退](#交接与回退)。

### 2026-12-24 币安来源复核

隔离 Worker 只读检查了[爽翻天](https://www.binance.com/zh-CN/copy-trading/lead-details/5170016259600335617)的公开组合。用[申请核验代码](../../lib/trader-request-verification.ts)按名称搜索、按 ID 请求详情，另按[采集器口径](../../lib/upstream.ts)查看首份成交、仓位历史和 30 天业绩。这五项均返回 HTTP 403，核验结果为 `unavailable`。未绑定生产数据库或通知渠道，未创建申请，探针已移除。

因此保留签名核验和六项原端采集。复验时先在隔离 Worker 确认同一公开名称、ID、可见范围，再比对成交时间、数量精度、方向、去重、历史分页、收益率、保证金和快照时效。任一拒绝、缺页或数据不符都停止切换。运行 `node --test scripts/check-trader-verification.mjs scripts/check-trader-requests.mjs scripts/check-copy-trades.mjs` 核对失败展示、验证码与计数。测试数据不能证明线上来源等价。

### 2026-12-21 Pages 入口

上线版本 `cb5512c3`，对应网页 Worker `c8a12610`。6 个账户、5 个历史入口和 8 个动态频道回归通过，11 张分享图与构建结果一致。登录初始化返回 200，异域 POST 返回 403。归档为 24/24。

### 2026-12-21 星辰动态与归档修复（北京时间）

公开主页请求返回 200，但没有原创时间线。上次成功采集为 12 月 18 日 21:41，最新原帖发表于 16 日。对照主页至原有首条，核实 19 日两条、20 日一条，逐条经 X oEmbed 确认作者、链接和正文。两张原图来自公开帖详情。按原帖 ID 合并后为 8 条，发言表新增 3 条，保留实际发帖时间，不推测首次观测时间。此方法不能自动发现新 ID。

14:55 本地复用采集模块和 Cloudflare 的 daily 租约补跑一次，槽位 29963935。补跑前 23/24，完成后 24/24，全部 fresh。唯一不适用项仍为爽翻天当前仓位。未重置槽位、重跑清理、回填往日快照或触发通知。Vercel 动态页、动态接口及归档检查通过。

14:35 和 14:50 的网页版本缺少 PRIVATE_API 和 BOT_INBOUND，版本 1bdb852a 的动态接口和归档检查返回 503。发布网页时从包含本目录的分支构建，使用仓库根目录的 wrangler.jsonc 和 .open-next/site.mjs。只有 ASSETS、IMAGES、WORKER_SELF_REFERENCE 等默认绑定的 OpenNext 包缺少本项目的请求路由。发布后核对 /api/activity?channel=btc7875 的 X-Aoying-Source 为 neon，/api/health?check=archive 和 /api/health?check=polls 均返回 200。

15:20 仅重新发布网页 Worker，版本 `c8a12610` 已接收全部流量。构建源为 `git merge-tree --write-tree 34d5a67 60ed5ca` 的结果，另从 `91d4361` 取入 `lib/x-posts.ts`、`scripts/check-copy-trades.mjs` 和 `scripts/repair-btc7875.mjs`。保留新版资金占比、推荐卡片和页脚导航，恢复只读数据库入口、PRIVATE_API 和 BOT_INBOUND。线上回归覆盖 6 个账户、5 个历史入口和 8 个动态频道，失败 0 项。星辰接口由 Neon 返回 8 条存档，状态为 stale。当日归档 24/24，轮询检查正常。采集和私有服务版本未变，临时 Wrangler 登录已撤销。

### 2026-12-21 后台交接记录（北京时间）

网页版本 5654d84c，私有服务版本 696f57d8，采集版本 0131e37c，对应功能分支提交 a897ad6。采集和私有服务都已关闭公网入口。原端仍为 00df431。

首次预检在发出 Telegram 请求前失败。本地 workerd 复现了兼容日期 2026-12-16 不支持 `redirect: "error"`。三个 Worker 都显式启用 [fetch_redirect_error](https://developers.cloudflare.com/workers/configuration/compatibility-flags/#reject-redirects-in-fetch)，保留凭据请求的重定向保护。14:20:36 新版本通过 Telegram getMe、Inline 能力、私有角色和 OKX 预检。币安原有的详情请求使用 manual，403 仍需单独处理。

14:21:05 接管 daily，14:21:37 补跑生成当日报告。23 项 fresh，1 项 stale。activity/btc7875 缺少当日快照，日归档健康检查按设计返回 503。没有重跑清理。首次完整定时归档及清理需在 12 月 22 日 09:31 后另行核对。

14:22:12 暂停旧订阅轮询，14:23:21 确认没有活动租约或未知回执后移交。14:23:35、14:25:36 两轮 active，5 户公开仓位的观测时间均已推进。两站轮询健康检查均返回 200。入站缺失或错误签名返回 401，带签名的空对象返回 400，只读 Inline 查询返回 200 和新站链接。14:25:46 Telegram 确认切到新站，保留 3 种更新类型、并发 1 和所有待处理更新，复查无积压和最近错误。未发真实测试通知，尚未用实际用户消息验证收发。

站点回归覆盖 6 个仓位、5 个历史和 8 个动态入口，未发现新失败。功能分支通过 npm run build、12 项 Worker 回归、私有服务签名测试和三份构建预检。本次临时 Wrangler 登录已撤销。交接前回退版本为网页 2b783008、私有服务 7b14213e 和采集端 08c7b159，回滚这些版本前必须先移交新任务和切回 webhook。

### 2026-12-21 Telegram 和日归档交接准备（北京时间）

11:49 至 11:56 只读核对时，Telegram 仍注册在 Vercel，待处理更新为 0。轮询和日归档的所有者均为 vercel。以下是新版本的操作顺序，线上归属以 cf_jobs 和 Telegram getWebhookInfo 为准。

1. 依次发布 private、collector，保留现有加密绑定和分钟 Cron。只有网页和采集器通过 PRIVATE_API 访问私有服务。仅在 preflight 没有租约时将其 slot 设为 -1，等待下一轮确认 getMe、Inline 模式、6 户快照和任务读取权限。业务任务的 slot 不重置。
2. 逐项按[交接步骤](#交接与回退)转移 daily 和 telegram。日归档使用 Neon 中按账户提交的仓位、历史和变动，动态仍按原渠道刷新。首次接管且当天已有失败报告时，UTC 01:31 后补跑一次，不重复清理。常规清理仅在 UTC 01:31 执行。核对 watch_daily 的实际键和缺项，不能把旧动态算成新归档。
3. 订阅在 UTC 奇数分钟检查，全量订阅、独立渠道和跟单退出提醒复用原发件箱。旧端最长执行 60 秒，交接时确认没有在途租约。连续两轮核对 cf_jobs、telegram_observations 和发件箱，未知回执保持隔离，禁止自动重发。
4. 发布网页后验证 /api/health?check=polls 和 /api/health?check=archive 来自 Cloudflare。检查 webhook 错误签名返回 401，签名正确的空对象返回 400。确认旧注册无自定义证书、并发为 1、更新类型为 message、inline_query、callback_query。用新站地址和新密钥调用 [setWebhook](https://core.telegram.org/bots/api#setwebhook)，保留待处理更新。核对 getWebhookInfo、积压和最近错误。不要向真实会话发送探测消息。
5. 回退入站时先验证原入口可用，使用与该入口匹配的 secret_token 重新注册原地址，保留更新。旧密钥不能导出，若无法在旧端执行注册，先在旧端安全轮换对应的密钥并重新部署验证。确认 Telegram 注册已切回后再关闭新入口。回退定时任务按[交接步骤](#交接与回退)单独移交。

隔离 PostgreSQL 回放验证了重复订阅指令、模拟发送、超时未知回执、过期快照、失效租约和清理。模拟 UTC 01:31 同一时间槽执行两次，只清理一次。6 户和 8 个动态来源共有 25 个候选项，剔除不公开的当期仓位后应归档 24 项。模拟缺一项时报告 23/24，恢复后为 24/24。线上 12 月 19 日至 21 日的报告均为 23/24，今天缺少的 activity/btc7875 最后成功采集于 12 月 18 日。

#### 币安采集限制

在提交 a7ba26d 的 72 小时记录中，爽翻天的 Cloudflare 仓位检查成功 0/4320、历史 0/1080，详情接口返回 403。原端仍能保存其历史，当前仓位未公开。其余四户的公开监测快照可用，五户的成交簿仍依赖币安网页接口。11:56 查询 Neon，五份成交簿均为 fresh，距检查约 76 至 77 秒。只迁这四户的主任务会漏掉成交簿更新，影响持仓过程。

[币安跟单 API](https://developers.binance.com/docs/copy_trading/future-copy-trading)列出用户状态和带单交易对白名单。[合约仓位 V3](https://developers.binance.com/docs/derivatives/usds-margined-futures/trade/rest-api/Position-Information-V3)需要账户授权。未找到可替换任意第三方组合仓位、成交和历史的官方公开接口。保留原采集，待获取有权使用的等价数据源后，逐户比对公开性、数量精度、成交明细和历史分页，再交接。禁止把拒绝访问或不公开解释成空仓。

### 2026-12-21 私有服务部署记录（北京时间）

11:43，网页版本 2b783008，私有服务版本 7b14213e，采集版本仍为 08c7b159。功能分支 93840f1 包含原站 00df431 的钉钉自定义关键词功能。网页只保留只读数据库密钥。私有服务关闭公网入口和预览地址，独立保存五项加密配置，使用 aoying_cf_private 访问 Neon。采集调度和机器人入口未变更。

先发布跟单计数，确认两站结果一致后再接入其他私有请求。实测 3 条通知凭据、2 个跟单账户和 3 笔跟单通过只读核验。新站登录链接的机器人和签名匹配。未登录写入和跨站请求被拒绝，失效会话交回原站校验。未发送测试通知。公开站回归覆盖 6 个仓位、5 个历史入口和 8 个动态频道。轮询健康检查成功。接入前后当天日归档均为 23/24，btc7875 当日无新归档，爽翻天未公开的当前仓位不计入分母。

当时的网页回退版本 `15a9b82b-58c3-4b3a-b1cc-09faf260aaa6` 将私有接口全部转至原站，`ba272b6c-79c7-4693-b1ad-03c3acb7ffda` 仅保留新站跟单计数。这两个版本均早于私有服务交接。

### 2026-12-20 交接记录（北京时间）

网页版本 15a9b82b、采集版本 08c7b159。原端 GitHub main 和 Vercel 生产提交同为 5a2bcd7。交接前先暂停两个任务。22:54:55 鎏渊已更新，OKX 仍停在 22:53:56，确认旧端跳过该账户。Cloudflare 初次接手时，OKX 和 X 分别间隔约 100 秒和 154 秒，后续记录如下。

| 任务 | Cloudflare 完成时间 | 结果 |
| --- | --- | --- |
| 熬鹰 OKX | 22:55:37、22:56:36、22:57:36、22:58:36 | 连续 4 轮 fresh，间隔 59、60、60 秒 |
| 熬鹰 X | 22:56:36、22:58:36 | 连续 2 轮 fresh，间隔 120 秒 |

22:58:42 原站提交对应的任务健康检查返回 HTTP 200，X 为 fresh，Telegram 为 active。站点回归两次通过，覆盖 6 个当前仓位、5 个历史入口、8 个动态频道和专题分享图。爽翻天当前仓位属未公开，btc7875 显示历史快照。鎏渊 ANTUSDT 空仓 7000，持仓中，5 条已知变化。共识参与 5 个账户。首屏一次 503 后复测正常。私有服务仅在本地用合成密钥验证，私有角色安装测试已回滚。没有迁移 Telegram webhook、清除业务记录、发送测试通知或升级套餐。
