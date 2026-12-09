# 服务端数据获取与监听修复复盘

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

- **修复与提交**　并发冷读遇到其他请求持有的采集租约时，等待 750 毫秒后回读一次。快照仍未就绪时返回 `unavailable`。每日归档先读 OKX 历史，再采集依赖该历史的异动。[提交 `e614371`](https://github.com/YTU94/order-follow-up/commit/e6143710af5175fc02ba7a269662005336720713) · [冷读逻辑](lib/archive.ts#L30-L50) · [归档依赖顺序](app/api/cron/collect/route.ts#L49-L62)
- **回归通过**　并发冷读只让租约持有者调用上游。隔离数据库的每日采集验收也确认，OKX 历史和异动从空缓存开始共用一次上游读取，两条数据流均成功入档。[冷读回归](scripts/check-archive.mjs#L45-L65)

## Telegram 投递取舍

Telegram 请求超时、发送结果无法写回，或进程在实际发送前退出，都可能留下结果不明的投递。系统保留尝试记录供排查，并暂停该条自动补投，以降低重复通知的风险。若消息在故障前尚未发出或未到达 Telegram，这条通知可能漏发。[投递与日志](lib/telegram/notifier.ts#L40-L75)

## 生产验收

- **P1 发布**　2026-12-09，`npm run build` 通过。生产域名切换到 `ada3816516e7566a7c870fa85918ce078425c1b8`，Vercel 部署为 `READY`，部署日志出现 Telegram 轮询完成记录。[P1 生产部署](https://vercel.com/ytu94s-projects/aoying-position-watch/By6Bsjh1ECaREe4GvAX9nUcv7JNG)
- **P2 发布**　2026-12-09，`npm run build` 和隔离 PostgreSQL 回归通过。生产域名切换到 `e6143710af5175fc02ba7a269662005336720713`，Vercel 部署为 `READY`。北京时间 22:26，GitHub Production health 验收通过，X 和 Telegram 各完成连续两轮。验收结果为 X `fresh`、Telegram `active`。[P2 生产部署](https://vercel.com/ytu94s-projects/aoying-position-watch/HteiPEP4U1By2yDPryHZYHCvUPCk) · [生产验收记录](https://github.com/YTU94/order-follow-up/actions/runs/48322962283/job/148370240532)
- **验证范围**　推送验收检查实际生产轮询。日归档的生产检查按日程执行。本复盘中的故障注入使用隔离 PostgreSQL、模拟上游响应和模拟 Telegram 发送器。[生产检查配置](.github/workflows/production-health.yml#L25-L61)

初次审查的依赖扫描另记录了 6 个受影响的依赖条目，其中包含 Next.js 16.3.4 的严重公告。生产配置下各公告的适用性待核对。[Next.js 公告](https://github.com/advisories/GHSA-vcvr-r3jv-pc5j)
