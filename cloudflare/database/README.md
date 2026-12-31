# Neon 到 Cloudflare D1 迁移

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

> 以下为 2026-12-22 数据库切换记录与当时的演练步骤。五户成交簿、24 项归档和 Neon 回退流程仅适用于那个切换窗口。生产归属以 D1 的 `cf_jobs` 为准。

## 2026-12-22 正式切换

| 检查项 | 记录 |
| --- | --- |
| 生产 D1 | 亚太区 `aoying-position-watch-d1`（`dc5c1d5b-526f-449a-bcf0-c63706750b37`）。 |
| 最终快照 | 北京时间 11:19:27 冻结 Neon。导入 25 张业务表共 5,379 行，校验 8 个序列位置。远端回导逐表对账一致，外键违规 0。 |
| 开放写入 | 北京时间 11:23:23 核对 D1 写入开关打开。恢复 10 个 Cloudflare 任务和 5 个 Vercel 任务，源库 25 张表继续拒绝写入。 |
| 切换版本 | 主线 `9e37a2c`。网页 `3dd4b8d1-f827-494a-b189-41e90e54e523`，私有服务 `c46a13c7-eff0-4d62-96a7-9bf6687aea94`，采集器 `7f2a113b-c3dd-4fc5-9a1b-cd6668796385`，Vercel `dpl_37dpejthkvAm38mUxk1GK4jMcbNi`。 |
| 线上验收 | 正式域名和 Pages 均通过 6 个仓位账户、5 个历史入口和 8 个动态频道的回归。五户币安成交簿和爽翻天历史均连续推进，6 户账户就绪，X 与 Telegram 连续两轮，日归档 24/24。 |
| 运维脚本 | 公开动态补录在隔离 D1 核对首屏、日存档、发言入库和重复提交。六份统计报表按最终快照与冻结的 Neon 对比 105 行，结果一致。 |

Neon 保留为写入冻结时的恢复点。D1 开放前的时间旅行书签取自北京时间 11:23:11（`00000002-00000016-00005149-8497b2828724413301c2150d09c1f0b6`）。恢复会影响书签之后的变更，须按下方回退步骤核对增量与送达回执。[D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)

## 2026-12-22 迁移前检查

| 检查项 | 结果 |
| --- | --- |
| 正式数据库 | 网页、私有服务和采集器分别通过各自的受限角色访问 Vercel 集成的 Neon。PostgreSQL 18.7，约 15.2 MB，25 张业务表，84 条行级策略，8 个业务函数和 5 个用户触发器。Cloudflare 账户原有 D1 与 Hyperdrive 数均为 0。 |
| 写入归属 | `cf_jobs` 有 10 行归属 Cloudflare，5 行归属 Vercel。Vercel 仍提供四户币安官方补充数据及爽翻天成交簿和历史。线上采集器另有 `collector_trader_schedule` 策略和 `trader-recovery` 任务，恢复演练使用对应策略。 |
| D1 演练库 | 亚太区 `aoying-position-watch-neon-migration` 占用约 6.5 MB，保存北京时间 10:28:46 的 25 张业务表、5,364 行和 8 个序列高水位。远端回导逐表核对列、主键、行数和 SHA-256。回导数据在隔离 PostgreSQL 演练恢复后再次对账，恢复脚本会拒绝覆盖已有记录。 |
| 正式站 | 仓位、历史和动态共 19 个入口回归通过。账户采集、币安成交簿、轮询和归档健康检查均为 HTTP 200。当日归档 24/24，21 项新鲜、3 项延迟。`origin/main`、成功构建和正式域名均对应 `b12b811`，网页 Worker `6b7d696f` 承接全部流量。 |

## 方案

现有数据量符合 D1 容量限制。网页与采集端通过内部服务的固定操作访问限定的数据范围，私有 Worker 处理账户、通知和投递。快照、事件与发件箱使用同一数据库的批事务。采集器检查任务归属、采样时间和幂等键。

Hyperdrive 可为现有 PostgreSQL 提供连接池，数据仍存于 Neon。Cloudflare Containers 的本地磁盘随容器生命周期变化；容器快照与挂载的对象存储无法提供现有数据库的提交语义。参见 [Cloudflare 数据库选型](https://developers.cloudflare.com/workers/databases/connecting-to-databases/)、[D1 事务](https://developers.cloudflare.com/d1/sql-api/sql-statements/#transactions)和 [Containers 存储](https://developers.cloudflare.com/containers/faq/#is-disk-persistent-what-happens-to-my-disk-when-my-container-sleeps)。

## 全库演练

从 Neon 的同一个只读 `REPEATABLE READ` 事务导出全部业务表。如果源角色受行级策略过滤，导出立即失败。在专用空 D1 导入后重新导出，对照列、主键、行数和内容摘要。快照按原列名保存 PostgreSQL 的文本值，以保留精确小数、长整数、时间戳、JSON 和 SQL NULL。D1 内的 `neon_snapshot_manifest` 同时记录源列类型、约束和序列高水位。这个库供迁移演练和数据对照。运行时约束、索引、权限、默认值和存储函数需要在业务实现中验收。

使用已授权的 `NEON_DATABASE_URL` 加载生产源连接，临时目录和导出文件只供当前账号访问。`D1_MIGRATION_DB` 指向 Cloudflare 账户内已核对的独立空库。以下命令从仓库根目录运行，SQLite 回导核验使用 Node.js 24.10 及更新版本提供的授权回调。

```sh
(
  set -eu
  umask 077
  snapshot_dir=$(mktemp -d)
  trap 'rm -r -- "$snapshot_dir"' EXIT
  node cloudflare/database/snapshot.mjs capture "$snapshot_dir/neon"
  node cloudflare/database/snapshot.mjs verify "$snapshot_dir/neon/manifest.json" "$snapshot_dir/neon/snapshot.sql"
  npx wrangler d1 execute "${D1_MIGRATION_DB:?请设置专用空 D1 库}" --remote --file="$snapshot_dir/neon/snapshot.sql" --yes
  npx wrangler d1 export "$D1_MIGRATION_DB" --remote --output="$snapshot_dir/d1.sql"
  node cloudflare/database/snapshot.mjs verify "$snapshot_dir/neon/manifest.json" "$snapshot_dir/d1.sql"
)
```

同一份快照文件用于本地和远端验收。重新演练使用空库。容量与计费按实际查询读取、写入及索引更新量测量。参见 [D1 容量限制](https://developers.cloudflare.com/d1/platform/limits/)和 [D1 计费](https://developers.cloudflare.com/d1/platform/pricing/)。

## PostgreSQL 恢复演练

`recover` 从已验证的 D1 导出生成数据恢复 SQL，并写入原序列的高水位。先在隔离 PostgreSQL 安装对应版本的业务表、索引、触发器和角色策略。`cf_jobs` 也须为空，初始化时留出任务表供快照恢复。恢复事务会检查所有目标表为空，保留外键和唯一约束，并在写入精度数据时暂缓用户触发器。

```sh
node cloudflare/database/snapshot.mjs recover /path/to/manifest.json /path/to/d1.sql /path/to/recovery.sql
PGDATABASE=isolated_restore psql -X --set=ON_ERROR_STOP=1 --file=/path/to/recovery.sql
```

将恢复环境的主机、用户和数据库名全部核对为隔离目标。保留一次快照的清单和 D1 回导文件供恢复，使用后清理临时副本。序列取自源库保留的高水位，可以高于表中最大的已提交记录。

需要取回清单时，用 `wrangler d1 execute <演练库> --remote --json --command='SELECT snapshot FROM neon_snapshot_manifest'` 读取返回值中 `[0].results[0].snapshot` 的 JSON 文本，存为恢复命令使用的清单文件。

## 正式切换验收

本次切换的入口包括正式站公开读取、私有写入、Telegram 回调、分钟采集、日归档和 Vercel 剩余币安任务。先在隔离 D1 中验证每条生产路径的账号权限、并发提交、时间戳、数据精度和失败恢复，再发布正式绑定。

1. 对照当前 PostgreSQL 的公开读取范围、私有会话、所有权校验与后台权限。隔离回放账户合并、双代凭据、绑定与找回、数值精度、重复 Telegram 更新、并发抢占、超时未知回执、归档和清理。每项写入失败都应恢复到一致状态。
2. 将仍归属 Vercel 的四个 `binance/…` 任务及爽翻天历史逐项接入新的采样写入路径。检查历史游标、五户成交簿、账户隔离、时间戳和事件去重。检查旧域名的隐私撤回和已有会话续签路径。
3. 切换窗口内暂停所有 Neon 写入入口，等采集与通知租约及在途请求释放。将最终一致快照导入已验收的空生产表，复核各表、序列位置、游标、待投递记录和凭据。网页、私有服务、采集器以及旧端统一切换后，再开放写入和投递。
4. 连续核对至少两轮实际采样、轮询、发件箱去重及正式域名四项健康检查。写入开放前可以直接恢复原版本与 Neon；开放后须先暂停目标写入、审计增量与未知回执，按业务主键核对并回写后再恢复原库。保留 Neon 恢复点，完成验收后另行处理旧库保留期限。

### 正式发布步骤

现有 D1 使用 `event-page-indexes.sql` 补齐事件类型、平仓及变动分页索引。执行 `npx wrangler d1 execute aoying-position-watch-d1 -c cloudflare/private/wrangler.jsonc --remote --file=cloudflare/database/event-page-indexes.sql` 后，先发布兼容旧查询的私有 Worker，再发布依赖新查询的网页 Worker。新库的 `schema.sql` 已包含这些索引。

网页读权限由 `ArchiveReader` 和限定范围的 D1 视图共同控制。采集器通过 `CollectorStore` 执行有限的 SQL。私有服务只通过内部绑定提供 D1 读写能力。使用 `node cloudflare/database/statements.mjs` 检查清单与源码一致，用 `node --test cloudflare/database/check-runtime.mjs` 检查 D1 批事务及访问范围。

1. 在隔离 D1 导入 `snapshot.mjs seed <清单> <快照 SQL> <输出 SQL>` 的输出，回导后用 `verify-runtime` 对照所有业务列和主键，另查 `sqlite_sequence`、通知设备序列及 `PRAGMA foreign_key_check`。三类 Worker 均通过项目构建和打包预检。
2. 提前上传私有和采集 Worker 的 D1 版本并记录当前生产版本。
3. 使用 `source-control.mjs hold <所有者文件>` 保存原归属并让旧任务停止续排。等待租约和旧端执行窗口结束，通过 `inspect` 核对。使用 `freeze` 锁住源表写入和浏览器设备序列。以此时点重新抓取一致快照并导入正式 D1 `aoying-position-watch-d1`，复核所有表及序列。D1 的写入开关初始关闭。
4. 切换私有服务与采集版本。网页按主线发布流程启用 D1，核对归档接口的 `X-Aoying-Source` 为 `d1`。核对线上读路径后执行 `activate-sql` 生成的 SQL，恢复原任务归属并开放写入。等待轮询和六户币安成交簿推进，再用 `node scripts/verify-live.mjs site d1` 验收。

开放 D1 写入前需要回退时，先恢复已记录的各端版本，并通过 `source-control.mjs resume-source <所有者文件>` 恢复 Neon 的写入权限、设备序列和任务归属。临时文件按受限权限保存至验收结束。
