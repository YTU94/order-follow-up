# Cloudflare 正式站

[新站](https://aoying-position-watch.yuanjiankang94.workers.dev/) 和 [Vercel 原站](https://aoying-position-watch.vercel.app/) 并行运行。Cloudflare 托管带版本号的 JS、CSS 及请求路由。服务端 HTML、Next.js 导航请求和页面 API 仍由 Vercel 生成，数据来自同一个 Neon 库。Vercel 必须保持在线。规范链接和既有分享链接继续使用原域名。

多空共识需要当前快照和北京时间收盘归档。持仓过程依赖原始仓位、事件和历史样本。缺少数据库的独立预览能显示部分上游仓位，但无法还原这两项。正式站透传原接口的游标、精度、可见性和延迟状态，不在边缘缓存动态内容。

新 Worker 不持有数据库或机器人密钥，不注册定时任务和队列，不接收 Telegram webhook。用户在新站提交的有效操作会写入同一份生产数据。浏览器登录态按域名隔离。账号订阅需在新站重新登录 Telegram。仅原浏览器持有凭据的订阅和跟单仍在原域名管理，避免重复订阅。

## 发布与检查

在仓库根目录使用 Node.js 24 和已授权的正式 Cloudflare 账户。先核对 Vercel 生产版本和目标账户。静态文件从线上实际引用的不可变资源获取，避免本地构建与线上分块名不一致。脚本只保存 JS 和 CSS。Vercel 发布后尚未同步的新资源会回源获取。

```sh
npm run build
node --test cloudflare/site/check.mjs
node cloudflare/site/assets.mjs
npx wrangler@4.175.0 deploy -c cloudflare/site/wrangler.jsonc --dry-run --no-autoconfig
npx wrangler@4.175.0 deploy -c cloudflare/site/wrangler.jsonc --no-autoconfig
node scripts/verify-live.mjs https://aoying-position-watch.yuanjiankang94.workers.dev
```

上线后核对共识的参与账户、当前和已平仓记录的持仓过程。新页面和 API 需同步检查 `worker.mjs` 的路径白名单。若需回滚，在 Cloudflare 中回退此 Worker 到上一正常版本。首次发布没有可回退版本时，停用此 Worker 的 workers.dev 入口即可。勿改原站、数据库或调度。
