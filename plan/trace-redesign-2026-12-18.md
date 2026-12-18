# 会话右侧「运行轨迹」面板「走纸带」改造记录（2026-12-18）

> 方案来源：本轮会话计划第 20 节；用户确认“可以，按顺序开始执行”。对象：会话页右侧「运行轨迹」面板（`ui/src/components/TracePanel.tsx`，365 行）；`plan/chat-redesign-2026-12-16.md` 开头已明确把它排除在「清稿」之外，是全站最后一个没做视觉定制的大面。`ui/src/components/ui/trace.tsx` 原语、`RunDiagnostics.tsx`、`AppView.tsx`、`trace-export.ts`、后端接口与依赖均不改。
> 状态：正式实现、UI 类型检查、UI 单测、定向 E2E、全量 E2E、质量门禁、多视口明暗视觉验收与文档回填完成（2026-12-18）。

## 1. 为什么改

面板宽 320–352px，改造前从上到下依次是：`运行轨迹` 标题 + `N 条` 徽标 + 运行中徽标 + 两个图标按钮 → 两张同样式的 `Card`（`缓存命中率 80%`、`本次成本 $0.019`，各占约 100px 高）→ 三枚灰底 `Badge`（`步骤 9` / `LLM 3` / `工具 3`）→ 一条全宽 `Select`（像网页表单控件）→ `<details>` 原生三角 → 步骤列表 → `导出 JSONL 审计` 按钮。光“头 + 读数 + 徽标 + 筛选”就吃掉约 300px，900 高的屏幕看不到几步；`LLM` / `TOOL` / `SYS` 同一套灰底看不出类型；父子层级只靠 14px 缩进；有详情的步骤默认全部展开，长句在 352px 里折行；运行中看不到“这一步已经跑了多久”；390 窄屏 Sheet 里，Sheet 标题「运行轨迹」和面板自己的标题上下重复。

**「走纸带」**不把面板做成第二个“卡片栏”，而是当成**走纸记录仪吐出的纸带**：左边是连续进纸的打孔边，机器在纸带上按节拍钉下一颗颗节点（每一步），节点下方划一道细刻度表示这一步花了多久；顶部两张大卡收成一扇双栏**读数窗**（像仪表上的两个窗口），筛选收成一条索引行，导出像沿着纸带虚线**撕下小票**。与目录脊的 12px 密针脚、会话的暖白清稿纸面、待办的装订孔刻意分工：这里的孔更疏（14px）、有刻度尺、有读数窗、有节点轨，不重复别处母题，也不靠装饰图标，全靠“刻度 / 孔 / 节点”三样结构元素说话。

## 2. 方案与落地细节

### 2.1 结构

`ui/src/components/TracePanel.tsx` 改为 1 行 re-export（`export { default } from './trace/TracePanel'`，`AppView` 引用路径不变）；新目录 `ui/src/components/trace/` 16 个源码 / 样式 / 单测文件：

- **装配层** `trace/TracePanel.tsx`（72 行，`memo`）：状态 `diagnosticsOpen` / `typeFilter` / `collapsed`，`useTraceNow(runningCount)` 与 `useTraceView(steps, typeFilter, collapsed, now)` 两个钩子（`useTracePanel.ts` 21 行）给出去重后的 `visible`、`rows`、`maxMs`；根节点是 `.rt-panel`（替代原 Fragment）。
- **纯函数** 拆成三份，每份导出 ≤12、函数 ≤60 行：
  - `trace-format.ts`（42 行）：`TYPE_META` / `typeMeta` / `stepTitle`（含 `STEP_NAMES`）/ `fmtMs` / `fmtCount`；
  - `trace-metrics.ts`（71 行）：`traceScale`（`clamp(0.05, log1p(ms)/log1p(maxMs))`）、`stepElapsed`、`stepBreakdown`（其余 = 总数 − LLM − 工具，钳到 ≥0）、`cacheReadout`（真实/估算两口径，`parts` 供分段不折行）、`costReadout`；
  - `trace-tree.ts`（91 行）：`traceTree`（筛选时扁平、无筛选建树、孤儿取可见列表倒序）、`flattenTrace`（根倒序、子级倒序、孤儿 `depth=1`、折叠父不带子）、`maxElapsed`、`hasStepDetails`、`exportTraceJsonl`。
- **视图组件**：`TraceHead.tsx`（44 行）、`TraceReadout.tsx`（71 行，含 `NoteParts` 分段 nowrap）、`TraceFilterRow.tsx`（32 行）、`TraceSteps.tsx`（28 行）、`TraceStep.tsx`（60 行，负责节点 / 折叠 / 刻度编排）+ `TraceStepLine.tsx`（31 行，类型字标那一行）+ `TraceStepDetails.tsx`（26 行，展开附笺）、`TraceLedger.tsx`（24 行）、`TraceEmpty.tsx`（12 行）。
- **样式** `trace-theme.css`（671 行），全部限定 `.rt-panel` / `.rt-*`。

初始方案里的 `trace-utils.ts` 单文件在落复杂度门禁时超标（exports 23、`TraceStep` 82 行 / 复杂度 22、`TracePanel` 64 行），按守则拆成上面的三份纯函数 + 两个子组件 + 两个钩子，未放宽基线。

### 2.2 令牌（全部限定 `.rt-panel` 作用域，复用目录脊色系）

- 浅色：`--rt-ink-2 #55554e`、`--rt-faint #6b6b63`、`--rt-rule #e2e2dc`、`--rt-rule-strong #cbcbc2`、`--rt-hole #c9c9c0`、`--rt-wash rgb(43 43 40 / .045)`、`--rt-moss #3f6a58`、`--rt-slate #47657b`、`--rt-amber #a3651b`、`--rt-danger #a33b32`。
- 深色：`--rt-ink-2 #b6b6ad`、`--rt-faint #9a9a91`、`--rt-rule rgb(255 255 255 / .08)`、`--rt-rule-strong rgb(255 255 255 / .18)`、`--rt-hole rgb(255 255 255 / .2)`、`--rt-wash rgb(255 255 255 / .05)`、`--rt-moss #7fb39d`、`--rt-slate #8fa9bd`、`--rt-amber #d8a866`、`--rt-danger #e08a80`。
- 语义：LLM=苔绿（思考 / 产出）、TOOL=石板蓝（动作）、SYS=琥珀（系统事件）、USER / CACHE=墨灰 / 苔绿描边；错误一律砖红；运行中一律琥珀计时 + 苔绿呼吸节点。

### 2.3 逐块落地

1. **标题条 `TraceHead`**：高 40px，左右 14px，底 1px `--rt-rule`；左 `运行轨迹` 13px/600 + `9 条` 11px 等宽 `--rt-faint`；运行中接 12px `Spinner` + `1 步在做`（琥珀，静默不加 `aria-live`）；右两枚 26px 描边图标按钮 `刷新`、`导出 JSONL`（`title` / `aria-label` 原样）。进 Sheet 时（`[data-slot="sheet-content"] .rt-panel`）只隐藏面板自己的 `运行轨迹` 字样，消掉 390 的重复标题。
2. **读数窗 `TraceReadout`**：上下发丝线框出的一整块「仪表窗」，中间竖发丝线分两栏，两栏 `flex-grow` 为 1.5 / 1（让左栏说明单行容得下）。左 `缓存命中率`（估算保留 `（估算）` 后缀）：22px 等宽大数字 + 3px 命中条（真实=苔绿实线，估算=45° 斜纹 `data-estimated="true"`）+ 说明原文 `L3 真实命中 12,400 tok · L1 3 · L2 2` / `无 provider 命中反馈 · L1 3 · L2 2`（`NoteParts` 逐段 `nowrap`，只在段间折行）。右 `本次成本`：`$0.019` + `输入 6,780 · 输出 572`。窗底接 4px 三段「步骤构成」堆叠条（LLM 苔绿 / 工具 石板蓝 / 其余 琥珀）与计数带 `步骤 9 ｜ LLM 3 ｜ 工具 3`（有其余才补 `｜ 其余 N`）。全部数字只取 `stats.trace` 真实字段，`stats` 为空整块不渲染（同现状）。
3. **筛选索引行 `TraceFilterRow`**：高 34px，底 1px 发丝线；左 `Select`（`aria-label="步骤类型筛选"`、选项 `全部步骤` / `LLM` / `TOOL` / `CACHE` / `USER` / `SYS` 一字不改）样式改为索引行：透明底、无圆角边框、12.5px + 14px 淡色小箭头；激活筛选时文字与底边线转苔绿（`data-filtered="true"`）。右计数 `3 / 9`（未筛选只显示 `9 步`），11px 等宽 `--rt-faint`。
4. **走纸带 `.rt-tape`**：滚动区内容左留 22px：6px 宽打孔列（`radial-gradient` 圆孔 1.2px，`background-size: 6px 14px`，`--rt-hole` 80% 不透明）；步骤节点钉在这条列上。`depth ≥ 1` 用 `--rt-depth` 缩进 14px × depth，并用 `.rt-step[data-depth]:not([data-depth="0"])::before` 画 1px 圆角肘线牵回父节点。
5. **步骤行 `TraceStep` / `TraceStepLine`**：`Trace`（`data-testid="trace-step"`、`data-status`、`data-depth`、`data-tone`）带 `i.rt-node`（7px 圆点：默认空心环描边，运行中实心苔绿 + 2.4s 呼吸光环，错误砖红实心，`aria-hidden`）。行内：`span.rt-type` 类型字标（9.5px/600、0.08em、固定 32px 列，让所有标题对齐成一列）→ `TraceTitle`（13px，失败行砖红）→ `子任务` 小徽标（同现状）→ 运行中 `Spinner` → `L3 ✓` 小徽标（同现状）→ `TraceDescription`（`ml-auto`，11px 等宽，运行中琥珀 `10.4s`）。行底「耗时刻度」`span.rt-tick`（`aria-hidden`，宽 = `traceScale(耗时, 本屏最大耗时)`，类型色 70%）：一眼比出慢步，运行中每秒生长。展开附笺 `TraceCollapsibleContent`：`--rt-wash` 底、左缘 1px 类型色、8×10px 内边距；文本逐字保留（token 行等宽、错误行砖红）。折叠默认值不变（`collapsed` 初始 `{}`，默认展开）。
6. **底账折子 `TraceLedger`**：原 `<details>` 改 30px 折子：上下发丝线、`ChevronRight` 14px（`[open]` 旋转 90°）、文字仍 `任务输入、权限与执行结果`；打开才挂 `RunDiagnostics`（`diagnosticsOpen` 原样）；只在本面板内给 `[data-testid="run-diagnostics"]` 限 12px 字号与外边距，不碰 `RunDiagnostics.tsx` 与运行检修台样式。
7. **空态 `TraceEmpty`**：灰纸带上一颗空心节点 + 虚线小尾巴；`暂无运行记录` / `发送消息后，每一步动作都会实时出现在这里。`；`pruned` 时 `运行明细已清理` / `该运行超过保留窗口，步骤明细已清理；运行审计字段仍保留。`；标题 13px/500，说明 12px `--rt-faint`（`max-width: 252px` 避免孤字）。
8. **撕口导出条 `.rt-tear`**：滚动区底部 1px 虚线（`dashed var(--rt-rule-strong)`），下方居中 `导出 JSONL 审计` 文字按钮（13px，hover 下划虚线，禁用 45% 透明），`title` 保留 `导出当前筛选结果为 JSONL 审计文件`。

### 2.4 保留的契约

`trace-panel`、`trace-step` 与 `data-status`、`trace-scroll` 及内部 `[data-slot="scroll-area-viewport"]`、`[data-slot="trace-title"]`（`stepTitle` 文本，如 `找了个帮手`）、`[data-slot="trace-description"]`（含 `42ms`）、`root.getByRole('button').first()` 仍是步骤折叠按钮；按钮 `刷新` / `导出 JSONL`（exact，下载 `maharness-trace-*.jsonl`，仍用 `buildTraceJsonl`）/ `导出 JSONL 审计`；`combobox` 可访问名 `步骤类型筛选`；文案逐字保留（`运行轨迹`、`{n} 条`、`{n} 步在做`、`步骤 {n}`、`LLM {n}`、`工具 {n}`、`缓存命中率（估算）`、`本次成本`、`L3 真实命中 … · L1 … · L2 …`、`无 provider 命中反馈 · L1 … · L2 …`、`输入 … · 输出 …`、`任务输入、权限与执行结果`、`暂无运行记录`、`运行明细已清理`、`STEP_NAMES` 全部映射、`子任务`、`来源：`、`工具版本：`、`声明副作用：`、`执行结果：`）；`renderTree` 倒序 / 子级倒序 / 孤儿 depth=1、筛选扁平、导出用当前可见集、`/api/trace/stats` 只在面板打开后请求（`AppView` 不动）、390 / 900 Sheet 开关与回焦、切换会话 `trace-step` 归零。不新增依赖 / 字体 / 图片，无紫色、印章、旧图标、emoji。

## 3. 实测中发现的问题与修正

1. **复杂度门禁卡住（本轮主要返工）**：首版 `trace-utils.ts` exports=23、`TraceStep.tsx` 82 行 / 复杂度 22、`TracePanel.tsx` 64 行。→ 纯函数拆三份（format / metrics / tree，导出分别 7 / 9 / 7）；`TraceStep` 拆出 `TraceStepLine` 与 `TraceStepDetails` 并配 `toolNote()`；`TracePanel` 抽 `useTraceNow` / `useTraceView`；单测改名 `trace-core.spec.ts` 并同步三处导入。`check:complexity` 通过（基线 142）。
2. **`TraceStepLine` 首稿把类型字标写成了三元只剩 `llm_call` 分支**：读回自检时发现外露 `meta.label` 才是正解 → 改 `typeMeta(step.type).label`，字标对照契约逐项过。
3. **读数窗说明换行**：1440 下左栏说明被挤成两行 → 两栏 `flex-grow` 改 1.5 / 1，并给 `NoteParts` 加逐段 `nowrap`。空态说明出现孤字 → `.rt-empty-desc` 限宽 252px。
4. **E2E 编写期的两处定位坑**：`filter({ has: panel.locator(...) })` 因 inner 以 panel 为根永不匹配，改 `panel.page().locator(...)`；打开折子后 `RunDiagnostics` 内有第二个 `<summary>`，点击折子改用 `.rt-ledger-sum`；Radix Collapsible 关闭时内容仍在 DOM，断言用 `toBeHidden` / `toBeVisible` 而非计数 0。
5. **全量首跑 256/257 暴露既有竞态**：`chat-layout.spec.ts:433`「换上的值班头像同步成为对话助手头像」在 `setInputFiles` 后立即 `getAttribute('src')`，而选图要经 FileReader + 裁切压缩异步落成 JPEG data URL，满载时读回默认 `/brand/maharness-mark-192.png` 而断言失败（定向跑时通过）。→ 改为先 `await expect(sticker).toHaveAttribute('src', /^data:image\/jpeg/)` 等落定再取属性，并补一行注释；`chat-layout` 30 例复跑全过，再跑全量。
6. **全量二跑 256/257 露出设置页既有过渡竞态**：`settings-redesign.spec.ts:286` 深色切换后 axe 扫到 `.settings-nav-index` 的过渡中间色 `#61615f`（背景 `#131315`，对比度 2.98）。→ `checkAccessibility` 在 `axe.run()` 前等 `document.getAnimations()` 里 running 的过渡落定（上限 1.2s）；`settings-redesign` 8 例复跑全过。
7. `biome check` 对 `trace-theme.css` 报 2 条 `noDescendingSpecificity` warning（非 error、不阻断），按原顺序保留，未改写选择器优先级。

## 4. 自动化与视觉验收

- UI 单测：**31 文件 / 143 例通过**（新增 `trace-core.spec.ts` 12 例、`TraceReadout.spec.tsx` 2 例、`TraceEmpty.spec.tsx` 2 例），20.5s。
- 新增 `ui/e2e/trace-redesign.spec.ts`：**7 例通过**（1440 浅色主流程：读数窗 / 打孔 `radial-gradient`+`6px 14px` / 类型与标题列对齐 / depth=1 缩进 14px / 耗时刻度慢步 `> 快步 × 1.4` 且 ≤ 运行步刻度 / 错误行砖红 / 折叠展开 / 底账 summary / 筛选 `3 / 9` / 撕口 dashed / axe 面板子树零 serious・critical / 截图；1440 深色运行节点 `rgb(127, 179, 157)` + axe；估算口径 `缓存命中率（估算）`、25%、`data-estimated="true"`、无 `其余`；空态文案 + 按钮 disabled + axe；390 Sheet 去重标题、无横向溢出、Escape 回焦；1200 窄栏 aside 319–321、无溢出；减少动效 animationName `none`），21.8s。
- 定向回归：`trace-redesign` + `bubble-menu` + `chat-layout` 共 **59 passed（1.6m）**。
- 全量 Playwright：**257 passed（7.4m）**，EXIT=0（首跑 256/257、二跑 256/257 各暴露一例既有用例的异步竞态——`chat-layout` 值班头像联动、`settings-redesign` 深色切换 axe 扫到过渡中间色；均为仅测试的等待加固，定向复跑后第三次全量全过）。
- 质量门禁：`npm run build` 通过；`npx tsc --noEmit` EXIT=0；`npm run check:quality` EXIT=0（含 `check:complexity`，基线 142 个超标文件）；`plan/complexity-baseline.json` 删掉 `TracePanel.tsx` 条目（143→142）。
- 截图归档 `D:\Temp\trace-acceptance-2026-12-18\`：`trace-1440-light.png`、`trace-1440-light-panel.png`、`trace-1440-light-ledger.png`、`trace-1440-light-filtered.png`、`trace-1440-dark.png`、`trace-1440-dark-panel.png`、`trace-1440-empty.png`、`trace-390-sheet.png`，另附 2x 放大自查图 `D:\Temp\trace-wip\`。与计划差异：未单独截 1200 图（由 E2E 断言窄栏宽度与无溢出覆盖）。

## 5. 变更文件

**新增**（`web-agent/ui/src/components/trace/`，17 个）：
`trace-format.ts`、`trace-metrics.ts`、`trace-tree.ts`、`useTracePanel.ts`、`trace-theme.css`、`TraceHead.tsx`、`TraceReadout.tsx`、`TraceFilterRow.tsx`、`TraceSteps.tsx`、`TraceStep.tsx`、`TraceStepLine.tsx`、`TraceStepDetails.tsx`、`TraceLedger.tsx`、`TraceEmpty.tsx`、`trace-core.spec.ts`、`TraceReadout.spec.tsx`、`TraceEmpty.spec.tsx`。

**新增**：`web-agent/ui/e2e/trace-redesign.spec.ts`（7 例）。

**修改**：`ui/src/components/TracePanel.tsx`（改为 1 行 re-export）；`plan/complexity-baseline.json`（删 `TracePanel.tsx` 条目，143→142）；`ui/e2e/chat-layout.spec.ts`（仅测试：值班头像联动用例等等图落定再断言，修满载竞态）；`ui/e2e/settings-redesign.spec.ts`（仅测试：`checkAccessibility` 扫 axe 前等有限过渡落定）。

未改：`ui/src/components/ui/trace.tsx`、`RunDiagnostics.tsx`、`AppView.tsx`、`trace-export.ts`、后端接口、依赖与字体。

## 6. 提交与遗留

- 功能提交与文档提交分开，推送 `origin maharness`（代理 `http://127.0.0.1:7888`）。
- 遗留：无。`biome check` 对 `trace-theme.css` 的 2 条 warning 不阻断，留待后续统一整理。