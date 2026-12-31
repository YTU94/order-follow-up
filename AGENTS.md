## 全局设计规则

- UI 改动遵循 [DESIGN.md](DESIGN.md) 的语义色、排版、图层、断点、弹窗与触控约束。申请追踪交易员页与数据来源页同属次级页面，复用主布局。
- 左侧一级菜单统一使用 `app/dashboard-layout.tsx` 的 `DashboardLayout`。仓位概览、历史记录、公开动态、通知渠道、我的跟单及后续新增菜单，直接打开或通过菜单进入时都要保留同一套导航。数据来源页沿用同一布局，入口放在页脚右侧。禁止另建带「返回仓位概览」的独立页替代主布局。
- 一级菜单的顺序、图标、文案和面包屑统一取自 `dashboardNav`。用 `view` 标识当前页，主导航仅当前项设置 `aria-current="page"`。页面专属刷新、状态等通过 `actions` 放入顶栏，语言切换和含隐私设置的页脚只渲染一次。
- 常规标题区复用 `DashboardHero`，首个内容区用 `dashboard-section` 控制间距。沿用全局内容宽度、留白、颜色变量和 `panel` 卡片样式，业务页面只定义内部布局。公开动态沿用现有紧凑标题区。
- 移动端沿用 `app/mobile.css` 的断点和「更多」菜单、`MobileNav` 底栏。改动菜单后核对桌面和手机中英文界面，检查当前项、直达链接、页面操作以及窄屏溢出。

### UI 改动交付前 4 项 Check

1. 运行 `npm run check`（含 `scripts/check-ui.mjs`）和 `npm run build`。
2. PC（1440×900）与 Mobile（375×812）各测中、英文，确认 `document.documentElement.scrollWidth <= innerWidth`。
3. 检查弹窗、抽屉、菜单的打开、点遮罩或外部关闭、Esc、焦点恢复与模态背景滚锁，抽测移动热区 ≥44×44px。
4. 检查加载、空、报错与重试，确认表单提交后能继续操作。

## 新增关注交易员

每次新增交易员、增加平台账户或切换仓位来源时，先读并执行[新增交易员流程](TRADER_ONBOARDING.md)。逐户核对身份、基线、仓位证据、历史和通知。正式站运行 `node scripts/verify-trader.mjs <key>` 完整验收，记录两次不同采样、字段覆盖和次日日归档状态。采集健康与仓位质量分开验收，逐行核对冷启动依据、增量去重及校正，暂估和待核项不可按实仓验收。未完成的验收单独标明。

## 迭代开发与合并

采用 [GitHub Flow](https://docs.github.com/zh/get-started/using-github/github-flow)。`main` 是唯一主干，始终保持可发布。首次克隆执行 `git config --local core.hooksPath .githooks`。

1. **每个新需求创建独立的短期分支**。先执行 `git fetch origin`，再从最新 `origin/main` 创建 `feat/<需求简述>` 分支，例如 `git switch --no-track -c feat/trader-search origin/main`。不复用上一轮分支，禁止直接在 `main` 上开发、提交或推送。
2. **在迭代分支上开发和验证**。先写清用户入口、预期结果和验收条件。涉及采集或指标时核对数据来源、时效、失败展示和统计口径。修改共享逻辑时检查调用方并补充最小回归测试。运行 `npm run build`，涉及 Worker 时再运行对应的回归和 Wrangler 打包预检。
3. **通过 Pull Request（PR）合入 `main`**。仅提交本次迭代的改动，推送迭代分支并发起 PR。对照最新主干核对差异和依赖，保留并行分支历史，避免夹带未验收的采集交接。验收通过且满足仓库合并要求后，合并 PR 即完成本次迭代。

## 自动发布

Cloudflare Workers Builds 监听 `origin/main`，合并后自动构建并发布网页 Worker。合并后无需再次推送或手动部署。禁止为触发发布追加空提交、修改代码或调整 CI 配置。

交付时区分已合并、已部署和已在线验证。需要线上验收时，按[发布与回退手册](cloudflare/site/README.md#发布与采集交接)核对提交 SHA、构建日志、生产流量、正式域名返回的版本 ID 和健康检查。私有服务、采集器和 Pages 独立发布，涉及数据源交接时另核对生产写入和任务归属。
