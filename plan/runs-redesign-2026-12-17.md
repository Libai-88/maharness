# 运行记录页「运行检修台」改造记录（2026-12-17）

> 方案来源：本轮会话计划第 13 节；用户确认“可以，按顺序开始执行”。范围：运行记录页（`?view=runs`）的页眉、复盘席、运行流水凭单、检视台与空态；不改后端 API / 路由、不新增依赖、不改 `RunDiagnostics` / `RunInspectorSummary` / `RunFiles` / `ExperienceReviewPanel` 内部逻辑与 DOM、不改复杂度基线。
> 状态：正式实现、UI 单测、定向 E2E、全量 E2E、质量门禁、多视口视觉验收与文档回填完成（2026-12-17）。

## 1. 为什么改

原版运行记录页是一条纵向文档流：页眉与刷新按钮 → AI 用户复盘卡片 → 一列同构白卡 → 点「诊断与子任务」后把整块任务诊断追加到长列表最底部。三件事挤在同一条流里，1440 下也要往下找诊断，390 下结构化数据直接倒进长页；每张运行卡只是标题、日期、答案、附件与按钮的平铺，缺少状态与时间轴线索。

「运行检修台」把页面组织成一张运行调度与检修台：顶部是真实读数带与「复盘席」，下方 ≥1200px 为左侧「运行流水」凭单 + 右侧吸附「检视台」双栏，<1200px 折为单栏并在选中后定位到检视台。沿用暖纸、发丝边、白卡与苔绿/暖金语义色；无紫色、无印章、无老旧图标；所有新增数字只从 `runs`、`activeRun`、`reviewIds` 等真实数据推导。

与其他页面的区隔：工作台「今日案头」、自动化「值守时刻表」、文件页「资料阅览台」、设置页「工作间」、会话页「清稿」；运行记录页是唯一带主从联动检修面板的运行台账。

## 2. 页面方案与落地细节

### 2.1 编排壳、状态 hooks 与样式边界

- `RunsView.tsx` 从 233 行缩为 66 行编排壳：只保留 `viewing` 状态、运行台账 / 复盘选择 / 检视选中三个 hooks 与 `Dialog + MaterialViewer` 组合。
- 新增 `components/runs/useRunsView.ts`：`useRunLedger`（保留 `/api/v2/runs` 每 3 秒轮询 + `/api/items` 读取与错误保留）、`useReviewSelection`（1–10 条、同一 provider/model 限制原样保留）、`useRunInspection`（`selected` / `dockRef`，`matchMedia('(max-width: 1199px)')` 时下一帧 `scrollIntoView`，尊重 `prefers-reduced-motion`）。
- 新增 `runs-theme.css`，全部规则限定在 `.runs-clear` / `.runs-*` 前缀内；深浅主题各一套令牌。未修改其他页面样式与全局主题。
- 实现：`RunsView.tsx`、`components/runs/{useRunsView.ts,runs-theme.css}`。

### 2.2 页眉「台账抬头」与读数带

- `RunLedgerHeader.tsx`：等宽眉题 `运行检修台`（`aria-hidden`）+ `h1`「运行记录」+ 说明「运行、验收与复盘，都留在同一张检修台上。」；右侧 `每 3 秒自动同步` 与保留的「刷新」按钮（含 `RefreshCw` 图标）。
- 标题下方 `<dl class="runs-readouts" aria-label="运行读数">` 仅当存在顶层运行时显示：`共 N 条`、`进行中 M`（`activeRun`）、`需关注 K`（`failed + interrupted`）；数字 `tabular-nums`，`data-attention` 高亮需关注项，无假图表/假趋势。
- 实现：`components/runs/RunLedgerHeader.tsx`。

### 2.3 复盘席（AI 用户复盘）

- `ReviewSeat.tsx`：暖金左细线折页，保留 `h2`「AI 用户复盘」与原文案；右上显示真实 `已选 N / 10`；未选时保持原提示「尚未生成 AI 用户复盘。复盘只由你主动触发。」。
- 运行选择改为 `<fieldset class="runs-ballots" aria-label="选择复盘运行">` 选票网格：桌面两列，≤900px 单列；每张选票保留 `run.objective`、`providerId / model · 状态`、原 checkbox 语义与禁用逻辑；已选苔绿淡洗底 + 自绘勾；标题最多两行，避免窄列截断。
- 已选后展开 `.runs-review-sheet` 内嵌原 `ExperienceReviewPanel`，组件本身未改；页面仍只有复盘选票这一类 checkbox（既有 `experience-review.spec.ts` 的 `.first()` 契约保持）。
- 实现：`components/runs/ReviewSeat.tsx`。

### 2.4 左栏「运行流水」与运行凭单

- `RunFeed.tsx`：标题「运行流水」、说明「按时间落单；点「诊断与子任务」放上检视台。」、右侧真实 `{n} 张凭单`。
- `RunTicket.tsx`：`<article data-selected data-status aria-current>`；左侧 36–46px **票根栏**（序号 `01 / 02 …`、状态点、发丝竖线，running 状态点轻微呼吸，reduced-motion 关闭）；主体头部为真实创建时间、选中时「正在检视」小标与状态 Badge，`<h2 data-slot="card-title">{run.objective}</h2>` 保留契约。
- `RunAnswer`：暖纸「答复摘录」小窗 + 等宽小眉题，保留 1000 字截断与 Markdown 渲染；错误保留 `role="alert"` 改为淡红故障便笺；`LinkedTodo` 保留 `关联事项：` 与原链接；`RunFiles` 逻辑未改，仅通过作用域 CSS 变为折角「附件签」。
- 底栏：`RunMeta`（费用 / Token / 机器验收原文）+ 「打开会话」「诊断与子任务」「停止」（仅 `activeRun`）；与计划的一处取舍：状态 Badge 放在凭单头部与时间同行，底栏不再重复显示第二枚状态徽标。
- `RunsEmpty.tsx`：保留 `Empty` 原组件与「暂无任务」「会话发起的任务、子任务与运行结果将保存在这里。」文案，外框为空白台账纸面：上方三条渐隐横线（长度 100% / 88% / 72%）与苔绿刻度点，下方居中标题与说明，互不遮挡。
- 实现：`components/runs/{RunFeed.tsx,RunTicket.tsx,RunsEmpty.tsx}`。

### 2.5 右栏「检视台」与诊断样式

- `RunInspectorDock.tsx`：`<aside data-testid="run-inspector-dock" data-active aria-label="检视台">`。
  - 未选中：`IdleDock`（`data-testid="run-inspector-idle"`，眉题「检视台」、刻度线、标题「待检视」与说明）；<1200px 隐藏空位避免占屏。
  - 选中：`.runs-dock-card` 头部显示 `检视台 · {run.id}`、运行目标与「关闭详情」按钮；主体复用 `<RunDiagnostics run onInspect />`，不改其逻辑、`data-testid="run-diagnostics"` 与全部文案。
- ≥1200px：`.runs-board` 为 `minmax(340px, 390px) / minmax(0, 1fr)` 双栏，检视台 `position: sticky; top: 12px`，卡片 `max-height: calc(100dvh - 108px)`，body 内部滚动；<1200px：单栏，流水在上检视台在下，点选后自动定位并滚动到检视台。
- `runs-theme.css` 作用域内整理 `RunDiagnostics` 视觉：仪表头 2×2 发丝指标格、失败归因淡红整行、小节 `h3` 发丝刻度线、`details` 暖纸折叠条、`pre` 暖纸等宽面板、模型调用账本左线与等宽数字、工具/插件卡片与胶囊按钮；不改折叠状态与默认展开逻辑。
- 实现：`components/runs/{RunInspectorDock.tsx,runs-theme.css}`。

### 2.6 响应式与细节

- 1440：页眉读数带 → 复盘席 → 双栏（流水 + sticky 检视台），无横向溢出；dark 主题完整覆盖反色纸面、发丝边与语义色。
- 768：单栏流水与选票单列，标题完整显示不截断；选中后检视台进入视口。
- 390：票根栏 36px，卡片全宽；操作按钮可换行；附件签、错误文本与长路径换行不撑破页面；检视台在流水下方全宽展开，`pre` 横向滚动。
- 动效仅 120–180ms 边框/底色过渡与运行中状态点呼吸；`prefers-reduced-motion` 下关闭过渡、脉冲与平滑滚动。

## 3. 实测中发现的问题与修正

1. **Biome 无障碍 lint**：`ReviewSeat.tsx` 的 `<div role="group">` 触发 `lint/a11y/useSemanticElements`，改为 `<fieldset>` 并在 `.runs-ballots` 重置 `min-width: 0; margin: 0`（已设置 `border/padding`），既保留 group 语义又通过 lint。
2. **CSS 特异性顺序告警**：`runs-theme.css` 5 条 `noDescendingSpecificity` 警告，通过将 `.runs-ticket [data-testid="run-file"] [data-slot="button"]` 降为等特异性 `.runs-clear [data-testid="run-file"] [data-slot="button"]`、为 summary 与嵌套 details 选择器补 `.runs-dock-body` 前缀对齐特异性后清零；目标文件 `biome check` 0 error / 0 warning。
3. **axe 对比度**：首轮 `checkAccessibility` 在选中与完成凭单的 `RunMeta` 机器验收通过徽标上命中 `color-contrast`（`#3d7a6d` on `#dee7e5/#e2eae8`，3.96/4.08）。在 `.runs-ticket-meta .chat-run-meta .text-state-success` 作用域内把文字色调为 `color-mix(in oklab, var(--state-success) 68%, var(--foreground))`，不改 `RunMeta` 组件；明暗主题 axe 均通过。
4. **768px 选票截断**：两列布局下 768 视口标题与模型行被省略号截断；改为 ≤900px 选票单列，并把 `.runs-ballot-title` 改为最多两行（`-webkit-line-clamp: 2`），768 截图可读完整目标与模型状态。
5. **空态横线穿过标题**：初版 `.runs-empty-lines` 绝对定位铺满整卡导致第三条横线与「暂无任务」重叠；改为静态块置于卡片顶部（内边距 26px 28px 0）并依次缩短透明度递减，标题区下方留白，空态恢复为清晰的空白台账。
6. **390px 说明孤字换行**：`运行流水` 说明在 390 下末尾「台。」孤立换行，文案收紧为「按时间落单；点「诊断与子任务」放上检视台。」，含义与真实行为不变。
7. **深色截图定位**：初版深色截图停留在选中滚动位，缺少页眉/复盘席；用例在深色检查后先把内层滚动回顶部截 `runs-1440-dark.png`，并新增 `runs-inspector-dark-1440.png` 保留深色检修面板全貌。

## 4. 自动化与视觉验收

- UI 类型检查与构建：`npm run typecheck`、`npm run build` 通过（构建产物 `RunsView-*.css` / `RunsView-*.js` 重新生成）。
- UI 单测：全量 **24 files / 104 tests passed**（15.4s）。
- 定向 E2E：`runs-redesign.spec.ts` 5 例 + `run-inspector.spec.ts` 1 例 + `experience-review.spec.ts` 5 例 + `settings-layout.spec.ts` 31 例 = **42 passed（1.5m）**。新 spec 覆盖：
  1. 1440 浅/深色读数带真实计数（共 5 / 进行中 1 / 需关注 2）、票根序号 `01–05`、附件签与关联事项、选中「正在检视」、sticky 检视台、`关闭详情` 回到空位；axe 严重/严重以下违规为 0 且文档与内部滚动均无横向溢出；
  2. 复盘席 `已选 0 / 10 → 1 / 10`、已选样式、`experience-review` 出现、跨模型选票禁用与取消勾选恢复；
  3. 768 / 390 单栏流水、点选后检视台在视口内且显示检查器摘要、axe 与无横向溢出；
  4. 空态保留 `runs-empty`、原文案、无读数带与复盘席、无假数据。
- 全量 Playwright E2E：**202 passed（5.1m）**，日志见 `D:\Temp\runs-acceptance-2026-12-17\e2e-full.log`。
- 完整质量门禁：`npm run check:quality` **EXIT=0**（lint / typecheck / boundaries / complexity / framework / contracts / coverage 全部通过），日志见 `D:\Temp\runs-acceptance-2026-12-17\check-quality.log`；`check-complexity` 提示 `RunsView.tsx 已达标，可从基线移除`，本次未修改 `plan/complexity-baseline.json`。
- 多视口视觉验收截图（保存在 `D:\Temp\runs-acceptance-2026-12-17\`，来自 E2E mock 夹具而非真实运行数据）：
  - `runs-1440-light.png`、`runs-1440-dark.png`：运行检修台 1440 浅/深色；
  - `runs-inspector-selected-1440.png`、`runs-inspector-dark-1440.png`：选中失败运行的 sticky 检视台与诊断全貌（浅 / 深）；
  - `runs-review-seat-1440.png`：勾选一条后的复盘席与内嵌复盘面板；
  - `runs-768.png`、`runs-390.png`：单栏流水与复盘席；
  - `runs-inspector-768.png`、`runs-inspector-390.png`：窄屏点选后的检视台；
  - `runs-empty-1440.png`：空白台账空态。

## 5. 变更文件

- 新增：`web-agent/ui/src/components/runs/{useRunsView.ts,RunLedgerHeader.tsx,ReviewSeat.tsx,RunFeed.tsx,RunTicket.tsx,RunsEmpty.tsx,RunInspectorDock.tsx,runs-theme.css}`
- 修改：`web-agent/ui/src/components/RunsView.tsx`（233 → 66 行编排壳）
- E2E：`web-agent/ui/e2e/runs-redesign.spec.ts`（新增）
- 文档：本文件、`HANDOFF.md`、本轮会话计划第 13.6 节
- 未改：`RunDiagnostics.tsx`、`RunInspectorSummary.tsx`、`RunFiles.tsx`、`ExperienceReviewPanel.tsx`、`RunControls.tsx`、`run-api.ts`、任何 API / 路由 / 依赖 / 其他页面样式。

## 6. 全量 E2E、提交与遗留

- 功能实现与全量回归已完成：定向 42 passed；全量 E2E **202 passed（5.1m）**；`check:quality` EXIT=0；UI 单测 24 文件 / 104 例通过。
- 本地提交（分支 `maharness`）：功能 `feat(ui): 运行记录页「运行检修台」主从检修台视觉重构`、文档 `docs: 回填运行记录页「运行检修台」改造记录`，两者分开提交。
- 推送状态：`git push origin maharness` 两次均因 GitHub 443 连接被重置/超时而失败，提交已保留在本地，待网络恢复后重试推送。
- 遗留：无功能阻塞项；仅远端推送待重试。后续继续「一页一策」时沿用本次原则：保留既有功能与可访问名契约，优先通过外层编排、局部 CSS 与小组件实现，不重写高复杂度业务组件；所有可见统计数字必须来自已有 props / API。