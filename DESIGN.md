# 仓位观察 · PC 与 Mobile 设计规则

样式入口为 [globals.css](app/globals.css) 的 `:root`、[mobile.css](app/mobile.css) 和组件样式。组件直接引用语义变量。新增变量时同步修改本页与 [check-ui.mjs](scripts/check-ui.mjs)。

## 颜色、层级与排版

| 用途 | Token 与值 | 用法 |
| --- | --- | --- |
| 页面、面板 | `--canvas #f6f8fc`、`--surface #fff` | 页面底、卡片与弹窗 |
| 次级面、悬停 | `--surface-subtle #f5f7fc`、`--surface-hover #eef3ff` | 表头、控件底色、行悬停 |
| 文字 | `--ink #182238`、`--secondary #43516e`、`--muted #546078` | 主文、次文、时间与状态。选中账户底色上的 muted 对比度约 5.64∶1 |
| 分隔、控件 | `--border #e4e8f1`、`--border-strong #ccd5e7`、`--border-hover #91a8f5` | 面板边线 1px，输入框及选中边线 1px |
| 交互、选中 | `--blue #344eaa`、`--blue-hover #263e91`、`--blue-bg #edf2ff`、`--blue-selected #e0e8ff` | 链接、主按钮、选中账户与导航 |
| 盈利、做多、成功 | `--positive #17674c`、`--positive-bg #e3f4eb` | 数值用前景，方向与成功标签成对使用 |
| 亏损、做空 | `--negative #982f53`、`--negative-bg #fae7ed` | 盈亏保留正负号，方向保留文字，零值用默认文字色 |
| 延迟、风险 | `--warning #785323`、`--warning-bg #fdf1d9` | 上次快照、估算风险、数据不完整 |
| 错误、删除 | `--danger #a62239`、`--danger-bg #ffe7eb` | 校验失败、不可用、破坏性操作 |
| 键盘焦点 | `--focus #4262d1` | `:focus-visible` 用 2px 实线，外偏移 3px。裁切容器改为内偏移 |
| 阴影 | `--shadow-sm 0 2px 8px #1a316612`、`--shadow-md 0 8px 28px #1d346420`、`--shadow-lg 0 18px 70px #15264742` | 底栏或吸附列、浮层、模态弹窗 |

业务 CSS 的裸 Hex 预算为 0。只允许在 `:root` 定义，另保留 `globals.css` 中 `.hero` 的线性渐变与 `.hero-art::before` 的径向渐变，合计最多 6 处。品牌轨道、头像配色只用于装饰。

- 使用系统字体栈，依次为 `-apple-system`、`BlinkMacSystemFont`、苹方、微软雅黑、Noto Sans CJK SC、sans-serif。表单继承字体。字重正文 400、辅助标签 500、控件 600、标题与主数值 700。
- 全站继承 `font-variant-numeric: tabular-nums`。盈亏、价格、杠杆、成本带和时间按列对齐。KPI 金额整体不换行，币种作为独立子项可换行。正文行高 1.5–1.65，标题 1.15–1.25。
- 图层从低到高为 `--z-content 1`（局部叠放）、`--z-sticky 10`、`--z-dropdown 20`、`--z-nav 30`、`--z-toast 40`、`--z-skip 50`。原生模态框与弹出层使用浏览器顶层。

| 字号 | rem | 16px 根字号下 | 用途 |
| --- | --- | --- | --- |
| `--text-xs` | 0.75 | 12px | 时间、表格辅助值 |
| `--text-sm` | 0.8125 | 13px | 说明、筛选、紧凑表格 |
| `--text-md` | 0.875 | 14px | 正文、表格、按钮 |
| `--text-base` | 1 | 16px | 移动输入与标题 |
| `--text-lg` | 1.125 | 18px | 分区标题 |
| `--text-xl` | 1.5 | 24px | 强调指标 |
| `--text-2xl` | 2 | 32px | 桌面 KPI 上限、主标题起点 |

首页分栏标题按 2.4vw 在 24–38px 内缩放，常规 Hero 按 4.25vw 在 32–60px 内缩放。KPI 随卡片内容宽度缩放，PC 用 16cqi 限在 16–32px，手机用 14cqi 限在 12–16px。

## PC 与 Mobile 差异

| 契约 | Desktop ≥1141px | Compact 636–1140px | Mobile ≤635px |
| --- | --- | --- | --- |
| 导航壳层 | 左栏 224px，内容最大宽度 1500px | 左栏 `clamp(152px,18vw,181px)` | 5 项底栏，预留 74px 加底部安全区，更多菜单放顶栏 |
| 顶栏 | 最低 72px，两枚语言按钮 | 操作区允许换行 | 左右各 12px，单钮显示 EN 或中文。顶栏内容宽 ≤22rem 时刷新只留状态点与图标，保留状态和动作的无障碍名称 |
| 内容与 KPI | 概览、历史共用主区和 264px 侧栏。默认 3 列，含收益 4 列，同时含胜率且宽度 ≥1280px 才用 5 列 | 主区单列，KPI 按最小 12rem 自动排列 | 两侧各 12px，首区间距 12px，含收益的 KPI 为 2 列 |
| 仓位与历史 | 表格，数值靠右，操作列吸附在末端 | 保留表格，在表格容器内横向滚动 | 当前、平仓、交易与变动行改网格卡片，行头直接定位在 `grid-area: 1/1`，数值带字段名 |
| 弹窗 | 默认宽度 ≤600px、最大高度 90dvh，共识明细宽度 ≤960px | 同 Desktop，内容在弹窗内滚动 | 持仓过程抽屉宽度 100%，`margin: auto 0 0`，最大高度 `calc(100dvh - 24px - env(safe-area-inset-bottom))`，顶部圆角 20px |

仅在 `@media` 使用上述边界的 min/max-width。局部内容容器使用 `@container` 调整列内间距、文案和操作图标。允许独立判断高度、指针、强制颜色和动效偏好。页面级验收条件为 `document.documentElement.scrollWidth <= innerWidth`。

1. **页面与导航**　从 `DashboardLayout`、`dashboardNav` 和 `DashboardHero` 取导航、操作和标题，公开动态保留紧凑标题。页脚、隐私入口与语言切换各一次。次级页不冒充一级菜单当前项。表头用 `scope="col"`，行头用 `scope="row"`。卡片视图只视觉隐藏列头，禁止对 th 用 `display: contents`。
2. **弹窗与菜单**　条件挂载 `ModalDialog`，提供标题或无障碍名称和关闭按钮。点遮罩及 Esc 均可关闭，焦点回到触发处。打开时 html 和 body 锁滚，弹窗内部用 `overscroll-behavior: contain`。抽屉尺寸只在 `position-lifecycle.css` 定义。菜单与策略用 `popover="auto"`，支持重复点击、点外部和 Esc，菜单选项触发后收起。消息浮层尝试水平、垂直翻转，JS 回退与视口至少相距 8px。
3. **触控与输入**　≤635px 或粗指针设备上，按钮、独立操作链接、展开控件、表单及复选框的关联标签至少 44×44px。input、select、textarea 字号为 `max(1rem, 16px)`。使用 `Select`，保留系统触控选择器。输入聚焦或弹窗打开时隐藏底栏，提示条允许换行并避开安全区。
4. **数据与反馈**　初次读取用带 `role="status"` 的静态骨架，预留 218px。空态说明范围，失败保留上次结果并提示延迟或给出重试入口。禁用光标用 not-allowed，仅 `aria-busy="true"` 用 wait。表单错误用 `role="alert"`，成功后允许重新提交。减少动效偏好下关闭动画、过渡和平滑滚动。
5. **统计口径**　首次成功读取的历史变动建立已读基线。信号归档展开后每 60 秒刷新，收起停止。新鲜数据按已有 4h 收益的样本计数，少于 15 次摘要只报样本积累情况。保证金占权益超过 100% 时附全仓、浮亏或估算解释，保留原值。
