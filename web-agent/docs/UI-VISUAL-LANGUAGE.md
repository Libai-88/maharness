# 界面视觉语言（v2）

一句话：**浅色是暖纸上的白瓷，深色是无光墨面上的分层卡片。** 层次靠留白、纸面颗粒与很轻的投影/边界产生，不靠描边围出格子。

改任何页面前先读这篇。它只写「不这么做就一定跑偏」的部分；全局数值以 `ui/src/index.css` 为唯一真源，模块局部样式以同目录 `*-theme.css` 为准（见「主题真源与模块协议」）。本文的关键事实由 `node scripts/check-visual-doc.mjs` 与代码互校。

## 三条原则

1. **面靠层次浮起，不靠边框圈住。** 卡片默认无感边框 + 极轻投影（`shadow-2xs`/`shadow-sm`）；只有需要「可交互的输入面」时才用实边框。
2. **选中态用底色与光晕表达。** 侧栏当前项由 `.sidebar-surface` 渐变与 `[data-sidebar="menu-button"][data-active="true"]` 的金色洗色标识；不要改成左侧竖条或高饱和色块。
3. **环境光只挂在画布上。** 浅色纸面来自 `--page-wash-gold` / `--page-wash-moss` / `--paper-texture`（`body` 与 `.workspace-canvas`）；深色是近黑底 `#0c0c0d` 的「无光墨面」，靠更亮一级的面色（card / popover / secondary）与 1px 微光边界分层，不要做整页玻璃折射，也不要用纯黑 `#000`。

## Token

| 令牌 | 用途 | 说明 |
| --- | --- | --- |
| `--radius` = `0.75rem` | 全局圆角基准 | `rounded-xl`≈控件、`rounded-2xl`≈卡片/浮层；派生阶梯 `--radius-sm`…`--radius-4xl` |
| `--radius-card` / `--radius-panel` / `--radius-tile` / `--radius-chip` / `--radius-check` / `--radius-mark` / `--radius-bar` / `--radius-sticker` / `--radius-sticker-inner` | 模块局部语义圆角 | 分别对应 `rounded-card`(18px) / `rounded-panel`(20px) / `rounded-tile`(14px) / `rounded-chip`(10px) / `rounded-check`(4px) / `rounded-mark`(3px) / `rounded-bar`(2px) / `rounded-sticker`(1.55rem) / `rounded-sticker-inner`(1.15rem) |
| `--elev-2xs`…`--elev-xl` | 全部阴影 | 已映射到 `shadow-2xs`…`shadow-xl`；另有 `--shadow-float`（`shadow-float`）、`--shadow-starter`（`shadow-starter`）、`--shadow-sticker`（`shadow-sticker`） |
| `--page-wash-gold` / `--page-wash-moss` / `--paper-texture` | 纸面环境光 | 只挂在 `body` 与 `.workspace-canvas` |
| `--brand-primary/secondary/accent`、`--brand-gold/coral/moss/slate` | 品牌色 | 由 `data-brand`（默认 / `ink` / `moss`）切换；金/苔绿只做低比例洗色与状态点缀 |
| `--state-success/warning/danger/landed/attention-bg` | 状态语义色 | 组件只引用语义词，不直接写 amber/red |
| `--motion-fast/base/slow`、`--ease-snappy`、`--ease-glide` | 动效节奏 | 与 `ui/src/motion/tokens.ts` 对齐；所有动效都要有 `prefers-reduced-motion` 降级 |

**禁止裸值：** 正文区不准写 `shadow-[...]` 或 `rounded-[<数字>px]`（`node scripts/check-ui-tokens.mjs` 会拦）。确需新阴影/圆角，先在 `index.css` 的 `@theme inline` 与 `:root` 里加语义令牌，再在组件里用对应工具类。组件里禁止写死十六进制颜色（品牌图/品牌 SVG 除外）。

## 主题真源与模块协议

- **全局主题只改 `index.css`**：颜色、圆角、阴影、动效令牌只在 `:root` / `.dark, :root[data-theme="dark"]` / `:root[data-brand=...]` 定义；改对比度或品牌色只碰这些块。
- **模块局部主题走 `*-theme.css`**：只允许定义模块自己的布局变量、表面/边框/尺寸与响应式规则，不得重定义全局语义色令牌。目前共 14 个模块主题文件：

| 模块主题文件 | 归属模块 |
| --- | --- |
| `chat-theme.css` | 对话（ChatView） |
| `rail-theme.css` | 侧栏（Sidebar） |
| `runs-theme.css` | 运行列表（RunsView） |
| `run-sheet-theme.css` | 运行详情/诊断/回退弹层 |
| `settings-theme.css` | 设置（SettingsView） |
| `skills-theme.css` | 技能（SkillsView） |
| `plugins-theme.css` | 插件（PluginsView） |
| `plugin-theme.css` | 插件面板宿主（PluginTabView） |
| `project-picker-theme.css` | 项目选择（ProjectPicker） |
| `stats-theme.css` | 统计（StatsView） |
| `trace-theme.css` | 追踪面板（TracePanel） |
| `material-theme.css` | 材料预览（MaterialViewer） |
| `todo-theme.css` | 待办/个人条目（todo 插件） |
| `workbench-theme.css` | 工作台（workbench 插件） |

## 字号阶梯

| 位置 | 规格 |
| --- | --- |
| 页面主标题 | `text-2xl font-semibold tracking-[-0.02em]` |
| 分节标题 | `text-[13px] font-semibold` + 细线分隔（见 `SettingsHeading`） |
| 正文 / 对话 | `text-[15px] leading-[1.7~1.75]` |
| 次要说明 | `text-[13px]` 或 `text-xs` + `text-muted-foreground` |
| 表头 | `text-[11px] uppercase tracking-wide text-muted-foreground` |

## 组件配方

- **卡片**：`rounded-2xl border-border/70 shadow-sm`；模块大卡片可用 `rounded-card`/`rounded-panel` + `shadow-2xs`。
- **主按钮**：`rounded-xl`，按下 `active:scale-[0.98]`；次级操作一律 `outline`，不使用高饱和填充。
- **输入**：`h-9 rounded-xl bg-background/70 shadow-2xs`，聚焦时边框转 `ring` 并加 `ring-3 ring-ring/25`。
- **浮层**（弹窗/下拉/命令面板）：`rounded-2xl border-border/70 shadow-lg`；确有需要才局部用 `backdrop-blur`（全仓仅少量使用，不做整页玻璃）。
- **空态**：`EmptyHint`（`ui/src/components/ui/empty.tsx`）——圆角卡片 + 图标 + 一句话；页面级空态再套 `rounded-2xl bg-card/40`。
- **列表行**：`h-8 rounded-lg text-[13px] font-normal`，hover 才起底色；禁止每行自带边框。
- **可展开的推理/过程行**：圆角胶囊 + hover 底色（见 `ui/src/components/trace/TracePanel.tsx`）。

## 禁忌

- **不要紫色/紫罗兰**。界面、图表、品牌色一律不用。
- **不要印章、复古徽记、拟物金属质感图标**。图标只用 `lucide-react`，线性、`size-4` 起。
- **不要硬边方框**：`rounded-md` 以下的面在正文区一律视为跑偏（`rounded-bar` 等仅用于图表色块、复选框、文本高亮等微型元素）。
- **不要纯黑底或整页玻璃**：深色底色是 `#0c0c0d`，面板靠更亮一级的面色与 1px 微光边界分层。
- **不要用大段说明文字填空**：空态最多两行。
- **不要堆氛围特效**：每屏最多一个氛围特效（如 `hero-halo`），持续动画必须遵守 `prefers-reduced-motion`。

## 新增页面的检查清单

1. 页面主标题走「`text-2xl` 标题 + 一行 `text-[13px]` 描述」，不要裸 `<h1>`。
2. 列表/卡片用 `Card`，不要自己拼 `border + rounded`。
3. 空态用 `EmptyHint`，不要 `<p>暂无…</p>`。
4. 深浅两套都截一次图（`localStorage['maharness-theme']` 设 `light` / `dark`），确认深色里层次仍能读出。
5. 无紫色、无印章风图标、无写死颜色、无裸 `shadow-[...]`/`rounded-[Npx]`（跑 `npm run check:ui-tokens`）。
6. 开着 dev server 跑一次 `npm --prefix ui run sweep`：它会遍历主视图和插件页，任何 console error、页面异常或失败请求都会打出来。

## 改完怎么验（顺序别弄反）

1. `node ./node_modules/typescript/bin/tsc --noEmit -p ui/tsconfig.json`（在 `web-agent` 下）。
2. `npm --prefix ui run build` —— **e2e 跑的是 `ui/dist`，不 build 就是在验上一版**。
3. 设计门禁：`node scripts/check-ui-tokens.mjs` 与 `node scripts/check-visual-doc.mjs`（已纳入 `npm run preflight`）。
4. 视觉契约 E2E：`node node_modules/@playwright/test/cli.js test e2e/visual-layout.spec.ts --reporter=line --workers=1`（在 `ui` 下；用例定义见 `ui/e2e/visual-layout.spec.ts`）。它校验明暗主题对比度、几何不重叠、设计令牌契约与无障碍焦点；像素截图基线因依赖平台字体仅作为本地可选（`PW_VISUAL_PIXEL=1`），不作为 CI 门禁。
5. 全量单测与门禁：`npm run preflight`、`node scripts/run-tests.mjs`。
