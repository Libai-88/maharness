# maharness 前端体验优化记录（2026-12-16）

> 方案原文与设计依据：[会话规划](file:///C:/Users/Libai/AppData/Local/DoubaoWork/User%20Data/Default/.doubaowork/agent_mode/workspace/.sessions/38460536155478530/.plans/38460536155478530_1797421228487_plan.md)；理念来源为 Kanna（`https://github.com/jakemor/kanna`）的“长时间 Agent 会话”设计，只借鉴原则，不复制深色 IDE 外观。
> 本轮范围：P0（运行过程折叠、运行中排队补充与停止菜单、任务托盘重排）与 P1（会话目录、跳转落点与回到运行中、语义色与动效令牌）。P2 侧栏跨会话注意力为可选批次，尚未启动。
> 状态：P0/P1 已完成、自动化门禁与真实 Spark 验收已通过；详见第 5、6 节。

## 1. 交付结果

### P0-1 运行过程折叠

- 纯逻辑 `ui/src/chat/activity.ts`，单测 `ui/src/chat/tests/activity.spec.ts`（4 例）。
- 规则：活动步骤 ≥3 才折叠摘要；完成且有正式答复默认折叠并显示“完成 N 步・工具 X 次・分类・工具耗时”；失败、停止、验收 partial/failed、无正文完成默认展开；手动展开状态保留；流式阶段摘要与最新步骤可见。
- 组件 `ui/src/components/chat/ActivityLog.tsx` 承接原 `ActivityTrace` 轨迹，拆分出 `ToolDetails`、`ActivityRows` 与辅助函数；`message.tsx` 只做消息壳与 `AssistantFooter`。
- E2E：`ui/e2e/activity-fold.spec.ts`（2 例）。

### P0-2 运行中排队补充与停止菜单

- `hooks/useChatComposer.ts` 拆出 `useComposerUpload.ts`（附件草稿）与 `useQueueSupplement.ts`（运行中排队）。流式时主按钮为 `queue-btn`，输入框 placeholder 为“运行中，输入要补充的要求…（Enter 排队）”；成功才清空并提示“已排队，将在下一次模型调用前送达”，失败保留草稿；附件留在草稿区；斜杠命令在排队态禁用。
- 服务端沿用既有 `POST /api/v2/runs/:id/messages`（`runsApi.supplement`），不新增协议；`App.tsx`/`AppView`/`ChatView` 接线在 `ui/src/run-actions.ts`（`refreshRun`/`queueSupplement`）；刷新当前 run 后以服务端 `supplements.queued/delivered` 为准。
- 新组件 `StopRunMenu.tsx`（内部 `StopRunOptions`）：`stop-run-btn` 点击展开 `stop-run-menu`，含“暂停任务”（`runsApi.pause`，`resumable:true`）与“取消任务”（`onStop`），并显示当前目标单行提醒；Esc 维持立即停止。
- `RunControls.tsx` 移除旧的补充输入框与停止按钮；返工入口更名 `submitRework`。
- E2E：`ui/e2e/queue-supplement.spec.ts`（4 例）；旧暂停入口测试迁移至停止菜单。

### P0-3 任务托盘重排

- `RunControls.tsx` 变为简洁状态条（`run-controls`、`data-status`）：状态点 + 执行中/完成/已取消·模型 + `RunMeta`（费用/Token/验收徽标）；interrupted 继续入口、`actionError`（role=alert）、计费提示、问题提示、返工折叠、补充已送达/待送达计数保留在状态条内。
- `AppView` 将 `runControls` 与 `runDetails` 分离，新增 `RunDetails.tsx`。
- `ChatComposer.tsx` 通过 `ComposerTray.tsx` 将常驻 `top` 与阻塞/审批卡片放入 `chat-context`（role=region，aria-label “任务状态与审批”，默认 `max-h min(11dvh,10rem)`，无详情时经 `:has` 放宽至 `min(30dvh,13rem)`）；`task-details-toggle` 默认收起 `task-details`（`max-h min(8dvh,10rem)`）；textarea 上限收至 `min(12dvh,7rem)`；切换会话收起详情。
- 偏差说明：原方案拟新增 `TaskDock.tsx` / `RunStatusBar.tsx`，实际沿用 `ChatComposer` 既有 slot 与 `RunControls` 容器，拆为 `ComposerTray` + `RunDetails`，减少一层 DOM 与重复状态，也满足复杂度预算；保留全部既有 `data-testid` 语义。
- E2E：`chat-layout.spec.ts` 多项审批改写为“默认收起→点开详情”，线程高度断言按视口调整（<700 为 120，否则 160）；`file-workbench.spec.ts`、`genui-replay.spec.ts` 的暂停操作改用停止菜单。

### P1-1 会话目录

- 纯逻辑 `ui/src/chat/outline.ts`，单测 `ui/src/chat/tests/outline.spec.ts`（4 例）：按轮次派生目录、用户目标首行截断、无用户消息时以运行目标或时间兜底、状态仅展示真实存在项、>12 轮显示筛选框。
- 组件 `SessionOutline.tsx`：`OutlineTrigger` / `OutlineItem` / `OutlineList` / 主组件；桌面 Popover（`session-outline-popover`），<768px 移动 Sheet（`session-outline-sheet`）；`session-outline-trigger`、`outline-item`（`data-anchor-id` / `data-active`）；当前项 `bg-state-attention`；`AppView` 提供 `outlineSlot`，`ChatView` 经 `createPortal` 挂载并支持 `Alt+↑/↓` 跳相邻轮次。
- 关键纠错：重构拆出的 `OutlineTrigger` 最初是普通函数组件，Radix `PopoverTrigger asChild` 克隆的 `onClick` / `aria-*` / `ref` 被吞掉，导致目录浮层打不开、`jump-landing` E2E 失败。改为 `forwardRef<HTMLButtonElement, ComponentProps<typeof Button> & { count: number }>` 并透传 `{...props}` 后修复（`jump-landing` + `session-outline` 6 例通过）。

### P1-2 跳转落点与“回到运行中”

- `MessageLander.tsx`：等待目标最多 1000ms → 两帧 → `scrollToMessage(align: center, behavior: auto)` → `ResizeObserver` 最多 800ms 纠正布局；目标设 `data-landed="true"` 1.8s 后清除；滚轮/touch/导航键/Escape 取消；抽出 `createLandedMarker`、`bindCancel`、`createLayoutCorrection`、`recenterTarget`。
- `OutlineTracker.tsx`：IntersectionObserver（root=viewport，rootMargin bottom -40%，threshold [0, 0.01]，阅读线 0.5 视口高度）维护当前轮次。
- `ThreadEndButton.tsx`：`scroll-to-end`，`data-active`；流式显示绿点 + “有新内容 · 回到运行中”，非流式“回到底部”，过渡使用 `--motion-base` / `--ease-snappy`。
- `ChatThread.tsx` 重写精简：删除旧 `ScrollToMessage`、常驻 hitClass 与 `data-search-hit`。
- E2E：`ui/e2e/outline-fixture.ts`、`session-outline.spec.ts`（3 例）、`jump-landing.spec.ts`（3 例）。另修正 `outline-fixture.ts`：`MessageScrollerItem` 的 `content-visibility:auto` 在 reduced-motion 下会让离屏末条内容不被 Playwright 判定可见，启动等待从 `.last()` 改为 `.first()` visible（测试夹具健壮性修复，不改产品行为）。

### P1-3 语义色与动效令牌

- `ui/src/index.css` 增加 `--state-success` / `--state-warning` / `--state-danger` / `--state-landed` / `--state-attention-bg` 与 `--motion-fast: 120ms` / `--motion-base: 180ms` / `--motion-slow: 260ms` / `--ease-snappy` / `--ease-glide`，经 `@theme inline` 映射为 `--color-state-*` 工具类。
- 落点：`[data-message-id][data-landed="true"]` 左侧 3px 品牌金墨线 + `message-landed-glow` / `message-landed-line` keyframes，1.8s 后清除；`prefers-reduced-motion` 下全局动画/过渡降至 0.01ms，落点改为静态淡染。
- 本轮触及 chat 组件不再使用 `transition-all`；审批等待、失败、验收通过、排队提示、落点统一使用语义色令牌。
- 补齐明暗主题状态对照截图（详见第 5.3 节）。

## 2. 复杂度门禁触发的拆分重构

首轮 `check:complexity` 未通过后，未修改基线、未放宽阈值，而是按职责拆分（均在本轮内完成）：

- `App.tsx` → `ui/src/run-actions.ts`；`AppView.tsx` → `ui/src/components/RunDetails.tsx`
- `ChatView.tsx` → `ApprovalList.tsx`（含 `ApprovalWaitBadge` / `ApprovalRow` / pending 标记）、`GoalPlanTrace.tsx`（含 `StatusIcon` / `planLineStatus`）
- `ChatComposer.tsx` → `ComposerTray.tsx`（含 `TaskDetailsSection` / `TaskDetailsToggle`）、`PendingInferenceCard.tsx`（含 `AcceptanceField` / `InferenceAcceptanceSheet`）、`QueueHint.tsx`、`ComposerQuoteBar.tsx`
- `ActivityLog.tsx` → `ToolDetails` / `ActivityRows` 与辅助函数；`MessageLander.tsx` → 定位辅助函数；`SessionOutline.tsx` → `OutlineTrigger` / `OutlineItem`；`StopRunMenu.tsx` → `StopRunOptions`
- `useChatComposer.ts` → `hooks/useComposerUpload.ts`、`hooks/useQueueSupplement.ts`
- `message.tsx` → `AssistantFooter`，移除无意义 fragment

拆分后子项（`ui typecheck`、`ui test` 20 文件 / 77 用例、`check:complexity`、`check:boundaries` 5/5、`check:framework`、`check:contracts`、`check:coverage`）分别通过。

## 3. 自动化门禁证据

- UI 类型检查与构建：`npm --prefix ui run typecheck`、`npm --prefix ui run build` 通过。
- UI 单测：20 个文件 / 77 用例通过（`npm --prefix ui run test`）。
- 全量 Playwright E2E：**174 passed（4.2m）**，日志 `C:\Users\Libai\AppData\Local\Temp\maharness-e2e-full2.log`（此前 `maharness-e2e-full.log` 为修复前旧失败记录，不作最终证据）。
- `npm run check:quality`（`web-agent`，最终复跑见下方记录）：
  - 首跑失败：`biome check` 在 `core/chat/index.ts:187` 报 `noUselessTernary`（HEAD 已有问题，`PRESENT_VIEW_RESIDENT` 三元简化为 `!== '0'`）；修复后复跑又在 `ui/src/components/chat/SessionOutline.tsx` 因 `forwardRef` 修改触发格式错误，执行 `npx biome check --write` 仅格式化该文件后 `npm run lint` 通过。
  - 最终结果：**`npm run check:quality` EXIT=0，全链通过**（`lint`、`typecheck`、`check:boundaries`、`check:complexity`、`check:framework`、`check:contracts`、`check:coverage` 全部通过；关键文件覆盖率 21/21 达标；日志 `C:\Users\Libai\AppData\Local\Temp\maharness-quality-final3.log`）。

## 4. 真实 Spark 浏览器验收

- 验收目录：`D:\Temp\ui-polish-acceptance-2026-12-16\`（不在仓库内）；脚本 `browser-acceptance.mts`，结果 `browser-acceptance.json`（`passed: true`，17 项 checks 全 true，`noPageErrors: true`），日志 `browser-acceptance.log`。
- 环境：本机真实 maharness 服务 + 真实浏览器 + Spark provider `spark-live`（`https://maas-api.cn-huabei-1.xf-yun.com/v2`，模型 `spark-x2.6`，协议 `openai`）；脚本显式在模型下拉中选中含 `spark` 的选项，并断言 aria-label 与 `run-controls` 文本包含 `spark-x2.6`。API key 未写入仓库、文档、日志或回复。
- **Case A（过程折叠 + 任务托盘）**：标准模式真实多步任务——`read_file alpha.md`、`read_file beta.md`、`write_file outputs/ui-polish-check.md`、简短汇报。运行中观测到摘要与最新步骤；完成后 `activity-summary aria-expanded=false`、可见工具步骤 0；手动展开后 5 个可见 `tool-step`（`data-steps=6`，含 `manage_tools×2`）；最终答复可见；`task-details` 初始 0 项，展开后 `run-file` 显示 `outputs\ui-polish-check.md` 可预览/下载；磁盘文件已写入且含“凌霄 / 林岚 / 风险 / 沙箱”。`run-controls` 显示“执行完成 · spark-x2.6 / 尚未验证”（该次任务没有验收清单，验收徽标按真实状态显示“尚未验证”，未伪造“通过”）。
- **多轮目录**：在 Case A 会话追加 1 轮长答复后打开 `session-outline`，`entryCount=2`；点击首条后 `landedCount=1`，`scroll-to-end` `data-active=true`。
- **Case B（排队补充 + 停止菜单）**：真实多步任务运行中排队“汇报时请用 2 条要点分别写明项目代号和主要风险。”：`queue-notice` 出现“已排队，将在下一次模型调用前送达”，输入清空，placeholder 正确；排队后 `supplements={queued:1,delivered:0}`；停止菜单含“暂停任务”“取消任务”；期间观测到 `scroll-to-end` 文本“有新内容 · 回到运行中”；最终事件流含 `message_queued` 与 `message_delivered`，`supplementsFinal={queued:0,delivered:1}`，`run-controls` 含“补充要求已送达 · 1 条”；最终答复包含 2 条要点（项目代号凌霄、主要风险接口联调依赖供应商密钥）；`outputs/ui-polish-queue.md` 已写入磁盘。
- 真实验收中修正的脚本问题（非产品缺陷）：最初未显式选模型，`.env` 自动导入的 MAGPIE/NEWAPI 排在前面导致跑到 `group/never-stuck`，已改为显式选择 `spark-x2.6`；从历史验收数据库读取 Spark key 时不能直接用 `api_key` 密文，需用 `loadOrCreateSecretKey` + `decryptPurposeSecret(..., providerPurpose('spark-live'))` 解密（仅脚本内部使用，不落文档）。
- 真实截图（9 张，`D:\Temp\ui-polish-acceptance-2026-12-16\`）：`caseA-completed-collapsed-light.png`、`caseA-tools-expanded-light.png`、`caseA-completed-collapsed-dark.png`、`caseA-details-open-light.png`、`caseA-outline-popover-light.png`、`caseA-outline-landed-light.png`、`caseB-queue-notice-light.png`、`caseB-stop-menu-light.png`、`caseB-completed-delivered-light.png`（暗色通过页面临时切 `.dark`/`data-theme=dark` 获得）。

### 4.1 明暗主题状态对照截图（补充）

真实 Case A 没有验收清单，因此“验收通过”徽标与“审批等待 / 失败 / 落点”完整明暗对照由确定性 E2E mock 夹具补拍（4 个状态 × 明/暗），存放于 `D:\Temp\ui-polish-acceptance-2026-12-16\visual\`：

- `approval-wait-light.png` / `approval-wait-dark.png`：运行中审批卡等待态（常驻审批区不折叠，运行状态条紧凑）。
- `failed-light.png` / `failed-dark.png`：工具失败 + 任务失败，活动过程自动展开，状态条显示“失败”与错误信息。
- `verification-passed-light.png` / `verification-passed-dark.png`：完成态结果条 + “机器验收通过”徽标 + 默认折叠摘要。
- `landed-light.png` / `landed-dark.png`：目录跳转落点金墨线/晕染反馈（明暗主题）。

说明：这组截图用于视觉令牌核对，来自 E2E mock 场景而非真实模型运行；真实链路证据以上方 9 张为准。临时 spec 已删除，不进入仓库。

## 5. 变更文件

- 逻辑/单测：`ui/src/chat/activity.ts`、`ui/src/chat/tests/activity.spec.ts`、`ui/src/chat/outline.ts`、`ui/src/chat/tests/outline.spec.ts`
- 组件：`ui/src/components/chat/{ActivityLog,SessionOutline,MessageLander,OutlineTracker,ThreadEndButton,StopRunMenu,ChatComposer,ChatThread,message,ComposerTray,PendingInferenceCard,ComposerQuoteBar,QueueHint,ApprovalList,GoalPlanTrace}.tsx`、`ui/src/components/{RunControls,RunDetails,ChatView,SessionHeader,AppView}.tsx`、`ui/src/components/app-view-props.ts`、`ui/src/App.tsx`、`ui/src/run-actions.ts`、`ui/src/hooks/{useChatComposer,useComposerUpload,useQueueSupplement}.ts`、`ui/src/index.css`
- E2E：新增 `ui/e2e/{activity-fold,queue-supplement,session-outline,jump-landing}.spec.ts` 与 `outline-fixture.ts`；修改 `ui/e2e/{chat-layout,file-workbench,genui-replay,main-flows,session-search}.spec.ts`
- 门禁修复：`web-agent/core/chat/index.ts`（`PRESENT_VIEW_RESIDENT` 三元简化，修复 HEAD 遗留 lint error）

## 6. 遗留项与后续

- P2 可选批次（侧栏跨会话注意力）未启动：需先核对 `GET /api/v2/runs?summary=1` 是否覆盖全部会话与全部状态，再决定是否前端派生“等待审批 > 失败 > 运行中 > 空闲”状态与“需要我处理 N”分组；不阻塞已完成的 P0/P1。
- 真实 Spark 验收中 Case A/B 的 `run-controls` 均显示“尚未验证”，因为任务未附验收清单；验收徽标的“通过/部分/未通过”展示由确定性夹具覆盖。若需真实链路的验收徽标证据，可另起带验收清单的任务复跑。
- 提交记录：P0/P1 共享 `AppView`/`ChatView`/`ChatComposer`/`RunControls`/`index.css` 等文件，按批次硬拆会产生不可构建的中间态，因此 P0+P1 合并为单个功能提交 `96a9368 feat(ui): 优化长会话运行体验（过程折叠/排队补充/目录落点）`（41 文件）；门禁 lint 修复单独提交 `b6483bd fix(core): 简化 present_view 常驻开关判定`；本文档与 `HANDOFF.md` 为文档提交。