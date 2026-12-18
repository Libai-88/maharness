# maharness 开发交接

更新日期：2026-12-18（缓存与成本页「算力账房」重构完成（UI 单测 24 文件 / 104 例、全量 E2E 216 例通过），见 [缓存与成本页改造记录](plan/stats-redesign-2026-12-18.md)；插件管理页「扩展工具墙」重构完成（UI 单测 24 文件 / 104 例、全量 E2E 209 例通过），见 [插件管理页改造记录](plan/plugins-redesign-2026-12-17.md）；2026-12-17（运行记录页「运行检修台」重构完成（UI 单测 24 文件 / 104 例、全量 E2E 202 例通过），见 [运行记录页改造记录](plan/runs-redesign-2026-12-17.md)；设置页「工作间」重构完成（UI 单测 24 文件 / 104 例、全量 E2E 197 例通过），见 [设置页改造记录](plan/settings-redesign-2026-12-17.md）；会话页「清稿」重构完成（UI 单测 24 文件 / 104 例、全量 E2E 189 例通过），见 [会话页改造记录](plan/chat-redesign-2026-12-16.md）；2026-12-16（前端体验优化完成：运行过程折叠、运行中排队补充与停止菜单、任务托盘重排、会话目录、跳转落点与回到运行中、语义色/动效令牌；方案与实测见 [前端体验优化记录](plan/ui-experience-2026-12-16.md)；UI 单测 77 例、全量 E2E 174 例、真实 Spark 浏览器验收 17/17 通过；工作台「今日案头」重构完成（UI 单测 85 例、全量 E2E 180 例通过），见 [工作台改造记录](plan/workbench-redesign-2026-12-16.md)；自动化页「值守时刻表」重构完成（UI 单测 93 例、全量 E2E 184 例通过），见 [自动化页改造记录](plan/automations-redesign-2026-12-16.md)；文件页「资料阅览台」重构完成（UI 单测 101 例、全量 E2E 188 例通过），见 [文件页改造记录](plan/files-redesign-2026-12-16.md)；同日内置工具 AI 易用性与稳定性优化完成，方案与实测见 [AI 易用性方案](plan/ai-usability-2026-12-16.md)；三档模式完成 21 例真实模型/HTTP/文件/审批/搜索抓取/技能/规则/MCP/浏览器验收 + 162 例 UI E2E）；2026-12-15（Agent 三档模式 minimal / standard / full 已完成并通过真实 Spark 冒烟）；2026-12-12（P2 会话全文搜索 + P1 稳定游标分页 + P4.5 项目分页索引；本批已推送到 `408e173`）；2026-12-10 追加生成式 UI P2.1 注记。

> **2026-12-05 架构审计注记**：AI 劳动组织层与 AI 社会运行层已下线，`?view=society` 入口与 `server/services/society|organization` 已移除；数据库中的 `organization_*` 表仅作为已发布迁移的兼容层保留，领域代码已无读写者，经审计决定不执行 drop（见 `plan/agent-os-reset-v1.md`）。本文件 2026-11-23 的验收数字是历史快照，不代表当前全量状态。当前框架边界、预算与整改顺序见 [框架宪章](web-agent/docs/FRAMEWORK-CHARTER.md) 与 [框架审计](plan/framework-audit-2026-12.md)。

> **2026-12-10 生成式 UI P2.1 注记**：`present_view` 单工具、8 个 recipe、`messages.view_json`（schema v17）、SSE/回放、聊天内交互与 12/12 内置浏览器验收已落地；30 条真实任务发现率旧版 8/30、247 token 双轮合并 11/60（严格 9/60），未达 40%，P0 仍保持 0 常驻。完整进展、证据路径与待拍板方案见 [生成式 UI P2.1 进展备忘](plan/genui-p2.1-status-2026-12-10.md)。

## 本地版本与启动

| 项目 | 当前状态 |
| --- | --- |
| 日常运行目录 | `D:\\DEEPSEEK\\maharness\\web-agent` |
| 本地 `maharness` 分支 | 当前 HEAD 见 `git log`；v0.2.0 架构收敛提交见 `CHANGELOG.md` 的 0.2.0 条目 |
| 远端状态 | `origin/maharness` 已同步；GitHub Actions 结果以远端为准 |

在 PowerShell 执行 `maharness`，默认打开 `http://localhost:3000`。前端构建产物位于 `web-agent/ui/dist/`。日常运行仓库的数据目录和本机运行文件不在版本库；提交前按路径检查 Git 状态。

## 产品入口与运行事实

| 入口 | 职责 |
| --- | --- |
| 对话 | 下达任务、指定角色、补充要求、纠偏及从原工作单发起返工 |
| 工作台 | 管理日程、待办、项目、笔记并访问资料与最近交付 |

对话、个人事项和自动化共用 Run 执行链。工作单记录目标、来源与返工关系，契约记录角色、权限和交付承诺，Run 记录执行事件、检查点、工具回执、产物和用量。恢复继续原 Run，返工关联原工作单并创建新 Run。模型输出结束与任务交付分别判定。已确认的副作用在恢复时复用记录，结果待核对的写入或外部动作等待确认。

内核及插件 SDK 位于 `web-agent/kernel/`，Agent 与内置工具位于 `web-agent/core/`，HTTP、SQLite 和 Run 服务位于 `web-agent/server/`，产品页面位于 `web-agent/ui/`。插件 API 为 `3.0.0`，加载器兼容 v2。

## 数据库与恢复

日常数据库为 `D:\\DEEPSEEK\\maharness\\web-agent\\data\\agent.db`，当前 schema 为 22（最低支持 v15，v14 及以下 fail-closed）。v18 引入项目名称与 `sessions.workspace`，v19 增加 `sessions.workspace_id` 并按项目路径/团队 `.tenants` 子目录回填；v20 合并等价工作区路径、建唯一索引，并为删除工作区补 409/force 语义；v21 增加 `idx_sessions_tenant_workspace_updated` 支撑项目会话分页；v22 增加 FTS5 会话搜索表与一次性回填标记。迁移由 `server/migrations/` 下的不可变 SQL 文件与 `manifest.json` 校验和驱动，`schema_migrations` 记录已应用版本；迁移前生成 SQLite 快照，失败不启动新执行。可用 `npm run db:export` / `db:upgrade` / `db:verify` 单独执行迁移与校验。

清理文件前按明确路径核对 ignored 文件及本地运行数据，避免宽泛的 `git clean`。数据库、WAL、密钥与配置的恢复步骤见 [Windows 运维手册](plan/windows-ops-runbook.md)。

## 已完成的关键改动

- 缓存与成本页「算力账房」重构（2026-12-18）：把“5 张同构指标卡 + 重复缓存卡 + 3 张横向缓存层卡 + 默认表格”改为暖纸账房——账房抬头（`观测 · 算力账房` 眉题、`h1`「缓存与成本」、呼吸点 `每 5 秒更新`、`清理本租户缓存` + `仅清 L1 / L2`、可访问 `AlertDialog` 清理确认保留原文案与边界说明）+ 五格总账横条（会话/消息/Tokens 双色比例线/总成本/截断次数 + 底栏 `缓存跳过 N 步 · 折合省回 $X`）+ 回收账回水三柱（0/25/50/75/100 刻度竖向液面、L1 关闭斜纹封槽 +「已关闭」、L3 无真实反馈「—」空槽、不造综合命中率）+ 省回凭条（累计避免调用与 `savedCost`）+ 支出账进程统计（大号成本、`输入/输出` tokens、点线账目）+ 任务画像相对次数条（平均轮数/均价/失败率，>8 类折叠）+ 会话上下文余量清单（截断优先、占用降序、前 5 条可展开、三档余量色、截断签）+ 2×3 上下文质量编号计数板 + 生态底账（插件/租户读数、真实存储条、MCP 语义表、插件诊断）；首次失败错误卡可重试，轮询失败保留旧读数并显示细状态条。`StatsView.tsx` 325→42 行，新增 `components/stats/{stats-utils.ts,useStatsData.ts,StatsHeader.tsx,StatsError.tsx,StatsSkeleton.tsx,StatsLedgerStrip.tsx,CacheRecoveryPanel.tsx,ProcessLedger.tsx,TaskProfileLedger.tsx,ContextLedger.tsx,EcosystemLedger.tsx,ClearCacheDialog.tsx,stats-theme.css}`（13 文件，全部样式限定 `.stats-hub` / `.stats-*`）；未改 `api.ts` / `types.ts` / `AppView` / 设置页 `ContextSection` / 后端 API / 依赖 / 复杂度基线，无紫色、印章与老旧图标。修正 axe `definition-list`、390px MCP 表格撑宽（`contain: inline-size` + 可聚焦滚动 `<section>`）、768px 总账/缓存层挤压（≤900px 两列总账 + 缓存层横向行 + 凭条满宽，>640px MCP 表格自适应四列）、L1 关闭管槽竖排重复文字、清理中文案用例延迟与 Biome 规则顺序。`npm run check:quality` 最终代码 EXIT=0；UI 单测 24 文件 / 104 例通过；定向 `stats-redesign` 7 passed、设置页回归 39 passed；全量 Playwright E2E **216 passed（6.3m）**；1440 明暗 / 768 / 390 / 空态 / 错误与旧读数 / 清理确认 / 缓存空槽截图及 axe 通过，见 `D:\Temp\stats-acceptance-2026-12-18\`。详见 [缓存与成本页改造记录](plan/stats-redesign-2026-12-18.md)。
- 插件管理页「扩展工具墙」重构（2026-12-17~18）：把“页眉 + 搜索框 + 两组通用 Item 列表 + 附录式代码卡”改为暖纸工具墙——工具墙抬头（等宽眉题、`h1`「插件管理」、真实读数带 `共 N 件 / 运行中 M / 需照看 K`）+ 搜索工具条（`/` 聚焦、Escape 清空、清空按钮、`找到 K 件`）+ 加载诊断便条（`冲突/加载/依赖/回滚` 小签与 `message · suggestion`）+ 运行中/已停止分组（点阵墙面、首字铭牌、挂位号 `P-01`、能力签、故障便笺、底栏精确状态与重载/开关）+ 插件档案抽屉（48px 铭牌、条件徽标、操作行、错误/修复便条、`<dl>` Manifest、配置/净化面板、卸载确认）+ 现场扩展蓝图卡（四角刻度、复制示例成功/失败 toast）+ 三枚空挂钉空态；`PluginsView.tsx` 367→93 行，新增 `components/plugins/{plugin-utils.ts,usePluginCatalog.ts,usePluginActions.ts,PluginsHeader.tsx,PluginToolbar.tsx,PluginDiagnostics.tsx,PluginStatus.tsx,PluginGroup.tsx,PluginToolCard.tsx,PluginsEmpty.tsx,PluginBlueprint.tsx,PluginExtras.tsx,PluginSheet.tsx,PluginConfirm.tsx,plugins-theme.css}`（15 文件，全部样式限定 `.plugins-hub` / `.plugins-*`）；未改 `AppView` / `PluginTabView` / `PluginModuleView` / `PluginDevSection` / `pluginsApi` / 任何 API、路由、依赖与复杂度基线，保留全部可访问名/文案契约与 essential 隐藏卸载原行为，无紫色、印章与老旧图标。修正 E2E 夹具 essential 卸载断言、默认接口桩与全量首跑 207/209 的 768/390 Sheet 动画期 axe 颜色对比度误报（`checkAccessibility` 等待有限 running 动画，上限 700ms，未改生产色）；布局按内容容器 `@container (min-width: 760px)` 切双列（计划写 900 视口），E2E 夹具未单独覆盖 `process` / 熔断 / panel `onerror`。`npm run check:quality` 最终代码 EXIT=0；UI 单测 24 文件 / 104 例通过；定向 `plugins-redesign` 7 passed、`plugin-errors` 2 passed；全量 Playwright E2E **209 passed（6.2m）**；1440 明暗 / 蓝图 / 抽屉 / 搜索空态 / 空列表 / 768 / 390 截图与 axe 通过，见 `D:\Temp\plugins-acceptance-2026-12-17\`。详见 [插件管理页改造记录](plan/plugins-redesign-2026-12-17.md)。
- 运行记录页「运行检修台」重构（2026-12-17）：把“复盘卡 + 同构白卡纵列 + 诊断追加到列表末尾”改为顶部台账抬头与真实读数带（共 N 条 / 进行中 / 需关注）+ 暖金左线复盘席（选票网格，保留 1–10 条同模型约束与 `已选 N / 10`）+ 左「运行流水」凭单（票根序号、状态点与呼吸、正在检视、答复摘录、故障便笺、折角附件签与底栏元信息/操作）+ 右/下方吸附「检视台」（空位、头部运行 ID 与 `关闭详情`、复用 `RunDiagnostics` 仪表头/刻度小节/暖纸折叠条/`pre` 暖纸面板，≤1199px 点选自动定位）+ 空白台账空态；`RunsView.tsx` 233→66 行，新增 `components/runs/{useRunsView.ts,RunLedgerHeader.tsx,ReviewSeat.tsx,RunFeed.tsx,RunTicket.tsx,RunsEmpty.tsx,RunInspectorDock.tsx,runs-theme.css}`，未改 `RunDiagnostics` / `RunInspectorSummary` / `RunFiles` / `ExperienceReviewPanel` / 任何 API / 路由 / 依赖 / 复杂度基线，无紫色、印章与老旧图标。修正 fieldset 语义、CSS 特异性顺序、`RunMeta` 验收徽标 axe 对比度、768 选票截断（≤900px 单列 + 标题两行）、空态横线压字与 390 说明孤字换行；`check:quality` EXIT=0，UI 单测 24 文件 / 104 例通过，定向 E2E 42 例，全量 Playwright E2E **202 passed（5.1m）**，1440 明暗 / 768 / 390 / 空态 / 复盘席 / 检视台截图与 axe 通过，见 `D:\Temp\runs-acceptance-2026-12-17\`。详见 [运行记录页改造记录](plan/runs-redesign-2026-12-17.md)。
- 设置页「工作间」重构（2026-12-17）：把“左栏纯文字页签 + 右栏一列白卡”改为左侧 01–08 编号配置索引（基础 / 个性 / 系统分组，窄屏折顶横向滚动）+ 右侧当前分类校准单；`SettingsView.tsx` 530→106 行，拆出 `settings/{SettingsNav,GeneralTab,GeneralSection,ContextSection,RoutingSection,AdvancedSection,OnboardingSteps,DocumentCapabilityCard,PersonaCard,useContextSettings,settings-types,settings-theme.css}`。八个分类各有专属小概念：通用四步启用清单 + 四格能力条 + 品牌色点/微型预览；Provider 左缘状态线路卡 + 2×2 参数格 + 01/02 分段配置单；上下文容量尺（真实 maxTokens / maxTurns / truncations）+ L1/L2/L3 三层缓存架（真实命中率，L3 无真实数据显 `—`）；备用线路接替链与 01/02 顺序行；人设签（真实 `共 N 条 · M 条启用`、`content.length 字`）；规则稿纸（双联作用域、`当前注入 N 字符`、暖纸正文）；技能统一纸面并移除内层重复 h1；高级三段（运行与诊断 / 扩展入口两列入口签 / 审计、存储与权限）。保留全部既有功能、Tabs 与可访问名契约；无紫色、印章与老旧图标，不改后端 API / 依赖 / 复杂度基线。修正 768px 三栏挤压、深色主题切换过渡期 axe 对比度误报、入口签 label-in-name、ProviderFormCard/RoutingSection 函数超 60 行与技能重复标题；全量 E2E 首跑 196/197 暴露既有 `genui-replay` 标题定位竞态（过程摘要与视图卡标题同名），收紧该测试断言后二跑又暴露 `session-outline` 快捷键竞态（目录跳转后立即 Alt+↓ 从旧选中态起算），已在 `ChatView.jumpFromOutline` 同步写入选中 anchor 修复，定向验证 7 例后全量复跑 **197 passed（4.7m）**；`npm run check:quality` EXIT=0，UI 单测 24 文件 / 104 例通过，定向 E2E 39 例，1440 明暗 / 768 / 390 与七个分类截图及 axe 通过，见 `D:\Temp\settings-acceptance-2026-12-17\`。详见 [设置页改造记录](plan/settings-redesign-2026-12-17.md)。
- 会话页「清稿」重构（2026-12-16~17）：沿用用户认可的方向 B「清稿」，把会话页做成安静现代的暖白阅读面——暖白画布/发丝边/白卡与苔绿、暖金低频语义色，无紫色、印章与老旧图标。新增共享贴纸 store `ui/src/sticker.ts`（key 仍为 `maharness-sticker`，内存缓存 + localStorage + `storage` 跨标签同步）与 `AssistantAvatar`：原版值班头像框 `HeroSticker` 的边框、旋转、crop 压缩、自选图片与恢复默认功能保持原样，换上自选贴纸时同一张 JPEG 同步成为对话助手头像并保留双击拍一拍。会话头改两行（标题 + 目录 N；在线状态 · 项目名），目录项编号、当前轮苔绿底、筛选、柔和 focus ring 与移动 Sheet；消息流拉开轮次留白，用户泡泡改浅白便笺、助手正文保持透明 15px/1.78；新增点阵过程摘要 `ActivitySummary`（最多 8 个真实步骤点，失败红/运行金/完成苔绿，保留 `activity-summary` 折叠契约与隐含“工具 3 次”文案）与展开后的白色步骤面板；输入台、运行条、目标进度、审批白卡、任务详情与空态「起笔页」统一精致化（手写问候、能力胶囊、01..06 建议卡，保留 `HeroSticker` 首屏）。顶栏与 `min-w-0` 通过 `chat-theme.css` 的 `:has(.chat-clear)` 精准命中，未改 `AppView.tsx` 复杂度；抽出 `MobileOutlineSheet` 保持函数行数基线。修正 390 resize 宽度残留、目录 label-in-name、压力用例线程高度、Biome 格式与复杂度门禁；`npm run check:quality` EXIT=0，UI 单测 24 文件 / 104 例通过，定向 E2E 40 例、全量 Playwright E2E **189 passed（4.6m）**，多视口截图与 axe 通过，见 `D:\\Temp\\chat-clear-acceptance-2026-12-17\\`。详见 [会话页改造记录](plan/chat-redesign-2026-12-16.md)。
- 文件页「资料阅览台」重构（2026-12-16）：主导航文件从“左栏列表 + 右栏大白框”改为左侧 272px 目录抽屉（卷宗式工作区卡、文件/Git 下划线页签、`/` 聚焦搜索与命中高亮/计数/清空、带导引线/大小/子项计数的文件树、Git「版本便签」）+ 右侧阅览台（文件签与工具托盘、折角稿纸空态、暖纸稿纸阅读、校样编辑、未保存离开保护、阅览脚注、全屏、嵌入模式 `MaterialViewer`），按内容区宽度 `< 900px` 切紧凑单栏/Sheet；新增 `files-view.ts`、`hooks/use-element-width.ts`、`components/files/*`，`FilesView.tsx` 667→342 行，`MaterialViewer` 默认模式与既有契约不变；不改后端 API/依赖/复杂度基线，无紫色/印章/老旧图标。修正拆分复杂度、文件按钮可访问名、E2E strict mode、Sheet 打开时 axe 扫描时机与 Biome 两个无障碍 error；`npm run check:quality` 全链通过，UI 单测 23 文件 / 101 例通过，新增 `files-view.spec.ts` E2E 4 例（连跑 8 例通过），全量 Playwright E2E **188 passed（4.8m；首跑 187/188 为本轮 Sheet 过渡时序，修复后全量复跑全过）**，四档截图见 `D:\Temp\files-acceptance-2026-12-16\`。详见 [文件页改造记录](plan/files-redesign-2026-12-16.md)。
- 自动化页「值守时刻表」重构（2026-12-16）：主导航自动化从「左栏通用新建 Card + 右栏列表 Card」改为页眉真实统计与「下一班」条 + 左侧值守时刻表（待确认置顶、已启用按 `nextDueAt` 排序，按触发类型显示时间牌，状态点 + 文字，主操作 + 更多菜单）+ 可展开执行履历时间线 + 空态模板签 + 右侧 sticky 起草台（01 做什么 / 02 何时开工 / 03 边界提示、值守单预览、缺失项提示、编辑态与聚焦）；拆出 `automation-view.ts` / `automation-form.ts` 纯函数与 `components/automations/*` 组件，`AutomationsView.tsx` 只做数据编排；不改后端 API/依赖/复杂度基线，无紫色/印章/老旧图标。修正模块拆分后的导入与复杂度、E2E 标题 testid 与 axe 对比度、768px 行内挤压（双栏/sticky 延至 `xl`、行三列延至 `lg`）及既有 E2E 约束；`npm run check:quality` 全链通过，UI 单测 22 文件 / 93 例通过，新增 `automations-view.spec.ts` 4 例，全量 Playwright E2E **184 passed**（首跑 183/184 为既有时序抖动，复跑全过），四档截图见 `D:\\Temp\\automations-acceptance-2026-12-16\\`。详见 [自动化页改造记录](plan/automations-redesign-2026-12-16.md)。
- 工作台「今日案头」重构（2026-12-16）：主导航工作台从同构卡片仪表盘改为日期刊头 + 焦点条「现在先做这一件」（逾期→今天→即将到来→未排期，支持换一件/执行/完成）+ 手账式待办分组（只显示非空组、逾期淡红边线、圆形完成、桌面 hover/focus 才露编辑、行内展开编辑、弱化新增输入）+ 右栏「等你点头」与「刚才的进展」+ 底栏项目脉搏/最近产物/暖纸金线笔记 + 默认收起的「系统体检」`<details>`；`WorkbenchView.tsx` 415→213 行，拆出 `components/workbench/*` 与纯函数 `workbench.ts`；不改后端 API/依赖/复杂度基线。修正了待办拆分超复杂度、E2E toast strict mode、双请求导致的加载骨架测试误判、axe 对比度与 label-in-name、768px 焦点条挤压、主题切换过渡时序及两处既有 E2E 约束。`npm run check:quality` 全链通过，UI 单测 21 文件 / 85 例通过，全量 Playwright E2E **180 passed**，四档截图见 `D:\\Temp\\workbench-acceptance-2026-12-16\\`。详见 [工作台改造记录](plan/workbench-redesign-2026-12-16.md)。
- 前端体验优化（2026-12-16）：借鉴 Kanna 的会话阅读理念但不复制其深色 IDE 外观，完成 P0/P1——助手活动步骤 ≥3 默认折叠（异常/失败/无正文自动展开，手动展开保留）；流式输入改为“排队补充”（沿用 `runsApi.supplement`，成功清空、失败保留草稿），停止按钮弹出“暂停任务 / 取消任务”菜单（Esc 仍立即停止）；任务托盘将运行条压成一行、详情默认收起，审批/确认卡片常驻可滚动区；新增按轮次派生的会话目录（桌面 Popover / 移动 Sheet、筛选、Alt+↑/↓、IntersectionObserver 当前项），统一搜索/目录/快捷键跳转落点（居中 + ResizeObserver 纠正 + 1.8s `data-landed` 金墨线），流式上滑时底部按钮显示“有新内容 · 回到运行中”；补充语义色与动效令牌及 reduced-motion 规则。门禁拆分重构未改复杂度基线；`check:quality` 全链通过（其中 `core/chat/index.ts` 的 `PRESENT_VIEW_RESIDENT` 无效三元 lint 修复单独提交 `b6483bd`），UI 单测 77 例、全量 Playwright E2E **174 passed**、真实 Spark 浏览器验收 `passed:true`（17 项 checks：Case A 多步文件与任务托盘、多轮目录跳转、Case B 排队补充与停止菜单）。证据与偏差见 [前端体验优化记录](plan/ui-experience-2026-12-16.md)。P2 侧栏跨会话注意力为可选批次，尚未启动。
- 内置工具 AI 易用性与稳定性优化（2026-12-16）：`present_view` 的 sources 支持模型可见 `tool_call_id`/`{name}`/字符串工具名回退并登记真实 run 双向别名；form 版式自动补 submit 动作、catalog 支持按 recipe 返回完整示例；新增 recipe 数据归一化、语义校验与错误人话化；`standard`/`full` 默认常驻 `present_view`（`PRESENT_VIEW_RESIDENT=0` 可回退）；`ToolDef` 增加 `usage`/`normalizeArgs`，`manage_tools search` 返回最小调用示例，`read_file` 兼容 `target_file/file_path/filePath/file`，grep 非法正则提示 `literal:true`，路径不存在给沙箱根与候选条目。同步修正 `stripToolRuntime` 防止钩子快照克隆函数字段回归；新增 `scripts/acceptance-genui.ts` 4 例，最终真实模型全量验收与门禁结果见 [AI 易用性方案](plan/ai-usability-2026-12-16.md) 第 7 节；内核预算按流程登记于 [ADR 0013](plan/adr/0013-kernel-tool-usability-budget.md)。

- 真实任务验收（2026-12-16）：`web-agent/scripts/acceptance-live.ts` 起真实 server + 真实 Spark，覆盖 21 条用户路径：第一轮 14 条（三档模式、文件/文档、审批批准/拒绝、越界写入、会话持久化、并行、记忆、工作项、自动化），第二轮 7 条（`scripts/acceptance-extra.ts`：web_search 走真实 Tavily、web_fetch 抓本地 HTTP 页、项目技能 `get_skill`→`write_file`、stdio MCP `echo` 真实往返、Playwright 浏览器打开并快照 JS 渲染页、`rules.json` 策略 deny 命中 `TOOL_PERMISSION` 且文件未生成、`AGENTS.md` 提示规则注入），21/21 通过。审批历史改为事件总线审计（不再扩大对话端口）；越界写入改为直接拒绝并明确回答；`ui/src/workspace-api.ts` 改从 `./http` 导入修掉 `workspacesApi` 循环 chunk 警告。质量门禁、单测、UI 构建与 162 条 UI E2E 全过；尚未覆盖视觉、租户、远程/信任部署与 MCP OAuth/HTTP。详见 [Agent 模式方案第 17 节](plan/agent-modes-2026-12-15.md)。

- Agent 三档模式（2026-12-15）：`minimal` / `standard` / `full` 预设与 `ResolvedAgentMode` 快照落地，`freehand`→`minimal`、`guided`→`standard` 保留兼容；Session 持久化 `agent_mode`，Run 记录 `agentMode` / `modeSnapshot` / `fullAccessAudit`。minimal 只暴露 shell，standard 保持现默认面，full 关闭 harness 层审批/只读/sandbox/敏感路径/插件开发/子代理只读限制，保留 OS/租户/远端鉴权。UI 增加输入框模式选择器与 full 风险面板，`eval:loop` 支持 `--mode` 并报告轮数、审批与首轮 token。方案与实施记录见 [Agent 模式方案](plan/agent-modes-2026-12-15.md)。

- 质量门禁恢复（2026-12-12）：Linux 专属 `auth` 用例改为平台无关根路径；复盘 E2E 对 `/api/workspaces` 返回 `[]` 且前端归一化；复杂度恶化 12 个文件全部拆回基线；`requestWorkspace` 对 session/project/fallback 统一复检，堵住修复前危险会话的文件入口。
- 工作区收口（2026-12-12）：schema v20→v21，v20 合并等价 `workspaces.path` 并建唯一索引，v21 增加项目会话分页索引；删除仍有会话的工作区默认 409，`force=1` 解绑后删除；危险根判定统一到 `server/workspace-path.ts`，登记/切换/文件入口均先 `realpath`；技能扫描改 LRU + realpath 去重，团队技能走 `.tenants/<tenant>`；技能导入默认 2000 文件 / 20MB，超限 413、取消 499；会话列表首屏 50 条分页并支持深链接单条补取，项目视图按 `workspaceId` 在服务端过滤，首屏定位到项目或点击历史项目会话会补拉该项目分页，快速切换工作区时以最后一次请求为准。UI 统一“工作区”命名。
- 项目身份与切换（2026-12-12）：`sessions.workspace_id`（schema v19）保留 `workspace` 兼容列；UI 按 id 过滤项目会话，团队 `.tenants` 子目录也能归属同一项目；文件入口优先按 id 解析项目路径。`/api/workspaces/switch` 改为 `setPersistent`，重启后保持；`GET /api/workspaces` 的 current 比较在 Windows 上大小写不敏感。
- 生成式 UI P1/P2（2026-12-10）：`present_view` 单工具 + 8 个 recipe；视图走 `messages.view_json`（schema v17）、`tool_result.view` SSE、刷新回放；聊天内支持本地排序/筛选/勾选、Tabs、文件树折叠、prompt 填输入框、open/copy/export、限流与 axe；内置浏览器 12/12 验收。发现率仍未达 40%，详见 [进展备忘](plan/genui-p2.1-status-2026-12-10.md)。
- 命令执行器恢复：本机 dsh-ops 的 Niubash 准备目录要求位于会话工作区外；在 `D:\\DEEPSEEK\\.dsh\\profiles\\desktop\\cordis.patch.yml` 的 `dsh-ops` 行配置 `bashPath: D:\\mingit\\bin\\bash.exe`，恢复 `ops_bash`。
- 清理旧规划文档与历史评测报告，统一文档引用；重新生成 `plugins-lock.json`，修复 `workbench` 插件完整性校验。
- 依赖安全基线：后端用 `overrides` 固定 `exceljs→uuid@11.1.1`、`pptxgenjs→image-size@2.1.0`；前端将 `shadcn` CLI 移至 `devDependencies`。`npm audit --omit=dev` 前后端均 0 漏洞。
- `plugin:validate` 支持无参数校验 `plugins/` 下全部插件，并保持单目录参数兼容。
- 浏览器回归固定单 worker，避免并行运行时社会调度用例的时序竞争；本地全量 133/133 通过。
- v0.2.0 架构收敛：`server/host/` 建立宿主服务边界（`container.ts` 装配、`ports.ts` 窄接口、`adapters/` 是唯一访问 core 的入口），`server/tests/boundary.spec.ts` 强制 server 不得直接 import core；`server/services/society/` 拆出 `policy` / `selection` / `health` / `snapshot` / `experiments` / `institutions` / `types`（入口 2,264→1,706 行）；`server/services/organization/` 拆出 `projections`（评分卡与福祉，入口 1,860→1,770 行）；`server/experience.ts` 拆出 `services/experience/facts`（事实账本、证据索引、定价、预算）与 `shared`（入口 1,639→1,077 行）；删除 `Store.MIGRATIONS` 与 `migration-lock.ts`，改为 `server/migrations/` 不可变 SQL + manifest checksum + `schema_migrations` 审计表，最低支持 v15。
- v4 五期迁移（ADR 0007–0011，提案见 [plan/architecture-v4.md](plan/architecture-v4.md)）：
  - 0 期：`scripts/check-complexity.mjs`（文件 400 行 / 函数 60 行 / 圈复杂度 15 / 导出 12，基线只降不升）与 `scripts/check-contracts.mjs`（`contracts/api.ts` 逐字生成 `ui/src/generated/contracts.ts`），`check:quality` 与 CI 同步接入。
  - 1 期：`server/run/`（`state` / `journal` / `usage` / `recovery` / `executor`），`run-service.ts` 1381→719 行改为门面；4 期收尾再抽 `run/{create,society,delegate}`，最终 **289 行**，公开签名不变。
  - 2 期：`server/http/`（`scope` / `sse` / `security` / `exec` / `chat-service`）承接传输工具，`routes/shared.ts` 506→18 行 barrel；Provider 编排下沉到 `server/usecases/`，`routes/providers.ts` 658→86 行只做协议与状态码；`layering.spec.ts` 用 AST 固化"路由不碰 services、用例不碰 express/core"。
  - 3 期：`contracts/api.ts` 成为唯一契约源（零 import），`ui/src/types.ts` 630→518 行改为 re-export 生成物；`contracts.spec.ts` 用真实 Store 载荷验证形状，`check:contracts` 字节比对防漂移。
  - 4 期：`server/store/ports.ts`（按聚合根收窄的仓储端口，`Pick<Store>` 推导）、`server/store/sqlite.ts`（SQLite 适配器与端口统计）、`server/store/write-queue.ts`（进程内单写者：串行可计数、`SQLITE_BUSY` 只重试一次），`RunRepository.transaction` 全部经单写者；SQL 按聚合根搬进 `server/store/sqlite/{providers,models,sessions,tenants}.ts`，`db.ts` 1784→1447 行只剩委托与装配；路由收口：`rules.ts` 411→190（`rules-support` + `rules-policy`）、`runs.ts` 423→210（`run-workspace` + `run-events`）、`organization.ts` 418→202（`organization-society` + `organization-governance`）、`index.ts` 356→241（`health.ts`）；`run/executor.ts` 361→**33**（`executor-start.ts` 109 / `executor-flow.ts` 158 / `executor-support.ts` 243，`executeRun` 只剩编排）；`check:coverage` 目标扩到 **21** 个文件（新增 `run/recovery`、`run/executor`/`-start`/`-flow`、`store/*`、`http/security`、`usecases/*`）。
- 社会语义：删除 `/100` 聚合健康分，改为带公式/分子分母/样本量的 `observations[]`；协作关系分只由人工复核事件写入；社会任务要求显式 `requiredCapabilities` 与 `needsWrite`。
- 体验复盘：评价标准可配置独立 reviewer；输出上限可借用总预算余量；默认复盘预算按完整复盘所需调整为 fast 8,000 / focused 14,000 / multi 16,000 token，并在截断时以加倍上限重试一次；`evals/experience-v2.ts` 用真实工具事实样本按通过率/裁决一致/证据有效/建议可用四项门禁验收。

## 验收与发布

> 下表混合 2026-11-23 复杂度收口轮与 2026-12-12 质量恢复轮；标“2026-12-12”的行为本轮复测。
> 用例数会随测试新增变化，以 `npm test` / `npm run test:security` / `npm run check:coverage` 的实际输出为准。

| 验收 | 结果 |
| --- | --- |
| 缓存与成本页「算力账房」重构（2026-12-18） | `check:quality` 全链 EXIT=0；UI 单测 24 文件 / 104 例通过；定向 E2E 7 passed + 设置页回归 39 passed；全量 E2E **216 passed（6.3m）**；1440 明暗 / 768 / 390 / 空态 / 错误与旧读数 / 清理确认 / 缓存空槽截图及 axe 通过 |
| 插件管理页「扩展工具墙」重构（2026-12-17~18） | `check:quality` 全链 EXIT=0；UI 单测 24 文件 / 104 例通过；定向 E2E 7 passed + `plugin-errors` 2 passed；全量 E2E **209 passed（6.2m）**；1440 明暗 / 蓝图 / 抽屉 / 搜索空态 / 空列表 / 768 / 390 截图及 axe 通过 |
| 运行记录页「运行检修台」重构（2026-12-17） | `check:quality` 全链 EXIT=0；UI 单测 24 文件 / 104 例通过；定向 E2E 42 passed；全量 E2E **202 passed（5.1m）**；1440 明暗 / 768 / 390 / 空态 / 复盘席 / 检视台截图及 axe 通过 |
| 设置页「工作间」重构（2026-12-17） | `check:quality` 全链 EXIT=0；UI 单测 24 文件 / 104 例通过；定向 E2E 39 passed；全量 E2E **197 passed（4.7m）**；1440 明暗 / 768 / 390 与七个分类截图及 axe 通过 |
| 会话页「清稿」重构（2026-12-17） | `check:quality` 全链 EXIT=0；UI 单测 24 文件 / 104 例通过；全量 E2E **189 passed (4.6m)**；1440 明暗 / 390 / 目录与自选头像联动截图及 axe 通过 |
| 文件页「资料阅览台」重构（2026-12-16） | `check:quality` 全链通过；UI 单测 23 文件 / 101 例通过；全量 E2E **188 passed (4.8m)**；1440 明暗 / 1024 紧凑 / 768 抽屉 / 390 截图与 axe 通过 |
| 自动化页「值守时刻表」重构（2026-12-16） | `check:quality` 全链通过；UI 单测 22 文件 / 93 例通过；全量 E2E **184 passed (4.6m)**；1440 明暗 / 768 / 390 截图与 axe 通过 |
| 工作台「今日案头」重构（2026-12-16） | `check:quality` 全链通过；UI 单测 21 文件 / 85 例通过；全量 E2E **180 passed (4.3m)**；1440 明暗 / 768 / 390 截图与 axe 通过 |
| 前端体验优化（2026-12-16） | `check:quality` 全链通过（lint / typecheck / boundaries / complexity / framework / contracts / coverage 21/21）；UI 单测 20 文件 / 77 例通过；全量 E2E **174 passed (4.2m)**；真实 Spark + 浏览器验收 `passed:true`（17 checks） |
| Agent 模式（2026-12-15） | `check:quality` 全链路通过；`npm test` 1,815 通过 / 2 跳过 / 0 失败；真实 Spark：minimal `MODE-MINIMAL-OK`、full `MODE-FULL-OK` 且越界写文件成功 |
| 双端类型检查与构建 | 通过（`npm run build`：ui:typecheck + ui:build + tsc） |
| 单测（2026-12-12） | **1637 通过、2 跳过、0 失败**（`npm test`，1639 个用例） |
| 数据库迁移（2026-12-12） | schema **20**；v18→v19 的 `sessions.workspace_id` 回填（含团队 `.tenants` 子目录）与 v19→v20 等价路径合并/唯一索引/删除保护测试通过；真实库 `db:verify` 无 checksum 不匹配 |
| 体验复盘 v2 真实模型 | 6/7，四项门禁通过（通过率 86%、裁决一致 86%、证据有效 100%、建议可用 100%） |
| 安全回归 | 402/402 |
| 产品自检 | 90/90 |
| 确定性回放 | 28/28（安全攻击阻断 4/4） |
| 优化回归 | 108/108 |
| 浏览器 E2E（2026-12-12） | **148/149**；唯一失败为 `bubble-menu.spec.ts` 的 `download.path: canceled`，已在 HEAD `2507c24` 复现，属 Playwright 1.63 环境既存问题 |
| 代码风格门禁（2026-12-12） | `biome check` error 0（warning 约 1,016，见质量审查报告） |
| 关键文件覆盖率 | **21/21 达标**（≥70%，逐文件 73.89%~100%，`npm run check:coverage`；`run/executor` 100%、`run/executor-start` 99.08%、`run/executor-flow` 100%、`run/recovery` 97.28%） |
| 分层边界 / 复杂度预算（2026-12-12） | `check:boundaries` 5/5；`check:complexity` 通过（**452 文件，基线 166**） |
| 契约单一来源 | `check:contracts` 通过（字节比对） |
| 前端单测（2026-12-12） | 44/44（`npm --prefix ui run test`） |
| 生产依赖审计 | 前后端均 0 漏洞（`npm audit --omit=dev`）；UI dev 依赖 minimatch 已升至 11.0.9 |
| 插件清单 | 2 个插件 manifest 通过；插件锁通过 |
| 技能锁 / 技能路由 | 通过，5/5 |
| 威胁模型 / 文档事实 | 通过（24 个引用文件 / 11 个安全 spec / 6 个契约字段） |

v0.2.0 已发布并打 tag；发布门禁仍以 [发布清单](plan/release-checklist.md) 为准：双 workflow（quality + e2e）必须全绿，版本号与 CHANGELOG 一致。后续提交需重新跑完整验收并确认远端 Actions 结果。

## 相关文档

- [缓存与成本页「算力账房」改造记录](plan/stats-redesign-2026-12-18.md) · [插件管理页「扩展工具墙」改造记录](plan/plugins-redesign-2026-12-17.md) · [运行记录页「运行检修台」改造记录](plan/runs-redesign-2026-12-17.md) · [设置页「工作间」改造记录](plan/settings-redesign-2026-12-17.md) · [会话页「清稿」改造记录](plan/chat-redesign-2026-12-16.md) · [文件页「资料阅览台」改造记录](plan/files-redesign-2026-12-16.md) · [自动化页「值守时刻表」改造记录](plan/automations-redesign-2026-12-16.md) · [工作台「今日案头」改造记录](plan/workbench-redesign-2026-12-16.md) · [前端体验优化记录](plan/ui-experience-2026-12-16.md)
- [四批优化验收汇总](web-agent/evals/acceptance/optimization-closeout/summary.json)
- [生成式 UI P2.1 进展备忘](plan/genui-p2.1-status-2026-12-10.md) · [路线](plan/generative-ui-v1.md) · [常驻 ADR](plan/genui-tool-surface-adr.md)
- [AI 社会验收证据](web-agent/docs/AI-SOCIETY-ACCEPTANCE.md)
- [开发环境与测试说明](web-agent/docs/DEVELOPMENT.md)
- [架构文档](web-agent/docs/ARCHITECTURE.md)
