# 币安只读对账

独立 Worker 从专用 Node 服务读取公开数据，只通过现有 ArchiveReader 查询已提交的快照。没有业务写入、队列或通知权限。默认关闭，无计划、公共域名或预览地址。PR 1 的读取端与本目录可分开发版。生产交接需要后续评审。

## 验证

在仓库根目录运行 `node --test cloudflare/binance-shadow/check.mjs`、`npm run build` 和
`sh scripts/check-cloudflare.sh`。用临时配置指定全新的 Worker 名称，只绑定
`aoying-position-watch-private#ArchiveReader`。将新项目的 BN_READER_KEY 作为 Worker Secret 注入。
配置 SHADOW_MODE 为 compare，SHADOW_START 与 SHADOW_END 是毫秒时间戳，窗口左闭右开，最长 72 小时。
不复制生产 Collector 或 Private 的环境，不复用 D1 中继密钥。

一次只选一种触发方式。

- 手动验收额外设置 32 字节随机值的小写十六进制 SHADOW_TOKEN。服务端 POST 带 Bearer 令牌，
  只允许 `/compare/<key>`、`/incremental/<key>`、`/history/<key>`，分别比对全量窗口、最近 20 条订单和首 100 条历史。
  账户须来自目录。结束后撤销令牌和临时入口。
- 独立计划设为 `*/10 * * * *`，每次只读取一户，每小时轮转完六户。不配置令牌或 HTTP 入口。
  过期自动停读。结束后将此独立 Worker 的计划清空、SHADOW_MODE 改回 off，释放计划配额。
- 复用现有 Collector 计划需另行发布。先发布只增加 SELECT 授权的 Private，再给 Collector 配置
  BN_SHADOW 服务绑定、匹配的 SHADOW_TOKEN 和 BN_SHADOW_MODE=compare。只检查 Vercel 仍持有的任务，
  hold 或归属缺失时跳过。失败不改变原任务结果。关闭开关即可回退。此模式不启用独立计划。

Private 另有独立的 BN_LOOKUP_MODE=reader 开关，需要仅供查询的 BN_LOOKUP_KEY。
默认仍走原有核验。开启后仅替换币安公开搜索与详情的读取端，验证码、查重、计数和 OKX 不变。
测试只使用公开身份核验函数，不向申请接口提交数据。

## 判读

在独立 Worker 日志按事件 binance_shadow 和 slot 汇总。actual 是新值，expected 是归档值，equal 按字段和重复次数核对。
match 同时要求顺序相同。订单只核对原有窗口，普通账户最多 200 条，回放账户最多 600 条。
历史按原规则核对，增量检查可能只推进 bookAt，fullAt 才是上次完整刷新。差异须保留到下一次完整刷新后复查。
对账记录中的 at、currentAt、roi.baselineAt 分别表示新请求发起、已有仓位和已有业绩的观察时间。
30 天业绩按归档的两位百分数比对，deltaPp 单位为百分点。超过六分钟或基线过期单列 stale。
四户隐藏持仓时沿用公开监测，positions 为 null。另两户对比同源回放的合约、方向、数量、开仓价、杠杆及开仓时间。
未知数量保持未知，priced 统计有标记价的仓位数。价格、浮盈和账户权益随行情变化，不作为相等条件。

观察 24 至 72 小时，核对每户样本数、不同步时段、失败状态、CPU、传输、原任务新鲜度和通知积压。
差异未解释、免费预算或投递健康未通过时保留原归属。不可通过修改生产快照消除差异。
