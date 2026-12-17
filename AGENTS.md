## 全局设计规则

- 左侧一级菜单统一使用 `app/dashboard-layout.tsx` 的 `DashboardLayout`。仓位概览、历史记录、公开动态、数据来源、通知渠道、我的跟单及后续新增菜单，直接打开或通过菜单进入时都要保留同一套导航。禁止另建带「返回仓位概览」的独立页替代主布局。
- 菜单顺序、图标、文案和面包屑统一取自 `dashboardNav`。用 `view` 标识当前页，主导航仅当前项设置 `aria-current="page"`。页面专属刷新、状态等通过 `actions` 放入顶栏，语言切换和含隐私设置的页脚只渲染一次。
- 常规标题区复用 `DashboardHero`，首个内容区用 `dashboard-section` 控制间距。沿用全局内容宽度、留白、颜色变量和 `panel` 卡片样式，业务页面只定义内部布局。公开动态沿用现有紧凑标题区。
- 移动端沿用 `app/mobile.css` 的断点和「更多」菜单、`MobileNav` 底栏。改动菜单后核对桌面和手机中英文界面，检查当前项、直达链接、页面操作以及窄屏溢出。

## 提交与发布

完成本次请求的改动后，运行 `npm run build`，并暂存、提交本次改动。首次使用本地克隆时运行 `git config --local core.hooksPath .githooks` 启用项目钩子。

在 `main` 上提交后，钩子会推送到 `origin/main`。发布任务以本地提交、GitHub 分支和 Vercel 生产部署的 SHA 相符为完成条件。功能分支按需推送做预览。遇到远端分歧先核对变更，保留双方历史。
