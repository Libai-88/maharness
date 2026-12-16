# 自动化页「值守时刻表」改造记录（2026-12-16）

> 方案来源：本轮会话方案（主导航「自动化」页，`view=automations`）。
> 本轮范围：`web-agent/ui/src/components/AutomationsView.tsx` 及其拆分组件、纯函数与测试；不改后端 API/协议、不新增依赖、不调整复杂度基线。
> 状态：页面实现、单测、E2E 回归、质量门禁、多视口视觉验收与文档回填完成。

## 1. 为什么改

旧自动化页是通用「左栏新建 Card + 右栏列表 Card」结构：页眉没有真实统计与「下一班」；`我的自动化` 标题下又重复一张卡片；每条动作平铺多个轮廓按钮；执行历史是原生 `<details>` 的裸列表；窄屏时表单排在列表前面，打开页面先看到起草台而不是现有值守单。该页基线约 556 行、最大函数 318 行、圈复杂度 18，也触达复杂度门禁。

这次按「值守时刻表」重排：左栏回答“接下来什么时候、谁开工”，右栏是随手的起草台；整页保持暖纸底与克制冷暖语义色，不使用紫色、印章或老旧图标。

## 2. 页面方案与落地细节

### 2.1 页眉：真实统计与下一班

- 眉题为「自动化 · 值守时刻表」，主标题保留「我的自动化」，副标题沿用“到点开工，事后可查；每次执行沿用当前模型、权限与审批边界。”
- 右侧显示真实计数 `值守中 x · 待确认 y · 已暂停 z`，并保留「刷新」「新建自动化」。
- 当存在已启用且带 `nextDueAt` 的任务时，显示「下一班」条：时间、任务名、触发摘要；没有这类任务时不显示，不伪造。
- 移动端把统计单独一行、两个按钮并排，避免按钮被拆到两行。
- 实现：`components/automations/AutomationsHeader.tsx`、`automation-view.ts::automationCounts/nextActiveAutomation`。

### 2.2 值守时刻表：按状态与下一班排序

- 排序规则：待确认置顶 → 已启用按 `nextDueAt` 升序（无时间排后）→ 已暂停 → 其他；原始顺序在同级保持稳定。
- 待确认行左侧用淡金虚线轨和暖纸底，行内显示精确状态文字「待确认」；已启用 / 已暂停 / 失败等也统一用状态点 + 状态文字，不依赖颜色单独表意。
- 每条按触发方式显示时间牌：周期用大号时间 + 周期（如 `09:00 / 每周一`），单次用时间 + 日期，文件显示 `监听 / 文件名`，网址显示 `监听 / 域名`，手动显示 `随时 / 手动触发`。
- 行内正文为任务名、状态 pill、任务说明、触发摘要、下次运行提示、上次运行摘要与失败原因；操作收成一个主按钮 + 更多菜单：
  - 待确认主按钮精确为「确认」；
  - 已启用主按钮「立即运行」+ 暂停按钮（移动端保留图标与 `aria-label="暂停"`）；
  - 已暂停主按钮「恢复」；
  - 更多菜单（Radix `DropdownMenu`）包含「修改」「取消」。
- 实现：`AutomationSchedule.tsx`、`AutomationRow.tsx`、`AutomationTimeBlock.tsx`、`AutomationStatePill.tsx`、`AutomationActions.tsx`、`automation-view.ts::orderAutomations/triggerTimeBlock/triggerSummary/nextRunHint/lastRunView`。

### 2.3 执行履历：可展开时间线

- 原生 `<details>` 摘要为「执行履历 · N 次」，桌面端与任务正文列对齐，展开后是竖向时间线：状态点、状态文字、时间、结果摘要、运行状态标签。
- 运行中的 occurrence 保留「停止本次」按钮，走 `POST /api/automations/:id/runs/:runId/cancel`；运行记录已删除、失败原因等都有明确文案。
- 实现：`AutomationHistory.tsx`、`automation-view.ts::groupOccurrences/occurrenceView`。

### 2.4 空态：模板签

- 列表为空时显示「时刻表还是空白」，并给出 3 张模板签：每周一整理项目进展 / 每天晚间收尾 / 文件改动后汇总。
- 点击模板只预填起草台（名称、任务、触发条件等），不直接创建；仍由用户检查并点击「创建自动化」。
- 实现：`AutomationEmpty.tsx`、`automation-form.ts::AUTOMATION_TEMPLATES`。

### 2.5 起草台：分节表单、实时预览与缺失项

- 右侧 sticky 卡片标题「新建自动化 / 修改自动化」，分三节：`01 做什么`、`02 何时开工`、`03 边界提示`；保留原有 `名称`、`要执行的任务`、`触发方式` 等标签与选项文案，兼容既有 E2E。
- `值守单预览` 随表单实时更新触发摘要；下方展示「还差：……」并禁用提交，直到缺失项补齐。
- 编辑时进入修改态，行内与起草台都有「正在修改」提示，主按钮变为「保存修改」，可「取消修改」；点击「新建自动化」或模板后滚动并聚焦名称输入框。
- 窄屏顺序为时刻表在前、起草台在后；双栏与 sticky 只在 `xl`（1280px）以上启用，避免 1024px 带侧栏时双栏挤压。
- 实现：`AutomationDraftPanel.tsx`、`TriggerFields.tsx`、`automation-form.ts::emptyDraft/missingFormFields/buildTrigger/toForm/triggerPreview`。

### 2.6 编排、加载态与兼容

- `AutomationsView.tsx` 只保留加载、保存、操作、停止运行与布局接线；保存/操作 toast 文案沿用原值（`自动化已保存`、`自动化已更新，请检查确认状态`、`自动化已确认`、`已创建运行`、`已暂停`、`已恢复`、`已取消`、`已请求停止本次运行`）。
- 加载态是表格式骨架（`data-testid="automations-loading"`）；错误态 `data-testid="automations-error"` 保留「自动化暂时不可用」与重试。
- 纯函数拆为 `automation-view.ts`（12 个导出）与 `automation-form.ts`（8 个导出），组件集中在 `components/automations/`，避免单文件超复杂度。
- 未改后端 API/协议，未新增依赖，未改 `plan/complexity-baseline.json`。

## 3. 实测中发现的问题与修正

1. **模块拆分后的导入与类型未同步**：拆分后首次 `typecheck` 前，`AutomationStatePill` 仍引用已删除的 `StateTone`，`AutomationDraftPanel` / `AutomationEmpty` / `AutomationSchedule` / `AutomationsView` 仍从 `automation-view` 导入表单函数与类型，`AutomationHistory` 仍调用已合并的 `occurrenceOutcome/occurrenceTone/isOccurrenceRunning`。统一改为从 `automation-form` 导入，`StateTone` 改为 `ReturnType<typeof automationStateView>['tone']`，履历改用 `occurrenceView` 后 `tsc --noEmit` 通过。
2. **复杂度门禁报 `automation-form.ts` complexity=16**：第一轮把 `triggerPreview` 拆成 `previewOnce/previewSchedule/previewTarget` 后仍为 16，继续把 `missingFormFields`、`buildTrigger` 各拆出小助手后通过；未改基线。
3. **单测失败是夹具状态缺失**：`occurrenceView` 用例的「运行中」夹具只给了 `run.status='running'`，没把 occurrence 自身 `state` 设为 `running`，函数按预期返回 `tone=succeeded`。补齐夹具后 8 例通过，产品逻辑未改。
4. **E2E 首跑两处失败**：
   - `automation-draft-title` 选择器使用了 `data-testid`，但标题只写了 `id`；补上 `data-testid`（保留原 `id` 供 `aria-labelledby`）。
   - axe 报起草台分节序号 `text-muted-foreground/70` 对比度不足（3 个 legend 节点）；改为完整 `text-muted-foreground` 后浅色、深色与三个视口 axe 均通过。
5. **768px 截图发现响应式挤压**：带侧栏时 768px 内容列仅约 444px，行布局提前在 `sm` 变三列把正文挤到约 100px，出现标题与说明严重截断；同时主双栏在 `lg` 就启用会让 1024px 左栏过窄。改为主双栏与 sticky 在 `xl` 启用、行三列在 `lg` 启用、窄屏操作按钮落在正文下方，移动端页眉按钮独立成组，履历在桌面端与正文列对齐；重跑截图确认 1440/768/390 均无截断，390 保持时刻表在前、起草台在后。
6. **全量 E2E 首跑出现 1 例既有时序抖动**：`session-outline.spec.ts`「不足 12 轮不显示筛选框，Alt+↓ / Alt+↑ 顺序跳转相邻提问」在 184 例全量首跑失败（`u-3` 未拿到 `data-landed`），单独复跑该 spec 3/3 通过，与本轮自动化改动无关；已再跑一次全量确认（见第 4 节）。

## 4. 自动化与视觉验收

- UI 类型检查与构建：`npm run typecheck`、`npm run build` 通过。
- UI 单测：新增 `ui/src/tests/automation-view.spec.ts` 8 例（时间格式、触发时间牌、状态覆盖、排序与下一班、提示文案、履历分组、缺失项与表单/触发互转）；全量 **22 files / 93 tests passed**。
- 专项回归：
  - `automations-view.spec.ts` 4 例通过：排序/下一班/履历/确认/暂停/恢复/立即运行/取消契约；空态模板签/缺失项/新建/修改/聚焦；加载骨架/错误/重试；明暗主题与 1440/768/390 响应式 + axe。
  - 既有 `settings-layout.spec.ts`「周期自动化创建后待确认，确认后才启用」保持通过，确认 POST body 仍为 `{ revision }`。
- 全量 Playwright E2E：首次 **183 passed / 1 failed**（唯一失败为 `session-outline.spec.ts` 既有时序抖动，单独复跑 3/3 通过）；重跑全量 **184 passed（4.6m）**，日志 `C:\Users\Libai\AppData\Local\Temp\automations-e2e-all-rerun.log`。
- 完整质量门禁：`npm run check:quality` **EXIT=0**（lint / typecheck / boundaries / complexity / framework / contracts / coverage 全部通过）。
- 多视口视觉验收截图（保存在 `D:\Temp\automations-acceptance-2026-12-16\`）：
  - `automations-1440-light.png`、`automations-1440-dark.png`：明暗主题页眉、下一班条、时刻表（待确认置顶与淡金虚线轨）、起草台预览与缺失项。
  - `automations-768.png`：侧栏展开时时刻表在上、操作按钮在正文下方、无文字挤压。
  - `automations-390.png`：移动端页眉、统计与按钮分组、时刻表行内主操作与更多按钮。
  - 截图来自 E2E mock 夹具，不是真实模型运行记录。

## 5. 变更文件

- 纯函数与单测：`web-agent/ui/src/automation-view.ts`、`web-agent/ui/src/automation-form.ts`、`web-agent/ui/src/tests/automation-view.spec.ts`
- 自动化组件：`web-agent/ui/src/components/automations/{AutomationsHeader,AutomationSchedule,AutomationRow,AutomationTimeBlock,AutomationStatePill,AutomationActions,AutomationHistory,AutomationEmpty,AutomationDraftPanel,TriggerFields,AutomationsLoading}.tsx`
- 页面：`web-agent/ui/src/components/AutomationsView.tsx`
- E2E：新增 `web-agent/ui/e2e/automations-view.spec.ts`
- 文档：本文件、`HANDOFF.md`

## 6. 提交与遗留

- 功能提交与文档提交见本轮 Git 记录。
- 遗留：无阻塞项。后续页面继续「每页有个性」细化时，仍沿用同一套约束（暖纸底、语义色、无紫色/印章、复用动效令牌、不伪造数据），并在改造前先核对既有 E2E 文案与交互约束。