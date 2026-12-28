# 服务端数据获取与监听修复复盘

2026-12-16 的[数据源管理审查](DATA_SOURCE_REVIEW.md)单独记录了鎏渊来源切换、两项 P1 修复和两项待跟进的 P2。

原审查基线为 [`a40b24a`](https://github.com/YTU94/order-follow-up/commit/a40b24accfcce03dea63ddf22aaa9a5f58ac51de)，日期为 2026-12-09。审查覆盖 6 个账户、7 个动态频道的公开数据接入、首屏缓存、每日归档、X 轮询和 Telegram 持仓订阅。两项 P1 和五项 P2 均已修复。

## P1 修复

### 1. 官方旧仓位误标为新采样（已修复）

- **修复与提交**　刷新 OKX 和币安的当前仓位时直取上游，绕过 Next.js 响应缓存。Neon 缓存规范化快照，回退旧仓位时保留原采样时间并标记延迟。Telegram 按有效采样间隔判断是否重建基线。[提交 `ada3816`](https://github.com/YTU94/order-follow-up/commit/ada3816516e7566a7c870fa85918ce078425c1b8) · [OKX 采集与时间戳](lib/upstream.ts#L53-L60) · [币安持仓读取](lib/upstream.ts#L127-L133)
- **回归通过**　用实际 Next.js fetch 缓存实现和隔离数据库验证上游中断 31 分钟。期间两家交易所的旧仓位保留原采样时间。恢复首拍写入新基线，通知队列为空。[仓位故障回归](scripts/check-polling.mjs#L26-L65) · [基线规则](lib/telegram/events.ts#L36-L49)

### 2. Telegram 轮询在故障后断链（已修复）

- **修复与提交**　查到活跃订阅或订阅状态暂时未知时，先预约下一拍，再处理采集和投递。确认无订阅时结束轮询。[提交 `ada3816`](https://github.com/YTU94/order-follow-up/commit/ada3816516e7566a7c870fa85918ce078425c1b8) · [续拍逻辑](lib/telegram/poller.ts#L29-L44)
- **回归通过**　模拟 Neon 查询失败持续 62 分钟，超过单条队列消息的 3,600 秒保留期。续拍持续入队，数据库恢复后自动采集，订阅清空后停止续拍。[续拍回归](scripts/check-polling.mjs#L67-L131)

## P2 修复

### 3. 旧快照占用日归档且失采状态不明（已修复）

- **修复与提交**　`watch_daily` 按 UTC 日暂存延迟样本，当天首份 `fresh` 快照可替换 `stale`。首份新鲜样本保留到归档过期。每日采集记录新鲜、延迟、不可用及已入档条数。[归档修复 `e614371`](https://github.com/YTU94/order-follow-up/commit/e6143710af5175fc02ba7a269662005336720713) · [归档健康统计 `49430e2`](https://github.com/YTU94/order-follow-up/commit/49430e281c31c935d8d4310e488a08518d64850b) · [写入条件](lib/archive.ts#L55-L67)
- **回归通过**　隔离数据库验证先延迟、后新鲜、再取到更新快照的顺序，当天归档保留首份新鲜快照。采集接口的 20 条数据流全回退到延迟快照时，实测返回 HTTP 503，并报告 20 条延迟及 0 条不可用。[归档回归](scripts/check-archive.mjs#L18-L43) · [全源退化检查](scripts/check-production.mjs#L4-L12)

### 4. X 首屏回退到旧帖子（已修复）

- **修复与提交**　X 首屏用 `updatedAt` 比较版本，先保存到 Neon 的 `watch_feed`，再写入 180 秒的 Vercel Runtime Cache。缓存未命中时读取持久化快照。更新时间更早或标记为延迟的响应会保留已有快照并显示延迟。[提交 `e614371`](https://github.com/YTU94/order-follow-up/commit/e6143710af5175fc02ba7a269662005336720713) · [快照选择与缓存](lib/upstream.ts#L191-L235)
- **回归通过**　模拟更新时间更早的延迟响应和正常响应，以及时间相同但内容较旧的响应，首屏均保留最新帖子。清空 Runtime Cache 并让上游返回 HTTP 503 后，Neon 仍能提供该快照。[X 首屏回归](scripts/check-archive.mjs#L67-L124)

### 5. Telegram 发送成功后写库失败导致重发（已修复）

- **修复与提交**　发送前持久化投递尝试，将该条记录的 `due_at` 设为 `infinity`。确认成功后结案。收到明确且可重试的拒绝时重新设定到期时间，按退避补投。[提交 `e614371`](https://github.com/YTU94/order-follow-up/commit/e6143710af5175fc02ba7a269662005336720713) · [投递实现](lib/telegram/notifier.ts#L40-L75)
- **回归通过**　模拟发送成功、结果事务失败和 90 秒租约过期，同一事件仍只发送一次。另验证请求超时会保留结果不明的记录，Telegram 明确返回 429 时可在退避后补投。[投递回归](scripts/check-telegram.mjs#L64-L96)

### 6. 无法解析的币安信号遮住快照差分（已修复）

- **修复与提交**　找到至少一条有效交易信号才采用信号首屏。预算内缺少有效信号时，按相邻完整快照显示净变动，并用 `incomplete` 标记来源记录缺口。[提交 `e614371`](https://github.com/YTU94/order-follow-up/commit/e6143710af5175fc02ba7a269662005336720713) · [异动首屏选择](lib/upstream.ts#L242-L273)
- **回归通过**　一条格式变化的信号和两份可比较的持仓报告同时存在时，异动接口返回快照差分，其中有一条加仓记录，`incomplete` 为 `true`。[异动回归](scripts/check-positions.mjs#L142-L158)

### 7. 冷首屏绕过采集租约重复请求上游（已修复）

- **修复与提交**　并发冷读遇到其他请求持有的采集租约时，等待 750 毫秒后回读一次。快照仍未就绪时返回 `unavailable`。每日归档先读 OKX 历史，再采集依赖该历史的异动。[提交 `e614371`](https://github.com/YTU94/order-follow-up/commit/e6143710af5175fc02ba7a269662005336720713) · [冷读逻辑](lib/archive.ts#L30-L50) · [归档依赖顺序](https://github.com/YTU94/order-follow-up/blob/e6143710af5175fc02ba7a269662005336720713/app/api/cron/collect/route.ts#L49-L62)
- **回归通过**　并发冷读只让租约持有者调用上游。隔离数据库的每日采集验收也确认，OKX 历史和异动从空缓存开始共用一次上游读取，两条数据流均成功入档。[冷读回归](scripts/check-archive.mjs#L45-L65)

## Telegram 投递取舍

Telegram 请求超时、发送结果无法写回，或进程在实际发送前退出，都可能留下结果不明的投递。系统保留尝试记录供排查，并暂停该条自动补投，以降低重复通知的风险。若消息在故障前尚未发出或未到达 Telegram，这条通知可能漏发。[投递与日志](lib/telegram/notifier.ts#L40-L75)

## 生产验收

- **P1 发布**　2026-12-09，`npm run build` 通过。生产域名切换到 `ada3816516e7566a7c870fa85918ce078425c1b8`，Vercel 部署为 `READY`，部署日志出现 Telegram 轮询完成记录。[P1 生产部署](https://vercel.com/ytu94s-projects/aoying-position-watch/By6Bsjh1ECaREe4GvAX9nUcv7JNG)
- **P2 发布**　2026-12-09，`npm run build` 和隔离 PostgreSQL 回归通过。生产域名切换到 `e6143710af5175fc02ba7a269662005336720713`，Vercel 部署为 `READY`。北京时间 22:26，GitHub Production health 验收通过，X 和 Telegram 各完成连续两轮。验收结果为 X `fresh`、Telegram `active`。[P2 生产部署](https://vercel.com/ytu94s-projects/aoying-position-watch/HteiPEP4U1By2yDPryHZYHCvUPCk) · [生产验收记录](https://github.com/YTU94/order-follow-up/actions/runs/48322962283/job/148370240532)
- **验证范围**　推送验收检查实际生产轮询。日归档的生产检查按日程执行。本复盘中的故障注入使用隔离 PostgreSQL、模拟上游响应和模拟 Telegram 发送器。[当时的生产检查配置](https://github.com/YTU94/order-follow-up/blob/e6143710af5175fc02ba7a269662005336720713/.github/workflows/production-health.yml#L25-L61)

## 依赖告警核对

2026-12-09 核对的生产基线为 `55c110619d6d9283db8ad7ea4ff59600db1ee98e`，Vercel 构建日志确认使用 Next.js 16.3.4。`npm audit --omit=dev` 在该版本下报告 6 个受影响的依赖条目，其中 Next.js 对应 3 份严重级别的公告。[生产基线部署](https://vercel.com/ytu94s-projects/aoying-position-watch/GJY1LQSGT6UoXbfiFUFkmzCj1A7Q)

### Next.js 严重公告

| 公告 | 当前生产配置核对 |
| --- | --- |
| `GHSA-vcvr-r3jv-pc5j` | 版本命中。Node.js 的 `ImageResponse` 使用固定模板和本地字体，专题图从预设目录选取文案。请求参数用于查找专题，渲染内容来自匹配到的目录项。未发现公告要求的外部输入进入 SVG 渲染路径。[分享图实现](lib/share-image.tsx#L10-L28) · [专题查找](lib/topic-route.ts#L8-L12) · [上游公告](https://github.com/vercel/next.js/security/advisories/GHSA-vcvr-r3jv-pc5j) |
| `GHSA-2464-fhr4-w9xw` | Next.js 版本命中。锁文件中的 `sharp` 版本为 0.35.6，满足公告给出的 0.35.5 及以上缓解条件。应用的图片配置沿用默认值，远程优化白名单为空。[上游公告](https://github.com/vercel/next.js/security/advisories/GHSA-2464-fhr4-w9xw) |
| `GHSA-673q-mjm6-r5xr` | 版本命中。构建配置中的 `cacheComponents` 为 `false`，应用代码没有该公告描述的返回多个类型化数组的 `use cache` 函数。上游仍建议受影响版本升级。[上游公告](https://github.com/vercel/next.js/security/advisories/GHSA-673q-mjm6-r5xr) |

升级 Next.js 到 16.4.5。这是本次扫描所有 Next.js 告警范围之外的最低稳定版，也覆盖了与本项目根级可选 catch-all 和静态生成路由结构相关的缓存公告。复扫中的 Next.js 告警清零。[缓存公告](https://github.com/vercel/next.js/security/advisories/GHSA-mcj8-r9mp-w47p) · [16.4.5 发布记录](https://github.com/vercel/next.js/releases/tag/v16.4.5)

生产构建配置的远程图片优化白名单为空，Server Actions 清单也为空。这两项是对应高危公告的适用条件。[图片优化公告](https://github.com/vercel/next.js/security/advisories/GHSA-cjq9-62q9-8jv4) · [Server Actions 公告](https://github.com/vercel/next.js/security/advisories/GHSA-p3m5-59mp-jv5r)

### 其余依赖告警

复扫保留 5 个队列 SDK 相关的依赖条目。`minimatch` 用于本地开发时匹配项目配置里的路由模式。`zod` 的告警来自 `@vercel/queue` 的 OIDC 和 CLI 配置依赖链。生产请求路径核查未发现把外部输入传入这些匹配或 CLI 配置处理的入口，当时保留了 Queue SDK。旧站退役准备期间已移除这项依赖。[Minimatch 路由匹配公告](https://github.com/isaacs/minimatch/security/advisories/GHSA-g3hv-75wg-m249) · [Minimatch 转义公告](https://github.com/isaacs/minimatch/security/advisories/GHSA-c859-jr93-m5j4) · [Zod 公告](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)

### 升级回归

`npm run build` 通过。使用模拟上游运行本地生产构建，首页和专题分享图均通过 PNG 格式及 1200 × 630 尺寸检查，18 条仓位、历史和动态接口检查通过。新增的未知标的 Open Graph 图与未知交易员 Twitter 图请求均返回 HTTP 404。[站点回归](scripts/verify-live.mjs#L8-L23) · [分享图路由回归](scripts/verify-live.mjs#L54-L71)
