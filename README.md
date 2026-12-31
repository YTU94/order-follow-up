# 仓位观察 · PosWatch

在一个看板里查看币安和 OKX 交易员的公开合约仓位、加减仓过程与平仓历史。可以按交易员或标的订阅异动，也可以用虚拟本金记录跟单表现。网站不代用户下单。

[站点配置](lib/site-config.ts) · [本地运行](#运行和验证) · [数据口径](#数据来源与存储) · [通知设置](#仓位异动通知) · [新增交易员](TRADER_ONBOARDING.md) · [维护手册](MAINTENANCE.md) · [Cloudflare 部署](cloudflare/site/README.md)

> 请从[正式站](https://linyi798.xyz)管理订阅和跟单。浏览器不会跨域复制 Cookie。旧域名创建的匿名订阅可能仍在推送，先核对原设备上的记录，避免重复订阅。

查看当前配置的看板地址，在仓库根目录运行 `node --input-type=module -e 'import { siteUrl } from "./lib/site-config.ts"; console.log(siteUrl)'`。下表路径均相对于该地址。

## 功能入口

| 入口 | 可以做什么 |
| --- | --- |
| 仓位概览 `/` | 切换账户，按合约和方向筛选持仓，查看资金占比、多空共识和持仓过程，生成战报。 |
| 交易历史 `/history` | 在平仓记录、最近交易 `/history?tab=trades` 和仓位变动 `/history?tab=changes` 之间切换，按合约和方向筛选。 |
| 公开动态 `/activity` | 默认按时间轴核对发言与仓位变化，切换到公开频道可查看熬鹰和 btc星辰的 X 原帖、熬鹰发言及禁言群消息。 |
| 通知渠道 `/notifications` | 选择多位交易员或一个标的，设置仓位数量变动阈值，发送测试通知。 |
| 我的跟单 `/my-follows` | 从持仓行点击「我跟了」，保存模拟仓位、跟踪盈亏或开启逃顶提醒。 |
| 申请追踪交易员 `/request-trader` | 提交币安交易员完整名称或 OKX 带单员代码，查看历史申请与提交次数。 |
| 数据来源 `/sources` | 从页脚进入，核对公开账户、原帖和数据覆盖范围。 |

首页按账户展示顺序优先打开有新鲜公开持仓的账户，其次考虑有推算持仓的账户，否则仍显示熬鹰币安。微标中的 ≈ 表示推算，— 表示数据待确认。推荐操作中强信号最高 82 分、轻仓最高 75 分，历史信号保留发出时的分数。回测标题使用近 30 日已有 4 小时收益的信号，收益大于零计胜。

### 搜索入口

可按标的 `/watch/btc`、交易员 `/trader/aoying` 或仓位方向 `/strategy/short` 进入专题。交易员概览展示最新持仓、多空共识和交易风格，通过「查看完整交易历史」打开该账户的平仓记录。旧链接 `/?account=shuangfantian` 以 301 跳转至 `/trader/shuangfantian`。熬鹰默认显示币安，OKX 使用 `/trader/aoying?platform=okx`。战报用 `tab` 和 `symbol` 指向相应记录，原有 `/history?account=aoying-okx` 仍可使用。

交易员的稳定路径来自 `lib/catalog.ts` 的 `slug`，未指定时使用账户键。可在 `lib/topics.ts` 的 `traderIntros` 内维护交易特点与口径，并用 `style: { zh: "…", en: "…" }` 覆盖自动风格标签。标的按近 30 天平仓次数排序，平仓胜率只计完整平仓，平台订单胜率单独标注。

公开页面提供服务端 HTML、规范网址和分享摘要。站点地图 `/sitemap.xml` 列出公开页面，`/llms.txt` 汇总栏目与口径，`/robots.txt` 声明抓取规则。

## 运行和验证

使用 **Node.js 24** 和 npm。在仓库根目录执行以下命令，然后打开 [localhost:3000](http://localhost:3000)。

```sh
npm ci
npm run dev
```

[网页规范域名](lib/canonical.ts) 固定为 `https://linyi798.xyz`，独立服务仍使用 `SITE_URL`。中英文品牌和 Telegram 频道读取 [站点配置](lib/site-config.ts)，可设置 `SITE_NAME_ZH`、`SITE_NAME_EN` 和 `TG_CHANNEL_URL`。变更后重新构建，独立服务见[部署说明](MAINTENANCE.md#环境变量与数据库)。

需要本地配置时，在仓库根目录用 `(umask 077; cp -n .env.example .env.local)` 创建私有文件。只在 `.env.local` 填值，已有文件会保留。

不配置数据库也能启动页面、调试公开数据源。上游拒绝访问时，部分数据会暂时无法读取。多空共识需要已保存的仓位快照，通知、跟单和交易员申请需要数据库及对应的服务端配置。参见[环境变量与数据库](MAINTENANCE.md#环境变量与数据库)。

| 命令 | 用途 |
| --- | --- |
| `npm run check` | 检查 UI、静态翻译键、仓位解析、数据精度、跟单和通知。数据库回归使用本地 SQLite。 |
| `npm run seo:verify` | 只读检查正式站 robots、站点地图、页面元数据与旧域名跳转。失败时返回非零退出码。 |
| `npm run build` | 本地和 GitHub Actions 执行 `build:next`。Workers Builds 预览执行 `build:cf`。 |
| `npm start` | 启动已构建的站点。若开发服务器占用了同一端口，先将它停掉。 |
| `npm run build:cf` | 为正式站生成 OpenNext 网页 Worker 和分享图资源。 |
| `npm run build:pages` | 为 Pages 备用入口运行检查并构建分享图资源。 |

检查正式站时运行 `node scripts/verify-live.mjs site d1`，检查公开页面、接口、持仓过程和分享图。详见[分环境验证](MAINTENANCE.md#分环境验证)。

### 站长验证与收录

在网页构建环境设置 `GOOGLE_SITE_VERIFICATION` 和 / 或 `BING_SITE_VERIFICATION`，只填验证标签的 content 值。重新构建后，静态首页和服务端渲染页面都会带上标签。Google 的网址前缀资源可用 HTML 标签验证，网域资源使用 DNS TXT。其他变量见 [.env.example](.env.example)，提交凭据只放在执行命令的环境或被忽略的 `.env.local`，服务账号文件放在仓库外。

1. 发布后执行 `npm run seo:verify`。旧生产域必须以 301 跳转至[正式站](https://linyi798.xyz)，保留路径和查询参数，且不带 `X-Robots-Tag`。Vercel 预览分支保留 `noindex, nofollow`。可用 `--legacy-host` 检查其他迁移域名。先用 `npm run seo:verify -- --dry-run --add-dns-txt --submit-gsc --indexnow` 查看计划。体检失败时停止提交。
2. 使用网域资源时，从 [Search Console](https://search.google.com/search-console) 复制完整 TXT 值。按需执行 `npm run seo:verify -- --add-dns-txt`，已有相同值会跳过。等待 DNS 生效，在控制台完成验证。
3. 启用 Google Search Console API，在已验证资源中向服务账号邮箱授予拥有者权限。执行 `npm run seo:verify -- --submit-gsc` 提交站点地图，查询首页、熬鹰、爽翻天和 btc星辰的 Google 索引状态。
4. 用 `openssl rand -hex 16` 生成一次公开验证值，将相同的 `INDEXNOW_KEY` 设置在网页 Worker 运行环境和本地命令环境。执行 `npm run seo:verify -- --indexnow`，脚本先核对线上验证文件，再分批通知 IndexNow。可与 `--submit-gsc` 合用。收到提交回执后，实际收录仍以搜索引擎查询结果为准。

## 数据来源与存储

**未公开、读取失败和空仓是三种不同状态。** 查看更新时间和来源后再比较数量。上游暂时不可用时，页面可能保留上一份成功快照并标记延迟。两次快照之间的多笔交易可能只显示一次净变化。

| 数据 | 来源与限制 |
| --- | --- |
| OKX 带单 | 优先读取[公开带单仓位与历史](https://www.okx.com/docs-v5/en/#order-book-trading-copy-trading)。有监测来源的账户可补充公开快照，合约被隐藏时不推断标的。 |
| 币安组合 | 仅在公开组合开启 `positionShow` 时读取官方持仓。开仓时间优先取仓位历史，通过成交量回溯的时间标为推算。组合收益率优先采用官网 30 天 ROI。快照后的成交单列，不改写快照数量。 |
| 平仓与异动 | [熬鹰币安](https://www.binance.com/en/copy-trading/lead-details/5075281354358777856) 的平仓优先采用公开信号。监测平仓使用检测时间、平仓前的标记价和浮盈，交易所结算结果另行标注。 |
| 公开动态 | [熬鹰](https://x.com/thankUcrypto)和[btc星辰](https://x.com/btc7875)各约两分钟检查一次。优先读取公开原创时间线，也可通过免费索引发现候选 ID，向 X 核验后存入 D1。群消息及交易信号继续使用[原站公开栏目](https://qwer22.com/ao-ying)。见[采集和补录](MAINTENANCE.md#补录公开动态)。 |

### 如何读懂指标

- **仓位资金占比** = 单仓保证金 ÷ 同一合约账户的权益 × 100%。汇总卡片合计该账户的全部公开持仓，筛选不改变合计或分母。分母排除跟单资金，浮亏可能使占比超过 100%。
- **`≈` 表示估算值或监测值**，缺少有效数据或币种不一致时显示 `—`。币安使用[带单保证金余额](https://www.binance.com/en/support/faq/detail/54aa6d3b43bc4f6eb4a3a6e3aea40acd)，不重复计入浮盈。适用的线性合约缺少保证金时按绝对数量 × 标记价 ÷ 杠杆估算。OKX 取仓位保证金及同账户有效监测权益。
- **多空共识**按标的统计独立交易员，同一人跨平台去重。至少两人同向且无人反向才算共识。双向、分歧和单人持仓单独显示。空仓计入覆盖数，未披露方向或标的的仓位不计人数。
- **人数变化**以北京时间午夜前的最后一份有效快照为基准。当前与昨天结束时比较，昨天与前天结束时比较。只比较两期均有效、来源相同且披露完整的账户，再按交易员去重。缺少基准时不推算，可在共识接口 `/api/consensus` 查看样本时间和覆盖范围。
- **提交次数**按平台和交易员 ID 合并。每次核验通过且尚未纳入追踪的提名计一次，按次数和最近提交时间降序排列。旧版仅保存首次申请的记录从 1 次起算。

Cloudflare D1 用 `watch_feed` 保存最新快照，`position_snapshots` 保存持仓结构变化及每日样本，`position_events` 保存平仓和异动，`watch_daily` 保存日归档和共识基准。详见[采集与数据精度](MAINTENANCE.md#采集与数据精度)。

## 仓位异动通知

在仓位概览或专题点击「站内通知设置」，也可以直接进入通知渠道 `/notifications`。网页渠道无需 Telegram 登录。头仓、清仓和反手在采集确认后立即推送，无冷却。首次观察、切换来源或采样间隔超过 6 分钟时重建基线。

### 飞书、钉钉、微信、Discord 和 Bark 通知

每种渠道保存一个收件地址，可多选交易员或选一个标的。两类事件可分别开关。加减仓按订阅、账户、合约及方向独立计算，相对上次通知数量累计达到阈值时推送。阈值为 1% 至 100%，新订阅默认 10%，原订阅保留旧值。默认冷却 2 分钟，变动达到阈值两倍且不低于 30% 时立即推送。

| 渠道 | 需要填写的内容 |
| --- | --- |
| 飞书 | 群机器人 Webhook。使用关键词校验时添加「持仓观察」，开启加签时同时填写密钥。 |
| 钉钉 | 已有群机器人 Webhook。自定义关键词须与机器人设置中的一个关键词一致，默认 `DT`。开启加签时同时填写密钥。测试与实际推送使用同一关键词。 |
| 微信 | 关注「pushplus 推送加」公众号并完成实名验证，填写 [PushPlus](https://www.pushplus.plus/doc/guide/api.html) 消息令牌。转发受其[额度和频率](https://www.pushplus.plus/doc/help/limit.html)限制。 |
| Discord | 频道 Webhook 地址。 |
| Bark | `api.day.app` 的设备推送地址。 |

编辑时凭据留空可保留原配置，单独修改钉钉关键词无需重填地址。发送测试成功表示渠道已接受请求，实际送达以客户端为准。

**停止推送请先移除渠道。** 免登录订阅靠浏览器 Cookie 管理，清除 Cookie 会失去管理权限，服务端仍会推送。使用 Telegram 登录后显示该账号的配置，退出可回到浏览器订阅。

### Telegram 持仓订阅

在 [@positionWatchUp_bot](https://t.me/positionWatchUp_bot) 私聊发送 `/list` 查看订阅，`/open_notif` 开启全量通知，`/close_notif` 暂停该私聊的仓位推送和模拟跟单提醒。

通知渠道 `/notifications` 提供三种 Telegram 入口。[异动频道 @poswatch_live](https://t.me/poswatch_live) 单向播报关键仓位变化、多空共识和每日战报。交流群用于讨论行情和提名交易员。Bot 私聊可按交易员或标的定制提醒。公开链接未配置的入口会标明状态。

「TG 订阅」优先打开已配置的频道，未配置时仍打开原专题的 Bot 私聊。只关注特定交易员或标的时，点「订阅异动」后选择「TG 机器人」，也可以点频道消息中的「定制专属提醒」并在私聊点 Start。新专题加减仓阈值默认 10%，可选 5%、10% 或 20%，同合约同方向默认冷却 2 分钟。全量模式跳过专题阈值和冷却。

频道独立启用，开发预览运行 `node scripts/telegram-channel.mjs --dry-run`。详见[频道配置与验收](TELEGRAM-NOTIFICATIONS.md#频道配置与验收)。

#### Telegram 内联查询

在支持内联机器人的聊天中输入 `@positionWatchUp_bot BTC` 或 `@positionWatchUp_bot 熬鹰`，选择带采样时间的公开持仓卡片发送。详见[消息示例与投递规则](TELEGRAM-NOTIFICATIONS.md)及 [Webhook 配置与检查](MAINTENANCE.md#telegram-配置与检查)。

## 模拟跟单与战报

1. 在持仓行点击「我跟了」，确认交易员、合约、方向和虚拟本金。默认本金为 1,000 U，按 1 倍名义仓位计算浮动盈亏。参考价优先用保存时的标记价，缺失时用该仓位的开仓均价。
2. 在「我的跟单」查看盈亏或手动结束记录。同一交易员账户、合约和方向只能有一条进行中的模拟仓位。绑定 Telegram 后可跨设备找回记录，绑定链接 5 分钟内有效。
3. 绑定后开启「逃顶提醒」，若相邻快照显示该仓位减仓至少 50% 或平仓，机器人会发送提醒。

在收益、持仓、平仓或异动旁点击「生成战报」，可以预览并保存 PNG。战报保留数值、来源和北京时间，二维码指向对应账户。浏览器支持时还可以直接分享或复制图片。

## 回访、公开时间轴和使用统计

- 右上角「消息通知」按北京时间从新到旧汇总本浏览器看过的交易员的开仓、加仓、减仓和平仓。每个账户首次读取时建立基准，迟到的旧记录和价格变化不计为新增。打开消息会跳到对应合约并标为已读，也可以批量标记。分页或来源不完整时，批量标记只覆盖已列出的消息。
- 时间轴支持最近 7、30 或 90 天，每页 20 条。一次最多读取 501 条事件和 501 条发言，结果截断时页面会提示。公开发言明确提及标的，且持仓时段、账户和方向可以唯一匹配时，才显示关联。
- 在页脚「隐私与统计设置」中可允许、拒绝或撤回匿名统计。正式域名仅在访客同意后加载 Cloudflare Web Analytics。详见[统计范围与保留期限](MAINTENANCE.md#统计范围与保留期限)。

## 项目结构

| 目录 | 主要内容 |
| --- | --- |
| [app/](app/) | Next.js 页面、[统一导航](app/dashboard-layout.tsx)、[移动端样式](app/mobile.css)和 [API 路由](app/api/)。 |
| [lib/](lib/) | [账户与频道](lib/catalog.ts)、[数据读取](lib/upstream.ts)、[持仓过程](lib/position-lifecycle.ts)、[多空共识](lib/consensus.ts)。 |
| [lib/follows/](lib/follows/) · [lib/notifications/](lib/notifications/) · [lib/telegram/](lib/telegram/) | 跟单账户、渠道凭据、订阅与投递。 |
| [cloudflare/](cloudflare/) | [网页入口](cloudflare/site/)、[采集调度](cloudflare/collector/)、[私有服务](cloudflare/private/)和 [Pages 入口](cloudflare/pages/)。 |
| [services/binance-reader/](services/binance-reader/) | 独立部署的币安公开数据读取服务，接口和依赖均在此目录。 |
| [cloudflare/database/](cloudflare/database/) · [scripts/](scripts/) | SQL 迁移、回归测试、数据补录和线上检查。 |

## 从 GitHub 发布到 Cloudflare

1. 首次克隆后执行 `git config --local core.hooksPath .githooks` 启用[敏感文件检查](.githooks/pre-commit)。按 [GitHub Flow](AGENTS.md)，每个需求先 `git fetch origin`，再从最新主干创建独立分支，例如 `git switch --no-track -c feat/trader-search origin/main`。
2. 在分支上运行 [CI 的五项检查](.github/workflows/ci.yml)，推送该分支并发起 PR。验收后合并到 `main`，由 Cloudflare Workers Builds 自动构建并发布网页 Worker。禁止直推主干、追加空提交或调整 CI 来触发发布。
3. 切到已合并的提交，核对本地、GitHub `main` 和 Cloudflare 成功构建的提交 SHA，再核对该构建发布的 Worker 版本和正式域名的健康检查。详见[生产发布步骤](cloudflare/site/README.md#发布与采集交接)。

私有服务、采集器和 Pages 各自发布。涉及采集 SQL 的变更先发布兼容新旧查询的私有服务，再发布采集器。网站发布不改变任务归属。

## 币安采集与部署边界

| 运行位置 | 职责 |
| --- | --- |
| Cloudflare 网页 Worker 和 Pages | Worker 提供页面及用户 API，网页发布由 Workers Builds 触发。Pages 仅保留旧链接跳转和禁爬规则。 |
| Cloudflare 采集器、私有服务、D1 和巡检服务 | 每分钟调度、计算仓位、保存历史、核验申请、管理订阅和发送通知。 |
| Vercel `aoying-binance-reader` | 仅通过签名接口 `POST /api/binance` 读取公开数据，包括查询带单员名称和详情。无业务数据库、定时任务和通知凭据。 |

币安采集由 Cloudflare 调度。读取端只发布 [services/binance-reader/](services/binance-reader/) 目录，根目录[配置](vercel.json)关闭 Vercel Git 自动部署。旧项目仅提供静态 301 跳转和禁止抓取的 robots.txt，D1 中继已退役。详见[当前部署与回退](MAINTENANCE.md#当前部署与回退)。
