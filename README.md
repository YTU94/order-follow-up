# 熬鹰仓位观察

[Cloudflare 正式站](https://linyi798.xyz/) 使用网页 Worker 和私有服务。通知、统计、X、日归档和已移交的仓位采集由 Cloudflare 负责。下文的 Vercel 队列说明仅适用于仍由原站负责的任务。部署范围、采集归属和回退步骤见 [Cloudflare 运行说明](cloudflare/site/README.md)。

Gemini 风格的只读仓位看板。可切换关注账户，查看公开仓位、收益率、平仓历史以及八个动态频道。交易所账户和社媒原帖均有来源链接。

## 数据来源与存储

| 内容 | 生产读取顺序及口径 |
| --- | --- |
| OKX | 优先读取官方 `public-current-subpositions`、`public-subpositions-history`。带单数据与独立监测的范围不同。官方栏目为空时可补充已公开的监测记录，合约字段被隐去时不推断标的。[OKX 文档](https://www.okx.com/docs-v5/en/#order-book-trading-copy-trading) |
| 币安 | 公开组合优先读取跟单页最新交易记录和仓位历史。仅在 `positionShow` 开启时读取官网组合持仓。开仓时间优先取仓位历史，按成交量回溯确认的时间标为推算。快照后的成交单列，保留原快照数量。公开组合直接读取官网 30 天 ROI。[熬鹰公开组合](https://www.binance.com/en/copy-trading/lead-details/5075281354358777856) |
| 熬鹰币安平仓和异动 | 使用作者公开信号，缺少信号时标明连续快照的净变化。其他账户的监测平仓保留检测时间、标记价格和浮盈。监测数据与交易所结算数据分开标记。[补充来源](https://qwer22.com/ao-ying) |
| 鎏渊（公域） | [币安公开组合](https://www.binance.com/zh-CN/copy-trading/lead-details/5108371059752839168) 提供成交记录和仓位历史。持仓未公开时，使用 qwer22 公域账户的监测快照及监测平仓记录，按来源区分成交时间和监测时间。 |
| 爽翻天 | [币安公开组合](https://www.binance.com/zh-CN/copy-trading/lead-details/5170016259600335617) 提供成交与已平仓记录。当前持仓按币安的公开状态展示。 |
| btc星辰 X 动态 | 读取 [@btc7875](https://x.com/btc7875) 公开主页的原创动态，校验作者、时间和配图来源。主页仅有脚本或返回更旧内容时保留上次快照，按下文补录。 |
| X、群消息、交易员信号 | 现阶段以公开索引补充正文、上下文和原图链接。X 可改用作者时间线及媒体扩展，需要有读取权限的 X API 应用。群内容可接入管理员授权的原始渠道；例如 Telegram Bot 在授权频道收到新增消息。作者授权的结构化导出也可用于历史回填。[X 时间线](https://docs.x.com/x-api/users/get-posts) · [Telegram Bot 消息范围](https://core.telegram.org/bots/faq#what-messages-will-my-bot-get) |

补录 btc7875 时，先在公开主页逐条核对从存档最新一条至今的原创帖，排除引用、回复和转发。运行 `node scripts/repair-btc7875.mjs 帖子ID,原图URL 帖子ID` 预览。每帖一个参数，多张原图用逗号分隔，图片地址使用 `https://pbs.twimg.com/media/文件名.jpg` 等格式。X oEmbed 只验证已知帖的作者和内容，图片与帖子的对应关系需人工核对。核对后在脚本名后加 `--apply` 并通过环境提供 `DATABASE_URL`。脚本按 ID 合并，写入当天快照及发言记录，不改历史日期，也不触发清理或通知。

当前仓位的资金占比 = 单仓保证金 ÷ 同一带单合约账户的权益。持仓保证金卡片使用全部公开持仓的保证金合计，筛选不影响分母或合计。[币安带单保证金余额](https://www.binance.com/en/support/faq/detail/54aa6d3b43bc4f6eb4a3a6e3aea40acd)已含未实现盈亏，不再加减浮盈，也不使用包含跟单资金的 AUM。币安线性合约缺少保证金时按绝对数量 × 标记价 ÷ 杠杆估算。[OKX 带单仓位](https://www.okx.com/docs-v5/en/#order-book-trading-copy-trading-get-lead-trader-current-lead-positions)直接取仓位保证金，账户权益取同一账户的新鲜监测快照。使用监测数据或推算保证金时标注 ≈。权益非正、币种不符或缺少数据时显示 —。浮亏可能使占比超过 100%。

仓位、成交、盈亏、异动和跟单数据在存储和展示时最多保留两位小数，四舍五入，极小非零值用 `<0.01` 或 `>-0.01` 区别于零。网页和战报将百万、十亿级数值分别缩写为 M、B，固定保留两位小数，例如 `1.10M` 和 `2.84B`。百分比、接口、存储和通知沿用原格式。收益率在存储及仓位接口中使用 `roiPct`、`ratePct` 百分点，例如 6.1 表示 6.1%。数量、参考价、保证金、账户权益等计算输入需要更高精度时，`_units` 保存整数最小单位与小数位数，例如 `["32",4]` 还原为 0.0032。仓位匹配、模拟盈亏和通知阈值判断使用计算精度。原文、ID、时间和游标保持原样。

升级数据库时，先应用 008 至 010，再执行 [013-market-precision.sql](db/013-market-precision.sql)。新版本上线后运行 `node scripts/migrate-market-precision.mjs` 预检，追加 `--apply` 分批转换旧的 JSONB。并发变更的记录跳过，重跑至所有表的 changed 均为零。

生产项目连接 Neon Postgres 免费实例。服务端用 `DATABASE_URL` 读取 `watch_feed` 的规范化首屏数据。持仓和异动缓存 55 秒，动态 110 秒，历史 120 秒。公开仓位接口的正常响应可在 Vercel CDN 共用 20 秒。上游故障时保留上一份成功快照并标记延迟。

全部关注账户通过后台队列约每分钟采集当前仓位。每轮随机安排 57–63 秒后的下一轮。初次运行会导入已存的每日样本及公开来源可翻到的历史。历史完成回填后每四分钟检查一次，有待处理的分页或失败时逐轮检查。最新仓位保存在 `watch_feed`，持仓结构变化及每日样本保存在 `position_snapshots`，公开交易信号、平仓和快照推算的异动从 `position_events` 分页。快照推算保留观测时间与来源。通过 `/api/health?check=traders` 查看各账户的任务存活状态 `alive`、任务检查时间 `checkedAt`、仓位采样时间 `sampledAt` 和归档条数。任务停滞、仓位过期或应有的历史未就绪时返回 HTTP 503，具体账户标记为 `ready=false`。

熬鹰 X 动态由 Cloudflare 每两分钟轮询。以下是原端回退模式。X 首屏快照先保存到 Neon，再写入 Vercel Runtime Cache。运行时缓存失效时，页面可从 Neon 读取最近快照。每日归档和 Telegram 轮询都可恢复中断的动态采集。帖子何时可见仍取决于公开索引收录时间。

「申请追踪交易员」接收币安合约跟单页显示的完整交易员名称和 OKX 带单员代码。币安申请用完整名称在公开带单列表中精确匹配，再核实带单详情。唯一的公开组合会以币安返回的组合 ID 保存到 Neon 供收录。ALTCHA 在本站签发挑战，签名密钥由现有 `CRON_SECRET` 派生。挑战通过后先登记为已使用，再查询平台。

申请页按平台和交易员 ID 合并展示所有用户的历史申请。每次核验通过且尚未加入追踪的提名计一次，按提交次数和最近提交时间降序排列。旧版只保存首次申请，已有记录从 1 次起算。首次读取或提交时自动初始化或升级表，也可提前执行 [数据库迁移](db/005-trader-requests.sql)。

仓位表的「我跟了」将所选仓位带到 [我的跟单](https://linyi798.xyz/my-follows)。首次保存模拟仓位或发起 Telegram 绑定时创建匿名账号，签名 HttpOnly Cookie 随访问续期 400 天，当前浏览器保留找回凭据。Telegram 授权链接五分钟有效，在私聊核对网页上的确认码并确认后，可跨设备找回已绑定账号并合并当前匿名记录。相同交易员账户、合约和方向只保留一条进行中的模拟仓位，合并时保留重复记录作为历史。

「我的跟单」集中提供选仓、记录、盈亏、战报和 Telegram 绑定找回，用已有行情在浏览器计算 1 倍名义仓位的浮动盈亏。默认虚拟本金为 1000 U，参考价优先采用保存的标记价，缺失时采用同一公开仓位的开仓均价。跟单人数按进行中记录统计，公开接口缓存 60 秒。绑定 Telegram 并开启提醒后，同一交易员账户、合约和方向在相邻快照中减仓至少 50% 或平仓时会发出逃顶提醒。推送复用现有两分钟任务，模拟仓位可由用户手动结束。

高级版保留 UID 和只读 HMAC API 凭证核验。API Secret 在浏览器内生成短时签名。服务端核验实际未平仓量和开仓均价，将脱敏核验结果写入 [高级核验表](db/008-position-follows.sql)。

Cloudflare 每日 UTC 01:31 归档。仅在退回原端时，Vercel Cron 配置为北京时间 09:31，Hobby 套餐在 09:00–09:59 间调用 `/api/cron/collect`，使用生产环境的 `CRON_SECRET` 鉴权。`watch_daily` 每天为每条数据流保留首份新鲜快照。先取得延迟快照时会暂存，等当天首份新鲜快照到达后替换。归档覆盖首次采集之后的每日样本，按 UTC 日期保留 90 天。数据库结构见 [SQL 迁移](db/001-feeds.sql)。

GitHub Actions 的 `Production health` 每天北京时间 10:17 检查当天的归档结果。漏跑、缺少快照、存在不可用数据流或所有数据流均延迟时，任务会失败并使用 GitHub Actions 的失败通知。任务日志显示新鲜、延迟、不可用和已入档的条数。通知方式在 [GitHub 通知设置](https://github.com/settings/notifications) 管理。

## 运行和验证

使用 Node.js 24。

```sh
npm ci
npm run check
npm run build
npm start
node --experimental-strip-types scripts/verify-live.mjs http://localhost:3000
```

`npm run check` 检查来源解析、数据口径与广告过滤。`verify-live.mjs` 检查运行中的站点，并输出每个接口的状态和条数；此检查需要访问真实上游。

本地不配置数据库时可以直接调试数据源。数据库集成验收可在配置 `DATABASE_URL` 并执行迁移后运行 `node --experimental-strip-types scripts/check-archive.mjs`。将独立已迁移的空测试库地址设为 `ARCHIVE_TEST_DATABASE_URL`，同一命令会额外验证 X 首屏持久化和缓存回退。

## GitHub 自动发布

生产仓库为 `YTU94/order-follow-up`。在本项目的本地克隆中运行一次 `git config --local core.hooksPath .githooks`，此后每次在 `main` 提交时会通过 `origin` 自动推送已提交的内容。请使用具备仓库写权限的 Git 凭据。推送失败时提交保留在本地，可以排查后运行 `git push -u origin main` 重试。功能分支按需手动推送，由 Vercel 生成预览。

Vercel 收到 `main` 更新时执行 `npm run build`，先运行数据回归检查，再构建 Next.js。构建成功后切换生产域名。仓库不需要存放 Vercel Token。

每次推送 `main` 后，`Production health` 会等待生产入口切到本次提交，并检查 X 和有活跃订阅的 Telegram 各完成连续两轮轮询。X 有可用的延迟快照时显示 `stale`，Telegram 无活跃订阅时显示 `idle`。Actions 支持手动运行 `polls` 和 `archive` 检查。

轮换 `CRON_SECRET` 后，可用当前生产密钥鉴权，向 `/api/cron/collect` 发送 `POST` 请求，正文为 `{"seed":true}`。收到 HTTP 202 后，在 Actions 重新运行 `polls`，确认新部署已经续拍。

## 搜索入口

仓位、历史、各动态频道和数据来源均提供服务端 HTML、规范网址和分享摘要。账户由 `?account=` 区分，旧版分享链接的片段会在浏览器中转换。站点地图列出有公开数据来源的页面，`/llms.txt` 汇总栏目和数据口径，`/robots.txt` 允许抓取公开页面。

`/watch/btc`、`/trader/aoying` 和 `/strategy/short` 分别按标的、交易员和仓位方向汇总公开快照。专题的历史范围是每个支持账户最近一页，账户看板保留翻页。

首页及各专题提供 1200 × 630 的 Open Graph 和 Twitter 大图。封面使用项目内的 Noto Sans SC 字体子集。修改封面文案或新增交易员时，检查新字形是否需要加入子集。[字体许可](app/fonts/OFL.txt)

在账户收益、持仓、平仓或仓位变动旁点击“生成战报”可预览并保存 PNG。图片保留当前所见数值、数据口径、来源和北京时间，二维码回到对应账户。支持系统分享或图片剪贴板的浏览器会提供对应按钮。扫码链接带有 `utm_source=position_card` 和 `utm_medium=qr`。

首页「多空共识」按标的统计独立交易员人数，合并同一交易员跨平台的重复持仓。至少两人同向且无人反向才计为同向共识。多空分歧、双向持仓和单人持仓分开显示。空仓账户计入覆盖范围，方向或标的未披露的记录不计入多空人数。默认显示当前汇总，可切换至昨日，分别生成战报 PNG 和发布文案。页面可见时每分钟刷新，返回页面和手动刷新也会更新。首页与 Telegram 内联查询复用 45 秒的当前快照缓存。

每日基准按北京时间计算。交易员采集任务把午夜前仍有效的最后一份快照写入 `watch_daily` 的 `consensus/close/<账户>`，独立于原有的 UTC 首份快照。检查时间须在截止前 6 分钟内，公开监测快照须在 4 分钟内，交易所快照须在 6 分钟内。当前与昨日结束时比较，昨日与前日结束时比较。人数变化只比较两期均有效、来源相同且方向和标的均已披露的账户，先取交集再跨平台去重。无基准时不推算变化。可通过 `/api/consensus` 核对两期覆盖范围、样本时间和分标的变化。

## Telegram 持仓订阅

在 Bot 私聊发送 `/open_notif` 可接收所有监控交易员的仓位异动，发送 `/close_notif` 会暂停该聊天的仓位推送和模拟跟单提醒。通过 `/list` 查看状态与专题订阅。 [Telegram 通知模块能力](TELEGRAM-NOTIFICATIONS.md)

交易员和标的专题提供「TG 订阅」。在 Telegram 点击 Start 后，Bot 会确认监控对象、5% 数量变动阈值和 15 分钟冷却。可用按钮调整到 10% 或 20%，用 /list 查看和取消订阅。推送按钮返回同一专题。首次观察、数据源切换和超过 30 分钟的采样间隔只更新基线。开仓按 +100%、平仓按 −100%、加减仓按相对上次持仓数量计算；相邻快照之间的净变动可能合并多次交易。

| Vercel Production 环境变量 | 用途 |
| --- | --- |
| TELEGRAM_BOT_TOKEN | BotFather 签发的服务端令牌，设为 Sensitive |
| TELEGRAM_WEBHOOK_SECRET | 独立随机密钥，设为 Sensitive，可用 openssl rand -hex 32 生成 |
| NEXT_PUBLIC_TELEGRAM_BOT_USERNAME | positionWatchUp_bot，省略 @ |
| NEXT_PUBLIC_APP_URL | https://aoying-position-watch.vercel.app |

1. 复用项目的 Neon DATABASE_URL。对新库先执行 db/001-feeds.sql，再执行以下迁移。已有持仓订阅和模拟跟单表的生产库会在首次运行时应用通知模式迁移。
2. 仅恢复旧站时在 Vercel 为 Production 设置上表变量并部署 main。正式站 webhook 为 `https://linyi798.xyz/api/telegram/webhook`，未经交接不得改回。公网域名必须允许 Telegram 访问 /api/telegram/webhook。首次订阅会唤醒 Vercel Queues，之后有活跃订阅时约每两分钟检查一次，最后一个订阅取消后停止。每日归档任务也会唤醒检查。采集和投递受上游可见性、队列和套餐额度影响。
3. 在本地使用只对本人可读的 .env.local 保存对应环境变量，运行以下命令注册生产 Webhook。一个 Bot 只有一个 Webhook，测试环境请单独使用测试 Bot。

```sh
psql "$DATABASE_URL" -1 -v ON_ERROR_STOP=1 -f db/002-telegram.sql -f db/006-notification-channels.sql -f db/007-notification-accounts.sql
psql "$DATABASE_URL" -1 -v ON_ERROR_STOP=1 -f db/009-simulated-follows.sql -f db/010-follow-exits.sql -f db/014-telegram-notification-modes.sql -f db/016-credential-rotation.sql
npm ci
npm run check
npm run build
node --env-file=.env.local scripts/register-telegram.mjs
node --env-file=.env.local scripts/register-telegram.mjs --check
```

发送前会持久化投递尝试。Telegram 明确返回可重试的错误时按退避补投。请求超时或发送结果无法写回时，该条投递保留在数据库供排查，自动补投暂停，因此这类异常可能漏发。

### Telegram 内联查询

在允许内联机器人的 Telegram 聊天输入 `@positionWatchUp_bot 熬鹰` 或 `@positionWatchUp_bot BTC`，选择结果即可把公开仓位卡片发到当前会话。卡片带有采样时间和网站入口。查询读取已保存的快照，公开结果由 Telegram 和服务端短时缓存。

生产轮询自动核对内联开通状态和私聊命令菜单，保留已有订阅消息、按钮回调和菜单命令。已有凭据的本地环境也可用 `scripts/register-telegram.mjs` 注册，或用 `--check` 查看当前 Bot、Webhook、内联状态和命令菜单。 [Telegram 内联模式](https://core.telegram.org/bots/inline)

数据库回归在独立的、已迁移的空测试库中运行，将其连接串设为 TELEGRAM_TEST_DATABASE_URL，再运行 `node --env-file=.env.local --experimental-strip-types scripts/check-telegram.mjs --db`。测试使用模拟发送器，覆盖订阅、并发、阈值、冷却、403 停推、结果不明和限流补投。本地网页用 `npm run dev` 查看 /trader/aoying 或 /watch/btc。其他可信采集任务可调用 lib/telegram/notifier.ts 的 notifyPositionChange(event)，为可重试事件传入稳定的 eventId 和原始 at。

## 飞书、钉钉、微信、Discord 和 Bark 通知

从仓位概览或专题点击「订阅异动」预选交易员或标的，也可直接打开 `/notifications`。选择渠道，填写凭据，勾选多位交易员或选一个标的，设置 1% 至 100% 的仓位数量变动阈值。默认 5%，每个监控对象独立冷却 15 分钟。每种渠道保存一个收件地址，编辑时凭据全部留空即可保留原配置。移除渠道会取消该渠道下的所有订阅。

- 免登录订阅通过当前浏览器的签名 Cookie 管理。Cookie 有效期为 400 天，查看订阅时续期。清除 Cookie 前请先移除渠道，清除 Cookie 不会停止服务端推送。Telegram 登录可选，登录后仅显示原账号的配置，退出后返回浏览器订阅。
- 飞书、钉钉使用群机器人 Webhook。开启加签时填写签名密钥。仅用关键词校验时密钥留空，飞书添加「持仓观察」。钉钉订阅的「自定义关键词」填写机器人安全设置中的一个关键词，留空或旧订阅默认使用 `DT`。保存后，测试和仓位提醒均以「【自定义关键词】持仓观察」开头。仅修改关键词时无需重填地址和密钥。[钉钉开发者百科](https://open-dingtalk.github.io/developerpedia/docs/learn/bot/webhook/overview/)提示自定义机器人逐步下线，请使用已有机器人的地址。Discord 使用频道 Webhook，Bark 使用 `api.day.app` 官方推送地址。
- 个人微信通过 [PushPlus](https://www.pushplus.plus/doc/guide/api.html) 公众号转发。关注「pushplus 推送加」并完成实名认证后填写消息令牌。消息内容会提交给该服务，受其[额度与频率限制](https://www.pushplus.plus/doc/help/limit.html)。测试结果表示渠道已接受请求，实际送达以客户端为准。

生产环境需要 `db/006-notification-channels.sql`、`db/007-notification-accounts.sql` 和独立的 `NOTIFICATION_CREDENTIALS_KEY`（64 位十六进制随机值，设为 Secret）。首次读取通知设置时自动运行 `db/015-notification-subscriptions.sql`，保留已有配置，按账号、渠道和监控对象唯一保存。轮换签名和加密密钥前需先迁移旧凭据。通知复用仓位异动和投递队列，明确的限流拒绝会按退避重试，结果不明的请求记录状态并停止补投。

模拟跟单上线前依次执行 `db/009-simulated-follows.sql`、`db/010-follow-exits.sql` 和 `db/016-credential-rotation.sql`（依赖通知表 006）。模拟跟单 Cookie 和浏览器找回凭据使用 `NOTIFICATION_CREDENTIALS_KEY` 的独立签名用途。过渡期间原站以 `NOTIFICATION_CREDENTIALS_KEY_NEXT` 加密和签发新凭据，兼容原密文及会话。新站只将新值设为 `NOTIFICATION_CREDENTIALS_KEY`。原恢复摘要与备用摘要都能找回同一未合并账户。仅在旧服务已验证并补齐备用摘要和新密文后启用双密钥版本。回退时保留双读版本和两把密钥，禁止直接恢复只识别旧密钥的版本。可选的 `NEXT_PUBLIC_BINANCE_REFERRAL_CODE` 和 `NEXT_PUBLIC_OKX_REFERRAL_CODE` 用于显示对应交易所的邀请注册链接。

## 回访、公开时间轴和使用统计

按顺序在 Neon 执行 `db/011-product-analytics.sql` 与 `db/012-public-statements.sql`，重复执行安全。只在首次导入历史时使用已配置数据库的 Node 24 执行 `node --input-type=module -e 'import { backfillStatements } from "./lib/statement-archive.ts"; await backfillStatements()'`。历史来源为已有首屏和日归档，缺失的首次监测时间保留为空。新内容复用原频道采集，按频道和原帖 ID 去重。未将聊天上下文、图片和跟单身份写入统计。

- 公开动态的时间轴按需查询 7、30 或 90 天，每页 20 条，最多扫描最近 501 条事件和 501 条发言，截断会提示。只在明确提及标的、可确认持仓时段且账户与方向唯一时展示关联。成交、快照、信号、入库与发言时间分开显示。平台成交缓存滚动，历史按已保存证据展示。
- 未读异动按账户保存在当前浏览器。首次成功读取建立基线，迟到的旧记录和价格变化不计新增。仅在用户主动确认后推进已读位置。
- 新域名使用手动安装的 Cloudflare Web Analytics 统计访问及性能，禁止开启自动注入。行为统计只面向明确同意的生产访客。页脚「数据来源」旁的「隐私与统计设置」可拒绝、撤回或登记管理及测试设备。开发、预览、已知机器人和预取不计数。无管理员登录态的浏览器需要主动登记。匿名 Cookie 有效期 90 天，使用 `PRODUCT_ANALYTICS_SECRET` 或基于 `CRON_SECRET` 的域隔离摘要。轮换会使旧标识失效。每日清理 90 天前的事件和公开发言、90 天不活跃的访客。撤回会清空浏览器待发队列并删除该标识在 Neon 的明细。
- 管理员用有权读取相关表的数据库角色在只读连接执行 `scripts/product-metrics.sql`。自然日按北京时间，D1、D7 仅展示完整观察日。30 分钟不活跃后重新分会话。访客按浏览器去重，不能跨设备识别。跟单漏斗按可见入口、进入编辑、实际创建区分。订阅仅在新增记录时计成功，TG 仅在 10 分钟内匹配到同意统计的网页来源时归因。未同意、网络丢失、清除记录及直接使用 Bot 均可能造成差异。启用同意门槛后应重新记录 Vercel 可比样本，按第 7、14、30 天复核设备与路径分布。
- 将 `PRODUCT_ANALYTICS`、`NEXT_PUBLIC_COMPACT_MOBILE`、`NEXT_PUBLIC_TRADER_TIMELINE`、`NEXT_PUBLIC_RETURN_VISITS` 之一设为 `off` 后重新部署，可分别关闭对应功能。无需删除表或停止原采集。
