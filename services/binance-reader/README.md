# 币安公开数据读取

独立 Vercel 项目 `aoying-binance-reader`，Node.js 24，iad1。在仓库内执行
`npm --prefix services/binance-reader test` 核对固定名单和接口。只上传此目录的
`api/binance.js`、`src/binance.js`、`package.json` 和 `vercel.json` 到新项目，记录提交 SHA。
不连接整站的 Git 自动部署，不在仓库根目录执行 Vercel 发布。没有定时器、业务库或推送权限。

## 调用约定

仅服务端 POST `/api/binance`，JSON 请求最多 1024 字节。生产环境单独生成两个互不相同的 32 字节随机值，
以 64 位小写十六进制文本作为 HMAC 密钥，预览环境留空。请求含毫秒时间戳 `at` 和 16 字节随机值的
32 位小写十六进制 `nonce`。`Authorization` 为 `Bearer ` 加 HMAC-SHA256 小写十六进制，
签名原文为 `binance-reader/v1\n` 加原始 JSON，换行符为 LF。允许时间偏差 30 秒。
每个热实例只保留有效期内最多 120 个 nonce，跨实例没有全局去重。请求必须只读。

| 密钥 | op | 参数和返回 |
| --- | --- | --- |
| BN_READER_KEY | snapshot | 名单内 id，size 为 20 或默认 200。返回详情、成交（含订单已实现盈亏 totalPnl）、仓位历史（含最大持仓 maxOpenInterest）、30 天业绩和按可见性选择的持仓或标记价。历史补采最多读三页，回放账户最多读四页。仅回放账户 size=20 可附加 symbols，最多 20 个 USDT/USDC 合约，仅筛选同一份公开标记价。超过此数由采集器改用完整窗口。Eth孙满仓只扩展成交与历史，隐藏持仓时不请求标记价或推算当前仓位，各页 total 表示上游总数，超过窗口须视为截断 |
| BN_READER_KEY | history | 名单内 id 和从 1 开始的 pageNumber，补读一页 100 条仓位历史 |
| BN_READER_KEY | markBars | USDT 或 USDC 合约 symbol，毫秒时间区间 [start, end) 对齐整分钟。返回最近 3 天内最多 499 根已收盘的 1 分钟标记价 K 线，供共识信号跟踪使用 |
| BN_LOOKUP_KEY | search | 公开昵称 name、pageNumber 1 至 3，每页 20 条，仅返回核验字段 |
| BN_LOOKUP_KEY | detail | 十进制字符串 id，仅返回公开身份。未找到或非公开返回 null |

成功响应包含 version 1、nonce、op 和采样开始时间 sampledAt。最多 1 MiB。调用端复核请求对应关系、
数据结构、分页及新鲜度。403 拒绝鉴权，409 为重复请求，429 暂停并尊重 retryAfter 秒数，
502 为上游或结构异常。错误只返回类别和可用的状态或业务码。禁止用失败响应推导空仓。
回退只操作新项目的独立部署别名，停用时先停调用端，再轮换或撤销专用密钥。
