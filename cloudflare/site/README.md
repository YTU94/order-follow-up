# Cloudflare 正式站

[线上站点](https://aoying-position-watch.yuanjiankang94.workers.dev/) 使用 Next.js 和 [OpenNext](https://developers.cloudflare.com/workers/framework-guides/web-apps/nextjs/)。根目录 wrangler.jsonc 发布网页，cloudflare/collector/wrangler.jsonc 发布无公网入口的分钟定时器。Neon 存储原数据，公开渲染、采集和私有 API 使用不同的角色。

## 当前交接范围

- 网页、RSC、脚本、样式、站点地图和分享图片来自 Cloudflare。11 张分享图在构建时生成。在线生成专题图片曾触发错误 1102。公开页面不缓存浏览器隐私数据。
- 仓位、历史、持仓过程、共识、交易员时间线由只读接口直查 Neon。动态优先读取存档，支持的分页和过期动态由原有公开来源读取，失败保留可用存档。btc7875 只展示最近保存的结果。
- OKX 和熬鹰 X 已交给独立 Cron。按 UTC 每分钟安排全量账户，X 和订阅每两分钟交错。调度器只执行 cf_jobs 中明确归属 cloudflare 的任务。历史由原有采集器按四分钟刷新，存在游标或失败时继续补采。UTC 01:31 是日归档时段。
- 币安五个账户仍归原端。四个能取到监测快照，官方成交簿完整性尚未确认。爽翻天公开组合详情在 Cloudflare 实测 HTTP 403。不可把源站拒绝解释成清仓。btc7875 没有取得新内容。日归档、订阅检查和投递仍归原端。
- 登录、跟单、申请表单、站内匿名统计、跟单计数和归档及轮询健康检查仍经过原接口。Telegram 入口未切换。保留原域名和 Vercel 任务，直到这些依赖消除。浏览器凭据按域名隔离。

## 2026-12-20 交接记录（北京时间）

网页版本 15a9b82b、采集版本 08c7b159。原端 GitHub main 和 Vercel 生产提交同为 5a2bcd7。交接前先暂停两个任务。22:54:55 鎏渊已更新，OKX 仍停在 22:53:56，确认旧端跳过该账户。Cloudflare 初次接手时，OKX 和 X 分别间隔约 100 秒和 154 秒，后续记录如下。

| 任务 | Cloudflare 完成时间 | 结果 |
| --- | --- | --- |
| 熬鹰 OKX | 22:55:37、22:56:36、22:57:36、22:58:36 | 连续 4 轮 fresh，间隔 59、60、60 秒 |
| 熬鹰 X | 22:56:36、22:58:36 | 连续 2 轮 fresh，间隔 120 秒 |

22:58:42 原站提交对应的任务健康检查返回 HTTP 200，X 为 fresh，Telegram 为 active。站点回归两次通过，覆盖 6 个当前仓位、5 个历史入口、8 个动态频道和专题分享图。爽翻天当前仓位属未公开，btc7875 显示历史快照。鎏渊 ANTUSDT 空仓 7000，持仓中，5 条已知变化。共识参与 5 个账户。首屏一次 503 后复测正常。私有服务仅在本地用合成密钥验证，私有角色安装测试已回滚。没有迁移 Telegram webhook、清除业务记录、发送测试通知或升级套餐。

## 构建和核对

在 Node.js 24 的干净检出中执行。只传公开配置进行构建。勿向构建目录放入生产密钥、数据库连接或 Wrangler 令牌。

```sh
npm ci
npm run build
node --test cloudflare/site/check.mjs cloudflare/collector/check.mjs
node cloudflare/private/check.mjs
NEXT_PUBLIC_TELEGRAM_BOT_USERNAME=positionWatchUp_bot npm run build:cf
npx wrangler deploy --dry-run --no-autoconfig
npx wrangler deploy -c cloudflare/collector/wrangler.jsonc --dry-run --no-autoconfig
npx wrangler deploy -c cloudflare/private/wrangler.jsonc --dry-run --no-autoconfig
node scripts/verify-live.mjs https://aoying-position-watch.yuanjiankang94.workers.dev
```

核实 Wrangler 账户、现有版本和绑定后，用对应配置去掉 --dry-run 发布。网页仅需 CF_READER_DATABASE_URL。采集端仅需 CF_COLLECTOR_DATABASE_URL。不要在已接管任务的采集端发布探针或空的 triggers。只读探针应在未绑定数据库、没有定时器的独立测试资源上运行，使用随机 PROBE_KEY，测试后立即关闭。

## 数据库授权与部署顺序

首次安装时在事务内执行 reader.sql 和 requests.sql，再执行 ../collector/install.sql。密码由安全随机数生成，在相应事务内参数化设置 aoying.reader_password 或 aoying.collector_password。不要重复执行建角色语句。cf_jobs.owner 仅由管理员修改，业务 Worker 不得自行取得任务所有权。数据库管理员连接不能写入 Worker。新增账户时同步检查目录、策略、分配行及读写测试。

../private 是仅限服务绑定调用的私有处理端。核对机器人身份、旧站 webhook 和通知凭据后，用 aoying.private_password 安装 ../private/install.sql。通过加密绑定提供 CF_PRIVATE_DATABASE_URL、NOTIFICATION_CREDENTIALS_KEY、CRON_SECRET、TELEGRAM_BOT_TOKEN、TELEGRAM_WEBHOOK_SECRET。私有角色不能访问 notification_rotation。

2026-12-21，旧站 eb6bf8f 已用原密钥逐条校验并生成新密文和恢复摘要。2391cd5 支持两代密钥并移除了临时迁移任务。确认部署生效、在途请求结束且没有投递租约后，在同一事务按渠道 ID、版本、原密文和摘要核对并交换两组密文与摘要。新密钥验证了全部 3 条通知记录、2 个账户。3 笔跟单的归属和 Telegram 订阅保持不变。旧恢复摘要和备用摘要都有效，旧站可在用户回访时续签设备及跟单 Cookie。不同域名的 Cookie 和浏览器本地存储相互隔离。

旧站保留 NOTIFICATION_CREDENTIALS_KEY 和 NOTIFICATION_CREDENTIALS_KEY_NEXT。新站仅用后者的值作为 NOTIFICATION_CREDENTIALS_KEY。回退时保留 2391cd5 或后续兼容版本，先停新入口，等投递租约结束，仅可交换版本仍一致且已核验的记录。不得覆盖后续修改的通知配置。保留恢复摘要、跟单、游标和投递去重记录。

新站的 CRON_SECRET 和 TELEGRAM_WEBHOOK_SECRET 各自独立生成。旧站继续使用原值。切换前重新检查 position_follow_verifications、匿名统计偏好和未过期挑战，保留旧站的隐私管理入口。切换 Telegram 时须同步注册新 webhook 和 secret_token，保留待处理更新。不得将旧签名的匿名设备直接视为新设备，先确认已完成续签或保留原站管理入口。

网页与采集端都需要名为 PRIVATE_API 的服务绑定，指向 aoying-position-watch-private。未配置时网页只对明确列出的业务 API 使用原站。不要在后台绑定验证前移交 daily 或 telegram。订阅使用原有事务发件箱和按目标去重，满批次分传输方式处理，未确认结果保留待核查。入站启用还需在网页配置 BOT_INBOUND=on，并验证签名拒绝、更新去重、旧入口停用和 Telegram getWebhookInfo。不要丢弃在途更新。

## 交接与回退

1. 核实原端包含 5a2bcd7 的归属检查，且生产配置可读取 cf_jobs。先将选定任务由 vercel 改为 hold，只影响这些任务。记录旧端最后提交，核实队列、租约、游标和待投递项，等待旧请求结束。
2. 在没有活动租约的条件下将 hold 改为 cloudflare。使用下面的只读查询检查连续两轮及业务存档，不以部署成功作为采集完成的证明。hold 和 cloudflare 下旧端都跳过任务。
3. 异常时先将对应行改为 hold，确认在途结束，保留游标、交易事件、去重和未知回执。再恢复 vercel。需要重新启动已停止的队列时，通过受保护的旧端 POST /api/cron/collect 提交 {"seed":true}。核实两轮后再处理其他任务。先恢复所有任务所有权再回滚旧端到不含检查的版本。
4. 网页可单独退回 56a6cde0-d56c-4b36-8516-d903a0d7b8ef。该版本依赖原站 SSR，保留只读绑定。网页回退不会移交采集。

```sql
SELECT job, owner, slot, leased_until > now() AS busy, finished_at, state, prior_at, prior_state
FROM cf_jobs ORDER BY job;
SELECT feed_key, collected_at, packet->'current'->>'state', packet->'history'->>'state', packet->>'state'
FROM watch_feed WHERE feed_key LIKE 'job/trader-position-archive/%' OR feed_key='activity/x';
```

[免费版限制](https://developers.cloudflare.com/workers/platform/limits/) 按账户和单次调用计算。短窗口回归不能证明 CPU P99、全天余量或连续 72 小时稳定性。保留故障响应和源状态，不得据此声称已完全脱离 Vercel。
