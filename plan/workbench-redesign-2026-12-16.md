# 工作台「今日案头」改造记录（2026-12-16）

> 方案来源：[会话规划](file:///C:/Users/Libai/AppData/Local/DoubaoWork/User%20Data/Default/.doubaowork/agent_mode/workspace/.sessions/38460536155478530/.plans/38460536155478530_1797421228487_plan.md)；上一轮前端体验优化见 [前端体验优化记录](ui-experience-2026-12-16.md)。
> 本轮范围：主导航「工作台」页（`view=workbench`，`data-testid="workbench-home"`），不含插件内的 `/workbench.html` 页面；不改后端 API/协议、不新增依赖、不调整复杂度基线。
> 状态：页面实现、单测、E2E 回归、质量门禁、多视口视觉验收与文档回填完成；代码提交 `e84b154`。

## 1. 为什么改

改版前的工作台是典型的同构卡片仪表盘：页眉只放标题；今日、待办、自动化、最近运行全部套同一张 `Card`；每条待办固定露出「编辑 / 完成 / 现在执行」三个轮廓按钮；今日、未排期、即将到来混排；信息节奏弱、重点不突出。同时 `WorkbenchView.tsx` 已有 415 行，触达复杂度基线。

这次按「今日案头」重排：先回答“今天先做什么”，再按时序展开手账式待办，右栏收拢需要决策和正在推进的事，底栏三块各自有形态，避免每块都长成一张卡片。

## 2. 页面方案与落地细节

### 2.1 页眉：日期刊头

- 左侧大号日号 + 中文月 + 星期（`16 / 十二月 / 周三`），右侧小字 `2026 · 今日案头`；保留 `h1`「今天从这里继续」。
- 副标题按真实条目数量生成今日节奏（如“逾期 1 件，今天 2 件，后面排了 2 件，另有 1 件未排期。”），不伪造数据。
- 保留「刷新」与「完整工作台」入口。
- 实现：`components/workbench/WorkbenchHeader.tsx`、`workbench.ts::formatWorkbenchDate/summarizeToday`。

### 2.2 焦点条：现在先做这一件

- 选择顺序：逾期 → 今天 → 即将到来 → 未排期；支持「换一件」轮换候选。
- 显示分组 chip（逾期/今天/即将到来/未排期）、标题和日期备注摘要。
- 主动作「交给 maharness 执行」，次动作「完成」；空状态显示「今天还没有安排」，提供「记一件事」（聚焦新增输入框）与「去对话里拆解今天」。
- 无障碍：执行按钮标签为「交给 maharness 执行：事项标题」，满足 label-in-name；分组 chip 与待确认 badge 使用高对比文字，不再用低对比的 `text-state-warning` 叠加浅金底。
- 实现：`components/workbench/FocusStrip.tsx`、`workbench.ts::focusCandidates/formatItemMeta`。

### 2.3 今日与待办：手账分组

- 只显示非空分组，顺序固定为逾期 → 今天 → 即将到来 → 未排期；逾期组左侧加淡红边线；每组有独立提示语与计数。
- 每条保留圆形完成按钮；默认只露出紧凑「执行」按钮，桌面端 hover / focus 才显示「编辑」，移动端常显，减少常驻轮廓按钮的噪音。
- 编辑改为行内展开（事项 / 日期 / 时间 / 备注），保存走原有 PATCH 契约。
- 新增事项弱化为一行输入 +「添加」，placeholder 保留原有引导“写下一件事……（回车记下，时间可稍后补）”。
- 实现：`TodoLedger.tsx`（`QuickAddForm` / `TodoEmpty` / `TodoGroup`）、`TodoItemRow.tsx`、`TodoItemEditor.tsx`、`workbench.ts::todoSections`。

### 2.4 右栏：待确认与进展

- 待确认自动化改为「等你点头」卡片：待确认数量 badge、逐条确认按钮、底部「打开自动化」；无待办时收成一行「暂无需要确认的自动化」。
- 最近运行改为「刚才的进展」时间账本条：相对时间 + 状态点 / 短标签（执行完成 / 执行中 / 失败），点击进入对应会话。
- 实现：`AutomationQueue.tsx`、`RunLedger.tsx`、`workbench.ts::relativeRunTime/automationHint`。

### 2.5 底栏：三块不同形态

- **项目脉搏**：阶段 chip、下一步、卡在 blocker；保留 `管理项目与笔记` 入口。
- **最近产物**：文件名文件条，hover / focus 露出下载。
- **笔记**：暖纸底 `bg-[var(--page-wash-gold)]`、左侧金线便签、标签 chip。
- 三块不再共用同一张白卡片，用形态差异区分“项目状态 / 文件 / 随手记”。
- 实现：`DeskCollections.tsx`、`WorkbenchProjectsCard.tsx`、`workbench.ts::shortArtifactName/nextDueLabel`。

### 2.6 系统体检

- 用原生 `<details>` 默认收起包裹既有 `ExperienceFindingsPanel`，摘要行显示「体验复盘 N 次 · 待分诊 N · 开放问题 N」；保留原功能与全部 testid。
- 实现：`SystemCheckup.tsx`。

### 2.7 编排与兼容

- `WorkbenchView.tsx` 从 415 行降到 213 行，只负责数据加载、事件订阅防抖、新增/执行/确认/完成/下载与布局接线；保留原有 load / SSE 事件订阅 / 幂等 operationId / 自动化 `revision` 确认等行为。
- 新增 `onChat` 回调，由 `AppView.tsx` 传入 `() => props.onTab('chat')`，用于空状态跳转对话。
- 视觉：暖纸底、克制的冷暖语义色；不使用紫色、印章或老旧图标；复用 `--motion-*`；无数据时不伪造占位。
- 未改后端 API/协议，未新增依赖。

## 3. 实测中发现的问题与修正

1. **复杂度门禁首跑失败**：`TodoLedger.tsx` 新增时 `functionLines=69`，超过函数 60 行阈值。未修改基线，拆出 `QuickAddForm` / `TodoEmpty` / `TodoGroup` 后 `check:complexity` 通过（689 个文件，基线 152）。
2. **首次 `workbench-home.spec.ts` 3 例失败**：
   - toast 断言 strict mode 命中两个 toast（「已完成一件」与「自动化已确认」）。改为 `.filter({ hasText: '自动化已确认' })` 定向断言，产品无问题。
   - 加载骨架用例找不到 `workbench-loading`。排查发现请求并非单发：`load()` 与 SSE 订阅打开回调同时触发两次 summary 请求，测试只卡住第一个、第二个立即返回了夹具数据，页面直接进入成功态。改为测试在 gate 释放前阻塞所有 summary 请求，并断言重试后成功请求数 > 0，不修改产品加载逻辑。
   - axe 报 2 类 serious 违规：`.bg-state-attention` 上 `text-state-warning` 对比度不足；焦点条执行按钮 `aria-label="现在执行 …"` 与可见文案「交给 maharness 执行」不满足 label-in-name。前者把注意力背景上的文字统一改为 `text-foreground/80`，后者把标签改为「交给 maharness 执行：事项标题」，并同步 E2E 可访问名选择器。
3. **768 截图发现响应式挤压**：768px 视口下侧栏占 268px，内容列只剩约 500px；焦点条内层用 `sm:flex-row` 过早并排，左侧标题列被按钮组挤到约 20px，出现竖排文字。把内层改为 `flex-col gap-4 lg:flex-row lg:items-center lg:justify-between` 后，768px 改为上下布局，1440px 维持左右布局，重新截图确认。
4. **主题切换过渡导致 768px axe 偶发对比度失败**：测试在深色截图后立刻切回浅色并马上跑 768px axe，捕获到 `transition-colors` 中间态颜色；在明暗切换后各等待 300ms 再断言与截图，问题消失，确认不是静态配色缺陷。
5. **既有 E2E 约束更新**：
   - `experience-review.spec.ts` 两处进入工作台后先点击 `system-checkup` 的 `summary` 展开，再操作原 `experience-findings`（默认收起是本次设计）。
   - `settings-layout.spec.ts` 的刷新用例因新设计在焦点条与待办列表各显示一次事项标题而触发 strict mode；断言收窄到 `workbench-item` 内，文案与接口断言不变。
6. **格式化门禁**：首次 `npm run check:quality` 在 Biome 报格式错误，对全部改动文件执行 `npx biome check --write` 后复跑通过；未顺带改动无关文件。

## 4. 自动化与视觉验收

- UI 类型检查与构建：`npm run typecheck`、`npm run build` 通过。
- UI 单测：新增 `ui/src/tests/workbench.spec.ts` 8 例；全量 **21 files / 85 tests passed**。
- 专项回归：
  - `workbench-home.spec.ts` 6 例通过（分组顺序、焦点轮换与行内编辑、完成/添加/确认/执行接口契约、空状态、加载/错误/重试、响应式/明暗/axe 截图）。
  - `workbench-home.spec.ts` + `experience-review.spec.ts` + `settings-layout.spec.ts` 共 42 处用例，修正既有 strict mode 后全过。
- 全量 Playwright E2E：**180 passed（4.3m）**，日志 `C:\Users\Libai\AppData\Local\Temp\workbench-e2e-full.log`。
- 完整质量门禁：`npm run check:quality` **EXIT=0**（lint / typecheck / boundaries / complexity / framework / contracts / coverage 全部通过），日志 `C:\Users\Libai\AppData\Local\Temp\maharness-quality-workbench.log`。
- 多视口视觉验收截图（保存在 `D:\Temp\workbench-acceptance-2026-12-16\`）：
  - `workbench-1440-light.png`、`workbench-1440-dark.png`：明暗主题顶栏、焦点条、待办分组与右栏。
  - `workbench-768.png`：侧栏展开时焦点条上下排布、待办列表无挤压。
  - `workbench-390.png`：移动端页眉、焦点条按钮与待办行内操作。
  - 另人工滚动检查了底栏项目脉搏、最近产物、暖纸笔记与折叠的系统体检行；截图来自 E2E mock 夹具，不是真实模型运行记录。
- 本轮不涉及后端与执行链改动，未新增真实 Spark 运行验收；接口契约仍由既有 E2E mock 与契约检查覆盖。

## 5. 变更文件

- 纯函数与单测：`web-agent/ui/src/workbench.ts`、`web-agent/ui/src/tests/workbench.spec.ts`
- 工作台组件：`web-agent/ui/src/components/workbench/{WorkbenchHeader,FocusStrip,TodoLedger,TodoItemRow,TodoItemEditor,AutomationQueue,RunLedger,DeskCollections,SystemCheckup}.tsx`
- 页面与接线：`web-agent/ui/src/components/WorkbenchView.tsx`、`WorkbenchProjectsCard.tsx`、`AppView.tsx`
- E2E：新增 `web-agent/ui/e2e/workbench-home.spec.ts`；更新 `experience-review.spec.ts`、`settings-layout.spec.ts`
- 文档：本文件、`HANDOFF.md`

## 6. 提交与遗留

- 功能提交：`e84b154 feat(ui): 重构工作台为「今日案头」页面`。
- 文档提交：本文件与 `HANDOFF.md` 同批提交。
- 遗留：无阻塞项。后续页面若继续做「每页有个性」细化，可沿用同一套约束（暖纸底、语义色、无紫色/印章、复用动效令牌、不伪造数据），并在改造前先跑现状截图与既有 E2E 约束核对。