# 插件管理页「扩展工具墙」改造记录（2026-12-17）

> 方案来源：本轮会话计划第 14 节；用户确认“可以，按顺序开始执行”。范围：插件管理页（`?view=plugins`）的页眉与读数带、搜索工具条、加载诊断、运行中/已停止工具墙与工具牌、插件档案抽屉、现场扩展蓝图卡与空态；不改后端 API / 路由、不新增依赖、不改 `AppView.tsx` / `PluginTabView` / `PluginModuleView` / `PluginDevSection` / `pluginsApi` / `PluginExtras` 的 fetch 与 DOMPurify 净化边界、不改复杂度基线。
> 状态：正式实现、UI 类型检查、UI 单测、定向 E2E、全量 E2E、质量门禁、多视口视觉验收与文档回填完成（2026-12-18）。

## 1. 为什么改

原版插件管理页是「页眉 + 搜索框 + 运行中/已停止两组通用 Item 列表 + 现场扩展代码卡」：每条插件是一行同样的白条（通用 Plug 图标 + 名称/badges + 能力一行 + 右侧状态 Badge/重载小图标/开关），插件一多就像设置项清单；能力、版本、来源、异常之间没有可扫读的层次。详情抽屉是默认 Sheet：标题/描述 → Badges → 四个按钮平铺 → 错误/建议 Alert → Manifest 默认表格 → 配置/面板两张默认 Card；信息齐全但缺少「打开一件具体工具来检查」的档案感。「现场扩展」是一张普通 Card + 默认 CodeBlock，放在列表末尾像附录，缺少「这里可以自己造插件」的邀请感。

「扩展工具墙」把页面改造成一面暖纸底的工具墙：每件插件是一块带挂孔、挂位号和首字铭牌的工具牌，按「运行中 / 已停止」两组挂在墙上；点插件名像拉开一只「插件档案」抽屉，查看 Manifest 铭牌、配置与现场面板；底部「现场扩展」是一张留白的 DIY 蓝图卡，保留示例并加一键复制。沿用暖纸、发丝边、白卡与苔绿/暖金语义色；无紫色、无印章、无老旧图标；所有新增数字只从 `plugins`、`filtered`、`isRunning`、`error`、`diagnostics` 等真实数据推导。

与其他页面的区隔：工作台「今日案头」、自动化「值守时刻表」、文件页「资料阅览台」、设置页「工作间」、会话页「清稿」、运行记录页「运行检修台」；插件管理页是唯一以工具墙/铭牌卡片为载体的扩展目录，强调「挂在墙上、接通/待命/修理」的静态工具感，不重复运行记录页的票根流水叙事。

## 2. 页面方案与落地细节

### 2.1 编排壳、状态 hooks 与样式边界

- `PluginsView.tsx` 从 367 行缩为 93 行编排壳：保留 `selectedId`、`confirm`、`busy` 状态与重载 / 启停 / 打开目录 / 卸载确认处理，组合 `usePluginCatalog`、`usePluginActions`、`ScrollArea`、`PluginSheet` 与 `PluginConfirm`。
- 新增 `components/plugins/` 共 15 个文件：
  - 纯函数与 hooks：`plugin-utils.ts`（运行中/出错/已停止口径、首字铭牌、需照看判定）、`usePluginCatalog.ts`（本地搜索、运行中/已停止分组、原列表挂位号、`/` 快捷键与清空聚焦）、`usePluginActions.ts`（动作忙碌态与卸载确认）。
  - 页面组件：`PluginsHeader.tsx`、`PluginToolbar.tsx`、`PluginDiagnostics.tsx`、`PluginStatus.tsx`、`PluginGroup.tsx`、`PluginToolCard.tsx`、`PluginsEmpty.tsx`、`PluginBlueprint.tsx`、`PluginSheet.tsx`、`PluginExtras.tsx`、`PluginConfirm.tsx`。
  - `plugins-theme.css`：所有规则限定在 `.plugins-hub` / `.plugins-*` 前缀内；深浅主题各一套令牌；Sheet 与 AlertDialog 通过 `plugins-hub` 类获得同一套 token 与样式。
- 保留原契约：`h1`「插件管理」；搜索框 `aria-label="搜索插件"`、placeholder「搜索插件…」；分组标题严格为「运行中」「已停止」；插件名称按钮打开 `role="dialog"` 详情；状态文案精确为「运行中」「已停止」「出错」；Badge `v{version}`、`核心`、`进程隔离`、`内置` / `热重载`；重载 `aria-label="重载插件 {name}"`；开关 `aria-label="停用插件 {name}" / "启用插件 {name}"`；详情按钮「重载」「打开目录」「停用」/「启用」「卸载」；错误 `插件错误` + error 原文、`修复建议` + fixSuggestion 原文、熔断文案；`Manifest` 四行；`PluginExtras` 配置 JSON / `{n} 个配置项` / panel.title / 净化 HTML；诊断 `加载诊断` 每条 `message · suggestion`；`现场扩展` 原文案与示例；空态与卸载确认全部原文案。

### 2.2 页眉「工具墙抬头」与读数带

- `PluginsHeader.tsx`：等宽眉题 `扩展 · 工具墙`（`aria-hidden`）+ `h1`「插件管理」+ 说明「谁在出力、谁在待命、谁需要修理，一面墙看清所有扩展。」；右侧小字操作提示「开关启停 · ↻ 重载单件」（真实操作说明，本页没有刷新接口）。
- 标题下方 `<dl class="plugins-readouts" aria-label="插件读数">` 仅当 `plugins.length > 0` 显示三格真实读数：`共 N 件`、`运行中 M`（`state === 'started' || 'loaded'`）、`需照看 K`（`state === 'error' || !!error`，`data-attention` 在 K>0 时淡红高亮）；数字等宽 `tabular-nums`，发丝竖线分隔；无假图表/假趋势。

### 2.3 搜索工具条「找工具」

- `PluginToolbar.tsx`：带 `Search` 图标的搜索框保留原 `query` 过滤逻辑（name / id / error / caps 不区分大小写），`aria-label="搜索插件"` 与 placeholder「搜索插件…」原样保留；输入框右侧无关键词时显示 `kbd` 形式 `/` 快捷键提示，有关键词时换成「清空搜索」图标按钮（`aria-label="清空搜索"`，点击清空并重新聚焦输入框）。
- 键盘小思：页面任意非输入/非可编辑/非 dialog 区域按 `/` 聚焦搜索框并 `preventDefault()`；输入框按 `Escape` 清空关键词并保持聚焦（不关闭页面、不打开抽屉）。工具栏右侧仅在有关键词时显示真实 `找到 K 件`（`aria-live="polite"`）；无关键词时不占位。
- 响应式：桌面搜索框最大 460px，窄屏占满整行；`kbd` 提示在 ≤767px 隐藏。

### 2.4 诊断便条

- `PluginDiagnostics.tsx`：`diagnostics.length > 0` 时在搜索条与分组之间显示 `.plugins-diagnostics`（`role="status" aria-label="加载诊断"`，标题仍为「加载诊断」）：淡暖金/淡红洗底、左缘发丝色条、右上真实 `{diagnostics.length} 条`（`aria-hidden`）；每条诊断显示按 `kind` 映射的小签（`conflict → 冲突`、`load → 加载`、`dependency → 依赖`、`rollback → 回滚`，未知 kind 不显示签），正文保持 `{message}{suggestion && ' · ' + suggestion}` 的可见文本顺序，message 稍加重、suggestion 用次级色；窄屏自动换行。

### 2.5 工具墙分组与「工具牌」

- 分组逻辑与顺序不变：先「运行中」（`started` 或 `loaded`），再「已停止」（其余，含 `error`）；过滤后某组为空则不渲染该组。组头 `PluginGroup.tsx`：左侧状态灯点（运行中苔绿实心、已停止暖灰空心）、`h2` 文字严格为「运行中」/「已停止」、计数徽标 `aria-hidden`、右侧一条发丝水平导轨线延伸至边缘；组内 `.plugins-wall` 为工具墙网格，墙面铺极淡暖纸点阵（`radial-gradient` 小孔）作卡片背景。
- `PluginToolCard.tsx` 每张工具牌结构：
  - 左侧 44px 首字铭牌（手机 ≤767px 为 38px）：取 `plugin.name.trim()` 首个字符、拉丁字母转大写、空名回退「扩」；圆角暖纸方块 + 右下角 7px 状态灯点（运行中苔绿、已停止暖灰、出错淡红），整块 `aria-hidden="true"`，不污染名称按钮可访问名。
  - 牌眉：插件名称仍用 `<Button variant="link">`，可访问名严格为 `plugin.name`，点击打开详情；旁边保留 `v{version}` 与条件徽标 `核心`、`进程隔离`、`内置` / `热重载`；最右上角是等宽挂位号 `P-01`（由插件在原始 `plugins` 数组中的位置 +1 派生，`aria-hidden="true"`）与 CSS 小挂孔。
  - 能力签行：`plugin.caps` 逐项渲染为等宽小签（暖纸底 + 发丝边），空则显示「扩展插件」；最多两行，超出换行不撑破卡片；长名/长能力 `break-words`。
  - 故障便笺：仅当 `plugin.error` 时显示淡红洗底、左缘淡红的 `.plugins-card-fault`，`line-clamp-2` 显示 error 原文并保留 `title` 全文；只有名称按钮打开详情。
  - 底栏 `.plugins-card-foot`（发丝虚线分隔）：左侧状态徽标（状态点 + 精确文案「运行中」/「已停止」/「出错」）；右侧重载图标按钮（保留 `title="重新加载"`、`aria-label="重载插件 ${name}"`，busy 时 `Spinner`，否则 `RefreshCw`）与 `Switch`（保留 `aria-label` 与原 checked/disabled/onCheckedChange 逻辑）。操作始终可见，不靠 hover 才出现；无 breathing 循环动画（与运行记录页的进行中脉冲区分）。

### 2.6 插件档案抽屉（详情 Sheet）

- `PluginSheet.tsx`：继续用 shadcn `Sheet`（`role="dialog"` 契约不变），`SheetContent` 追加 `plugins-hub plugins-sheet w-full sm:max-w-xl`；内部暖纸底、顶部铭牌区与下方滚动区，`SheetTitle` 仍为 `selected.name`，`SheetDescription` 仍为 `v${version} · ${id}`。
- 抽屉宽：`data-side="right"` 默认 100%，≥640px 固定 36rem；≤767px 缩小内边距；≤480px 标题 18px、操作按钮间距收紧且「卸载」取消右推换行。
- 顶部 `.plugins-sheet-hero`：48px 大号首字铭牌 + 状态徽标（`size="md"`，精确文案）+ 条件徽标（`子进程 · {memoryMb ?? 256}MB · {Math.round((timeoutMs ?? 30000)/1000)}s`、`连续失败 {failures} 次`）；操作行按钮可访问名严格不变：等待时带 Spinner 的「重载」、含 FolderOpen 的「打开目录」、「停用」/「启用」切换、右对齐的轻量危险描边「卸载」（仅 `!plugin.essential` 显示，保留原行为）；`pluginsApi.open` + toast 错误处理保留。
- 错误与建议：`PluginAlerts` 保留淡红「插件错误」便条（error 原文 + 熔断文案）与淡金「修复建议」便条（fixSuggestion 原文）。
- Manifest 铭牌：保留标题「Manifest」与四行键值（`id` / `state` / `caps` / `enabled`，`caps` 为 `join(', ') || '—'`，`enabled` 为 `String(isRunning(selected))`），由默认 Table 改为 `<dl class="plugins-manifest">` 两列发丝行：左列等宽键名、右列可换行 `break-all` 值（等宽）；不改变任何值。
- `PluginExtras.tsx`：保持 `Promise.allSettled(fetch panel + config)`、alive cleanup、loading skeleton；「配置」卡保留标题「配置」、`{Object.keys(config.schema).length} 个配置项` 描述、JSON `CodeBlock`；面板卡保留 `panel.title` 与 DOMPurify 净化后的 HTML，外层暖纸面板 + 发丝边 + 内边距；不改 fetch 地址与净化边界。
- `PluginConfirm.tsx`：卸载确认 `AlertDialogContent` 追加 `plugins-hub plugins-confirm` 类并作用域样式（暖纸底、危险确认按钮、保留「请确认」「再想想」「卸载」与 confirm.text 原文）。

### 2.7 现场扩展蓝图卡与空态

- `PluginBlueprint.tsx`：一整张 `.plugins-blueprint` 虚线发丝边 + 暖金极淡洗底 + 四角刻度小角标（CSS，不用印章/老旧图标）；左栏等宽小眉题 `蓝图 · 现场扩展`（`aria-hidden`）、标题「现场扩展」与原文案（`plugins/` 与 `core/` 用行内代码签强调且保持句子原文可读）；右栏示例文件保留 `CodeBlock` 与完整示例 `plugins/clock/plugin.json\n{ "id": "clock", "name": "时钟工具", "version": "0.1.0", "entry": "index.ts", "enabled": true }`，右上新增「复制示例」轻按钮（`aria-label="复制示例"`，`Copy` 图标），`navigator.clipboard.writeText` 成功 toast「示例已复制」、失败 toast「复制失败，请手动选择示例内容」；不写文件、不调接口、不新增依赖。
- `PluginsEmpty.tsx`：`filtered.length === 0` 改为 `.plugins-empty` 空白工具墙：顶部三枚空挂钉（圆环 + 短线，CSS 绘制），下方保留「没有匹配的插件」+「没有找到「xxx」，换个关键词试试。」或「暂无插件」+「插件加载后会显示在这里。」；有关键词时显示「清空搜索」按钮并聚焦回搜索框；不显示读数带但诊断仍按顺序显示。

### 2.8 响应式与动效

- 页面 `.plugins-scroll` `max-width: 76rem; padding: 24px 24px 60px; gap: 18px`，以 `container-type: inline-size` 建立内容容器；`@container (min-width: 760px)` 决定工具墙双列与蓝图左右两栏。该容器阈值与计划的「≥900px 视口」有偏差：实际按内容宽度判断，768 视口因内容宽度不足仍为单列，1440 双列（见第 4 节）。
- ≤767px：页面容器内边距 `18px 14px 44px`，首字铭牌 38px，搜索框占满，`/` 提示隐藏，蓝图单栏；≤480px 抽屉操作按钮可自然换行。
- 动效仅 120–180ms 边框/阴影/底色过渡与工具牌 hover/focus-within 轻微上浮 1px；无循环动画；`prefers-reduced-motion` 下关闭工具牌/按钮过渡、上浮与 Skeleton/Spinner 动画。
- 深浅主题 token 完整覆盖工具墙背景、白卡、发丝边、淡洗底、状态文字与抽屉；无紫色、无印章、无老旧图标。

## 3. 实测中发现的问题与修正

1. **Playwright 收尾挂起**：执行环境 PATH 缺少 `C:\Windows\System32`，Playwright 终止 WebServer 时依赖 `taskkill` 等系统命令导致挂起；所有 E2E 命令前置 `$env:PATH = "C:\Windows\System32;C:\Windows;$env:PATH"` 后恢复，独立 Chromium 正常，非页面问题。
2. **测试对 essential 插件的卸载期望与既有行为冲突**：首版新 E2E 对「文档处理」（essential）断言有「卸载」按钮而失败；实现保持原行为仅在 `!plugin.essential` 显示「卸载」。测试改为先确认「文档处理」无卸载按钮并用 Escape 关闭，再用非 essential「待办事项」测重载 / 打开目录 / 停用 / 启用 / 卸载与确认/再想想/卸载后列表刷新；移动端同样使用「待办事项」。
3. **E2E 夹具需要默认接口桩**：页面挂载时其他区域会请求 `/api/workspaces`、`/api/commands/list`、`/api/items`、`/api/automations`、`/api/v2/runs`、`/api/skills`、`/api/skills/lock`，缺少默认响应会触发与插件页无关的 toast `TypeError: m.find is not a function`；已在统一 `page.route('**/api/**')` 夹具中补默认空列表，并为插件 actions / open / config / panel 提供动态状态。
4. **全量 E2E 首跑 207/209**：失败仅为 `plugins-redesign.spec.ts` 的 768/390 两条 axe `color-contrast`，命中 Sheet 内 `.plugins-status[data-size="md"]`、`.plugins-manifest dt`、`.plugins-extra-meta`。原因是移动端用例在打开 Sheet 后立即 `axe.run()`，Sheet 200ms fade-in 动画尚未结束导致计算色被过渡透明度冲淡；初版 `checkAccessibility` 只等 toast 淡出。修正为在 `axe.run()` 前等待所有有限且 running 的动画结束（上限 700ms，避免异常动画卡死）；未改生产颜色。修正后定向 7 例通过，全量复跑 **209 passed（6.2m）** 通过。
5. **计划阈值与夹具偏差**：布局切换实际用 `@container (min-width: 760px)` 而非计划写的「≥900px 视口」，768/390 仍为单列；E2E 夹具未单独覆盖 `execution.mode='process'` / `circuitBreaker` / panel `onerror` 注入，也未单独断言卡片上的 Switch 请求（抽屉内已测 disable/enable）；面板净化用内联 `<script>` + `window.__pluginPanelXss` 标记验证未执行。

## 4. 自动化与视觉验收

- UI 类型检查与构建：`npm run typecheck`、`npm run build` 通过（构建产物 `PluginsView-*.css` / `PluginsView-*.js` 重新生成）；E2E 时序调整后再次运行 UI `npm run typecheck` 通过（`D:\Temp\plugins-acceptance-2026-12-17\ui-typecheck.log`）。
- UI 单测：全量 **24 files / 104 tests passed**（18.79s），日志见 `D:\Temp\plugins-acceptance-2026-12-17\ui-test.log`。
- 定向 E2E：
  - `plugins-redesign.spec.ts` **7 passed（24.7s）**，日志见 `D:\Temp\plugins-acceptance-2026-12-17\plugins-targeted.log`；
  - 既有 `plugin-errors.spec.ts` **2 passed（15.6s）**；
  - 新 spec 覆盖：1440 明暗主题 / 读数带 / 1 条冲突诊断 / 双列工具墙 / axe / 无溢出 / 蓝图截图；`/` 聚焦搜索、Escape 清空、OCR 搜索、`zzz` 空结果与清空；抽屉净化（脚本不执行、`script` 0）、config/panel、重载打开目录停用启用卸载确认/再想想/卸载刷新；复制示例成功与失败 toast；空列表保留空白工具墙与蓝图且无假读数；768/390 单列、抽屉、axe 与无溢出。
- 全量 Playwright E2E：**209 passed（6.2m）**，日志见 `D:\Temp\plugins-acceptance-2026-12-17\e2e-full.log`（首跑 207 passed / 2 failed 的日志保留于 `e2e-full-first-207-2.log`，详见第 3 节）。
- 完整质量门禁：`npm run check:quality` **EXIT=0**（lint / typecheck / check:boundaries / check:complexity / check:framework / check:contracts / coverage 21 targets 全部达标），日志见 `D:\Temp\plugins-acceptance-2026-12-17\check-quality.log`；未修改 `plan/complexity-baseline.json`。
- 多视口视觉验收截图（保存在 `D:\Temp\plugins-acceptance-2026-12-17\`，来自 E2E mock 夹具而非真实运行数据）：
  - `plugins-1440-light.png`、`plugins-1440-dark.png`：扩展工具墙 1440 浅/深色；
  - `plugins-blueprint-1440.png`：现场扩展蓝图卡 1440；
  - `plugins-sheet-1440.png`：待办事项插件档案抽屉 1440；
  - `plugins-search-empty-1440.png`：搜索无结果空态；
  - `plugins-empty-1440.png`：空白工具墙空态；
  - `plugins-768.png`、`plugins-sheet-768.png`：768 单列与抽屉；
  - `plugins-390.png`、`plugins-sheet-390.png`：390 单列与全宽抽屉。
  - 已人工查看明暗桌面、蓝图、抽屉、空列表、搜索空态、768、390 抽屉截图：布局正常，无紫色、无印章、无老旧图标。

## 5. 变更文件

- 新增：`web-agent/ui/src/components/plugins/{plugin-utils.ts,usePluginCatalog.ts,usePluginActions.ts,PluginsHeader.tsx,PluginToolbar.tsx,PluginDiagnostics.tsx,PluginStatus.tsx,PluginGroup.tsx,PluginToolCard.tsx,PluginsEmpty.tsx,PluginBlueprint.tsx,PluginExtras.tsx,PluginSheet.tsx,PluginConfirm.tsx,plugins-theme.css}`
- 修改：`web-agent/ui/src/components/PluginsView.tsx`（367 → 93 行编排壳）
- E2E：`web-agent/ui/e2e/plugins-redesign.spec.ts`（新增）
- 文档：本文件、`HANDOFF.md`、本轮会话计划第 14 节
- 未改：`AppView.tsx`、`PluginTabView.tsx`、`PluginModuleView.tsx`、`PluginDevSection.tsx`、`pluginsApi`、`api.ts` / 类型、任何 API / 路由 / 依赖 / 其他页面样式 / 复杂度基线。

## 6. 全量 E2E、提交与遗留

- 全量 E2E：定向 `plugins-redesign` 7 passed、既有 `plugin-errors` 2 passed；首轮全量 207 passed / 2 failed（Sheet 打开动画期间 axe 误报），修正测试等待动画结束后全量 **209 passed（6.2m）**；完整质量门禁在最终代码上复跑 EXIT=0；UI 单测 24 文件 / 104 例通过。
- 本地提交（分支 `maharness`）：功能 `feat(ui): 插件管理页「扩展工具墙」工具墙视觉重构`、文档 `docs: 回填插件管理页「扩展工具墙」改造记录`，两者分开提交。
- 推送状态：功能与文档提交完成后已推送 `origin maharness`。
- 遗留：无功能阻塞项；E2E 夹具的 `process` / 熔断 / panel `onerror` 专项可后续在既有 `plugin-errors` 或新用例中补测；远端推送视网络而定。