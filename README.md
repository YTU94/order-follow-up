# 熬鹰仓位观察

Gemini 风格的只读仓位看板。可筛选 11 个原站关注账户，查看公开仓位、收益率、平仓历史以及七个动态频道。交易所账户和社媒原帖均有来源链接。

## 数据溯源

| 内容 | 来源 | 数据口径 |
| --- | --- | --- |
| OKX 持仓及平仓 | [OKX 公开带单 API](https://www.okx.com/docs-v5/en/#order-book-trading-copy-trading) 的 `public-current-subpositions` 与 `public-subpositions-history` | 熬鹰 `10D55B51A3A16F9D`、予与vkx `8938B1A2B45A3C71`。页面优先保留原站展示口径，OKX 官方接口补充持仓与已结算记录。 |
| 币安与监控账户持仓 | `leader-positions`、`public-position-watch`、`messages` 中的仓位快照，`binance-account-display` 提供熬鹰币安备用快照 | 由原页面公开请求返回。熬鹰币安的保证金和浮盈标明按公开字段估算。 |
| 收益 | `performance-returns` | 使用原站对应交易员的历史区间和更新时间，保留延迟状态。 |
| 熬鹰仓位变动 | 币安优先使用 `messages.positions` 中的原始交易信号，暂缺时对比相邻完整快照，OKX 使用本次浏览的持仓快照和 `leader-history` 平仓记录 | 概览按账户展示仓位量净变化及观测时间。币安相邻页面保留一条重叠记录，数量缺失或列表不完整时跳过该次比较。 |
| 平仓历史 | 熬鹰币安读取 `messages.positions` 中明确的平仓信号，其他监测账户读取 `leader-history` | 币安来源保留近 7 天的信号，展示所报标记价和已实现盈亏。30 天监测账户展示平仓前标记价和浮盈。 |
| X 动态、发言、禁言群消息和交易员信号 | `x-posts`、`messages`、`trader-signals` | 保留短摘录、发言上下文与配图。X 使用 x-media，发言使用 media，信号图按 trader-signal-media 文件名读取。纯图消息也进入时间线。 |

原站页面使用 `/api/ao-ying/` 发布上述 JSON。消息以声明的 `www.qwer22.com` 读取，X 动态使用已验证的 `qwer22.com` 公开响应。[参考页面](https://qwer22.com/ao-ying) 和 [爬取规则](https://qwer22.com/robots.txt) 可用于复核。应用只调用已验证的固定只读资源，使用 45 至 180 秒的共享缓存与分页请求。页面可见时，持仓与仓位变动每 60 秒刷新，历史与公开动态每 2 分钟刷新。返回标签页会立即请求最新数据。快照缺失、延迟及未提供的历史均有独立状态。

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

Vercel 选择 Next.js 项目即可构建。本项目无密钥、数据库或定时任务配置。

## GitHub 自动发布

生产仓库为 `YTU94/order-follow-up`。在本项目的本地克隆中运行一次 `git config --local core.hooksPath .githooks`，此后每次在 `main` 提交时会通过 `origin` 自动推送已提交的内容。请使用具备仓库写权限的 Git 凭据。推送失败时提交保留在本地，可以排查后运行 `git push -u origin main` 重试。功能分支按需手动推送，由 Vercel 生成预览。

Vercel 收到 `main` 更新时执行 `npm run build`，先运行数据回归检查，再构建 Next.js。构建成功后切换生产域名。仓库不需要存放 Vercel Token。

## 搜索入口

仓位、历史、各动态频道和数据来源均提供服务端 HTML、规范网址和分享摘要。账户由 `?account=` 区分，旧版分享链接的片段会在浏览器中转换。站点地图列出有公开数据来源的页面，`/llms.txt` 汇总栏目和数据口径，`/robots.txt` 允许抓取公开页面。

`/watch/btc`、`/trader/aoying` 和 `/strategy/short` 分别按标的、交易员和仓位方向汇总公开快照。专题的历史范围是每个支持账户最近一页，账户看板保留翻页。专题分享链接提供 1200 × 630 的 Open Graph 预览图。

在账户收益、持仓、平仓或仓位变动旁点击“生成战报”可预览并保存 PNG。图片保留当前所见数值、数据口径、来源和北京时间，二维码回到对应账户。支持系统分享或图片剪贴板的浏览器会提供对应按钮。扫码链接带有 `utm_source=position_card` 和 `utm_medium=qr`。
