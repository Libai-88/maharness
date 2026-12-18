# 缓存与成本页「算力账房」改造记录（2026-12-18）

> 方案来源：本轮会话计划第 15 节；用户确认“可以，按顺序开始执行”。范围：缓存与成本页（`?view=stats`）的页眉与清账入口、总账横条、回收账回水三柱与省回凭条、支出账进程统计、任务画像、上下文账、生态底账与加载/失败/空态；不改后端 API / 路由、不新增依赖、不改 `api.ts` / `types.ts` / `AppView.tsx` / 设置页 `ContextSection` 与复杂度基线。
> 状态：正式实现、UI 类型检查、UI 单测、定向 E2E、全量 E2E、质量门禁、多视口视觉验收与文档回填完成（2026-12-18）。

## 1. 为什么改

原版缓存与成本页是典型的「默认统计看板」：5 张同构指标卡（会话 / 消息 / Tokens / 总成本 / 截断次数）→ 两张汇总卡（`L1 语义缓存命中率`、`累计避免的调用`）→ 三张同构缓存层卡（各一条横向进度）→ 生态健康卡（Badge + 默认 MCP 表格 + 诊断 Alert）→ `进程统计`、`上下文质量` 两张默认 Table 卡。页面越往下越像把设置卡竖着堆起来，390 下前 5 张指标卡就要滚很久。

同时，已有真实数据大量闲置：`overview.cacheHitSteps`、`process.tokensIn / tokensOut`、`taskProfile`、`context.perSession`、`ecosystem.tenant.storageBytes / maxStorageBytes` 都没有出现；能解释「钱花在哪、上下文为什么被截断」的任务画像与会话余量缺席。清理缓存只有原生 `window.confirm`，缺少影响范围与上下文；加载失败只有一个 Alert，没有立即重试，也区分不开「首次失败」与「已有读数后轮询失败」。

「算力账房」把这一页改造成一本摊开的暖纸账房：五格总账横条压成一张账页，三层缓存改为三格回水竖量柱 + 省回凭条，进程成本与步骤改成算草账页，任务画像、会话上下文余量与上下文质量计数板、生态底账依次成册。沿用暖纸、发丝边、白卡与苔绿/暖金/淡红语义色；无紫色、无印章、无老旧图标；所有新增数字都从现有 `StatsInfo` 真实派生，不画假趋势图或综合命中率。

与其他页面的区隔：工作台「今日案头」、自动化「值守时刻表」、文件「资料阅览台」、设置「工作间」、会话「清稿」、运行记录「运行检修台」、插件「扩展工具墙」；本页是唯一以**账页横条 + 回水竖量柱 + 任务/上下文归因明细**为主的只读观测页；设置页的三层缓存是可调配置项（TTL 输入 + 横向命中条），本页不重复其布局。

## 2. 页面方案与落地细节

### 2.1 编排壳、hooks 与样式边界

- `StatsView.tsx` 从 325 行缩为 42 行编排壳：`useState` 控制清理确认框，`useStatsData` 负责 5 秒轮询 / 立即刷新 / 清理缓存，页面依次组合 `StatsHeader`、`StatsError`、`StatsSkeleton` 或 `StatsLedgerStrip + CacheRecoveryPanel + ProcessLedger + TaskProfileLedger + ContextLedger + EcosystemLedger`，以及 `ClearCacheDialog`。
- 新增 `components/stats/` 共 13 个文件：
  - `stats-utils.ts`（`format`、`percent`、`clampPercent`、`formatTurns`、`formatBytes`、`errorText`、`usageTone`）
  - `useStatsData.ts`（5 秒轮询、`alive` cleanup、轮询失败保留旧 `stats` 只设 `error`、`reload`、`clearCache` 成功后重新 `statsApi.get()`；toast 保留原文 `已清理 L1 N 条、L2 N 条` / `缓存清理失败：…`）
  - `StatsHeader.tsx`、`StatsError.tsx`、`StatsSkeleton.tsx`、`StatsLedgerStrip.tsx`、`CacheRecoveryPanel.tsx`、`ProcessLedger.tsx`、`TaskProfileLedger.tsx`、`ContextLedger.tsx`、`EcosystemLedger.tsx`、`ClearCacheDialog.tsx`
  - `stats-theme.css`（1754 行，所有规则限定在 `.stats-hub` / `.stats-*` 内，深浅主题各一套令牌，弹窗追加 `stats-hub stats-confirm` 继承同一套 token）
- 保留原契约：`h1`「缓存与成本」、`三层缓存、调用消耗与上下文质量。`、`每 5 秒更新`、`清理本租户缓存` / `清理中…`、`cacheApi.clear('all')`、清理确认原文与 toast 原文；`统计加载失败` + error 原文；`L1 关闭显示「已关闭」`、`L3 无真实反馈显示「—」+「暂无真实反馈 · 本地估算 N tokens」`；L1 阈值 / L2 TTL 来自 `cache.l1Threshold` / `cache.l2TtlMin`；三层命中率不相加、不做综合命中率。

### 2.2 页眉「账房抬头」与清账入口

- `StatsHeader.tsx`：等宽眉题 `观测 · 算力账房`（`aria-hidden`）+ `h1`「缓存与成本」+ 说明「三层缓存、调用消耗与上下文质量。」。
- 右侧保留 `每 5 秒更新`（前加 5px 苔绿呼吸点，reduced-motion 关闭）与 `清理本租户缓存` 危险描边按钮；清理中显示 `Spinner` + `清理中…`，旁注小字 `仅清 L1 / L2`。
- `ClearCacheDialog.tsx`：清理确认从原生 `window.confirm` 换成 `AlertDialog`（`.stats-hub.stats-confirm`）：标题「清理本租户缓存？」，描述保留原文「清理当前租户的 L1/L2 缓存？正在运行的任务可能重复计算一次。」，补一条真实边界说明「只影响当前租户的 L1 / L2 缓存；不会删除会话、运行记录与已保存配置。」，按钮「再想想」「清理缓存」；「再想想」不发请求，确认后调用 `clearCache`。

### 2.3 总账横条（替换五张同构指标卡）

- `StatsLedgerStrip.tsx`：一张横贯页面的白纸账页条，`<dl>` 五格（每格 `dt` + 值 `dd.stats-ledger-value` + 说明 `dd.stats-ledger-sub`），发丝竖线分隔而非卡片阴影：
  1. `会话`：N / `历史累计`；
  2. `消息`：N / `用户与助手`；
  3. `Tokens`：`tokensIn + tokensOut` 总数，`输入 X · 输出 Y`，下方 4px 双色发丝比例线（苔绿=输入、暖金=输出，由真实两值推导，零值显示空轨）；
  4. `总成本`：`money(overview.cost)` / `已含缓存折扣`，暖金数字；
  5. `截断次数`：`overview.truncations` / `上下文超限自动截断`，>0 时标题旁亮淡红小点、数字淡红，并带 `data-warn`。
- 账页底栏 `.stats-ledger-foot`（虚线分隔）：`缓存跳过 N 步 · 折合省回 $X`，来自 `overview.cacheHitSteps` 与 `cache.savedCost`。

### 2.4 回收账：三层缓存回水竖量柱与省回凭条

- `CacheRecoveryPanel.tsx`：左栏主卡（1440 下约占 7/12）。头部左侧 `回收账` 小眉题 + 「三层缓存」+「命中率越高，重复计算与模型调用越少。」；右侧「省回凭条」小票（虚线顶/底边、两侧缺口）展示 `省回凭条`、`累计避免的调用` 与 `模型 {l1.hits} · 工具 {l2.hits}`、`折合节省 {money(savedCost)}`。
- 三层并排 `.stats-layers`，每格 `.stats-layer`：
  - 顶部 `L1` / `L2` / `L3` 小铭牌 + 名称「语义问答」「工具结果」「prompt 前缀」+ 真实口径描述（`字符 bigram · Dice 相似度`、`工具与参数哈希 · 文件变更校验`、`Provider KV cache 复用`）+ 状态签（L1/L2 启用为「累计」，L1 关闭为「已关闭」；L3 有真实反馈为「真实反馈」，否则「本地估算」）。
  - 主体 **竖向刻度量柱**：左侧 0 / 25 / 50 / 75 / 100 刻度，22px 玻璃管槽，苔绿液面高度 = `clamp(rate, 0, 100)%`（`role="img"` 带完整 `aria-label`），量柱右侧大号百分比 `percent(rate)` + `命中 N 次`。
  - 空槽规则：L1 关闭时不画液面，管槽以斜纹封槽并显示读值「已关闭」；L3 无真实反馈（`realTokens + realMissTokens === 0`）时管槽显示「—」、读值「—」，不画 0% 假柱；有真实反馈时使用 `realRate` / `realHits` / `真实命中 N tokens`。
  - 底部口径行：L1 `阈值 ≥ {l1Threshold ?? 0.58} · 已启用/已关闭`，L2 `有效期 {l2TtlMin ?? 30} 分钟 · 重复调用不重算`，L3 `真实命中 N tokens` 或 `暂无真实反馈 · 本地估算 N tokens`。
  - 不显示三层合计 / 综合命中率，避免与 L1 请求命中率混淆。

### 2.5 支出账：进程统计

- `ProcessLedger.tsx`（右栏，约 5/12）：标题「进程统计」+ `进程内累计`。顶部金色「本次成本」算草纸头显示 `money(process.cost)`、`进程内累计，已含缓存折扣` 与 `输入 N · 输出 N`（`process.tokensIn / tokensOut`，原本未展示的字段）。
- 下方三行点线账目（非 `<dl>`，用 `div` 行，避免 dl 非法子节点）：`执行步骤` / `LLM 调用` / `工具调用`，保留原说明文案（`LLM 调用、工具调用与缓存命中`、`实际请求模型次数`、`Agent 执行工具次数`）与右对齐等宽数字。不画没有数据来源的趋势/饼图。

### 2.6 任务画像「分类账」

- `TaskProfileLedger.tsx`：全宽面板，标题「任务画像」+ 实际落地描述 `按任务类型汇总轮数、成本与失败率`（比方案稿短，避免小字折行）；使用原本未展示的 `taskProfile`。
- 每行 `.stats-profile-row`：左侧类型名 + `N 次`；中间相对次数条（`count / maxCount` 推导，纯相对展示）；右侧 `平均 X 轮`、`均价 $X`、`失败 N%`（`failRate` 已为 0–100，不再乘 100）；失败率 >0 以淡红提示（`data-warn`）。
- 超过 8 类默认显示前 8 条，底部 `展开其余 N 类` / `收起其余分类`（`aria-expanded`）；空数组显示「暂无任务画像」+「任务完成后会在这里累积类型、轮数与成本。」，不画空条。

### 2.7 上下文账：会话余量清单与质量计数板

- `ContextLedger.tsx`：左联「会话上下文余量」（约 7/12）、右联「上下文质量」（约 5/12）。
  - 左联：从 `context.perSession` 按「`truncated` 优先，再按 `contextUsage` 降序」排序，默认前 5 条 + `展开其余 N 条` / `收起其余会话`。每条 `.stats-context-row`（`data-tone` 三档）：会话标题（`title` 全文，空标题回退「未命名会话」）+ 后端 `mode` 原文小签（≤420px 隐藏）+ 会话成本；余量条 `width = clamp(contextUsage, 0, 100)%`，`usageTone` 分档 ≤70 `ok` 苔绿 / 70–90 `warn` 暖金 / >90 `danger` 淡红，带 `role="img"` 与百分比 `aria-label`；下方 `估算占用 X%`、`估算 N / 预算 N`，`truncated` 或 `truncations > 0` 时显示淡红签 `截断 N 次`。空列表显示「暂无会话上下文记录」。
  - 右联：标题「上下文质量」，2×3 编号计数板 `<ol>`（不是 Table）：`01 上下文注入`、`02 摘要压缩`、`03 截断`（>0 淡红高亮）、`04 模型路由`、`05 思考预算降级`、`06 工具面`（小字 `描述与参数约 N B`），保留 6 条原描述；`quality` 缺失时显示「暂无上下文质量记录」。

### 2.8 生态底账：插件、租户、MCP 与诊断

- `EcosystemLedger.tsx`（`ecosystem` 存在时显示）：标题「生态健康」+ 描述「插件、MCP server 与当前租户」。
- 顶行四枚轻量读数签：`插件 {started}/{total} 运行`、`错误 {error}`（>0 淡红）、`热重载 {watched}`、`租户 {id} · 会话 {sessions}`。仅当 `maxStorageBytes > 0` 时显示「租户存储」细条：`存储 {used} / {max}` + 百分比 + 真实比例条（`role="img"` 带占用 `aria-label`），无上限时不渲染。
- MCP 表格仍是语义化 `<table>` + `<caption class="sr-only">`，四列「MCP server / 状态 / 工具 / 健康」，保留 state + auth.state、工具数、health.state + failures 的原格式与视觉状态签（`connected` 苔绿、`auth-required` 暖金、其余淡红）。滚动容器是带 `aria-label="MCP server 列表"` 的 `<section tabIndex={0}>`，可键盘聚焦；状态签拆成不可断词的文本片段，窄列时按词换行而不是把 `needs-login` 截断。
- `diagnostics.length > 0` 时保留「插件诊断」Alert 与 `message` 以「；」拼接原文案，改为淡红故障便签。

### 2.9 加载、失败与空数据

- 加载：`StatsSkeleton.tsx` 用账页条 + 两栏账本的 `aria-hidden` 占位块，不显示假数字；≤640px 隐藏后三格骨架，减少移动端占位高度。
- 失败：`StatsError.tsx` 首次无 `stats` 显示账页错误卡：`role="alert"`、`统计加载失败` + error 原文 + `重试`；已有 `stats` 后轮询失败改为顶部细状态条 `role="status"`：`统计加载失败 · 正在显示上次读数` + error 原文 + `立即重试`，旧读数原样保留。
- 空数据：总账显示真实 0；任务画像 / 会话上下文 / 上下文质量 / MCP / 诊断各自空态或不渲染；L1 关闭与 L3 无真实反馈保持空槽语义，不伪造 0.0% 柱或假存储条。

### 2.10 响应式、主题与动效

- 1440：`.stats-scroll` `max-width: 76rem`，总账横条满宽 → `stats-pair` 回收账 7 / 支出账 5 → 任务画像 → `stats-pair` 左联会话余量 7 / 右联质量板 5 → 生态底账。
- ≤900：所有双栏折为单栏；总账横条换为 2 列并让 Tokens 横跨两格（会话/消息一行、Tokens 一行、总成本/截断一行）；省回凭条占满面板宽；三层缓存由竖排三列改为单列横向读数行（标题在左、量柱与读值在右、口径行在底），避免 768 视口下每格仅约 120px 宽的文字挤压。
- ≤640：页面内边距与面板内边距收紧，总账字号 23px，缓存层量柱高度 76px，任务画像行改两列，上下文/质量板改移动内边距；`.stats-mcp-table` 设 `min-width: 520px` 并在 `.stats-mcp-scroll` 内横向滚动；>640 时表格宽度 100% 自适应，768 下四列全部可见。
- ≤420：页眉操作列向排列，缓存层状态签与代码铭牌进一步收紧，隐藏上下文 `mode` 小签与存储标题堆叠。
- 深浅主题 token 完整覆盖；动效仅 120–240ms 边框/底色/液面过渡与轮询小点呼吸；`prefers-reduced-motion` 关闭呼吸、过渡与骨架闪烁；无紫色、无印章、无老旧图标。

## 3. 实测中发现的问题与修正

1. **`<dl>` 语义触发 axe `definition-list`**：首跑 7 例中 1 过 6 败，5 个失败来自总账横条的 `<dl>` 直接包含 `span` 与比例线 `div`。将每格改为 `dt + dd.stats-ledger-value + dd.stats-ledger-sub`（Tokens 比例线放进 value 的 `dd` 内），并把进程账的 `dl/dt/dd` 改为普通 `div` 账目行，axe 清除。
2. **390px 下 MCP 表格撑宽外层而非内部滚动**：`table { min-width: 520px }` 把 `.stats-ecosystem` 撑到 552px（`.stats-mcp-scroll` clientWidth 与 scrollWidth 都是 520，外层 ScrollArea 视口横向溢出）。修正为 `.stats-ecosystem-body` / `.stats-mcp-scroll` 显式 `width:100%; min-width:0`，并给滚动容器加 `contain: inline-size`，使其固有最小贡献为 0；表格在 330px 容器内滚动（clientWidth 330 / scrollWidth 520），360 文档无溢出。
3. **axe `scrollable-region-focusable`**：可横向滚动容器获得滚动后，axe 要求区域可聚焦。滚动容器改为 `<section aria-label="MCP server 列表" tabIndex={0}>` 并补 `aria-label`、focus-visible 描边与对象说明（Biome `noNoninteractiveTabindex` 定向忽略），390 用例 axe 通过。
4. **768px 首次视觉验收的挤压**：初版把 5 格总账与 3 格缓存层硬塞进 424px 内容宽，数字与标签换行破碎、三格缓存层量柱贴边；将「2 列总账 + Tokens 满宽」「缓存层横向读数行」「凭条满宽」提升到 ≤900px 断点，并把 MCP 表格在 >640px 改为自适应宽度，768 下四列全部可见且无内部滚动；只有 ≤640px 才固定 520px 内部滚动（390 用例断言 scrollable）。状态签把 `auth-required` 与 `needs-login` 拆成不可断词片段，窄列按词换行，不再出现 `needs-` / `login` 截断。
5. **L1 关闭空槽重复且竖排**：初版在 22px 管槽里竖排「已关闭」，与旁边大号读值「已关闭」重复。改为管槽斜纹封槽（`data-kind="disabled"`），「已关闭」只在读值与状态签出现；L3 仍保留管槽内横排「—」与读值「—」。L1 关闭 E2E 断言改为管槽属性 + 可见空槽 + 读值，axe 与截图复验通过。
6. **清理中状态用例偶发漏抓**：`clearDelayMs: 300` 在第二次断言前就可能完成，导致 `清理中…` 不可见；夹具延迟提到 1500ms 后稳定捕获 `清理中…`、toast 与刷新后的真实读数，未改产品逻辑。
7. **Biome CSS 顺序告警**：把 `.stats-profile-fail[data-warn="true"] b` 与 `.stats-eco-chip[data-warn="true"] b` 移到通用 `b` 规则之后，stats 文件 `biome check` 0 error / 0 warning。

## 4. 自动化与视觉验收

- UI 类型检查与构建：`npm run typecheck`、`npm run build` 通过（`D:\Temp\stats-acceptance-2026-12-18\ui-typecheck.log`、`ui-build.log`）。
- UI 单测：全量 **24 files / 104 tests passed**（`ui-unit.log`）。
- 定向 E2E：
  - `stats-redesign.spec.ts` **7 passed（22.8s）**，日志 `e2e-stats.log`。7 个用例覆盖：1440 明暗完整读数/展开收起/axe/无溢出/截图；L1 关闭与 L3 无真实反馈空槽；清理缓存确认（再想想不发请求、清理提交 `{scope:'all'}`、`清理中…`、toast、刷新读数）；首次 500 错误→重试→5 秒轮询失败保留旧读数细状态栏→立即重试恢复；空数据零值与空态；768 单栏阅读顺序、总账两列、层横向行与 MCP 四列自适应；390 总账重排、缓存层单列、MCP 内部滚动、axe 与无溢出。
  - `settings-layout.spec.ts` + `settings-redesign.spec.ts` 回归 **39 passed（1.7m）**（`e2e-settings-regression.log`），包含 390/900/1440 设置页高级入口进入「缓存与成本」的 axe 与截图。
- 完整质量门禁：`npm run check:quality` **EXIT=0**（lint / typecheck / check:boundaries / check:complexity / check:framework / check:contracts / coverage 21/21 达标，`check-quality.log`）；`check:complexity` 提示 `ui/src/components/StatsView.tsx` 已达标可移出基线，按约定本轮不改 `plan/complexity-baseline.json`。
- 全量 Playwright E2E：**216 passed（6.3m）**，日志 `e2e-full.log`。
- 多视口视觉验收截图（保存在 `D:\Temp\stats-acceptance-2026-12-18\`，来自 E2E mock 夹具而非真实运行数据）：
  - `stats-1440-light.png`、`stats-1440-light-lower.png`、`stats-1440-dark.png`、`stats-1440-dark-lower.png`：1440 明暗上半与下半；
  - `stats-layers-empty-1440.png`：L1 关闭/L3 无真实反馈空槽；
  - `stats-clear-dialog-1440.png`：清理确认弹窗；
  - `stats-error-1440.png`、`stats-stale-1440.png`：首次错误卡与旧读数细状态条；
  - `stats-empty-1440.png`、`stats-empty-1440-lower.png`：空态；
  - `stats-768.png`、`stats-768-lower.png`、`stats-390.png`、`stats-390-lower.png`：768/390 布局。
  - 已人工查看上述关键截图：1440 浅/深账页层次清晰，总账横条/回水三柱/凭条/支出算草/画像/上下文/生态无溢出；768 下总账两列与缓存层横向行可读、MCP 四列完整；390 下账页重排与生态表格内部滚动正常；弹窗、错误态、空态与 L1 斜纹空槽均符合预期，无紫色、无印章、无老旧图标。

## 5. 变更文件

- 新增：`web-agent/ui/src/components/stats/{stats-utils.ts,useStatsData.ts,StatsHeader.tsx,StatsError.tsx,StatsSkeleton.tsx,StatsLedgerStrip.tsx,CacheRecoveryPanel.tsx,ProcessLedger.tsx,TaskProfileLedger.tsx,ContextLedger.tsx,EcosystemLedger.tsx,ClearCacheDialog.tsx,stats-theme.css}`
- 修改：`web-agent/ui/src/components/StatsView.tsx`（325 → 42 行编排壳）
- E2E：`web-agent/ui/e2e/stats-redesign.spec.ts`（新增 7 例）
- 文档：本文件、`HANDOFF.md`、本轮会话计划第 15 节
- 未改：`api.ts` / `types.ts` / `AppView.tsx` / 设置页 `ContextSection` / 后端 `/api/stats`、`/api/cache/clear` / 任何路由、依赖 / 复杂度基线。

## 6. 全量 E2E、提交与遗留

- 全量 E2E：定向 `stats-redesign` 7 passed、设置页回归 39 passed；质量门禁在最终代码上 EXIT=0；UI 单测 24 files / 104 tests；全量 Playwright E2E **216 passed（6.3m）**。
- 本地提交（分支 `maharness`）：功能 `feat(ui): 缓存与成本页「算力账房」账页视觉重构`、文档 `docs: 回填缓存与成本页「算力账房」改造记录`，两者分开提交。
- 推送状态：功能与文档提交完成后推送 `origin maharness`。
- 遗留：无功能阻塞项；方案稿与落地细节的偏差集中在 900px 响应式断点（总账两列/缓存层横向行/凭条满宽/生态表格自适应）、任务画像描述缩短、缓存层状态签用「累计」而非「已启用」、会话展开按钮文案用 `展开其余 N 条`；缓存清理失败 toast 路径未单列 E2E（代码保留原错误处理并可后续补测）。