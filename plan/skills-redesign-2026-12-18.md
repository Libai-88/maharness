# 设置·技能系统页「技能书阁」改造记录（2026-12-18）

> 方案来源：本轮会话计划第 16 节；用户确认“可以，按顺序开始执行”。范围：设置 → 07 技能系统（`SettingsSkillsSection` 包裹的 `SkillsView`）的馆藏索引条、来源目录卡、提案校样笺、锁文件装订清单、市场征订单、开卷抽屉、卸载确认弹窗与加载/错误/空态；不改后端 API / 路由、`api.ts` / `types.ts`、设置页框架、`FolderPicker` 与复杂度基线。
> 状态：正式实现、UI 类型检查、UI 单测、定向 E2E、全量 E2E、质量门禁、多视口视觉验收与文档回填完成（2026-12-18）。

## 1. 为什么改

设置页其他分类已经改成「工作间」，唯独 07 技能系统仍是“一个 toolbar Badge + 导入按钮 → 独立搜索框 → 待确认提案列表 → 锁文件列表 → 按来源分组的技能列表 → 市场列表”的通用 Item 卡片堆叠：换到这一页立刻跌回默认设置列表，提案 / 待装 / 已入阁 / 可安装四种完全不同的状态看起来一模一样。

同时，`SkillInfo` 已有的 `version` / `license` / `requires` / `allowedTools` / `shadowed` / `bodyChars`、`SkillUsageRow.lastReadAt`、`SkillProposal.evidence`、锁文件响应的 `file` / 已安装状态 / `warnings` 都被闲置；锁文件只渲染前 12 项却不说还剩多少；已安装为空时“没有匹配的技能”会和市场结果同时出现却没有区分。

「技能书阁」把这一页做成一座暖纸索引书阁：来源用书脊纹样区分，技能是活页目录卡，提案是带装订孔的校样笺，锁文件是装订清单，市场是单纸征订单，详情抽屉是开卷阅稿。沿用暖纸、发丝边、白卡与苔绿 / 暖金 / 淡红语义色；无紫色、无印章、无老旧图标；所有新增数字都从现有字段真实派生，不造热度、评分、熟练度或使用趋势。

与其他页面的区隔：工作台「今日案头」、自动化「值守时刻表」、文件「资料阅览台」（目录抽屉 + 稿纸阅读）、会话「清稿」、运行记录「运行检修台」、插件「扩展工具墙」（点阵墙 + 首字铭牌 + 挂位号）、设置「工作间」、缓存与成本「算力账房」（账页 + 回水竖量柱）；本页独有**书脊纹样 + 目录卡折角 + 校样笺 + 装订清单 + 征订条 + 开卷抽屉**。

## 2. 页面方案与落地细节

### 2.1 编排壳、hooks 与样式边界

- `SkillsView.tsx` 由 396 行缩为 96 行编排壳（按 `git show HEAD` 与当前文件行数统计）：`useSkillsCatalog(workspaceId)` 载入数据，`useSkillGuide(workspaceId)` 管开卷抽屉的 `selected / guide / guideError / 请求序号`，`useSkillActions(catalog.load, guide.dismissUninstalled)` 管 `busy` 互斥、同步 / 采纳忽略 / 安装 / 导入 / 卸载确认与全部原文 toast；壳内只留 `query` 与渲染组合。
- 壳内拆出 `SkillsBody` 负责过滤计数与区块编排，主组件与最差函数均落回复杂度阈值内；`check:complexity` 提示 `ui/src/components/SkillsView.tsx` 已达标可从基线移除，按惯例本轮不改 `plan/complexity-baseline.json`。
- 新增 `ui/src/components/skills/` 共 14 个文件：
  - `skills-utils.ts`（`SOURCE_LABEL` / `SOURCE_ORDER` / `matchesSkill` / `countBySource` / `countUsed` / `usageSummary` / `skillMetaRows` / `formatTime` / `bindingMeta` / `proposalSignals`）
  - `useSkillGuide.ts`、`useSkillActions.ts`
  - `SkillsIndexBand.tsx`、`SkillsShelves.tsx`、`SkillCard.tsx`、`SkillProofCard.tsx`、`SkillsBindingList.tsx`、`SkillsMarketList.tsx`、`SkillsEmpty.tsx`、`SkillsSkeleton.tsx`、`SkillsConfirmDialog.tsx`、`SkillGuideSheet.tsx`
  - `skills-theme.css`（1507 行，所有规则限定在 `.skills-hub` / `.skills-*` 内，深浅主题各一套令牌；开卷抽屉与确认弹窗追加 `skills-hub` 类共享同一套 token）
- 改动既有文件仅 3 个：`SkillsView.tsx`（重写为编排壳）、`use-skills-catalog.ts`（增暴露只读 `lockFile`，加载与竞态逻辑不变）、`SkillImportButton.tsx`（增可选 `className` 透传 Button，`导入技能文件夹` 文案与 `FolderPicker` 流程不变）。
- 保留全部契约：外层 `SettingsHeading` 仍是唯一 `h1`「技能系统」；`导入技能文件夹`、搜索框 `aria-label="搜索技能"` + placeholder `搜索技能…`；来源标签 内置 / 技能包 / 用户 / 工作区与分组顺序 `builtin, project, pack, user`；标题 `已安装 · {来源} · N`、`待确认的技能提案 · N`、`锁文件 · 待安装 N/M`、`技能市场`；按钮 `采纳` / `忽略` / `同步安装` / `安装` / `卸载` / `重新读取指南`；卸载确认 `请确认` + `卸载技能「name」？它的说明文件会一起删掉。` + `再想想` / `卸载`；toast 原文与错误标题 `技能加载失败` / `技能锁文件校验失败` / `指南读取失败`；卸载仅 `source === 'user'`；锁文件待装最多 12 条；搜索按 `name + description` 大小写不敏感过滤；`busy` 互斥、指南请求序号防竞态、`sync` 在 `busy` 或校验失败时禁用。

### 2.2 馆藏索引条（合并原 toolbar 与独立搜索框）

- `SkillsIndexBand.tsx`（`.skills-index-band`，`aria-label="馆藏索引"`）：第一行左为等宽眉题 `馆藏索引`（`aria-hidden`）+ 真实读数 `馆藏 N 项` · `已翻阅 M 项`（存在 `usage.reads > 0` 的技能数）；下方图例 `内置 a · 工作区 b · 技能包 c · 用户 d`，每项带对应来源书脊纹样。
- 第一行右保留 `SkillImportButton`（`.skills-import-btn`，`busy` 时禁用）。
- 第二行搜索框占满索引条宽度：受控 `query`；`/` 快捷键聚焦（输入框内或带修饰键时不拦截）、`Escape` 清空、有关键词时显示 `清空搜索` 图标按钮（无关键词显示 `/` 提示，`aria-hidden`）；关键词存在时在下方显示 `aria-live="polite"` 小注 `馆藏匹配 {matchedInstalled} 项 · 市场匹配 {matchedMarket} 项`。

### 2.3 来源书架与目录卡

- `SkillsShelves.tsx` + `SkillCard.tsx`：按 `SOURCE_ORDER` 分组，空组不渲染；每组 `<section>` 的 `h2` 保留原文 `已安装 · {来源} · N`，标题前放来源书脊纹样（`aria-hidden`），后接发丝横线。
- `.skills-cards` 网格 `repeat(auto-fill, minmax(min(100%, 300px), 1fr))`：1440 双列，窄屏自动单列。
- 目录卡 `.skills-card`（`data-source`）：
  - 左缘 3px 书脊纹样：工作区苔绿实线、用户墨色实线、技能包暖金实线、内置暖灰双细线；白纸底 + 发丝边 + 右下角 CSS 书页折角（静态装饰，不遮挡内容、不使用图片）。
  - 标题行 `h3` 内文本按钮可访问名严格为 `skill.name`，点击调用 `readGuide(skill)` 开卷；`version` 存在时显示等宽小签 `v{version}`。
  - `shadowed?.length` 时显示暖金小签 `覆盖 {shadowed.join(' / ')}`；描述两行截断并带 `title` 全文。
  - 底栏虚线顶边：左侧翻阅记录，`usage` 存在时为 `索引 N · 读取 N`，`bodyTokens > 0` 时追加 ` · {bodyTokens.toLocaleString('zh-CN')} tok`；无记录写 `尚未翻阅`。右侧仅 `source === 'user'` 显示 `卸载` 描边按钮。
  - Hover / focus-within 只做书脊加粗、边框染入来源色与折角加深，不改变布局尺寸。

### 2.4 提案「校样笺」

- `SkillProofCard.tsx` 仅在 `proposals.length > 0` 时渲染：`h2` 严格 `待确认的技能提案 · N`，标题行右侧小注 `确认后才会收进馆藏`。
- 每份提案一张浅金校样笺 `.skills-proof`：左侧暖金虚线页边 + 顶部装订孔点（纯 CSS 装饰）；顶部名称 + 仅 `seen > 1` 时显示 `第 N 次`；`signals` 以页边关键词行呈现（以 CSS 伪元素画分隔点，`Array.isArray` 兜底）；正文为 `description` 与 `reason`，`question` 存在时追加 ` · 触发：{question.slice(0, 60)}`；`evidence` 存在时用原生 `<details>` 折叠为 `查看校样依据`，内部等宽 `<pre>`。
- 页脚右侧 `采纳`（苔绿实心，`busy === proposal.id` 时带 Spinner）与 `忽略`（描边），均 `disabled={busy !== null}`；动作沿用 `evolveApi.accept / reject` 与原文 toast。

### 2.5 锁文件「装订清单」

- `SkillsBindingList.tsx` 仅在 `lock.length > 0` 时渲染：
  - 头部 `h2` 严格 `锁文件 · 待安装 {missing}/{total}`；`lockFile` 存在时在标题下显示等宽文件名（不存在不占位）；一条 4px 装订进度线（`aria-hidden`，真实比例 `已装 / 总数`）+ `已装 N / M`；右侧 `同步安装` 按钮保留 RefreshCw / Spinner 与禁用条件 `busy !== null || 校验失败`。
  - 校验失败保留淡红 Alert `技能锁文件校验失败` + `errors.join('；')`；`warnings.length > 0` 时追加暖金小注 `提示：{warnings.join('；')}`。
  - 待装清单仍取当前搜索匹配的前 12 条；每行 `h3` 名称 + 点线引导（`aria-hidden`）+ 原 `source` 原文 + `未安装` 小签，次行以 `title` 全文显示 `skillPath · v版本 · sha256 前 12 位…`（`bindingMeta`）。超过 12 条显示 `已显示 12 项，另有 {rest} 项`；有缺失但当前搜索零匹配时显示 `清单中的待装项与当前搜索不匹配。`。

### 2.6 技能市场「征订单」

- `SkillsMarketList.tsx` 仅在 `market.length > 0` 时渲染：`h2` 严格 `技能市场`，右侧真实计数 `{market.length} 项可安装`。
- 列表是一张白纸横条 `.skills-market-sheet`（顶部发丝边 + 左侧 2px 暖金书签竖线 + 虚线外框），每行发丝分隔：名称 + 描述在左，`安装` 描边按钮在右（`busy === skill.name` 带 Spinner，`disabled={busy !== null}`）。
- 搜索无匹配时显示单行 `市场里没有匹配的技能。`，不渲染空列表。

### 2.7 开卷抽屉（技能详情 Sheet）

- `SkillGuideSheet.tsx`：`SheetContent` 挂 `skills-hub skills-sheet w-full sm:max-w-xl`；保持 `SheetTitle = selected?.name ?? '技能详情'`、`SheetDescription = ${来源} · ${description}`（空态 `技能指南`）；关闭或切换工作区时递增请求序号并清空，指南竞态逻辑沿用。
- 顶部眉题 `开卷阅稿`（`aria-hidden`）；正文在 `ScrollArea` 内依次为：
  - **卷宗签** `.skills-dossier`：`<dl class="skills-sheet-meta">`，每项 `div > dt + dd`；只渲染真实非空字段：`来源`（带书脊纹样）、`版本`、`正文字数`、`许可`、`依赖`、`工具`、`覆盖`；无值整格不渲染。
  - **翻阅记录** `.skills-usage-card`：`usage[selected.name]` 存在时显示 `索引 / 读取 / 正文 tokens / 最近读取`（`lastReadAt` 存在才显示，格式 `MM-DD HH:mm`）；无记录显示 `尚未翻阅`。
  - **阅读区** `.skills-reader`：保留 `CodeBlock`、`CodeBlockTitle`「SKILL.md」、`CodeBlockCopyButton`、`CodeBlockContent wrap`；加载中为静态骨架线；失败保留 `指南读取失败` + 错误原文；下方 `重新读取指南` 按钮 `disabled={!selected}` 并调用 `reloadGuide`。

### 2.8 卸载确认弹窗

- `SkillsConfirmDialog.tsx`：沿用 `AlertDialog`，内容追加 `skills-hub skills-confirm`；标题 `请确认`、描述原文、按钮 `再想想`（`AlertDialogCancel`）与 `卸载`（`AlertDialogAction variant="destructive"`）；确认后调用 `onOk`（卸载成功后如抽屉正开着该技能则由 `dismissUninstalled` 关闭并刷新列表）。暖纸底 + 淡红左缘，不用大图标。

### 2.9 加载、错误与空态

- 加载：`SkillsSkeleton.tsx` 为 `aria-hidden` 的静态索引条 + 2 张目录卡骨架线，不显示假数字，无循环动画。
- 错误：`技能加载失败` 以淡红 Alert 放在索引条下方、各区块之前；锁校验错误独立在装订清单内；指南错误只在抽屉内显示。
- 空态 `SkillsEmpty.tsx`：CSS 绘制的两格空目录屉轮廓（无图标）；标题与说明沿用现有逻辑：关键词态 `没有匹配的技能` + `没有找到「query」…`，无关键词态 `暂无已安装技能` + `从技能市场安装，或同步技能锁文件。`；仅在加载结束且过滤后的已安装为 0 时显示，市场征订单仍按真实匹配出现在下方。

### 2.10 响应式、主题与动效

- 1440：索引条（读数 + 来源图例 + 导入按钮 / 整行搜索）→ 提案校样笺（如有）→ 锁文件装订清单（如有）→ 来源书架（双列目录卡）→ 市场征订单（如有）；跟随设置页内容列宽，不新增外部滚动容器。
- 768 / 900：设置导航折顶后技能内容占满；目录卡网格自动两列或单列；索引条允许折行；抽屉 `max-width: 36rem`，卷宗签两列可读。
- ≤520：索引摘要取消 `flex: 1 1 300px` 的纵向拉伸，避免 390 下索引条出现大段空白；≤640 抽屉改为全宽（`width: 100%; max-width: none`，仅 ≥640px 恢复 `36rem`），目录卡单列、校样笺页脚换行、装订清单路径折行。
- 深浅主题 token 覆盖完整；过渡仅 120–180ms 边框 / 底色 / 书脊 / 折角；`prefers-reduced-motion` 列出具体过渡选择器统一 `transition: none`，不使用 `!important`；无紫色、无印章、无老旧图标。

## 3. 实测中发现的问题与修正

1. **相对导入路径错误**：新增 hook 首次 `typecheck` 报 `../api`、`../types` 解析失败；两个文件位于 `components/skills/`，改为 `../../api`、`../../types` 后通过。
2. **Biome 规则与可维护性**：`skills-theme.css` 去掉 reduced-motion 的 `!important`；`SkillProofCard` 的 signals 去掉数组下标 key 改为 `key={signal}`，分隔点交由 `.skills-proof-signal + .skills-proof-signal::before` 绘制；搜索 `/` 提示由 `<kbd>` 改为 `<span aria-hidden>`；`useSkillGuide` 的工作区重置 effect 补定向 `biome-ignore lint/correctness/useExhaustiveDependencies` 注释；`shadowed` 连接符统一为 ` / `。全部改动文件 `biome check` 0 error / 0 warning。
3. **采纳按钮 axe 对比度 4.38**：浅色苔绿底配浅字低于 4.5；在 `.skills-hub` 定义 `--skills-accept-bg: color-mix(in oklab, var(--brand-moss) 82%, #17241d)` 与 hover 86% 混色，深色用 `--brand-moss` 与 `--brand-on-primary` 保持既定配色；按钮改用变量后 axe 通过。
4. **390 抽屉宽度只有 292.5px**：`SheetContent` 基础类 `data-[side=right]:w-3/4` 与 `sm:max-w-sm` 压过了 `w-full sm:max-w-xl`；在 `.skills-hub.skills-sheet` 上显式覆盖 `width: 100%; max-width: none;`，并在 `@media (min-width: 640px)` 恢复 `max-width: 36rem`；E2E 用 `page.locator('.skills-sheet')` 断言 dialog 自身宽度。
5. **390 索引条大段空白**：`.skills-index-summary` 的 `flex: 1 1 300px` 在 column 布局下变成 300px 高；`@media (max-width: 520px)` 增加 `flex: none` 后恢复紧凑。
6. **剪贴板断言受 Windows CRLF 影响**：复制按钮输出的换行与 mock 文本 LF 不一致；测试内将 `\r\n` 归一为 `\n` 后比对，未改产品复制逻辑。
7. **夹具缺 `/api/v2/runs` 触发意外 toast**：`useSessionLoad` 拿到 `{}` 后调用 `.find` 抛错并弹 toast，导致截图中出现 `TypeError: m.find is not a function`；夹具补 mock `/api/v2/runs` 返回 `[]`，并在桌面用例断言初始无 toast。
8. **技能包分组断言 strict mode 冲突**：`getByText('技能包')` 同时命中目录卡名称与分组标题；改为 `getByRole('heading', { level: 2 })` 定位分组标题。

## 4. 自动化与视觉验收

- UI 类型检查与构建：`npm run typecheck`（UI 与 `web-agent` 全量）通过、`npm run build` 通过（`D:\Temp\skills-acceptance-2026-12-18\ui-typecheck.log`）。
- UI 单测：全量 **24 files / 104 tests passed**（`ui-unit.log`）。
- 定向 E2E：`skills-redesign.spec.ts` **10 passed（24.1s）**，10 个用例覆盖：1440 明暗与抽屉；提案采纳 / 忽略与锁文件部分成功同步；锁校验失败淡红便条 + warnings + 禁用同步；超过 12 项的真实剩余计数与搜索不匹配提示；搜索快捷键 / 过滤计数 / 市场空态 / 安装与卸载确认；加载骨架 / 加载失败；空态保留原文案与文件夹选择导入；指南读取失败与重新读取；768 与 390 视口、全宽抽屉、axe 与无横向溢出。
- 完整质量门禁：`npm run check:quality` **EXIT=0**（lint / typecheck / check:boundaries / check:complexity / check:framework / check:contracts / coverage 21/21 达标，`check-quality.log`）；`check:complexity` 提示 `SkillsView.tsx` 已达标可移出基线，按约定不改 `plan/complexity-baseline.json`。
- 全量 Playwright E2E：**226 passed（5.7m）**，在最终代码（含 `SkillsBody` 拆分与重新 `npm run build`）上执行，包含 `settings-redesign.spec.ts`、`settings-layout.spec.ts` 既有技能页契约回归。
- 多视口视觉验收截图（归档在 `D:\Temp\skills-acceptance-2026-12-18\`，来自 E2E mock 夹具而非真实运行数据）：
  - `skills-1440-light.png`、`skills-1440-light-lower.png`、`skills-1440-dark.png`、`skills-1440-dark-lower.png`：目录卡索引条、来源书架、校样笺、装订清单、市场征订单与下半部目录卡；
  - `skills-sheet-1440.png`、`skills-sheet-768.png`、`skills-sheet-390.png`：开卷抽屉（卷宗签、翻阅记录、`SKILL.md`、重新读取）；
  - `skills-768.png`、`skills-390.png`：中等与移动视口；
  - `skills-empty-1440.png`、`skills-search-empty-1440.png`：空白目录屉空态与搜索无匹配；
  - `skills-lock-invalid-1440.png`：锁文件校验失败与禁用同步。
  - 已人工查看上述关键截图：1440 明暗层次干净，索引条 / 来源书架 / 校样笺 / 装订清单 / 目录卡 / 征订单 / 开卷抽屉正常；目录卡右下折角、来源书脊、深色采纳按钮正常；390 索引条紧凑、目录卡单列、抽屉全宽；768 布局与抽屉正常；空态克制；搜索无匹配保留市场提示；锁校验失败淡红便条与禁用同步正常，无紫色、无印章、无老旧图标。

## 5. 变更文件

- 新增：`web-agent/ui/src/components/skills/{skills-utils.ts,useSkillGuide.ts,useSkillActions.ts,SkillsIndexBand.tsx,SkillCard.tsx,SkillsShelves.tsx,SkillProofCard.tsx,SkillsBindingList.tsx,SkillsMarketList.tsx,SkillsEmpty.tsx,SkillsSkeleton.tsx,SkillsConfirmDialog.tsx,SkillGuideSheet.tsx,skills-theme.css}`（14 文件）
- 修改：`web-agent/ui/src/components/SkillsView.tsx`（396 → 96 行编排壳 + `SkillsBody`）、`web-agent/ui/src/hooks/use-skills-catalog.ts`（暴露 `lockFile`）、`web-agent/ui/src/components/SkillImportButton.tsx`（可选 `className`）
- E2E：`web-agent/ui/e2e/skills-redesign.spec.ts`（新增 10 例）
- 文档：本文件、`HANDOFF.md`、本轮会话计划第 16 节
- 未改：`SettingsView.tsx` / `SettingsSkillsSection.tsx` / `SettingsHeading` / 设置页其他 7 个分类 / `FolderPicker.tsx` / `api.ts` / `types.ts` / `AppView.tsx` / 后端 `/api/skills*`、`/api/evolve/*` / 任何路由、依赖与复杂度基线。

## 6. 全量 E2E、提交与遗留

- 全量 E2E：定向 `skills-redesign` 10 passed；全量 Playwright E2E **226 passed（5.7m）**；质量门禁在最终代码上 EXIT=0；UI 单测 24 files / 104 tests。
- 本地提交（分支 `maharness`）：功能 `feat(ui): 技能系统页「技能书阁」书脊目录与开卷抽屉重构`、文档 `docs: 回填技能系统页「技能书阁」改造记录`，两者分开提交。
- 推送状态：功能与文档提交完成后推送 `origin maharness`。
- 遗留：无功能阻塞项；方案稿与落地细节的偏差集中在搜索框新增 `/` 聚焦、Escape 清空与清空按钮（方案外的小便捷交互）、卡片不显示来源文字 badge 而由分组标题与书脊纹样表达、`prefers-reduced-motion` 用具体选择器替代通配、以及 390 抽屉宽度因基础 Sheet 类的覆盖顺序改由 `.skills-hub.skills-sheet` 断点控制。