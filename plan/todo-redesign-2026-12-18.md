# 待办插件页「待办手账」改造记录（2026-12-18）

> 方案来源：本轮会话计划第 17 节；用户确认“可以，按顺序开始执行”。范围：待办插件顶层页 `/todo.html`（`PersonalItemsView`，含 `?view=overview` 速览模式、事项行、四个弹窗）的整页视觉重构；不改后端 API / 路由、`use-items.ts`、`types.ts`、`TodoBoard.tsx`、宿主 `PluginTabView`、依赖与复杂度基线。
> 状态：正式实现、UI 类型检查、UI 单测、定向 E2E、全量 E2E、质量门禁、多视口视觉验收与文档回填完成（2026-12-18）。

## 1. 为什么改

待办插件页此前是“裸 Input + ToggleGroup 胶囊筛选 + 一列同构 shadcn Card + 等权重按钮”的默认列表页：`todo` / `review` / `done` / `archived` 四种生命周期只有一个小 Badge 区分，模型正在执行的事项与闲置事项看起来一样；`dueTime` / `timeZone`、`prio` 1–4 的真实语义、`repeat`、`materials` 数量、`note` 摘要、`attempts[0].run` 状态都未进入视觉层次；筛选项没有计数，首屏加载没有骨架，`overview` 最近结果为空时没有专属空态。它与已完成定制的内置工作台「今日案头」卡片调性也过于接近。

「待办手账」将这页做成一张摊开的暖纸手账：左侧装订孔与页边线、右下折角、斜体衬线眉题、真实读数三格、索引页签、书写线快捷记入；每件事是一条“优先级墨条 | 日期票根 | 正文与动作”的事项行，待确认项是暖金回执，执行中项有苔绿呼吸点；速览是三格分区，弹窗是事项折页 / 改写事项表单 / 旧页签清单 / 文件预览。沿用暖纸、发丝边与苔绿 / 暖金 / 淡红语义色；无紫色、无印章、无老旧图标、无首字铭牌、无假趋势或假统计。

与其他页面的区隔：工作台「今日案头」是焦点条 + 分组卡片，运行页是票根 + 检视台，文件页是目录抽屉 + 稿纸阅读，技能页是书脊 + 目录卡，算力页是账页 + 竖量柱，插件页是点阵墙 + 首字铭牌；本页独有**装订孔手账纸 + 日期票根 + 索引页签 + 优先级墨条 + 回执条目 + 书写线新增**。

## 2. 页面方案与落地细节

### 2.1 编排壳、hooks 与样式边界

- `PersonalItemsView.tsx` 由 277 行缩为 92 行编排壳，组件函数与最差函数落回复杂度阈值内：保留原 `filter` / `quick` / `editing` / `legacy` / `viewing` / `selected` 等全部状态与回调名称，入口只组合 hooks 并渲染 `TodoSheet` + `TodoDialogs`。
- 新增 `use-personal-items.ts`（132 行）：承接原控制器逻辑——`useLegacyCards`、`patchItem`、`executeItem`（保留 `Idempotency-Key`、`revision`、`newAttempt`、`openSession`）、`useItemNames`、`useQuickAdd`（`quickOperation` ref 的 `operationId` 去重与清空）、`useItemEditor`（编辑状态、`workspacePath`、`save`、`attachFiles` 10 个上限与上传、`execute` 包装）；行为与 toast 原文不变。
- 新增 `todo-utils.ts`（93 行纯函数）：`FILTERS`、`matchesFilter` / `filterItems` / `filterCounts`（规则与旧代码逐项等价）、`dueTone`（none / settled / overdue / today / upcoming）、`activeAttempt`、`recentResultItems`（`review` 或任一 completed，按 `attempts[0].run.updatedAt ?? updatedAt` 降序取前 8）、`todoStats`、`priorityLabel`、`repeatLabel`。为满足复杂度“导出 ≤12”上限，`PRIORITY_LABELS` / `REPEAT_LABELS` / `dateFor` / `isClosed` / `isTodayItem` 等内部实现不导出，通过公开函数测试覆盖。
- 新增组件：`TodoHeader.tsx`、`TodoFilterTabs.tsx`、`TodoQuickAdd.tsx`、`TodoOverview.tsx`、`TodoEmpty.tsx`、`TodoSkeleton.tsx`、`TodoSheet.tsx`、`TodoDialogs.tsx`；重写 `ItemCard.tsx`、`ItemActions.tsx`、`AttemptCard.tsx`、`ItemDetailDialog.tsx`、`ItemEditDialog.tsx`、`ItemDialogs.tsx`。
- `todo-theme.css`（1521 行）：全部规则限定在 `.todo-hub` / `.todo-*` 内；在 `.todo-hub` 定义独立 token（暖纸底、纸面软底、发丝线、页边线、墨色软/淡字、苔绿/暖金/淡红 wash、正文墨色、主按钮对比色、纸面内外阴影），`.dark .todo-hub, :root[data-theme="dark"] .todo-hub` 完整覆盖；通过 portal 渲染的四个弹窗在内容根追加 `todo-hub todo-dialog` 共享同一套令牌。
- 保留全部契约：h1「待办」/「工作台」、按钮「刷新」「历史清单」/「完整工作台」、快捷新增 `aria-label="新增个人事项"` + placeholder「记录一件事…」+ `maxLength=200` + 按钮「添加」禁用条件、六筛选文案与匹配规则、`data-testid="personal-item"`、事项动作文案/条件、详情与编辑全部 label/id/按钮/冲突保留、`overview` 三分区 `aria-label` / `h2` / 空态原文、最近结果筛选排序与 `RunFiles`、legacy 导入与预览行为。

### 2.2 手账纸面与题头

- 外层 `.todo-hub.todo-canvas` 自带暖纸背景与极淡角部晕染，不依赖宿主 `.workspace-canvas`；内部单张 `.todo-sheet`（`max-width: 1060px`，圆角 16px，暖纸底 + `--paper-texture` 细纹），左侧用伪元素绘制三枚打孔圆点与暖金/发丝页边线，右下角纯 CSS 折角，列表行之间以发丝线分隔，不再给每件事套独立阴影卡片。
- `TodoHeader.tsx`：左侧斜体衬线眉题（`待办手账` / `待办手账 · 速览`，`aria-hidden`）+ `h1` + 静句「把想做的事记下来，也可以交给模型去执行。」；右侧保留安静描边按钮「刷新」「历史清单」/「完整工作台」。下方 `<dl aria-label="待办读数|工作台读数">` 三格真实读数（未完成 / 今日 / 待确认，或 今日 / 执行中 / 最近结果）；`loaded=false` 时数字显示 `—`，不显示假 0。

### 2.3 书写线快捷记入与索引页签

- `TodoQuickAdd.tsx`：`+` 记号（`aria-hidden`）落在页边线处，输入框透明无盒、仅余发丝底线，聚焦时底线染苔绿并保留可见外环；右侧桌面显示 `<kbd>Enter</kbd> 记入` 提示（`aria-hidden`），保留「添加」按钮与禁用条件。
- `TodoFilterTabs.tsx`：继续用 `ToggleGroup type="single"` 保留语义与键盘行为，重绘为纸面索引页签；每枚页签带 `.todo-tab-count` 真实计数（`aria-hidden`），当前页签纸面同色 + 苔绿顶部墨线 + 向上抬起 1px；小屏换行不溢出。

### 2.4 事项行 `ItemCard` 与状态表达

- `<article class="todo-entry" data-testid="personal-item" data-lifecycle data-priority data-running data-due-tone>`，行布局 `4px 墨条 | 94px 日期票根 | 正文`。
- **优先级墨条**：1 紧急淡红、2 暖金、3 苔绿、4 暖灰发丝；同时显示文字签「优先级 紧急/高/中/低」，不靠颜色单独表意。Hover / focus-within 时墨条通过 `scaleX(1.3)` 加粗，不引起布局跳动。
- **日期票根**：原样显示 `due`（等宽），有 `dueTime` 时显示时间与该事项 `timeZone`；无日期显示虚线「未排期」；按 `dueTone` 显示淡红「逾期」、苔绿「今天」、暖灰「接下来」；已完成/已归档为 settled 不标逾期。
- **正文**：`<h3>` 内标题按钮（可访问名=标题）打开详情；状态签「待办 / 结果待确认 / 已完成 / 已归档」+ 优先级文字签；活动运行显示苔绿呼吸点 `.todo-run-dot` 与 `runLabels[status]`（`data-running=true` 时行底 1px 苔绿墨线），无活动运行但有最近回执时显示「最近执行：{状态}」。`note` 非空显示最多两行截断（`title` 全文）；元信息行只在有真实值时显示 `项目 · {name}`、`重复 · {标签}`、`资料 N`。
- **状态专属**：`review` 行暖金洗底 + 暖金墨条；`done` 标题淡色 + 细删除线；`archived` 标题淡色并弱化墨条；`.todo-entry-actions` 中「编辑」发丝描边、待办主导出「现在执行/查看执行」、待确认主导出「确认完成」为苔绿实心，其余为幽灵小按钮；390 下按钮 ≥36px 高且自动换行。
- `ItemActions.tsx` 拆为 `PrimaryAction` / `SecondaryActions` 保持按钮文案、出现条件、顺序与 `busy` 逻辑不变；`ItemCard.tsx` 拆为 `EntryDue` / `EntryTags` / `EntryMeta` 保持单函数行数与复杂度达标。默认桌面行把状态签与最近执行签排在标题行右侧，形成手账页边批注式簇；小屏折到标题下方。

### 2.5 速览模式

- `TodoOverview.tsx`：同一 `.todo-sheet` 题头与快捷记入，不渲染筛选页签；三个 `<section>` 保留 `aria-label` 与 `h2`（`今日事项 / 今日及逾期事项`、`正在执行 / 正在执行`、`最近结果 / 最近结果与待确认事项`）并在标题行显示真实计数小签；空态分别为「暂无今日事项」「暂无执行中的事项」「暂无最近结果」。
- 最近结果合并原有筛选/排序/前 8 条，每项包 `.todo-result-row`，有 `executionSessionId` 时在其下方渲染 `RunFiles`。

### 2.6 四个弹窗

- **详情「事项折页」**（`ItemDetailDialog.tsx`）：680px 宽、暖纸底、圆角 14px、90dvh 内滚动；眉题「事项折页」+ `DialogTitle` 保留标题/「事项详情」；`note` 在暖纸稿纸块（保留换行）；来源 / 执行会话为描边书签按钮；关联资料按钮保留版本校验与错误 toast；执行回执卡 `.todo-attempt[data-status]` 左侧状态色细线 + 等宽「执行版本 N」+ 运行状态签 +「事项已更新」+ `error/answer` 浅纸块 + 继续任务 / 另起执行 / 停止条件不变；底部 `RunFiles` 原样渲染。
- **编辑「改写事项」**（`ItemEditDialog.tsx`）：560px 宽；表单分四小节 `01 写什么`（标题、说明）、`02 排到哪天`（日期、时间、时区；≥560px 日期占整行、时间与时区两列）、`03 归到哪类`（优先级 Choice、项目 Select、重复 Choice；≥640px 优先级与重复并排、项目占整行）、`04 附上资料`（虚线资料夹、原生文件 input、已选资料行「移除」、工作区路径与「关联工作区文件」同排可折行）。底部粘性操作条 `.todo-edit-foot` 实底 + 发丝顶线，保留单一「保存」按钮、禁用条件、busy 不可关闭、冲突草稿保留与 toast。
- **历史清单「旧页签」**（`ItemDialogs.tsx`）：保留「打开历史看板与执行清单」与每行 `title · status` +「转入个人事项」；`.todo-legacy-row` 发丝分隔、窄屏折行。
- **文件预览**：仅追加 `todo-hub todo-dialog--preview` 与统一头部分隔线，`MaterialViewer` 尺寸与关闭行为不变。

### 2.7 加载、失败与空态

- 加载：`TodoSkeleton.tsx` 为 `aria-hidden` 的 3 条静态事项行骨架（票根块 + 标题线 + 元信息线），无循环动画；加载期间题头读数为 `—`、快捷添加按钮禁用、不闪出空态。
- 失败：淡红便条 `.todo-error` 保留标题「读取失败」+ 错误原文，左缘淡红细线，旧数据保留，顶部「刷新」始终可点重试。
- 空态：`TodoEmpty.tsx` 为虚线空白手账片段（两条虚线 + 折角）保留原文「暂无事项，先记一件想做的事吧」；速览分区空态使用 `.todo-section-empty` 小行。

### 2.8 响应式、主题与动效

- 1440：纸面 1060px 居中，页眉左右排、读数三格、行三栏；≥900 保持桌面排布。
- 768 / ≤900：外边距与纸面内边距收紧，页签保持单行（768）或换行（390），事项行仍为三栏。
- ≤640（含 390）：纸面贴边平纸去圆角/阴影，页边线收至 20px、装订孔收至 10px；页眉动作换行；读数三格均分不换行；页签紧凑换行；事项行改单列块：墨条 3px 绝对定位左侧，日期票根变标题上方一行小票根，元信息与动作换行；按钮 ≥36px 高；弹窗宽度 `calc(100vw - 24px)`、内边距 16px。
- 动效：120–180ms 边框/底色/墨条过渡；执行中呼吸点 1.6s 脉冲；`prefers-reduced-motion` 用具体选择器列出 `transition: none` 与 `animation: none`，不使用 `!important`。

## 3. 实测中发现的问题与修正

1. **复杂度门禁**：首轮 `check:complexity` 报 `ItemActions.tsx` 函数 66 行、`ItemCard.tsx` 82 行/圈复杂度 19、`todo-utils.ts` 导出 18、`TodoDialogs.tsx` 函数 61 行。拆出 `PrimaryAction` / `SecondaryActions`、`EntryDue` / `EntryTags` / `EntryMeta`、`TodoDialogs` 改为 `props` 对象入参、收窄 `todo-utils` 导出到 11 个；复跑无新增超标，并提示 `PersonalItemsView.tsx` 已达标可从基线移除（按约定不改 `plan/complexity-baseline.json`）。
2. **单测夹具类型**：`ItemCard.spec.tsx` 中 `materials.version` 误写为 number，`tsc --noEmit` 报 TS2322；改为字符串版本号后 UI 类型检查通过。
3. **客户端主题切换**：E2E 首版用 `localStorage` + reload 切深色，但 `addInitScript` 每次导航都会把主题重置为 light；改为在当前页同时设置 `data-theme="dark"` 与 `.dark` 类后截图与 axe 均通过，产品主题初始化逻辑未改。
4. **执行跳转占位页乱码**：E2E mock `route.fulfill` 返回 HTML 时未带 charset，`会话占位` 被按 Latin-1 解码；补 `contentType: 'text/html; charset=utf-8'` 与 `<meta charset="utf-8">` 后通过，未改 `openSession`。
5. **编辑弹窗底部粘性条遮挡感**：首版 `.todo-edit-foot` 透明渐变压在文件选择区上；改为实底暖纸 + 顶部发丝线 + 轻微阴影，并压缩小节间距与说明 textarea 最小高度；≥640px 加入 `03 归到哪类` 优先级/重复并排网格，保存栏层级更清楚。
6. **移动端触控高度**：首版 390 下头图按钮与动作按钮为 32–34px；按方案统一抬到 36px（含资料按钮与页签），复跑 390 截图与 axe 通过。
7. **E2E 失败用例定位**：`test 3` 其余动作/编辑 PATCH 断言全部一次通过，唯一失败即上述占位页 charset 编码；修复后 6 例全过。

## 4. 自动化与视觉验收

- UI 类型检查：`npm run typecheck` 通过（`D:\Temp\todo-acceptance-2026-12-18\ui-typecheck.log`）；UI 构建 `npm run build` 通过。
- UI 单测：全量 **25 files / 115 tests passed**（`ui-unit.log`）；其中待办新增/更新 **14 tests**：`todo-utils.spec.ts` 7 例（时区今日/未来边界、六筛选计数、到期状态、活动运行、最近结果排序与截断、普通/速览真实读数、标签映射），`ItemCard.spec.tsx` 7 例（原有三类动作 + 日期票根/未排期、优先级/元信息、执行中呼吸点与查看执行、已完成动作与属性）；日志 `ui-todo-unit.log`。
- 定向 E2E：`todo-redesign.spec.ts` **6 passed（18.4s）**，覆盖：1440 明暗富数据（读数/页签计数/六类事项行/详情折页/RunFiles/进行中停止/axe/无溢出/截图）；筛选计数与快捷记入（Enter 提交、operationId、刷新同步）；编辑弹窗与 PATCH 全字段、标记完成/确认完成/重新打开/归档、执行 POST + 幂等键 + 跳转；overview 三分区顺序与 RunFiles/空态/截图；延迟骨架、读取失败淡红便条与刷新恢复、空白手账；768/390 无溢出、弹窗宽度、axe 与截图。
- 既有回归：`personal-items.spec.ts` 4 例 + `todo-board.spec.ts` 7 例 = **11 passed（20.6s）**（真实服务端持久化、编辑冲突、overview 共享项目/笔记/备份、iframe 来源会话返回、历史看板拖拽/筛选/390 与 1440 明暗可访问性）。
- 完整质量门禁：`npm run check:quality` **EXIT=0**（lint / typecheck / boundaries / complexity / framework / contracts / coverage 21/21，`check-quality.log`）。
- 全量 Playwright E2E：`npx playwright test` **232 passed（6.5m），退出码 0**（`D:\Temp\todo-acceptance-2026-12-18\e2e-full.log`），含新增 `todo-redesign.spec.ts` 6 例、既有 `personal-items.spec.ts` 与 `todo-board.spec.ts` 全部通过。
- 说明：修复夹具后已重新运行全量 UI 单测，**25 files / 115 tests passed（12.28s），退出码 0**（最终日志 `ui-unit-final.log`）；截图在本次全量 E2E 结束后第一时间归档到验收目录。
- 多视口视觉验收截图（归档在 `D:\Temp\todo-acceptance-2026-12-18\`，来自 E2E mock 夹具而非真实数据）：
  - `todo-1440-light.png`、`todo-1440-dark.png`：暖纸手账题头、三格读数、索引页签、书写线、五条事项行（逾期/待确认/执行中/接下来/未排期）与装订孔/页边线/折角；
  - `todo-detail-1440.png`：事项折页（note、会话书签、资料按钮、两条执行回执、事项已更新、RunFiles）；
  - `todo-edit-1440.png`：改写事项四小节与粘性保存条；
  - `todo-overview-1440.png`：速览三分区、RunFiles 与最近结果顺序；
  - `todo-empty-1440.png`：零读数、零页签计数与空白手账空态；
  - `todo-768.png`、`todo-390.png`、`todo-detail-390.png`：中等与移动视口、单列事项行与折行动作、390 详情弹窗。
  - 已人工查看关键截图：1440 明暗层次干净，暖纸底与装订孔/页边线/右下折角可见，优先级墨条与状态文字签并存，review 暖金洗底与 running 苔绿状态点正常，390 贴边手账与折行按钮紧凑无溢出，详情与编辑弹窗宽度/排版正常；axe 在明暗 1440、overview、390 与弹窗打开状态均零 serious/critical，无紫色、无印章、无老旧图标。
- E2E 夹具在 `RunFiles` 截图中出现的 `11/15/2023` 时间来自固定 mock artifact 时间戳，不是产品显示逻辑问题；未改 `RunFiles`。

## 5. 变更文件

- 新增：`web-agent/ui/src/plugins/todo/{todo-utils.ts,use-personal-items.ts,TodoHeader.tsx,TodoFilterTabs.tsx,TodoQuickAdd.tsx,TodoOverview.tsx,TodoEmpty.tsx,TodoSkeleton.tsx,TodoSheet.tsx,TodoDialogs.tsx,todo-theme.css}`（11 文件），以及测试 `todo-utils.spec.ts`、`ui/e2e/todo-redesign.spec.ts`。
- 修改：`web-agent/ui/src/plugins/todo/{PersonalItemsView.tsx,ItemCard.tsx,ItemActions.tsx,AttemptCard.tsx,ItemDetailDialog.tsx,ItemEditDialog.tsx,ItemDialogs.tsx,ItemCard.spec.tsx}`。
- 文档：本文件、`HANDOFF.md`、本轮会话计划第 17 节。
- 未改：`use-items.ts`、`types.ts`、`TodoBoard.tsx`、`main.tsx`、`PluginTabView.tsx`、`RunFiles`、`MaterialViewer`、`material-api.ts`、`run-api.ts`、`api.ts`、后端 `/api/items*` 等 API/路由/模型、依赖与 `plan/complexity-baseline.json`。

## 6. 提交与遗留

- 本地提交（分支 `maharness`）：功能与文档分开提交，推送 `origin maharness`。
- 遗留：无功能阻塞项；方案与落地的偏差集中在：桌面事项行状态签排在标题行右侧（随标题宽度自然折行），而非紧随标题后的任意位置；加载骨架为事项行骨架而题头读数用 `—` 占位（未做独立题头骨架线）；编辑弹窗 `02` 小节两列在 ≥560px 生效、`03` 小节两列在 ≥640px 生效；`todo-utils.ts` 常量不导出以守住导出上限；`todo-theme.css` 采用 `.todo-hub` 非分层限定样式覆盖 shadcn 基础层；`check:complexity` 提示 `PersonalItemsView.tsx` 已达标可移出基线，按约定不改基线文件。