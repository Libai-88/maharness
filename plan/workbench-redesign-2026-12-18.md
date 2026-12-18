# 完整办公工作台 `/workbench.html`「工位台」改造记录（2026-12-18）

> 方案来源：本轮会话计划第 18 节；用户确认“可以，按顺序开始执行”。范围：办公工作台插件独立页 `/workbench.html`（`ui/src/plugins/workbench/`，六视图：今日聚焦 / 任务 / 灵感 / 项目 / 复盘 / 数据与备份，任务五视图，三类编辑抽屉，搜索 / 番茄钟 / 快捷键 / 确认弹窗）的整页视觉重构；不改 `plugins/workbench/model.ts` / `index.ts`、`store.ts`、`workbench.html`、`vite.config.ts`、后端 API / 路由、依赖与复杂度基线。
> 状态：正式实现、UI 类型检查、UI 单测、定向 E2E、全量 E2E、质量门禁、多视口视觉验收与文档回填完成（2026-12-18）。
> 注意：本页是独立办公工作台插件，不是内置主导航工作台页「今日案头」（`/` 的 `workbench` tab，见 `plan/workbench-redesign-2026-12-16.md`）。

## 1. 为什么改

`/workbench.html` 此前仍是默认 shadcn 卡片页：左侧通用菜单、顶栏纯文字、Focus 四张同构读数卡、项目 / 笔记 / 备份同构 Card、任务列表是 `Item variant="outline"`、复盘是通用 Recharts Card + Table。功能本身完整（番茄钟、五种任务视图、拖拽改期、批量操作、便签转任务、项目进度、周期复盘、备份与回收站），但没有任何属于“办公工作台”的视觉语言，也与已完成的「今日案头 / 待办手账 / 技能书阁」缺乏区隔。

**「工位台」**把整页做成一张带细点阵的现代工作台（cutting mat）：左侧 13rem 工位索引、顶栏专注计时条、画布台头，每个视图有一件专属台面工具——读数轨、工单条、便签墙、档案卡、报表台、档案室。冷雾白底 + 石墨墨色 + 苔绿（主操作 / 进行中）+ 琥珀（专注 / 提醒）+ 砖红（逾期 / 受阻）+ 石板蓝（信息 / 收尾）；无紫色、无印章、无老旧图标、无首字铭牌、无 emoji。

## 2. 方案与落地细节

### 2.1 壳层、导航与弹窗

- `Workbench.tsx`（67 行）只做编排并挂 `.wb-hub` 根；新增 `WorkbenchNav.tsx`（143 行：牌头、搜索、六格索引 `01–06`、真实计数小签、存储状态底栏）、`WorkbenchTopbar.tsx`（114 行：标题、专注计时条 / 番茄钟、撤销、主题、语言、快捷键）、`WorkbenchCanvas.tsx`（79 行：台头眉题 `工作台 / 0N`、`h2` 精确标题、日期、示例数据徽标、存储错误 Alert、滚动区 `data-testid="workbench-view"`）、`WorkbenchChrome.tsx`（59 行组合壳）。
- 所有新样式集中在 `workbench-theme.css`（2971 行），限定 `.wb-hub` / `.wb-*`，新弹窗根追加 `wb-hub wb-dialog`；明暗两套令牌完整，支持 `html.dark` 与 `html[data-theme="dark"]`。
- `RecordEditor.tsx`（133 行）+ `RecordEditorTask.tsx`（263 行）+ `RecordEditorMisc.tsx`（138 行）：编辑抽屉保留 `data-testid="workbench-editor"`、`data-kind`、标题 `新建/编辑 任务|灵感|项目`、描述、全部字段 label / id / aria 与校验；任务表单分三段 `01 基本`（标题 / 优先级 / 状态）、`02 排期与归属`（开始 / 截止 / 关联项目 / 重复 / 预计番茄）、`03 补充`（链接 / 备注 / 子任务 / 标签）；灵感与项目亦分段；底部 `SheetFooter` 改实底粘性单行操作条（删除仅编辑时显示，保存为 `保存` / `Save`）。
- `WorkbenchDialogs.tsx`（217 行）与 `WorkbenchOverlays.tsx`（88 行）：搜索面板保留 `CommandDialog` 语义、分组与 placeholder；番茄钟保留 `role="timer"` / `aria-label="剩余时间"`、字段与 `开始专注/停止`，环形进度按当前 `time` 与 `pomoMin/pomoBreak` 真实换算；快捷键弹窗改 `Kbd` 卡片行；确认弹窗保留原文案与 `取消/确认`。
- 保留全部既有契约：`快速添加任务`、`添加`、`排序`、`按优先级`、`复制报告`、`导出 JSON`、`导入浏览器历史`、`确认`、`应用存储`、英文 `Today` / `Title` / `Project` / `Notes` / `Search tasks, projects or notes…`、快捷键 Alt+1–6 / `n` / `?` / Ctrl+K / Ctrl+Z 与 `Toggle navigation`；计数小签 `aria-hidden` 且均来自真实数据。

### 2.2 六个视图

1. **今日聚焦 `FocusView.tsx`（250 行）**：四格真实读数轨 `dl[aria-label="今日读数"]`（今日待办 / 逾期待办 / 今日完成 / 专注番茄，01–04 编号 + 语义色边），下方一句真实摘要（`还剩 N 件 · 预计 M 个番茄`）；`给今天留一点余地` 提醒条保留原文与 `隐藏提醒` 并记忆偏好；左列 `A 逾期` 砖红左线区 + `B 今天要处理的` 面板（保留 `新建`），右列 `C 每日一记` 横线便签 `textarea`（保留 `sr-only` label、placeholder 与 `store.commit` 行为）+ `D 受阻项目` 便签（保留 `下一步：` 与项目编辑入口）；`focusSummary` 纯函数保证读数口径一致。
2. **任务 `Tasks.tsx`（210 行）+ `TaskControls.tsx` / `TaskRow.tsx` / `TaskDropViews.tsx` / `TaskBatch.tsx`**：
   - 顶部快速记入条保留 `快速添加任务`、placeholder、`添加`、Enter 与 `parseQuick`，附 `明天 !1 #项目 ~2` 语法图例；
   - 工具区：五视图 `Tabs`（列表 / 看板 / 四象限 / 时间轴 / 月历）、`批量选择/退出批选`、`详细新建`；筛选行保留 `搜索任务`、`项目筛选`、`标签筛选`、`排序` / `看板分组`；筛选页签 `今天/逾期/未来/全部/已完成` 附 `aria-hidden` 真实计数；`已筛选 · N` 细状态条 + `清除筛选`；
   - `TaskRow.tsx`（376 行）：`4px 优先级墨条 | 完成环 | 正文 | 行内工具`，保留 `workbench-task` / `data-task-id` / `data-done` / `data-prio` / `data-status` 与全部 aria-label（`拖动 ${title}`、`完成/选择 ${title}`、`开始专注 ${title}`、`行内编辑 ${title}`、`+1天`、`删除 ${title}`），可见 `P{prio}`、日期票签（逾期砖红）、项目签、状态签、重复签、`番茄 pomo/est`、`顺延 N`、标签与子任务折叠；桌面 hover/focus-within 渐显行内动作，触屏常显；
   - 看板 / 四象限：带列号、计数、落点高亮的工单托盘，保留三种分组与拖拽；时间轴：等宽日期 + 圆点轴 + `尚未安排`；月历：左侧 `Calendar` + `DropDay` 计数与拖拽改期，右侧当日工单与 `新建任务`；批量栏：底部粘性 `批量更新任务`，保留 `已选择 N`、全选、批量字段与完成/删除动作。
3. **灵感 `NotesView.tsx`（139 行）**：检索条保留 `搜索灵感`、`灵感标签`、`记录灵感` 与真实索引 `6/6`；便签墙 `.wb-note-card[data-tone=0|1|2]` 带三色胶带 `::before` 与轻微倾斜，保留正文按钮打开编辑、`#标签`、`转为任务`、`删除灵感`；空态沿用 `NoItems`。
4. **项目 `ProjectsView.tsx`（231 行）**：保留 `搜索项目`、`项目状态筛选`、`新建项目` 与真实状态计数 `进行中 / 受阻 / 已完成`；项目档案卡左侧状态色条（active 苔绿 / blocked 砖红 / done 石板蓝）、项目名按钮、阶段、删除、内嵌状态选择、`下一步：` 提示块、`阻塞原因` 砖红块、`任务进度`（`Progress aria-label="任务进度"` 与真实 `done/total`）、`关联任务 · N` 折叠列表。
5. **复盘 `ReportsView.tsx`（316 行）**：保留 `周复盘/月复盘` ToggleGroup、`上一周期/下一周期/本期`、范围显示；四格真实读数（完成任务 / 新建任务 / 受阻项目 / 专注番茄）；Recharts「完成与投入」柱状图使用主题 CSS 变量；`项目投入` 表格；`每日一记` 摘抄线卡；`复制报告`（toast `报告已复制`）与 `下载报告`（`workbench-review-${start}.md`）；119 天趋势与真实摘要 `共完成 N 件 · 有记录 D 天`。
6. **数据与备份 `BackupsView.tsx`（357 行）+ `BinPanel.tsx`（70 行）**：两栏档案室；导出面板保留 `N 条记录`、`最近导出`、`导出 JSON` / `导出 Markdown` 与底注原文；导入面板保留 `导入方式`、`JSON 备份文件`（原生文件输入 `#workbench-import` 视觉隐藏，保留 `setInputFiles` 与 `选择备份` 触发）与合并/覆盖流程；应用存储保留连接名、错误 Alert、`保存并刷新` / `重新载入` / `导入浏览器历史`；回收站保留 `保留 30 天，最多 200 条。`、恢复、清空确认；数据维护保留健康检查原文案、真实计数与清空全部确认（destructive）。

### 2.3 响应式、主题与可访问性

- 1440 全布局；768 画布收紧、Focus / Backups 单列、Tasks 筛选两列；390 全部单列、顶栏保留图标按钮可访问名、任务行折行、看板列 / 月历 / 当日工单上下堆叠、复盘图表与表格在内部滚动或适配，无横向溢出。
- 明暗主题全部走 `--wb-*` 令牌；Recharts 柱色使用 `--wb-chart-done` / `--wb-chart-pomo`；动效仅 120–200ms 边线/底色/位移与番茄钟呼吸点；`prefers-reduced-motion` 用具体选择器关闭过渡与动画。
- 新增装饰序号 / 点阵 / 墨条 / 色点均 `aria-hidden`；P 标、逾期、受阻、状态均有文字，不靠颜色单独表意；axe 在明暗 1440 六视图 + 四象限 + 月历 + 编辑抽屉、768 六视图、390 六视图 + 看板共 26 个扫描点零 serious / critical。

## 3. 实测中发现的问题与修正

1. **Tabs 无障碍校验**：`TaskViewBar` 与 `TaskFilterTabs` 只渲染 `TabsList` 未渲染 `TabsContent`，Radix 给选中页签写了 `aria-controls` 却找不到目标，axe 报 `aria-valid-attr-value`；在每个 `Tabs` 内补隐藏的 `TabsContent`（`className="hidden"`），保留原 Tabs 语义与样式。
2. **暗色与浅色对比度**：首版 `--wb-faint` / 部分 `opacity` 令 axe 报对比度不足；提高 `--wb-muted` / `--wb-faint` 到可读值，取消任务行动作、便签删除、项目删除与阻塞字段标签的透明度，阻塞字段改用实色 `--wb-danger`。
3. **月历选中日与计数**：暗色下 `CalendarDayButton` 的 ghost 变体覆盖了选中日文字色（1.01:1），且计数 span 被 `opacity-70` 压暗并触发 `label-content-name-mismatch`；改 CSS 选中日显式使用 `--wb-moss-fill` / `--wb-on-fill`，把 `.wb-cal-count` 移出按钮做绝对定位叠层，按钮 `aria-label` 追加真实任务数，视觉不变且无障碍名包含可见日期。
4. **390 复盘页横向撑宽**：Radix `ScrollArea` viewport 子 div 默认 `display: table; min-width: 100%`，被 Recharts 最小宽度撑到 509px；在 `.wb-scroll [data-slot="scroll-area-viewport"] > div` 强制 `display: block; width: 100%; min-width: 0`，390 复测无溢出、图表完整。
5. **编辑抽屉底部操作条变竖排**：`SheetFooter` 自带 `flex-col`，自定义 `.wb-editor-foot` 未写 `flex-direction: row`；视觉验收截图发现删除/保存上下堆叠并挤压子任务区，补 `flex-direction: row` 后恢复右对齐单行粘性条。
6. **备份导入原生文件输入**：浏览器原生 `Choose File / No file chosen` 在 390 与 1440 都显得生硬且英文随浏览器语言；隐藏原生 `#workbench-import`，替换为虚线提示条 + 下方 `选择备份` 按钮，E2E 仍通过 id 设置文件。
7. **项目卡重复提示**：`下一步` 小标签与 `下一步：` 文本重复；视觉验收后移除小标签，只保留 `下一步：{next}`。
8. **E2E 夹具与断言口径**：提醒文案预计番茄按 `est - pomo` 实算为 13（夹具估时校正）；“未来”筛选含无截止日事项故计数 4；“复盘”搜索会命中标签，改用 `本周`；搜索对话框标题在 `role=dialog` 之外的 sr-only 区域，改断言输入框；中文界面导航切换名是 `切换导航`；打开 Sheet 后等待有限动画结束再跑 axe，避免过渡透明度造成颜色对比度假失败。
9. **Biome 格式**：新增 E2E 与 `BackupsView.tsx` 存在格式化 error，`biome check --write` 后 lint 通过；工作台 CSS 仍有 20 条风格 warning（`!important` / 选择器顺序等）无 error。

## 4. 自动化与视觉验收

- UI 类型检查：`npm run typecheck` 通过（`D:\Temp\workbench-acceptance-2026-12-18\ui-typecheck.log`）；UI 构建 `npm run build` 通过（`ui-build.log`）。
- UI 全量单测：**26 files / 121 tests passed（13.10s）**（`ui-unit.log`）；其中 `workbench-utils.spec.ts` 6 例与 `Workbench.spec.tsx` 2 例覆盖读数、计数、进度与主容器渲染。
- 定向 E2E：`workbench-redesign.spec.ts` 11 例 + `workbench.spec.ts` 5 例 = **16 passed（42.8s）**，覆盖：Focus 读数 / 隐藏提醒 / 逾期 / 今日 / 受阻 / 每日一记；任务筛选计数、搜索、排序、快捷添加、五视图、批选与三段抽屉保存；灵感搜索 / 标签 / 新建 / 转任务 / 删除 / 编辑；项目计数、阻塞、关联任务折叠、状态筛选、抽屉保存与删除；复盘周期切换 / 图表 / 表格 / 每日一记 / 复制 / 下载；备份导出 / 文件导入 / 健康检查 / 重载确认 / 回收站恢复与清空确认；搜索 / 番茄钟 / 快捷键 / 中英切换 / 主题切换；1440 明暗六视图 + 四象限 + 月历 + 编辑抽屉；768 与 390 六视图 + 390 看板，每例均含 axe 与无横向溢出断言。
- 完整质量门禁：`npm run check:quality` **EXIT=0**（lint / typecheck / boundaries / complexity / framework / contracts / coverage 21/21）。
- 全量 Playwright E2E：**243 passed（7.1m）**，含新增 `workbench-redesign.spec.ts` 11 例与既有全部用例（日志 `D:\Temp\workbench-acceptance-2026-12-18\e2e-full.log`，退出码 `EXIT=0`）。
- 视觉验收截图归档在 `D:\Temp\workbench-acceptance-2026-12-18\`（来自 E2E mock 夹具而非真实数据）：
  - 1440：`focus-1440-light/dark.png`、`tasks-1440-light/dark.png`、`tasks-matrix-1440-light/dark.png`、`tasks-month-1440-light/dark.png`、`notes-1440-light/dark.png`、`projects-1440-light/dark.png`、`review-1440-light/dark.png`、`backups-1440-light/dark.png`、`task-editor-1440-light/dark.png`、`tasks-list-1440-light.png`；
  - 768：`focus-768.png`、`tasks-768.png`、`notes-768.png`、`projects-768.png`、`review-768.png`、`backups-768.png`；
  - 390：`focus-390.png`、`tasks-390.png`、`tasks-board-390.png`、`notes-390.png`、`projects-390.png`、`review-390.png`、`backups-390.png`。
  - 已人工查看关键截图：1440 明暗 Focus 读数轨 / 提醒条 / 横线每日一记、任务行优先级墨条与标签簇、月历计数与选中日、任务抽屉三段表单与粘性单行底栏、灵感三色胶带便签墙、项目状态色条与进度、390 单列便签墙 / 项目卡 / 复盘图表 / 备份导入提示，布局与对比度正常；无紫色、无印章、无老旧图标。

## 5. 变更文件

- 新增（工作台源码 / 样式 / 单测 18 文件）：`web-agent/ui/src/plugins/workbench/{workbench-utils.ts,workbench-utils.spec.ts,workbench-theme.css,WorkbenchNav.tsx,WorkbenchTopbar.tsx,WorkbenchCanvas.tsx,FocusView.tsx,TaskRow.tsx,TaskDropViews.tsx,TaskControls.tsx,TaskBatch.tsx,NotesView.tsx,ProjectsView.tsx,ReportsView.tsx,BackupsView.tsx,BinPanel.tsx,RecordEditorTask.tsx,RecordEditorMisc.tsx}`；新增 E2E 1 文件：`web-agent/ui/e2e/workbench-redesign.spec.ts`。
- 修改（10 文件）：`web-agent/ui/src/plugins/workbench/{Workbench.tsx,WorkbenchChrome.tsx,WorkbenchDialogs.tsx,WorkbenchOverlays.tsx,RecordEditor.tsx,Tasks.tsx,Reports.tsx,Views.tsx,main.tsx,shared.tsx}`。
- 文档：本文件、`HANDOFF.md`、本轮会话计划第 18 节。
- 未改：`plugins/workbench/model.ts`、`plugins/workbench/index.ts`、`ui/src/plugins/workbench/store.ts`、`workbench.html`、`vite.config.ts`、后端 API / 路由、依赖与 `plan/complexity-baseline.json`。

## 6. 提交与遗留

- 本地提交（分支 `maharness`）：功能与文档分开提交，推送 `origin maharness`。
- 遗留：无功能阻塞项；方案与落地的小偏差：`check:complexity` 提示 `Reports.tsx` 与 `Views.tsx` 已缩为 2–3 行兼容导出可从基线移出，按约定不改 `plan/complexity-baseline.json`；月历计数由按钮内调整为按钮旁绝对定位叠层（避免 label-in-name 与透明度压暗，视觉位置一致）；`workbench-theme.css` 仍有 20 条 `!important` / 选择器顺序 warning，无 error；原计划截图部分命名按实际 E2E 输出统一为 `<view>-<width>-<theme>.png`。