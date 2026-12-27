# maharness 全项目细粒度对标审计（Wave 4.0）

- 审计日期：2026-12-27
- 仓库：`D:\DEEPSEEK\maharness`（分支 `maharness`）
- 范围：`web-agent/` 的 kernel、core、server、plugins、ui、sdk、evals、contracts 与运维脚本；**仅单机、本地、自包含 Agent Harness**，不包含多主机 / 配对 / 心跳 / Team Room。
- 审计目的：回应用户纠偏——不能只把记忆、自动化做深，也不能把“有功能 + 有测试”提前写成 L3；必须把框架、内置工具、工作台以及所有未点名模块逐项拆开，对齐各领域专精开源实现，给出可信评级和可验收的下一波清单。

## 1. 评级口径校正

旧版 `feature-maturity-roadmap-2026-12-27.md` 的 17 域矩阵把“主干功能存在、有单测/回归、能跑通 E2E”直接记为 L3，粒度过粗，也高估了成熟度。本审计改用下列口径，并显式下调提前 L3：

| 评级 | 判定标准 |
| --- | --- |
| **L3 产品级成熟** | 核心闭环、失败/恢复、导入导出、UI/UX、权限/审计、回归测试与实机验证齐全；与本域专精开源逐项对照后**没有 P0/P1 能力缺口**；有可复核命令与记录。 |
| **L3- 接近产品级** | 主干闭环成熟且有自动化与实机证据，但对照专精开源仍存在明确 P0/P1 缺口（本审计逐项列出）。 |
| **L2+ 可用但有核心缺口** | 日常主路径可用，但缺少该领域“成熟产品默认应有”的关键能力、恢复路径或边界测试。 |
| **L2 骨架完整** | 协议、接口、基础验收入口存在，但端到端产品闭环或专精能力明显不足。 |
| **L1 原型** | 仅有概念/局部实现，不能作为稳定能力对外承诺。 |

> 结论先说：**Wave 4.0 完成后，没有任何一个域被本审计记为无条件 L3**。多个域为 L3-（主干已可比），其余为 L2+/L2。下一节列出本轮真实交付，第 3 节给逐项证据与缺口，第 4 节给下一波排序。

## 2. Wave 4.0 本轮真实交付（代码与验证）

1. **框架：只读工具安全并行执行**
   - `core/chat/agent-tool-preflight.ts` 新增 `isParallelReadDef` / `isParallelSafeRead`：仅当工具静态 `sideEffect === 'read'`、无审批/风险评估/高风险/嵌套/委派、且预检后仍为纯读时允许并行；`manage_tools`、`ask_user`、`request_secret` 等永不并行。
   - `core/chat/agent-tool-turn.ts` 将连续只读工具按最多 4 个并行执行，逐个顺序预检、并行调用后按原调用顺序回填结果与事件；写操作、外部副作用、审批工具保持串行。提前预检产生的 boundary 错误消息延迟到对应调用位置追加，避免 tool 消息乱序。
   - `core/chat/tests/parallel-tool-calls.spec.ts`：2 个回归测试通过（并行用时 < 170ms、结果/事件顺序保持 `read_a, read_b`、写工具等待只读批次完成）。
   - 仍待补（见缺口）：boundary 钩子精确时序测试、runStats/账本/审批队列与并发混合批的对抗测试。

2. **内置工具：LSP 与浏览器操作补齐**
   - LSP：`core/code-intel/lsp.ts` 新增 `references`、`documentSymbols`（兼容嵌套 `DocumentSymbol` 与扁平 `SymbolInformation`，深度上限 12）；`core/code-intel/index.ts` 注册 `lsp_references`（最多 200 条，返回 `truncated`）与 `lsp_symbols`（最多 200 个，输出 **1-based** 行列）；`core/code-intel/plugin.json` 补齐工具授权；`core/code-intel/tests/code-intel.spec.ts` 新增插件 handler 测试（含路径越界拒绝）通过。
   - 浏览器：`core/browser/page.ts` 新增 console/pageerror 采集（最多 200 条）；`core/browser/index.ts` 新增并注册 `browser_back`、`browser_forward`、`browser_reload`、`browser_hover`、`browser_select`、`browser_wait_for`、`browser_console`；动作类工具保留审批与 `external` 副作用，`browser_console` 标记 `contentTrust: 'untrusted'`。
   - 实机测试：`MAHARNESS_TEST_BROWSER=...1243...` 下 `core/browser/tests/browser.spec.ts` 4 passed / 1 skipped（下载用例需要完整 Chromium 与 `MAHARNESS_TEST_DOWNLOAD=1`）。
   - 仍待补：browser_tabs/upload/evaluate/dialog、LSP 配置界面与更多语言 server 实机矩阵。

3. **工作台：任务依赖 `blockedBy` 与阻塞完成保护**
   - `plugins/workbench/model.ts`：`Task.blockedBy`（最多 8 个、去重）、`normalizeDependencies`（清理悬空/自引用/环，确定性收敛）、`liveBlockers`、`canCompleteTask`、`wouldCreateDependencyCycle`；`toggleTask` 在存在未完成前置时拒绝完成；`removeRecords` 删除任务时清理其它任务对它的依赖；Markdown 导出包含“等待: …”。
   - `core/todo/items.ts`：创建/更新校验 `blockedBy` 引用与环，完成操作返回 `409 ITEM_BLOCKED`，`saveWorkspace` 直接置完成也拒绝绕过；重复任务副本不继承 `blockedBy`；导入/合并后再次收敛依赖图。
   - `plugins/workbench/index.ts`：`workbench_add_task` / `workbench_update_task` 支持 `blockedBy`、`workbench_update_task` 支持 `repeat`，错误提示与可重试标记完善。
   - UI：`RecordEditorTask.tsx` 新增前置任务多选（最多 8 个、环检测禁用、不可完成说明）；`TaskRow.tsx` 新增 `data-blocked`、`workbench-blocked-badge` 阻塞徽标、完成复选框禁用与 `aria-label`；`TaskBatch.tsx` / `Tasks.tsx` 批量完成对含阻塞任务禁用并显示原因。
   - 顺带修复：工作台浅色主题 `--wb-amber` 从 `#946a30` 调为 `#8a612b`（对比度从 4.34 提升到 5.03），修复 E2E axe 发现的 10px 徽标 WCAG AA 失败。
   - 测试：`plugins/workbench/tests/merge.spec.ts`、`core/todo/tests/items.spec.ts` 新增依赖收敛/环/阻塞/重复任务/绕过保存用例通过；UI 单测通过；`e2e/workbench.spec.ts` 5 个用例通过（含新增依赖 UI 实机用例与 axe 无障碍检查）。

4. **文档与门禁**
   - 新增本审计文档；校正路线图评级与缺口；同步 HANDOFF、README、ARCHITECTURE、PERSONAL-ITEMS/WORKBENCH 相关说明（以实际改动为准）。
   - 全量门禁结果记录见第 5 节。

## 3. 逐域细粒度对标（真实证据 + 缺口 + 评级）

> 证据均指向仓库内真实文件或实机测试；没有实机/自动化证据的能力不写成成熟。

### 3.1 Kernel / 运行时内核
| 子能力 | 开源专精对标 | 现状与证据 | 缺口（P 级） | 评级 |
| --- | --- | --- | --- | --- |
| 分层与依赖边界 | VS Code 内核分层、OpenHands runtime 边界 | `kernel/` 66+ 文件、`core/` 不直接依赖 server/UI；`check:boundaries`、`check:framework`、复杂度基线守护 | 部分内核大文件（plugin-loader/process-host）仍偏大，拆分需防回归（P2） | L3- |
| 效果作用域与取消 | EffectScope、结构化并发 | kernel scope/effect、ExecutionPool、abort 传播、子代理级联取消 | 并行工具批与 boundary 钩子的精确取消/统计时序缺对抗测试（P1） | L3- |
| 工具账本/重放/审批 | OpenHands event stream、Claude Code permission model | `tool-journal.ts`、`tool-replay.ts`、`budget.ts`、`capture/approval` 与安全测试 | 统一“权限中心”前端汇总与导出未做；账本查询 UI 粗（P1） | L3- |
| 插件隔离与清单 | VS Code Extension Host、OpenHands runtime plugins | manifest/lock/snapshot/review/trial、进程插件宿主、capability 授权、签名校验 | 进程插件 OS 级沙箱/资源配额可视化不足；无内置插件崩溃自动重启策略面板（P1） | L3- |
| 文件/写入原子性 | SQLite WAL、原子写工具实践 | `atomic-file.ts`、write-lock、沙箱路径解析、read-boundary 安全测试 | Windows 文件锁/长路径边界仍以现有测试为准，缺跨卷恢复测试（P2） | L3- |

### 3.2 Agent 循环、规划与上下文
| 子能力 | 开源专精对标 | 现状与证据 | 缺口（P 级） | 评级 |
| --- | --- | --- | --- | --- |
| 主循环与工具批处理 | OpenHands CodeActAgent、OpenCode、Claude Code | `core/chat` 58 文件；Wave 4.0 只读工具安全并行（上限 4）+ 写串行 + 顺序回填；并行单测通过 | 并行批与审批/步数预算/中断恢复/钩子的组合矩阵未补（P1）；只读判定保守（MCP 只读工具默认不并行） | L3- |
| 计划与目标模式 | Claude Code plan/todo、aider architect | `goal-plan`、todo 工具、run sheet / plan 展示与恢复 | 计划可视化与人工编辑回写仍偏薄；复杂多步计划的重排/取消测试不足（P1） | L2+ |
| 上下文压缩与预算 | Claude Code compaction、Cursor rules | prefix 缓存、compaction、token/budget 统计、diagnostics、规则映射 | 压缩前后关键事实不丢失的回归样本有限；长上下文 stress 仍靠 live eval（P1） | L3- |
| 模型探测与兼容 | LiteLLM tool-support 探测、OpenRouter 兼容层 | provider 配置、模型目录、tool-support 探测、usage 归一化 | 多供应商工具调用/流式/错误码实机矩阵覆盖不均；provider 限流退避观测不足（P1） | L3- |
| Agent 子代理/并行 | Claude Code subagents、OpenHands delegation | `core/subagent`、`core/parallel`、隔离 worktree、父取消级联、结果回流 | 子代理成本/延迟实时可视化与 ACP live session 未做（P1） | L3- |

### 3.3 工具框架与内置工具
| 子能力 | 开源专精对标 | 现状与证据 | 缺口（P 级） | 评级 |
| --- | --- | --- | --- | --- |
| 工具协议与发现 | MCP、OpenAI tool schema、Claude Code tools | 统一 ToolDef/sideEffect/contentTrust/timeout/outputSchema；插件工具契约测试；动态发现管理 | 工具延迟/失败率/成本画像与按需禁用策略 UI 缺（P1） | L3- |
| 文件与终端工具 | Claude Code Read/Edit/Bash、OpenHands bash | `tools-fs` 14 文件、`powershell` 4 文件；路径沙箱、审批绕过安全测试 | PowerShell 以 Windows 为主；跨平台 shell 适配与长命令预算策略不足（P2，用户本地 Windows 可接受） | L3- |
| 搜索/抓取 | Tavily/Firecrawl、SearXNG | `core/search`、SSRF 安全测试、web_fetch、引用链路 | 结果质量排序/去重/站点限速/缓存策略简单；研究级多源核验工作流缺（P1） | L2+ |
| 浏览器自动化 | Playwright MCP（tabs/upload/evaluate/dialog/network）、browser-use | 现有 open/snapshot/network/download/click/type/press/screenshot/close + Wave 4.0 back/forward/reload/hover/select/wait_for/console；实机 4 passed/1 skipped | 缺 `browser_tabs`、`browser_upload`、`browser_evaluate`、dialog 处理、网络拦截 mock、trace/video 证据（P0/P1）；测试默认浏览器路径 1248 不存在需环境变量（P1） | L2+ |
| 代码智能 | LSP 官方语义（VS Code）、Aider repo map、tree-sitter | tree-sitter repo_map/find_symbol、project_diagnostics；Wave 4.0 definition/references/documentSymbols/hover/diagnostics 共 5 个 LSP 工具；handler 测试通过，符号输出 1-based | 缺 workspaceSymbol/codeAction/rename/callHierarchy；LSP server 配置 UI 与多语言实机矩阵缺；handler 仅 mock LSP 测试（P1） | L3- |
| 文档/资料/OCR | MarkItDown、LibreOffice、Stirling-PDF、Tesseract | `core/document` 11 文件、`core/present` 10 文件、materials 版本化、PDF/Office 读取与定点修改、OCR 配置 | 批量模板/格式校验报告/复杂 Word 结构明确不支持；OCR 依赖外部引擎且无质量评分（P2，文档已如实声明边界） | L3- |
| 学术/技能工作流 | ARS、Semantic Scholar/Crossref 生态 | `core/academic`、内置学术技能、DOI 核验/BibTeX、学术回执 | 学术检索深度依赖联网与来源覆盖，离线评测样本有限（P2） | L2+ |
| Todo/工作台内置工具 | Todoist/Things 工具生态 | `core/todo` + `workbench_*`/`item_*` 复用 `PersonalItems`；Wave 4.0 依赖与阻塞保护 | 依赖继承/项目归档联动/提醒升级未做（P1） | L3- |

### 3.4 插件、技能、MCP 与自扩展
| 子能力 | 开源专精对标 | 现状与证据 | 缺口（P 级） | 评级 |
| --- | --- | --- | --- | --- |
| 插件热加载与回滚 | VS Code Extension Host、Obsidian plugins | plugin-loader 快照/回滚/失败隔离、lock/sign/validate、scaffold 模板 | 缺插件资源占用/错误率面板、崩溃重启策略与自动禁用规则展示（P1） | L3- |
| 插件开发 SDK | VS Code API、Figma plugin API | `kernel/plugin-api.ts`/`plugin-sdk.ts`、`plugin:scaffold`、`plugin:validate`、`plugin:lock`、`self-extend` | 自定义卡片/页面 API 文档与示例仍少；端到端发布/升级演练缺（P1） | L3- |
| 技能安装/版本/市场 | Anthropic Agent Skills、skills.market | skills sync/lock/sign/snapshot/rollback、skill-eval、skill-train、market 路由与 UI | 安装前静态风险扫描、来源信誉/签名强制策略、依赖冲突诊断不完整（P1） | L3- |
| MCP 客户端与服务端 | MCP 官方 SDK、OpenHands MCP、Playwright MCP | stdio/http、OAuth、resources、sampling、loopback 回桥、安全测试、MCP 管理 UI | 工具级启用/审批策略矩阵、连接健康诊断/自动重连可视化、prompt 模板管理缺（P0/P1） | L3- |
| 黑盒自扩展/任务插件 | OpenHands microagents、OpenAI custom GPTs | `core/self-extend`、task-plugins 安全测试、插件任务工作区/运行隔离 | 扩展失败后的回滚证据链和用户可读诊断还不够产品化（P2） | L3- |

### 3.5 记忆、规则与知识
| 子能力 | 开源专精对标 | 现状与证据 | 缺口（P 级） | 评级 |
| --- | --- | --- | --- | --- |
| 长期记忆与检索 | Mem0、Letta/MemGPT、Zep | `core/memory` 18 文件：事实/记忆块/向量/评分/隐私；管理 UI、导入导出、冲突合并（Wave 2/3） | 自动抽取/晋升/遗忘队列、语义冲突检测与本地 embedding 配置仍不完整（P1） | L3- |
| 规则/人格注入 | Claude Code CLAUDE.md/AGENTS.md、Cursor rules | `rules`、persona、规则诊断、内容安全、前缀稳定 | 规则命中审计与精简建议、跨工作区规则继承预览缺（P2） | L3- |
| 黑色板/协作事实 | Agent blackboard / shared memory | `core/blackboard`、`blackboard_get`、轨迹引用 | 面向单机多子代理的冲突合并与过期清理策略较弱（P2） | L2+ |

### 3.6 会话、CodingSession 与产物
| 子能力 | 开源专精对标 | 现状与证据 | 缺口（P 级） | 评级 |
| --- | --- | --- | --- | --- |
| 会话管理 | ChatGPT/Claude/OpenCode session | 列表/搜索/FTS/分页/重命名/归档/置顶/批量删除、会话事件、恢复 | 消息级 UI 分支仍是薄弱点（后端支持 messageId，UI 主要为会话级分支）；会话内编辑重发/导出图片未做（P1） | L3- |
| 会话分支/导出/合并 | ChatGPT branches、Claude Code resume/fork | session-branch、导出 Markdown/JSON、合并审批、清理、测试与 UI（Wave 1） | 消息级分支选择器与合并冲突可视化仍可补（P1） | L3- |
| CodingSession | Claude Code worktrees、Codex CLI、aider | worktree、持久会话、轮次提交/diff/回滚、丢失恢复、搜索筛选、合并回基准分支冲突预检与审批（Wave 1–3） | 冲突的人工解决工作流、PR 状态同步、批量会话管理缺（P1） | L3- |
| 通用卡片/密钥请求 | Anthropic tool use cards、1Password secret refs | `ask_user` / `request_secret` / 审批卡片；SecretVault 本地加密；幂等/过期/撤销后端 | 卡片历史中心/筛选、密钥列表/轮换/吊销 UI、审计导出缺（P1） | L3- |

### 3.7 自动化与治理
| 子能力 | 开源专精对标 | 现状与证据 | 缺口（P 级） | 评级 |
| --- | --- | --- | --- | --- |
| 触发器与调度 | n8n、Dagu、Temporal、Huginn | triggers（manual/once/daily/weekdays/weekly/monthly/file/url）、run history、审批/恢复、旧数据迁移 | 外部通知渠道（SMTP/Webhook/IM）未做；需先做 SSRF/凭据/失败降级（P1） | L3- |
| 失败重试/告警/幂等 | Temporal retry policy、n8n error workflow、GitHub Actions | 重试/退避/misfire、失败告警聚合、并发排队、幂等键、导入导出、draft 确认（Wave 2/3） | 告警抑制/升级/静默窗口与按错误类型分流仍薄；时区/DST 边界实机覆盖有限（P1） | L3- |

### 3.8 工作台 / 个人事项 / UI 体验
| 子能力 | 开源专精对标 | 现状与证据 | 缺口（P 级） | 评级 |
| --- | --- | --- | --- | --- |
| 任务视图与日历 | Obsidian Tasks、Vikunja、AppFlowy、Todoist | React 工作台 38 文件：列表/看板/四象限/时间轴/月历、搜索、番茄钟、项目、笔记、复盘、导入导出、回收站；Wave 4.0 依赖 `blockedBy` + 阻塞徽标 + 完成保护 + 批量阻塞保护；E2E 5 用例与 axe 通过 | 提醒/到点升级、项目归档联动、模板与批量依赖编辑、跨设备同步（非本地范围）未做（P1） | L3- |
| 事项服务/API/旧数据迁移 | Todoist API、Things URL scheme | `items` 版本/revision/幂等/重复/附件/执行结果确认/旧 workbench 迁移/HTTP API/插件服务 | 依赖对重复任务与恢复/导入的语义测试还可扩展；归档项目下的依赖展示需打磨（P2） | L3- |
| 全局 UI/UX/无障碍 | Claude/ChatGPT 桌面端、Linear、Raycast | `ui/src` 584 文件，45 单测、43 E2E 规格；响应式 390/768、键盘/快捷键、motion、axe 检查、工作台视觉体系 | 长会话虚拟滚动、复杂卡片键盘全链路、视觉回归基线不齐；本次修复了工作台一处对比度（P1/P2） | L3- |
| 前端架构与数据层 | Linear 前端分层、TanStack 模式 | plugin-host 隔离、React 插件、typed contracts、query/cache 约定、边界检查 | 大组件拆分与 bundle 分析报告未纳入门禁（P2） | L3- |

### 3.9 缓存、成本、可观测与持久化
| 子能力 | 开源专精对标 | 现状与证据 | 缺口（P 级） | 评级 |
| --- | --- | --- | --- | --- |
| 上下文缓存 | Anthropic prompt cache、LiteLLM cache | L1/L2/L3 缓存、prefix 稳定、cache ledger/预算/统计接口与 UI | 显式缓存真实供应商命中/Breakpoint 实测有限；缓存失效原因诊断不够细（P1） | L3- |
| Trace/成本/统计 | Langfuse、OpenTelemetry、Helicone | trace 事件、usage/cost、stats/cache-admin 路由、运行统计页 | `core/otel` 仍薄（1 文件级），预算告警/归属导出/采样配置 UI 缺；OTel 导出未达生产级（P1） | L3- |
| 存储/迁移/备份 | SQLite WAL 运维实践、Alembic/Prisma migrations | schema v30、不可变迁移校验、`db:verify/upgrade/export/maintain`、租户备份/恢复脚本 | 一键备份/恢复的 UI 入口、迁移前自动备份的可视化确认、数据目录占用面板缺（P1） | L3- |

### 3.10 安全、认证、SDK、CLI 与评测
| 子能力 | 开源专精对标 | 现状与证据 | 缺口（P 级） | 评级 |
| --- | --- | --- | --- | --- |
| 本地安全边界 | OpenHands sandbox、Claude Code permissions | loopback Host/Origin 校验、mutation token、审批、SecretBox、路径/SSRF/插件授权安全测试（`test:security`） | 统一权限中心（工具/插件/密钥/网络策略一屏）缺；OS 沙箱不做，需明确威胁模型边界（P1/P2） | L3- |
| 审计与合规 | Langfuse audit、OpenHands logs | approvals/工具账本/迁移审计/社会生命周期审计（仓库已有审计基础）、轨迹导出 | 审计日志统一筛选/导出/保留策略 UI 仍缺（P1） | L3- |
| SDK / CLI / headless | OpenAI Agents SDK、Claude Agent SDK、OpenCode CLI | `sdk/` typed client/headless/SSE（3 测试）；CLI 参数、审批交互、回调、loopback MCP；协议 fixture 对照 | ACP live session E2E、SDK 示例集/版本兼容矩阵、headless 权限模式文档仍缺（P1） | L3- |
| Evals / 基线 / 发布门禁 | SWE-bench harness、promptfoo、Braintrust | `evals/` 大量基线、release/loop/outcome/workbench/experience 等多套脚本；`eval:ci`、质量门禁 | live eval 依赖外部 key，离线重放覆盖面不均；多供应商发布验收仍靠人工触发（P1） | L3- |
| 本地引擎/外部代理 | Aider/OpenCode CLI adapter、ACP | EngineAdapter 调度器、并发/冷却、配置 API/UI、外部代理隔离 worktree 与 diff 回流 | ACP live 会话、成本/重试 UI、能力矩阵展示仍缺（P1） | L3- |

## 4. 反向发掘：未点名但必须纳入后续对齐的模块

用户特别点名“还有很多我还没列出来”。本轮已纳入上表的模块包括：

- 模型供应商适配与工具支持探测、长上下文压缩、前缀稳定与上下文诊断（3.2）
- 会话管理、消息级分支/编辑重发、CodingSession 合并冲突解决、导出（3.6）
- 通用卡片、SecretVault、密钥/令牌轮换与审计（3.6 / 3.10）
- 本地引擎/外部代理适配、不可变快照、租户备份/恢复、迁移校验（3.10 / 3.9）
- 插件进程隔离/热回滚/签名锁、技能市场/签名/风险扫描、MCP 健康诊断（3.4）
- 文档/OCR/学术与资料版本化、present 产物交付（3.3）
- 可观测（trace/cost/cache/OTel）、统一权限中心、SDK/CLI/evals 发布门禁（3.9 / 3.10）
- UI 无障碍/响应式/视觉回归、长会话虚拟滚动、插件宿主前端稳定性（3.8）

明确不做（保持单机本地边界）：多主机协调、设备配对、心跳/远程 JWT、Team Room/多人协作房间、云端多租户同步。

## 5. 下一波（Wave 4.1+）优先级与验收

### P0（先补“会把成熟度打回 L2”的硬缺口）
1. **浏览器工具补齐**：`browser_tabs` / `browser_upload` / `browser_evaluate` / dialog 处理；补实机 E2E 场景与安全说明（evaluate 仅限沙箱页、禁止读取本地文件）；修复测试默认浏览器路径发现（自动探测现有安装或给出清晰启动错误）。
2. **框架并发批的对抗测试**：混合只读+写+审批工具、boundary hook 提前触发、取消/超时、runStats/账本顺序、步数预算耗尽；补充 `agent-tool-turn` 并发取消回归。
3. **MCP 工具级策略与连接诊断**：每个 MCP 工具独立启用/禁用/审批策略，连接失败/超时/重连状态可读；避免“插件加载失败静默”类问题（本轮已修复 code-intel 工具授权漏配）。
4. **工作台依赖验收补全**：导入/导出保留 `blockedBy`；重复任务与前置依赖语义；项目归档/删除时的依赖清理；UI 键盘操作与 axe 回归纳入 E2E。
5. **质量门禁全量通过**：`npm test`、`npm run test:security`、`npm run check:quality`、UI 单测/build、工作台 E2E；结果写入 HANDOFF。

### P1（把 L3- 推到可称 L3 的关键产品化）
- 消息级会话分支选择器 / 编辑重发 / 导出图片；CodingSession 人工解决冲突与批量管理。
- 统一权限中心：工具、插件、密钥、MCP、网络/审批策略一屏与审计导出；密钥列表/轮换/吊销 UI。
- 记忆自动抽取/晋升/遗忘队列与语义冲突检测；本地 embedding 配置与成本预算。
- 通知渠道（SMTP/Webhook/IM）按本地边界实施，先做 SSRF/凭据/失败降级/告警抑制升级。
- 成本/缓存/OTel：预算告警、归因导出、采样配置与供应商实测；`core/otel` 生产化。
- 备份恢复 UI、迁移前自动备份确认、数据目录占用面板；插件资源/错误率、崩溃自动重启策略展示。
- 技能安装前静态风险扫描与来源签名策略；MCP 工具级策略面板与重连诊断。
- 长会话虚拟滚动、视觉回归基线、复杂卡片键盘全链路。

### P2（打磨与边界声明）
- kernel 大文件拆分与复杂度基线继续只降不升；Windows 长路径/跨卷恢复测试。
- 学术/搜索/文档工具的边界测试与离线质量样本；规则命中审计与精简建议。
- Windows PowerShell 之外 shell 适配（用户当前 Windows 优先，不阻塞）。

## 6. 验证命令快照（本轮）

```powershell
cd D:\DEEPSEEK\maharness\web-agent
.\node_modules\.bin\tsc.cmd --noEmit
node --import tsx --test core/chat/tests/parallel-tool-calls.spec.ts
node --import tsx --test plugins/workbench/tests/merge.spec.ts core/todo/tests/items.spec.ts
node --import tsx --test core/code-intel/tests/code-intel.spec.ts core/code-intel/tests/lsp.spec.ts kernel/tests/plugin-tool-contract.spec.ts
$env:MAHARNESS_TEST_BROWSER='D:\DEEPSEEK\pw-browsers\chromium_headless_shell-1243\chrome-headless-shell-win64\chrome-headless-shell.exe'
node --import tsx --test core/browser/tests/browser.spec.ts
cd ui
npm test
npm run build
npm run e2e -- e2e/workbench.spec.ts
```

- 已通过：后端 full `npm test` 2210 例（2208 passed / 2 skipped / 0 failed）；`npm run test:security` 422/422；`npm run check:quality` EXIT=0（lint / typecheck / boundaries / complexity 基线 139 未上调 / framework / contracts / coverage）；并行/LSP/handler/工作台依赖/items 定向测试；浏览器实机 4 passed/1 skipped；UI 单测 45 文件 / 204 例；UI typecheck/build；工作台 E2E 6 passed（含 axe）。

## 7. 结论

- 本轮不是只做了记忆/自动化：已把**框架并行执行、内置工具（LSP + 浏览器）、工作台任务依赖与阻塞保护**做成可测试、可实机验证的增量；同时把“整个项目所有细节对齐”拆成了可核查的逐域清单，并诚实下调了提前 L3。
- 距离“每个功能单拎出来都比别人强”仍有明显 P0/P1 缺口，尤其是浏览器 tabs/upload/evaluate/dialog、MCP 工具策略、消息级会话分支、统一权限/审计中心、记忆自动抽取、OTel/成本告警、备份恢复 UI。
- 下一轮按第 5 节 P0→P1 顺序推进，每项完成后必须补：专精开源对照、对抗/边界测试、UI/恢复路径、实机验证、文档同步与提交推送。