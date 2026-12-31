# Cloudflare D1 数据库

正式站的仓位、历史、共识和动态按原口径从 D1 读取，通知、Telegram、交易员申请、模拟跟单及账户管理继续使用已有记录。币安任务按 `cf_jobs.owner` 归属执行。Cloudflare 通过独立的 Vercel 读取端获取公开数据，读取端没有数据库权限。

四个补采任务复用同账户主任务的分钟租约，爽翻天、Sky株式会社、智能操作星1号和星辰社区-意钦各用自己的主任务租约。Private 对 Collector 的授权同时支持交接后的上一版和当前版分钟查询。运行 `node cloudflare/database/statements.mjs --write` 只更新当前归档及采集端的清单。详见[生产健康检查](../../MAINTENANCE.md#生产健康检查)与[交接和回退](../site/README.md#交接与回退)。

新增账户统一执行[接入与验收流程](../../TRADER_ONBOARDING.md)，使用[初始化模板](trader-baseline.sql)与[只读对账](check-trader.sql)。新增回放账户时，按 [schema.sql](schema.sql) 为四个 `site_` 仓位视图追加账户键。首次接入 `smartstar1` 时，新增同名 `hold` 任务和 `job/trader-position-archive/smartstar1` 基线，记录初始化时间 `checkedAt` 和 `current = {"state":"unavailable","snapshot":null}`。已有记录不得覆盖。读取端、私有服务和采集器就绪后，仅启用该任务，核对两轮采样及历史去重。

## 历史保留和索引发布

现有 D1 在低峰期执行以下增量迁移。四个索引均可重复创建，新库已包含在 [schema.sql](schema.sql)。平仓索引包含公开视图的 `message_id IS NULL` 条件列，按账户、来源和平仓 ID 查找。其余三个索引用于按时间分批清理。

```sh
npx wrangler d1 execute aoying-position-watch-d1 -c cloudflare/private/wrangler.jsonc --remote --file=cloudflare/database/arch-p0-indexes.sql
```

1. 核对迁移和 `node cloudflare/database/statements.mjs`。生命周期时间范围和归档写入内容通过绑定参数调整，归档和采集 SQL 授权清单不变。无开仓时间时，从仓位采样或平仓时间向前查 90 天。
2. 按[发布手册](../site/README.md#发布与采集交接)记录原版本和绑定。先发 Private，核实旧 Site 和 Collector 仍能读写，再发 Collector 并核对连续两轮入库。合并 PR 后等待 Workers Builds 自动发布 Site，核对正式域名版本和流量，最后发 Monitor。回退顺序相反，保留索引。
3. UTC 01:31 的日任务持有租约且允许写入时，清理超过 120 天的快照、事件及结束已超过 120 天且不再跟踪的共识信号。每表每批最多删除 250 行，每天最多 64 批。保留各账户各来源的最新快照和能按合约、方向、开仓时间关联的活跃开仓事件。Collector 写入前按同一窗口过滤历史补采，避免重新插入过期记录。回退代码不会恢复已删除的数据。

## 共识信号归档与回测

首次上线在 D1 执行 [consensus.sql](consensus.sql)，只新增表、索引和 `consensus` 任务，保留原有任务归属。依次更新币安读取端、Private 和 Collector，再合并网页。回退保留表和游标。检查 `cf_jobs` 连续两轮状态和 `/api/consensus?tracking=1` 的入场价、观察进度。首页「多空共识汇总」当前页签下的「信号跟踪」按信号发出时间展示近 30 日，支持按强弱、多空筛选。

每分钟采集后只在非回放账户快照完整时判定。首次可操作的同向共识冻结当时的参与者、统计、评分和目标。持续同向只计一次，方向中断后同标的同方向仍需距上次入场至少 24 小时。首批从上线时可见的信号开始，不回填过去的决策。没有可核验的币安合约时跳过。

按信号后下一整分钟的币安标记开盘价入场，4、12、24 小时分别取期末收盘价，做空将标的收益取反，均按 1 倍且未扣成本。每个期限独立统计已取得收益的样本，收益大于零计胜。另按 24 小时内的分钟高低点记录原始 TP 和 SL 各自首次触价，不提前结束固定期限观察。入场前已越过的水平排除，同分钟双触不判先后。首次入场后通常每 5 分钟更新，到期即时检查。缺线从断点重试，入场 48 小时后仍缺失标为 incomplete。已确认的结果保留，未观测的收益保持空值。

## Telegram 账号资料

网站顶部和移动端「更多」通过只读 `GET /api/me` 显示账号。无身份 Cookie 时不访问 D1。通知渠道按服务商去重，专题不含全量推送标记，跟单仅统计 OPEN。
- `users.id` 是主账号。已绑定的 `pw_follow_session` 优先于旧通知会话，HTTPS 使用 `__Host-` 前缀。旧通知会话在有效期内仍可读，若尚未升级或已登录设备残留游客渠道，浏览器收到 `X-Account-Upgrade` 后同源 POST `/api/follow-account` 的 `upgrade`，补齐账号并换发主会话。两个已绑定的 Telegram 账号互不合并。
- 所有新登录使用 `bind_` 和双端六位码。旧 `hooks_` 链接仅在原有效期内可兑换一次。原浏览器确认后，同一 D1 batch 完成令牌兑换、跟单合并、通知账号登记与设备迁移。成功后清掉设备、配对与旧通知 Cookie。退出只清会话和本机恢复凭据，云端数据保留。
- 同一服务商以云端为准，删除游客的全部同类目标和待投递任务。其余按新归属重新加密，保留渠道 ID、revision 和队列。不可读的密文随记录转移，须在通知渠道重新填写。合并数按实际迁移的服务商和跟单记录计，冲突另计。已发往第三方的请求无法撤回。
- 本次会话统一沿用已有表和私有路由。已完成账号资料迁移的站点跳过下方第 1 步的加列操作，保留现有 SQL 哈希。

1. 核对 D1 绑定和 Private 版本，记录恢复点。新库使用 `schema.sql`。旧库执行 `node cloudflare/database/account-identity.mjs --remote`。脚本读取 `PRAGMA table_info(users)`，只执行 [增量 SQL](account-identity.sql) 中缺失的列，支持重复执行。两列允许 NULL，原账号下次与机器人交互时补齐。
2. 先发布 `cloudflare/private/wrangler.jsonc`，保留既有变量、密钥、绑定和分钟定时器。新增 SQL 只在 Private 通过 D1_DB 执行，不授予 ArchiveReader、CollectorStore 新权限。用 `node cloudflare/database/statements.mjs` 核对哈希清单。
3. 合并主干自动发布 Site，检查 `/api/me` 未登录响应无 Set-Cookie、使用 private, no-store，运行 `node scripts/verify-live.mjs site d1`。回退时先回退 Site，再回退 Private，保留两列和用户数据。

## 正式发布步骤

现有 D1 使用 `event-page-indexes.sql` 补齐事件类型、平仓及变动分页索引。执行 `npx wrangler d1 execute aoying-position-watch-d1 -c cloudflare/private/wrangler.jsonc --remote --file=cloudflare/database/event-page-indexes.sql` 后，先发布兼容旧查询的私有 Worker，再发布依赖新查询的网页 Worker。新库的 `schema.sql` 已包含这些索引。

网页读权限由 `ArchiveReader` 和限定范围的 D1 视图共同控制。采集器通过 `CollectorStore` 执行有限的 SQL。私有服务只通过内部绑定提供 D1 读写能力。使用 `node cloudflare/database/statements.mjs` 检查清单与源码一致，用 `node --test cloudflare/database/check-runtime.mjs` 检查 D1 批事务及访问范围。

[schema.sql](schema.sql) 是新库和测试的唯一建表来源。表结构更新须附增量 SQL，并用隔离库验证。执行远端变更前记录版本及 D1 恢复点。回退 Worker 不会回退数据库，恢复数据前须核对此后的增量写入。

1. 核对迁移、服务绑定与 `statement-hashes.json`。新增 SQL 时保留滚动期间仍在用的授权哈希，先发 Private，再发 Collector。
2. 核对两次独立采样和原任务归属，合并 PR 后由 Workers Builds 发布 Site。按[发布手册](../site/README.md#发布与采集交接)核对版本、流量、`X-Aoying-Source: d1` 与健康检查。
3. 仅当巡检逻辑有更改时独立更新 Monitor。Pages 只提供旧链接跳转，不需要站点服务绑定。

## 2026-12-22 正式切换

| 检查项 | 记录 |
| --- | --- |
| 生产 D1 | 亚太区 `aoying-position-watch-d1`（`dc5c1d5b-526f-449a-bcf0-c63706750b37`）。 |
| 最终快照 | 北京时间 11:19:27 冻结 Neon。导入 25 张业务表共 5,379 行，校验 8 个序列位置。远端回导逐表对账一致，外键违规 0。 |
| 开放写入 | 北京时间 11:23:23 核对 D1 写入开关打开。恢复 10 个 Cloudflare 任务和 5 个 Vercel 任务，源库 25 张表继续拒绝写入。 |
| 切换版本 | 主线 `9e37a2c`。网页 `3dd4b8d1-f827-494a-b189-41e90e54e523`，私有服务 `c46a13c7-eff0-4d62-96a7-9bf6687aea94`，采集器 `7f2a113b-c3dd-4fc5-9a1b-cd6668796385`，Vercel `dpl_37dpejthkvAm38mUxk1GK4jMcbNi`。 |
| 线上验收 | 正式域名和 Pages 均通过 6 个仓位账户、5 个历史入口和 8 个动态频道的回归。五户币安成交簿和爽翻天历史均连续推进，6 户账户就绪，X 与 Telegram 连续两轮，日归档 24/24。 |
| 运维脚本 | 公开动态补录在隔离 D1 核对首屏、日存档、发言入库和重复提交。六份统计报表按最终快照与冻结的 Neon 对比 105 行，结果一致。 |

旧源已退役。[当时的切换记录](https://github.com/YTU94/order-follow-up/blob/14b6b88940985255683767c26a537554835e50ac/cloudflare/database/README.md)保留演练与对账过程。历史导出可用 `node cloudflare/database/snapshot.mjs verify <清单> <快照 SQL>` 离线核对。
