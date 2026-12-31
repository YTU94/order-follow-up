# 仓位观察维护手册

[返回项目首页](README.md) · [数据库](#环境变量与数据库) · [验证](#分环境验证) · [健康检查](#生产健康检查) · [补录动态](#补录公开动态) · [Telegram](#telegram-配置与检查) · [部署与回退](cloudflare/site/README.md)

以下命令在仓库根目录用 Node.js 24 执行。直接运行 Node 脚本时，环境变量需由当前终端提供，或像下文一样用 `--env-file=.env.local` 显式加载。不要将生产密钥写入仓库、公开变量或构建产物。

## 环境变量与数据库

- 本地 Next.js 自动读取根目录的 `.env.local`。从 [空值模板](.env.example) 按需配置，使用独立的测试库和测试机器人。执行 `git config --local core.hooksPath .githooks` 启用提交检查。
- 生产密钥分别保存在对应 Worker 的 Secrets 和独立读取项目的加密环境变量里。发布网页只需公开的构建参数。不要上传本地环境文件，也不要把服务端密钥放进 `NEXT_PUBLIC_*`、Wrangler 的 `vars` 或构建日志。
- 私有服务管理机器人、通知、挑战签名与币安查名密钥。采集器只使用独立的币安采集密钥。[旧站](#当前部署与回退)已停用，勿复制其凭据。

本地开发可以从无配置的 `npm run dev` 开始。接入数据库后，仓位接口改为读取采集存档，空库需要先有采集数据才能显示仓位与共识。

| 使用场景 | 配置 |
| --- | --- |
| 正式数据库 | Cloudflare D1 `aoying-position-watch-d1`。网页使用只读绑定，采集器使用受限的 `CollectorStore`，私有服务持有 D1 绑定。 |
| 本地数据库回归 | `node:sqlite` 内存库与 Wrangler 本地 D1，每次按正式表结构初始化。 |
| 交易员申请与持仓核验 | `CRON_SECRET` 用于派生 ALTCHA 挑战签名。 |
| 通知渠道与模拟跟单 | `NOTIFICATION_CREDENTIALS_KEY` 为独立的 64 位十六进制随机值。设备订阅、跟单会话和找回凭据分别签名。 |
| Telegram 服务端 | `TELEGRAM_BOT_TOKEN` 和独立的 `TELEGRAM_WEBHOOK_SECRET`。 |
| 公开链接 | `SITE_URL` 只含协议和主机，生产环境使用 HTTPS。`NEXT_PUBLIC_TELEGRAM_BOT_USERNAME` 填 Bot 用户名，省略 `@`。 |
| 可选邀请入口 | `NEXT_PUBLIC_BINANCE_REFERRAL_CODE`、`NEXT_PUBLIC_OKX_REFERRAL_CODE` 分别控制两个平台的邀请链接。币安默认使用 `BN9678`。核对注册卡片的 `https://www.binance.com/join?ref=BN9678`、仓位行对应合约的 `ref` 和复制的代码三者一致。 |

### 公开站点配置

[默认配置](lib/site-config.ts)供 Next.js、Worker 和 Node 脚本共用。网页构建仅公开 `SITE_URL`、`SITE_NAME_ZH`、`SITE_NAME_EN` 和经校验的 `TG_CHANNEL_URL` 等公开值。未设置频道时使用官方频道，显式置空可关闭链接。频道的投递目标仍由私有服务的 `TG_CHANNEL_ID` 和发送权限控制。

换域名须同时修改[网页规范域名](lib/canonical.ts)、[旧域名跳转](vercel.json) 和共享发布环境的 `SITE_URL`。在同一环境重新构建网页和分享图，并将该值传给各独立服务。网页发布脚本已传入，独立 Worker 发布时在原 Wrangler 命令追加 `--var "SITE_URL:$SITE_URL"`。品牌覆盖同理。域名绑定、证书、Telegram Webhook 注册和已验证的发信域名由平台单独管理。切换时按[发布手册](cloudflare/site/README.md#发布与采集交接)核对。

### 本地 D1

[表结构](cloudflare/database/schema.sql) 是新库和离线测试的唯一建表来源。使用空的本地 D1 联调时执行以下命令。新库默认关闭写入，业务任务须另有种子数据与租约。生产库只执行经过审查的增量迁移，见 [D1 发布手册](cloudflare/database/README.md)。

```sh
npx wrangler d1 execute D1_DB --local -c cloudflare/private/wrangler.jsonc --file=cloudflare/database/schema.sql
```

### 账户与凭据

- 免登录通知和模拟跟单分别使用有效期 400 天的签名 Cookie，访问相应服务时续期。Telegram 绑定时核对网页与私聊中的确认码。找回已绑定账号时可合并当前匿名记录，重复的进行中仓位只保留一条，其余转为历史。
- 轮换通知密钥前，先按[轮换步骤](cloudflare/site/README.md#数据库授权与部署顺序)核对旧密文与找回摘要。保留已验证的通知凭据和找回摘要，避免覆盖用户后续修改的配置。
- 申请交易员时，服务端先将通过的挑战标记为已使用，再核对公开组合。币安完整名称需要唯一匹配，OKX 使用带单员代码。
- 高级持仓核验使用 UID 和只读 HMAC API Key。浏览器用 Secret 生成短时签名，服务端核对未平仓量和开仓均价，将脱敏结果写入[核验表](cloudflare/database/schema.sql)。

## 分环境验证

| 检查对象 | 运行命令与条件 |
| --- | --- |
| 币安独立读取端 | `npm --prefix services/binance-reader test` 核对签名、名单、分页和失败处理。 |
| 应用回归和构建 | 依次运行 `npx tsc --noEmit`、`npm run check` 和 `npm run build`。 |
| 网页、定时器与 Pages | `node --test cloudflare/site/check.mjs cloudflare/collector/check.mjs cloudflare/pages/check.mjs` |
| 私有 API | `node cloudflare/private/check.mjs` 使用本地 Worker 和测试配置。 |
| 本地站点 | `npm start` 后另开终端执行 `node scripts/verify-live.mjs http://localhost:3000`。需要可用的账户快照、历史和动态。 |
| 正式站 | `node scripts/verify-live.mjs site d1` 同时核对规范网址、接口来源和健康检查。 |
| D1 事务与切换 | `node --test cloudflare/database/check.mjs cloudflare/database/check-runtime.mjs` 使用隔离 D1。 |
| Cloudflare 构建与发布预检 | 参见[构建和核对](cloudflare/site/README.md#构建和核对)。网页使用根目录的 [wrangler.jsonc](wrangler.jsonc)，采集与私有服务各自发布。 |

[PR 检查](.github/workflows/ci.yml) 在 Node.js 24 上安装锁定依赖，依次执行静态类型、应用与翻译、Worker 与 D1、独立读取端、Next.js 生产构建五项检查。`npm run check` 已包含以下两组隔离测试，无需环境文件或远程数据库。

```sh
node --test scripts/check-archive.mjs scripts/check-telegram.mjs
```

归档测试覆盖延迟快照替换、并发读取及 X 首屏回退。Telegram 测试使用模拟发送器覆盖订阅、阈值、冷却、并发、停推和补投。

## 当前部署与回退

- [网页](cloudflare/site/README.md#发布与采集交接)随 PR 合并自动发布。私有服务、采集器与 Pages 独立发布。Telegram 回调、订阅投递、两路 X 和每日归档已在 Cloudflare 运行。
- 2026 年 12 月 25 日 16:42:50（北京时间），最后一个币安任务完成交接。Cloudflare 调度四户补采（熬鹰、btc星辰、鎏渊、Eth孙满仓）和两个回放主任务（爽翻天、Sky株式会社）。申请查名已使用独立读取端。实时归属见 [D1 查询](cloudflare/site/README.md#交接与回退)。
- 2026 年 12 月 28 日，旧 Vercel 项目 `aoying-position-watch` 暂停，旧站访问 D1 的 HTTP 中继、SQL 授权清单及两端专用密钥已移除。现仅恢复静态跳转，旧生产域含 `/robots.txt` 在内的请求均以 301 跳转至[正式站](https://linyi798.xyz)，预览分支继续禁爬。根目录 `vercel.json` 继续禁止 Git 自动部署，不再部署 Next.js 或恢复数据访问。
- 回退时分别选择[已验证的 Cloudflare 版本](cloudflare/site/README.md#交接与回退)和独立币安读取端版本。不要恢复旧中继、旧队列或将任务转回旧站。保留现用通知、ALTCHA、跟单、Telegram 和币安读取凭据。

## 生产健康检查

熬鹰币安的历史来自公开平仓信号。若消息同步离线，采集器仅在完整读取信号页，且同一组合的币安成交簿能逐项核对可见时段的交易和全平记录时，才按成交簿采样时间确认历史有效。连续加减仓允许同方向、数量衔接的信号合并核对。历史记录保留原始时间和来源。成交簿过期、范围不足、出现未匹配成交或平仓时，历史保持 `stale`。检查时对照 `historyCheckedAt`、补采 `bookAt` 和信号源时间，不能用当前仓位采样代替历史检查。

新增账户按[交易员接入流程](TRADER_ONBOARDING.md)核对两次独立采样、字段覆盖和日归档。

[独立巡检 Worker](cloudflare/monitor/worker.mjs) 只访问正式站的只读健康接口，按北京时间每小时第 08、23、38、53 分钟核对币安采集、交易员持仓与轮询，每天 10:17 核对当日归档。单项失败后依次等待 10、40、90 秒复查，仍异常的项目同轮合并为一封运维邮件。巡检目标异常和邮件投递失败记录结构化日志，不将已处理的异常抛给 Cron。缺少发信配置会报错。手动复查运行 `node cloudflare/monitor/live.mjs collectors`，参数也可用 `traders`、`archive` 或 `polls`。检查发布版本另用[发布脚本](cloudflare/site/README.md#发布与采集交接)。

独立发布使用 `npx wrangler deploy --no-autoconfig -c cloudflare/monitor/wrangler.jsonc`。首次发布用 `--secrets-file` 从仓库外注入已验证的运维地址 `HEALTH_EMAIL`，发件地址须保留[已核验的白名单](cloudflare/monitor/wrangler.jsonc)。无公网入口、生产数据库绑定或订阅凭据。排障时核对 Cron 执行记录、发信状态与收件箱。监控故障只回退监控 Worker。

网页发布由 Workers Builds 使用[部署脚本](scripts/deploy-site.sh)核对构建提交、版本、流量和正式域名。失败时查看构建日志，定时巡检故障通过独立运维邮箱告警。若需临时恢复双跑，通过 PR 恢复[原工作流](https://github.com/YTU94/order-follow-up/blob/8037833e83ca7c5ffce4c4610bbe6eeb84e3cb0c/.github/workflows/production-health.yml)，无需改动采集归属。

| 检查 | 如何判断 |
| --- | --- |
| 币安采集停更 `/api/health?check=collectors` | 从 D1 读取各户已保存的成交簿快照时间。成交簿超过 6 分钟报 `book`，Eth孙满仓、爽翻天、Sky株式会社、智能操作星1号或星辰社区-意钦的历史样本超过 10 分钟报 `history`。缺项同样返回 503，并列出任务和时间。无新成交但成功读取也会更新时间。排查时先核对任务归属、租约与两轮实际写入。 |
| 账户采集 `/api/health?check=traders` | `alive` 表示任务最近运行过。对照 `checkedAt` 和 `sampledAt` 区分任务检查时间与仓位采样时间。回放账户另查 `coverage` 的订单和周期覆盖、缺价、待确认与可核数量。截断或缺价会使 `ready=false`，继续检查当前来源、历史就绪状态和归档数。公网始终只检查快照是否存在，时效和就绪判定保持一致。登录管理端后用 `/api/admin/health?counts=1` 按需读取 `snapshots`、`events` 和 `closes` 三项总数。 |
| 连续轮询 `/api/health?check=polls` | 核对熬鹰、星辰和 Telegram 最近两轮状态与间隔。两个 X 账号各自的检查时间、最后成功时间、连续失败次数和最新帖入库延迟在 `sources` 下。`infrastructureOk` 表示调度连续且 Telegram 正常。X 处于 `stale` 且上次成功不足 30 分钟时，`degraded` 列出受影响的源，巡检记录预警。快照超时或不可用、调度中断、Telegram 失败均返回 503。Telegram 的 `idle` 表示当前无活跃投递任务。 |
| 每日归档 `/api/health?check=archive` | 按 UTC 日期查看 `feeds`、`fresh`、`stale`、`unavailable` 和 `archived`。不支持的数据流不计入总数，缺项、不可用或全部延迟会导致检查失败。 |

HTTP 503 时先核对具体检查项、服务绑定及 [`cf_jobs` 归属和租约](cloudflare/site/README.md#交接与回退)。交接时先设为 `hold`，等待旧请求结束，再切换所有者并复核连续两轮。保留游标、事件和去重记录。

### D1 每日用量

[免费额度](https://developers.cloudflare.com/d1/platform/pricing/)在北京时间 08:00 重置。按账户汇总 `d1AnalyticsAdaptiveGroups` 的 `rowsRead` 和 `rowsWritten`，每日目标分别低于 500 万和 10 万行。排查超限时同时核对私有 Worker 的限额错误和各任务采样时间。用 `d1QueriesAdaptiveGroups` 定位大查询，完整周期以账户行数为准。

- `cf_jobs` 仍逐户领取并释放分钟租约。成交簿、币安补采在已有记录且没有独立租约时复用本户租约，提交前复核任务归属、分钟、到期时间和上次刷新标记。首次采集和其他数据流保留独立租约。
- 交易员快照、事件与日终记录在一个 D1 批事务内核对旧进度，最后更新一次 `watch_feed`。历史记录完全一致时跳过逐字段比对。校正与补录仍按字段合并。
- 以 9 户分钟进度、8 户每两分钟更新成交簿、4 户每分钟补采估算，每日少写约 24,480 行。新成交、访客请求和重试会改变实际用量。用 `node --test cloudflare/database/check-runtime.mjs` 验证读写行数、并发冲突和失效租约。

### 币安数据读取

[读取服务](services/binance-reader/)只部署到独立 Vercel 项目 `aoying-binance-reader`。Collector 与该项目共享 `BN_READER_KEY`，Private 与该项目共享另一把 `BN_LOOKUP_KEY`，均通过 Secret 注入。币安查询失败时返回平台暂不可用，不写入申请，不向旧站重放。OKX 仍直连。不得在网页 Worker 配置这两把密钥。生产不启用对账计划。

Collector 与 Private 可用 `BN_READER_URL` 指定完整的 HTTPS 端点，未设置时沿用 `https://aoying-binance-reader.vercel.app/api/binance`。切换时先核对目标服务与签名协议，分别验证采集及查名。

补采与主监测在同一租约内并行，补采只读写成交簿与官方组合。核验补采时查 `copy-trades/<账户键>` 的 checkedAt 与 `positions/<账户键>/binance-public` 的 checkedAt，并同时检查主账户任务。补采行只表示归属，不单独推进 slot。回放户还需核对历史刷新和事件去重。

采集异常按[交接与回退](cloudflare/site/README.md#交接与回退)核查任务归属、租约与连续两轮采样时间。

## 采集与数据精度

| 任务 | 时间与口径 |
| --- | --- |
| 交易员仓位 | Cloudflare 每分钟检查已分配账户。采集需要已有的仓位基准。历史回填结束后约每 4 分钟检查一次，有待续页或失败时逐轮处理。 |
| 币安官方补充数据 | 按 `binance/<账户键>` 归属采集成交簿和官方组合。已交接的监测账户可使用 90 秒内的官方组合数据，只有主任务从仓位推导事件。[鎏渊](https://www.binance.com/zh-CN/copy-trading/lead-details/5108371059752839168) 可补用公域监测快照，[爽翻天](https://www.binance.com/zh-CN/copy-trading/lead-details/5170016259600335617) 的实时仓位如未公开，沿用 Sky 的成交推算口径。两户的近 30 天平仓胜率按币安仓位 ID 去重，以完整平仓中平仓盈亏大于零的笔数除以完整平仓数，持平计入分母。历史缺页或样本盈亏缺失时显示缺失标记，币安业绩栏的胜率另列。 |
| 币安成交推算 | [Sky株式会社](https://www.binance.com/zh-CN/copy-trading/lead-details/4532994172262753536)（`sky`）、[智能操作星1号](https://www.binance.com/zh-CN/copy-trading/lead-details/4892870556182209281)（`smartstar1`）和[星辰社区-意钦](https://www.binance.com/zh-CN/copy-trading/lead-details/4788776444236355328)（`xingchen_yiqin`）由各自主任务通过独立读取服务获取公域组合。币安隐藏实时仓位时，按公开订单和仓位历史推算。按[冷启动规则](TRADER_ONBOARDING.md)区分成交可核、暂估和待核仓位。行情来自币安合约标记价。推算仓位仅作展示，正式已平仓记录按币安仓位 ID 去重归档。 |
| X 和订阅 | 熬鹰 X 在偶数分钟运行，星辰 X 与通知任务在奇数分钟运行。网页展示与通知时间受公开来源更新和投递耗时影响。 |
| 禁言群消息与熬鹰发言 | 偶数分钟由 Collector 的 `chat` 任务共用一次上游请求，分别更新 `activity/mute` 和 `activity/statements`。采集租约允许 90 秒后重取，网页按最近检查时间保鲜 165 秒，上游异常仍显示延迟或不可用。 |
| 日归档 | 每天 UTC 01:31 执行。每条流保留当天首份新鲜快照，先到的延迟快照可被替换。按 UTC 日期保留 90 天。 |
| 共识基准 | 北京时间午夜前最后一份有效快照存入 `watch_daily` 的 `consensus/close/<账户>`。任务检查距截止时间不足 6 分钟，监测快照不足 4 分钟，交易所快照不足 6 分钟。 |

- 首页和交易员概览的匿名浏览器直达请求复用[构建生成的 HTML](cloudflare/site/assets.mjs)，响应头为 `X-Aoying-Cache: STATIC`。网页并行预载账户概览和共识，交易员首次请求用 `feed=overview&stats=1` 一并读取画像。禁用脚本时转到 `render=1` 的服务端渲染页。爬虫、历史页签、筛选链接和 RSC 保留原渲染流程。
- 正式网页的[公共缓存](cloudflare/site/worker.mjs)按版本隔离，保鲜 20 秒。账户概览和共识过期后直接读新数据，其他公开 API 另允许过期 60 秒内返回旧数据并刷新。带 Cookie、鉴权和 RSC 的请求跳过公共缓存。排障使用健康接口核对 D1 时间。
- [交易员画像](lib/topic-data.ts)的公开历史样本按账户组合和统计窗口缓存 120 秒，命中时重新检查 30 天平仓及 90 天信号边界。最新持仓和历史同步状态仍从账户进度读取。平仓页签或画像查询失败时再读历史首屏，OKX 成交推导沿用概览自带的平仓记录。变更 SQL 须先发布兼容旧版的私有服务，再发布网页。
- 共识和内联查询使用 [Cloudflare 公开快照缓存](cloudflare/site/cache.mjs)。接口通过 `CDN-Cache-Control` 标记可缓存的成功响应，网页 Worker 对外统一应用公共缓存策略。私有 API 及失败响应不进入公共缓存。
- 网页和战报通常最多显示两位小数，极小非零值显示为 `<0.01` 或 `>-0.01`，百万和十亿级数值缩写为 `M`、`B`。仓位接口与存档的 `roiPct`、`ratePct` 使用百分点，`6.1` 表示 6.1%。`_units` 保存必要的整数和小数位，例如 `["32",4]` 还原为 0.0032，供仓位匹配、盈亏和阈值判断使用。
- 首页和专题使用 1200 × 630 的分享图。改封面或增加交易员时核对 [Noto Sans SC 字体子集](app/fonts/)与[字体许可](app/fonts/OFL.txt)。战报二维码使用 `utm_medium=qr`，普通仓位和共识分别用 `position_card` 和 `consensus_report` 标识来源。

## 补录公开动态

首次启用聊天动态时，先发布 Collector，再对正式 D1 执行 [enable-chat.sql](cloudflare/collector/enable-chat.sql)。重复执行保留已有归属和租约。连续两轮核对 `cf_jobs` 的 `chat` 状态、两条 `watch_feed.collected_at` 与正式站 `/api/activity?channel=mute`、`/api/activity?channel=statements` 的 `snapshot.checkedAt`。`updatedAt` 是上游同步时间，无新消息时可与检查时间不同。

熬鹰（@thankUcrypto）在偶数分钟、星辰（@btc7875）在奇数分钟采集，沿用每分钟一次的 Cron。两者独立使用 D1 租约。生产首次启用时，发布采集器后在目标 D1 执行 [enable-x.sql](cloudflare/collector/enable-x.sql)，确认两次连续写入。网页依赖新增只读查询，先发布保留旧查询的私有 Worker 再合并网页改动。回退采集器时将新增的 btc7875 任务置为 hold，保留快照和历史记录。

优先读取 X 公开原创时间线。主页不可用或内容回退时，从 [RSS 索引](https://ruf.st/btc7875/rss)和[公开列表](https://nitter.ip6arpa.uk/btc7875)发现候选 ID，由 [X oEmbed](https://docs.x.com/x-for-websites/oembed-api) 核对作者、原文和链接。排除回复、转发和引用。

RSS 请求通过 `PosWatch-RSS-Reader/1.0` 和站点来源页标识读取器，品牌前缀随站点配置变化。两路同时延迟时，先查采集器日志中的 `X RSS unavailable` 和 `Missing current X post`，核对响应类型、账号及最新原创 ID。主页 HTTP 200 可能只有空壳。修复后等待退避到期，确认每个账号连续两轮成功，原帖未变化时首见时间应保持不变。

两个索引的原图一致时直接采用。缺图或结果冲突时，采集器用帖子 ID 查询 [FxEmbed 免费公开接口](https://github.com/FxEmbed/FxEmbed/blob/main/docs/src/content/docs/api/introduction.mdx)，请求带项目名和站点地址。核对作者、原帖链接、X 图片短链、媒体 ID 和图片顺序后，只保存 `pbs.twimg.com/media/` 下的图片地址。无需付费密钥、图片存储或独立任务。

单次核验失败仍展示正文，保留已确认的图片和待补数量。每轮每账号最多补 3 帖，失败后按约 2、4、8 分钟递增，最长间隔 1 小时，遇到限流遵守 Retry-After。帖子离开索引后仍可按 ID 补图。D1 的 `watch_feed.packet.media` 按账号保存重试时间和历史原图，按新到旧保留近 90 天内最多 90 条历史记录。网页沿用原有的 D1 分页读取。仅补图不会改变原文、首见时间或新增发言。

公开索引可能滞后或漏帖。没有新帖时需在索引中找到已知最新帖，避免重复请求 oEmbed。每轮最多核验 8 条，保留最近几条的重叠检查。连续失败 3 次暂停 5 分钟，5 次暂停 15 分钟，随后在下一个调度时段重试。遇到 429 时单独遵守该来源的 Retry-After。发布到入库的时间差只针对有首次记录的原帖。

核验失败会保留旧快照并标为延迟，不计为当天新采集。当日归档报告不完整时，Cloudflare 采集器每 20 分钟通过原有 daily 租约补跑，不重复清理。恢复后核对当天的 `watch_daily`、`job/daily-archive` 和正式域名的归档健康检查。

以下旧脚本只用于恢复索引完全漏掉的星辰原帖。已入库帖子的配图由采集器自动补齐。

1. 在 [@btc7875](https://x.com/btc7875) 逐条核对从最新存档至今的原创帖，排除引用、回复和转发。每帖一个参数，按逗号附上原图 URL，例如 `帖子ID,原图URL,原图URL`。每批最多 30 帖。
2. 用 `node scripts/repair-btc7875.mjs 帖子ID,原图URL 帖子ID` 预览。X oEmbed 只能验证已知帖的作者、链接和正文，需人工核对原图与帖子是否对应。
3. 确认后设置 `CLOUDFLARE_ACCOUNT_ID`、有 D1 写入权限的 `CLOUDFLARE_API_TOKEN` 和目标 `D1_DATABASE_ID`，在脚本名后、首个帖子参数前加 `--apply`。脚本按 ID 合并，更新首屏、当天快照和发言记录，保留历史日期，不触发清理或通知。[D1 Query API](https://developers.cloudflare.com/api/d1/methods/query/)

用同一套 D1 配置从已有快照回填公开发言。命令写入近 90 天的发言，按频道和原帖 ID 去重，缺失的首次监测时间留空。

```sh
node scripts/repair-btc7875.mjs --backfill
```

## Telegram 配置与检查

[频道配置与验收](TELEGRAM-NOTIFICATIONS.md#频道配置与验收)单独管理私有 Worker 的频道开关、D1 基线、日报时间和网页公开链接。生产配置启用 [@poswatch_live](https://t.me/poswatch_live)，沿用现有 Bot，无需重新注册 Webhook。未配置开关的环境默认关闭。可运行 `node --test scripts/check-telegram-channel.mjs` 验证隔离的 SQLite 和模拟 Telegram 发送。

正式站的 Webhook 为 `${SITE_URL}/api/telegram/webhook`。测试请使用独立 Bot。`scripts/register-telegram.mjs` 根据 `SITE_URL` 生成地址，先核对环境变量，再运行只读检查。

```sh
node --env-file=.env.local scripts/register-telegram.mjs --check
```

检查项包括 Bot 身份、Webhook 地址、积压、内联模式和私聊命令。去掉 `--check` 会重新注册 Webhook 并同步设置，一个 Bot 同时只能注册一个地址。仅在计划切换时执行，保留待处理更新并核对[入站交接步骤](cloudflare/site/README.md#当前交接范围)。

其他可信采集任务可调用 [notifyPositionChange(event)](lib/telegram/notifier.ts)。重试同一事件时沿用原始 `eventId` 和 `at`。

投递前先持久化尝试。明确限流时按退避策略重试，超时或无法写回结果时暂停自动补投并留存记录，避免重复发送。这类异常可能漏发，排查时先核对渠道回执。详见[订阅与投递](TELEGRAM-NOTIFICATIONS.md#私聊采集与投递)。

## 统计范围与保留期限

- 默认仅记录切换交易员、交易所链接和复制邀请码的匿名点击。拒绝、撤回或排除设备后停止上报。其他事件、匿名 Cookie 和手动加载的 Cloudflare Web Analytics 需要访客先允许统计。排除已识别的机器人和预取。匿名 Cookie 有效期 90 天，使用 `PRODUCT_ANALYTICS_SECRET` 或 `CRON_SECRET` 派生标识，轮换后旧标识失效。
- 每天清理 90 天前的事件、公开发言及 90 天不活跃的访客。撤回同意会清空浏览器待发队列并删除对应标识在 D1 的行为明细。
- 通过 D1 只读查询执行 [product-metrics.sql](scripts/product-metrics.sql)。自然日按北京时间计算，D1、D7 只统计完整观察日，30 分钟不活跃后重新分会话。访客按浏览器去重。订阅只统计新增记录。
- [七类重点操作](cloudflare/site/README.md#重点操作日志)单独记录在网页 Worker 日志，事件不携带访客或会话标识，无法按浏览器删除。新版网页停止向 D1 上报账户切换、交易所点击和 TG 链接点击，TG 深链不再附带网页归因 ID。旧版切换、推广和 TG 归因报表仅供历史查询。
- 将 `PRODUCT_ANALYTICS`、`NEXT_PUBLIC_COMPACT_MOBILE`、`NEXT_PUBLIC_TRADER_TIMELINE`、`NEXT_PUBLIC_RETURN_VISITS` 分别设为 `off` 并重新部署，可关闭统计、紧凑移动布局、公开时间轴或回访提示。
