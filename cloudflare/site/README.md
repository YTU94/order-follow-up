# Cloudflare 正式站

[新站](https://aoying-position-watch.yuanjiankang94.workers.dev/) 和 [Vercel 原站](https://aoying-position-watch.vercel.app/) 并行运行。Cloudflare 托管 JS、CSS 和请求路由。Worker 直接从 Neon 读取仓位、历史、变动、多空共识、持仓过程、交易员时间线及公开动态首屏。响应头 `X-Aoying-Source` 标识实际读取路径，取值为 `neon` 或 `vercel`。

Vercel 继续渲染首屏 HTML 和 Next.js 导航，处理登录、通知、跟单、申请、统计和健康检查。采集和投递仍只在原站运行。动态翻页、旧频道以及过期首屏的按需刷新走原站，刷新失败时保留已标迟的存档。规范链接和分享链接继续使用原域名。Vercel 必须保持在线。

## 访问范围

Worker 只使用 `CF_READER_DATABASE_URL` 这个加密绑定。构建时复用站内查询逻辑，跳过归档租约、写入和 Vercel 缓存。缺少绑定或角色不匹配时，直查接口返回 503。勿向 Worker 提供原库管理员连接或机器人密钥。

`reader.sql` 只在首次建角色时执行。用管理员连接开启事务，参数化执行 `SELECT set_config('aoying.reader_password', $1, true)` 绑定随机密码，再执行 SQL 文件。提交前核对角色没有其他成员资格、写权限或私有表读取权限。仅授权五张已有 RLS 的表。快照键、账户、归档日期与公开频道均有限制。新增账户需同步检查策略。只把新角色的 TLS 连接串保存为 Worker Secret。首次部署可在下方正式发布命令中追加 `--secrets-file` 和仓库外的受保护文件路径，发布后清理文件。

新站不注册定时任务、队列或 Telegram webhook。用户在新站提交的有效操作会通过原接口写入同一份生产数据。浏览器登录态按域名隔离。账号订阅需在新站重新登录 Telegram。仅原浏览器持有凭据的订阅和跟单仍在原域名管理，避免重复订阅。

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

上线后核对共识的参与账户、当前和已平仓记录的持仓过程，检查直查接口的来源响应头。新页面和 API 需同步检查 `worker.mjs` 的路径白名单。

若需回滚，先回退新站 Worker 到原先全部回源版本 `d4d00f01-6a1e-41ac-810f-01f43d7e6fb6` 并核对新旧站。若停用直查，再禁用独立角色登录并撤销其表权限。不要更改原有用户、RLS 开关或调度。
