# 交互动效方案落地记录（2026-12-19）

## 1. 为什么改

到 2026-12-18，会话页、目录脊、走纸带、运行检修台、待办手账、工位台已完成视觉与交互重构，但状态切换仍主要靠 CSS 过渡：消息新增、任务托盘展开、审批卡插入、待办完成、工位台筛选切换都缺少**由 React 状态驱动的落位 / 让位 / 共享指示器**。目标不是铺满动效，而是只在「内容出现、离开、让位，或当前项换位置」时给一次短促、可解释的反馈；已有 CSS 动效令牌（`--motion-fast/base/slow`、`--ease-snappy/glide`）和 Radix / tw-animate-css 浮层、hover/focus、呼吸点、shimmer 全部保留，不迁移、不重写。

## 2. 依赖与基座

- 只引入 `motion`（`web-agent/ui/package.json` → `"motion": "^15.0.3"`，实际安装 15.0.3，MIT；带出 `framer-motion` / `motion-dom` / `motion-utils` 三个传递依赖）。不引 GSAP、Lottie 或其他动效库。
- 新增 `web-agent/ui/src/motion/` 四件：
  - `tokens.ts`：`DURATION = { fast: .12, peek: .14, base: .18, slow: .26 }`，`EASE_SNAPPY` / `EASE_GLIDE`，`SPRING_SETTLE`（stiffness 420 / damping 38 / mass .9）与 `SPRING_SOFT`，以及 `rise / settle / settleX / pushIn / fade / collapse` variants。
  - `features.ts`：`export { domLayout as default } from 'motion/react'`，只异步装动画 + 手势 + 布局能力包（不含拖拽）。
  - `MotionProvider.tsx`：`LazyMotion features={() => import('./features').then((m) => m.default)}` + `MotionConfig reducedMotion="user" transition={SPRING_SETTLE}`，统一读取系统「减少动效」偏好并给默认弹簧。
  - `useFreshKeys.ts`：首次渲染返回空集，只把**本次新出现**的键当作新内容；`tailOnly` 只认追加在末尾的新消息（前插加载更早消息不演出，末尾锚点被删时回退识别未见键）。已见键集只在提交后的 `useLayoutEffect` 里更新，避免并发渲染 / 渲染中断提前吃掉新键。
- `ui/src/main.tsx` 根部 `<MotionProvider>` 包住 `ViewLab` 与 `AppErrorBoundary / App`。
- 生产构建把 Motion 拆成独立异步块：`features-DCtgse46.js` 25.80 kB（gzip 8.93 kB）、`vendor-motion-CYqaQ4-2.js` 147.68 kB（gzip 52.83 kB）；主入口 `main-MvuBlgXV.js` gzip 117.98 kB，改造前 gzip 116.94 kB，净增约 1 kB。

## 3. 各页落地

### P0 会话页

- `ChatThread.tsx`：`useFreshTimeline` 计算时间线键（marker / user / run），`useFreshKeys(keys, true)` 只标记本次新增且追加在末尾的消息；只有新追加的用户消息与新 assistant run 包 `<m.div data-motion="message-enter" data-motion-fresh=... variants={rise} initial={fresh ? 'hidden' : false} animate="visible">`，不改 `MessageScrollerItem` 的测量节点，流式 token 更新不触发；历史首屏、前插更早消息、刷新恢复都不演出。时间线轮次用普通渲染函数 `renderTimelineTurn` 返回 React 元素数组，不额外加组件边界（见第 4 节实测修正）。
- `ComposerTray.tsx`：`TaskDetailsToggle` 用 `useReducedMotion`，减少动效时直接渲染；否则 `AnimatePresence initial={false}` + `m.div variants={collapse} height:auto` 做 180 / 120ms 展开收起；`PendingInferenceCard` 包 `<AnimatePresence initial={false}>` + keyed `m.div variants={rise}`。
- `ApprovalList.tsx`：每个审批行包 keyed `m.div layout="position" variants={rise} data-motion="approval-card"`，外层 `AnimatePresence initial={false}`，审批卡加入/移除时同行让位。
- `ChatComposer.tsx`：发送 / 排队同槽位图标抽成 `SendGlyph`，用 `AnimatePresence mode="popLayout"` + keyed `m.span data-motion="send-glyph"` 做 120 / 180ms opacity + scale .96→1 换手。
- `RunControls.tsx`：运行条根改 `m.div data-motion="run-strip" variants={rise}`，新运行条轻落位。

### P1 目录脊 / 走纸带 / 检修台

- `RailNav.tsx`：active 项右缘页签改 `<m.span layoutId="rail-nav-tab" data-motion="rail-nav-tab" transition={SPRING_SETTLE}>`，保留原 `.ms-nav-tab` 类与左侧 `::before` 竖条。
- `RailSessionRow.tsx`：根改 `m.li data-motion="rail-row" layout="position"`（进 opacity + y -4，弹簧归位；退 120ms opacity/y -4）；active 且非管理态渲染 `m.span layoutId="rail-row-tab" className="ms-row-current-tab"`，共享页签在行间移动；`useIsPresent()` 在退场期间撤掉 `active` / `data-current` / `aria-current`，避免「当前页」语义重复。
- `RailSessionList.tsx`：三个分区 map 各包 `<AnimatePresence initial={false}>`。
- `TracePanel.tsx` / `TraceSteps.tsx` / `TraceStep.tsx`：`stepIds` + `useFreshKeys` 只给新到达的轨迹步骤一次 `pushIn`（x -6→0 + opacity 180ms）；一次新增超过 3 条（切换运行 / 恢复历史）不演出；未给计时步骤挂 layout，未改折叠内容的 Radix CSS 动画。
- `RunTicket.tsx`：「正在检视」徽标改 `m.span layoutId="runs-inspecting"`，在流水凭单间共享落位。
- `RunInspectorDock.tsx`：检视台卡片 keyed `m.div data-motion="run-dock-enter" variants={settleX}`（x 4→0 + opacity 140ms）。

### P2 待办手账 / 工位台

- `plugins/todo/ItemCard.tsx`：根 `m.article layout="position" data-motion="todo-row"`；进 opacity/y -4，退场 opacity 0 + height 0 + padding 0 + borderBottomWidth 0 + overflow hidden（140ms）；`useDoneCue` 在本次 PATCH 携带 `lifecycle === 'done'` 时置 `justDone` 720ms，并在正常动效模式下**延迟 300ms 再提交 PATCH**（让对勾徽标先露一拍，避免本地接口响应过快把徽标连同退场一起带走；减少动效时立即提交）；仅在 `justDone && !reduceMotion` 渲染 `EntryDoneCheck`（`m.span.todo-entry-check data-motion="todo-check"` 内 SVG `m.path` `pathLength 0→1` 140ms 描线，外层 460ms 后 180ms 淡出）。
- `TodoSheet.tsx` / `TodoOverview.tsx`：`.todo-entries` 与概览三段列表 map 均包 `<AnimatePresence initial={false}>`。
- `todo-theme.css`：新增 `.todo-entry[data-just-done="true"]` 的 `todo-done-wash` 620ms、浮动苔绿对勾徽标样式，并在 reduced-motion 段关闭动画。
- `TaskControls.tsx` / `TaskRow.tsx` / `Tasks.tsx`：筛选 tab 的 active 下划线改共享 `m.span layoutId="wb-filter-underline"`（2px 苔绿横线），保留 `::after` 但 `opacity: 0 !important`；任务行改 keyed `m.div data-motion="task-row" layout="position"`，`useFreshKeys` 只给新追加任务 `initial` 淡入，退出 120ms；`useJustDone`（`useJustDone.ts`）在任务从未完成→完成时点亮 660ms 行洗底；CSS 对勾 SVG 用 `stroke-dasharray: 28` + `wb-check-draw 140ms` 描线。
- 实测修正：初始版本把完成行做成常驻 7% 苔绿洗底，导致 `workbench-redesign` 浅色 1440 axe 对比度把 `.wb-pomo-badge` 压到 4.26（< 4.5）；改为仅 `data-just-done="true"` 的 560ms 临时 `wb-task-done-wash`，不保留持久底色，既保留完成反馈又不改变稳定态对比度。

## 4. 实测中发现的问题与修正

1. **退场期间出现两个「当前会话」**：删除当前会话时，被删行在 120ms 退场动画里仍挂 `aria-current="page"`，`chat-layout.spec.ts` 的 `toContainText('历史对话')` 命中 2 个按钮。`RailSessionRow` 用 `useIsPresent()` 在退场时撤掉 active / current 标记后通过。
2. **完成行洗底拖低 axe 对比度**：见 3 中工位台修正；同类待办徽标只短暂浮出 720ms，不影响稳定态。
3. **Playwright 命中旧 `dist`**：改完源文件直接跑定向用例仍复现旧失败，确认 `webServer` 使用上一次 `npm run ui:build` 产物；重新构建后再跑即过。后续每次验收都先 build 再跑 E2E。
4. **`useFreshKeys` 并发渲染丢新键**：第一版在 render 中直接写 ref，流式首屏一次渲染被连续状态更新打断时新键会被提前记为已见，导致 `data-motion-fresh` 落不到 DOM。改为只在 `useLayoutEffect` 提交后更新 seen / last，并补 `useFreshKeys.spec.tsx` 3 例（首渲染静默与追加只返回一次、tailOnly 前插不演出、末尾锚点删除回退）。
5. **额外组件边界导致助理消息重挂载**：把时间线轮次抽成 `<TimelineTurn>` 组件后，`tool_start` 到达时（`model.ts` 里工具 part 排在 reasoning 前，列表 keyed 重排）`[data-slot="message"]` 与内部「思考过程」折叠状态被重建，`chat-layout.spec.ts`「长思考限制详情高度」失败（展开态回到 false）。改为普通渲染函数 `renderTimelineTurn(...)` 返回元素数组，保持原 `flatMap` 直接子元素结构与折叠状态；该用例通过。
6. **动效 E2E 断言方式**：`data-motion-fresh` 只在首次挂载那一帧为 true，React 同步重渲染会把属性改回 false，MutationObserver 回调时读不到；改为单测覆盖 `useFreshKeys` 的「只一次」，E2E 验证稳定标记（历史消息计数、新消息带 `data-motion="message-enter"`、发送图标换位、列表与徽标状态、reduced-motion 关闭）。
7. **复杂度门禁回退**：首轮 `check:complexity` 报 `ChatComposer` 复杂度 17→18、`ChatThread` 函数 107→133、`ItemCard` 新函数 103、`TaskRow` 新函数 67。拆 `SendGlyph`（ChatComposer）、`useFreshTimeline` + `renderTimelineTurn`（ChatThread）、`EntryBody` / `EntryDoneCheck` / `useDoneCue` / `ItemCardProps`（ItemCard）、`useJustDone.ts`（TaskRow）后全部回落，基线文件未改（141 条）。
8. **既有 390 抽屉亚像素抖动**：`skills-redesign.spec.ts:775` 全量中偶发 `box.width = 390.000015` 超过 `<= 390`，属 100vw 抽屉亚像素取整；改为 `Math.round(box.width)` 判定（仍卡 380–390 范围），全量复跑通过。
9. **待办对勾被过快退场带走**：本地 PATCH 响应很快时，`useDoneCue` 的 `justDone` 状态与父列表刷新会把事项提前卸载，对勾徽标只闪一帧甚至来不及显示。改为正常动效模式下先显示徽标、300ms 后再提交 PATCH 触发退场（减少动效立即提交）；`--repeat-each=3` 连续 3 轮（与 reduced-motion、工位台撤销 9 例）全过。
10. **旧撤销用例的退场瞬时双节点**：`workbench.spec.ts:83` 原断言 `page.getByTestId('workbench-task').not.toContainText(...)` 在 120ms 退场期间同时匹配到新旧两条任务触发 strict violation；按动画退出语义改为 `filter({ hasText: '验收工作台' })` 等待 `toHaveCount(0)`，仍验证撤销后任务消失。

## 5. 自动化与验收

- `npx tsc --noEmit -p ui/tsconfig.json` EXIT=0；`npx biome check --write` 改动文件 EXIT=0；`npm run check:quality` EXIT=0（复杂度基线仍 141，未新增/删条目）；`npm run ui:build` EXIT=0。
- UI 单测：`npx vitest run` **33 文件 / 154 例通过**（新增 `src/motion/useFreshKeys.spec.tsx` 3 例）。
- 新增 / 扩展 E2E（共 6 例）：`chat-layout.spec.ts` 2 例（历史消息静默 + 新消息入场标记 + 发送图标换手；目录脊当前项页签唯一）、`workbench-redesign.spec.ts` 1 例（筛选横线共享 + 新任务入场 + 完成描线与 660ms 后回落）、`todo-redesign.spec.ts` 2 例（完成浮出对勾并退出；reduced-motion 下无对勾无洗底）、`trace-redesign.spec.ts` 1 例（恢复历史轨迹不逐条入场）；`run-inspector.spec.ts` 原有检视用例补 `runs-inspecting` / `run-dock-enter` 断言；`workbench.spec.ts` 撤销断言适配 120ms 退场；`skills-redesign.spec.ts` 390 抽屉宽度按像素取整。
- 定向回归（动效用例 + 长思考 + skills 390 + 受影响既有 spec）全绿；全量 Playwright E2E **278 passed**（上轮 272 + 新增 6）。
- 验收截图归档 `D:\Temp\motion-acceptance-2026-12-19\`：`motion-chat-streaming-1440.png`（发送中状态 / 排队图标）、`motion-todo-check-1440.png`（完成对勾徽标）、`motion-workbench-done-1440.png`（完成行与筛选横线）；均已含 axe 回归的稳定态配色。
- 未改后端、`ui/src/components/ui/*` 原语、Radix 浮层 CSS 动画、已有媒体查询与动效令牌；无紫色、无印章、无旧图标、无 emoji；未改复杂度基线。

## 6. 变更文件

- 新增：`web-agent/ui/src/motion/{tokens.ts,features.ts,MotionProvider.tsx,useFreshKeys.ts,useFreshKeys.spec.tsx}`、`web-agent/ui/src/plugins/workbench/useJustDone.ts`。
- 修改：`web-agent/ui/src/main.tsx`；`components/chat/{ChatThread,ChatComposer,ComposerTray,ApprovalList}.tsx`；`components/RunControls.tsx`；`components/rail/{RailNav,RailSessionList,RailSessionRow}.tsx` + `rail-theme.css`；`components/trace/{TracePanel,TraceSteps,TraceStep}.tsx`；`components/runs/{RunTicket,RunInspectorDock}.tsx`；`plugins/todo/{ItemCard,TodoSheet,TodoOverview}.tsx` + `todo-theme.css`；`plugins/workbench/{TaskControls,TaskRow,Tasks}.tsx` + `workbench-theme.css`；`ui/package.json` / `package-lock.json`。
- 测试：`ui/e2e/{chat-layout,workbench-redesign,todo-redesign,trace-redesign,run-inspector,skills-redesign}.spec.ts`。

## 7. 提交

- 分支 `maharness`；功能提交与本记录、`HANDOFF.md`、会话计划第 22 节分两次提交并推送（commit 见 git log）。