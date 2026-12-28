# maharness 全项目细粒度对标审计（Wave 4.0 → Wave 4.1 P0 收口）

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

> 结论先说：**Wave 5.7 完成后，浏览器自动化（网络 mock / trace / video 证据 + 完整 Chromium 下载实机）与代码智能（LSP workspaceSymbol/codeAction/rename/callHierarchy + 服务器配置 UI + 真实 TypeScript/Python 握手与操作实测）两个 P1 域已清零并升级为 L3；Wave 4.1 P0 的浏览器扩展、MCP 工具策略与诊断、并行对抗矩阵、工作台依赖导入导出均已落地验证；其余模块仍按第 3 节逐项保留 P1/P2 缺口，不提前评为无条件 L3**。多个域为 L3/L3-（主干已可比），其余为 L2+/L2。第 3 节给逐项证据与缺口，第 4 节给后续排序。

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

## 2.1 Wave 4.1 P0 本轮真实交付（2026-12-27 续批）

1. **框架并行对抗矩阵**
   - `core/chat/tests/parallel-adversarial.spec.ts` 新增 7 例通过：混合只读+写+审批串行边界、boundary hook 预检先于批内 handler 且拦截项按原序回填（含 `onCheckpoint` 历史顺序）、批内 abort 不执行后续写工具并抛 `TaskStoppedError`、读超时快慢混合不拖慢批次、账本/finish 顺序/工具结果统计按调用序收敛、`maxTurns=2` 最后一轮禁工具不执行新调用、6 个只读分两批且并发峰值不超过 `MAX_PARALLEL_READ_TOOLS=4`。
   - 复杂度收口：并行模块无新增基线超标，`check:complexity` 139 文件基线未上调。

2. **浏览器扩展工具与路径发现**
   - `core/browser/page.ts`：自动探测 Chromium（显式配置/环境变量 → Playwright 缓存 → 友邻 `pw-browsers` → 系统 Chrome/Edge → PATH，不绑定固定版本），未找到时给出中文配置指引；新增 dialog/pageerror/console/response 观测（dialog 记录上限 50、默认自动 dismiss），新标签页共享会话缓冲并复用 `attachPageObservers`。
   - 新文件 `core/browser/extended.ts` 注册 4 工具：`browser_tabs`（list 免审批，switch/open/close 审批，最多 20 个、保留最后一个标签页）、`browser_upload`（审批+external，仅沙箱非敏感文件，单文件 ≤25MB/总 ≤100MB/≤10 个）、`browser_evaluate`（审批+external+untrusted，仅 http/https/about:blank，拒绝本地/内部协议，脚本 ≤20000、结果 ≤8000 字符）、`browser_dialog`（list/clear 免审批，set_policy 审批，支持 accept + promptText）。
   - `browser_close` 同时关闭 context 与 browser 进程；`core/browser/plugin.json` 工具能力清单补齐 20 个工具。
   - 实机验证：`browser-extended.spec.ts` 2 passed（真实 headless shell 跑 tabs/upload/evaluate/dialog + 路径发现）；`browser.spec.ts` 4 passed / 1 skipped（下载需完整 Chromium 与 `MAHARNESS_TEST_DOWNLOAD=1`）。

3. **MCP 工具级策略与连接诊断**
   - `core/mcp/tool-policy.ts`：`McpToolPolicy` / `McpToolState` 与 `resolveMcpToolPolicy` 实现精确工具名 > 通配 `*` > server 级默认的字段级继承，默认 enabled=true、approval 跟随 server；`approvalGateReason` 统一审批原因。
   - `core/mcp/tool-adapter.ts`：`planMcpTools` 统一处理 allowlist、工具级禁用、`mcp_<server>_<tool>` 重名冲突，生成完整 `toolStates` 与 disabled/skipped 统计；`wrapMcpTool` 按工具策略审批。
   - `core/mcp/diagnostics.ts` + `runtime.ts`：记录 attempts/failures/reconnects/最近尝试/连接/错误/重连/耗时，refresh 写入 connecting/reconnecting/connected/error/auth-required 状态；OAuth complete 失败清理连接；`mcp_status` 支持 `{server}` 过滤并输出策略与诊断字段。
   - 测试：`core/mcp/tests/mcp-policy.spec.ts` 3 passed（策略优先级、注册计划、真实 stdio fixture 运行/禁用/审批/诊断/重连计数）；既有 MCP 安全与生命周期回归通过。

4. **工作台依赖导入导出与边界补全**
   - `plugins/workbench/dependencies.ts` 清理悬空/自引用/隐藏归档前置引用；`core/todo/dependency-maintenance.ts` 在导入/合并/删除/归档/取消后清理依赖并推进依赖方 `updatedAt/revision`；`items.update` 的 `status='cancel'` 同步归档语义；恢复任务不隐式恢复旧依赖。
   - 新增 `plugins/workbench/tests/dependency-roundtrip.spec.ts` 6 passed：JSON 导出保留 `blockedBy`、导入合并较新版本胜出与悬空/自引用/环收敛、删除归档清理、`items.update` 归档/取消清理与恢复不复活、重复任务不继承、项目删除只清空 pid 并保留/恢复任务依赖、循环合并幂等。
   - UI E2E：`e2e/workbench.spec.ts` 扩展至 8 passed，新增键盘完成阻塞任务/Enter 编辑/Escape 关闭、JSON 导出（Blob 内容断言 `blockedBy`）与合并导入后阻塞徽标仍生效，axe 无障碍通过。

## 2.2 Wave 4.2 P1 本轮真实交付（2026-12-27 续批）

对标 ChatGPT / Claude / OpenCode 的消息级 fork 与 edit-resend，补上审计 3.6 项第一条核心缺口（保持单机本地边界）：

1. **消息级分支边界语义（后端 + 契约）**
   - `POST /api/sessions/:id/fork` 请求体新增 `boundary?: 'through' | 'before'`：`through`（默认）复制到目标消息并包含目标；`before` 复制到目标消息之前（不含目标），供“编辑并重发”使用；无 `messageId` 传 `before` 或非法 boundary 一律 400，跨租户 404 与配额 429 语义保持不变。
   - `contracts/api.ts` 的 `SessionForkRequest` 同步并通过 `check:contracts --write` 重新生成 UI 类型；后端 `server/tests/session-branch.spec.ts` 覆盖 before 前缀、首条消息 before 得到空分支、非法 boundary 与缺 messageId 的 400 拒绝。
2. **消息级分支 / 编辑重发 UI**
   - `ui/src/components/chat/message-menu.tsx` 从消息气泡抽出菜单，新增「从此消息分支」「编辑并重发」入口（仅用户消息显示编辑，流式生成中隐藏，保留原复制/重试等动作）；`message-actions.tsx` 用 Context 隔离回调。
   - `MessageEditDialog.tsx` 预填原文、多行编辑、空内容校验与内联错误、保留图片提示；`session-branch-events.ts` 用 Promise 化事件请求发起 fork，并登记 60 秒 TTL 的一次性待发送草稿。
   - `use-session-actions.ts` 监听请求事件完成 fork → 登记草稿 → 合并侧栏 → 切换新会话；`use-session-load.ts` 等新分支历史装载完成后再消费草稿并广播就绪事件，避免与 `setMessages(history)` 竞态；`use-chat-send.ts` 收到就绪事件自动把编辑后的内容发到新分支（绕过装载瞬间 streaming 保护）。
   - 回归 CI 修复：导出 Blob URL 回收延迟 1000ms，并新增 `session-branch-export.spec.ts` 锁定 1000ms 延迟与错误路径；`ci.yml` 增加 concurrency cancel-in-progress，`e2e.yml` 只跑 bubble-menu 冒烟，避免同一 push 重复全量 E2E 产生双份失败邮件。
3. **验证与边界**
   - 后端定向 `server/tests/session-branch.spec.ts` 3 passed；UI 单测新增 `message-branch.spec.tsx` 8 passed、`session-branch-export.spec.ts` 2 passed；E2E `e2e/cards-coding.spec.ts` 扩展到 8 passed（新增消息级分支与编辑重发两条，Windows headless shell 的 Blob 下载缺陷做条件断言，Linux CI 继续校验文件内容）。
   - 仍不做导出图片、分支谱系树、手动冲突解决等后续 P1 项；不引入任何多主机/配对/心跳/Team Room 能力。

## 2.3 Wave 4.3 P1 本轮真实交付（2026-12-27 续批）

对标 OpenHands security/permissions、Claude Code permission model、1Password secret references、Langfuse audit log，补齐「统一权限与审计中心 + 密钥生命周期」P1 缺口（保持单机本地自包含，不引入多主机/配对/心跳/Team Room）：

1. **统一权限快照与查询接口（后端）**
   - `server/security-center/snapshot.ts` 聚合工具、插件、MCP、规则、网络边界、Provider 凭据与保管库引用、工作区权限、审计统计 8 类视图；所有凭据仅暴露掩码与生命周期元数据，响应禁止出现 apiKey、密文或 vault 明文。
   - 新增 `server/routes/security-center.ts`：`GET /api/security/center`（no-store 聚合快照）、`GET /api/security/secrets`（凭据清单）、`POST /api/security/secrets/vault/:ref/rotate`（轮换并写 `secret.rotate` 审计）、`DELETE /api/security/secrets/vault/:ref`（吊销并写 `secret.revoke` 审计）；`/api/security/center` 与 `/api/security/secrets` 纳入 admin 守卫，`contracts/api.ts` 与生成的 UI 类型同步。
   - 审计查询下沉到 `server/store/audit-repo.ts`（独立 `server/store/audit-types.ts` 控制 db-schema 导出基线）：支持 q/outcome/capability/subject/from/to 过滤、分页、outcome 统计、24h 新增、能力清单与保留最近 10000 条；`server/db.ts` 薄委托并保持旧 `listAuthorizationAudit` 兼容。
2. **审计导出与敏感操作闭环**
   - `server/http/audit-export.ts` 严格校验查询参数（非法 outcome/时间/格式、from>to 返回 400）；`GET /api/security/audit` 支持 JSON 与 CSV 导出，CSV 含 UTF-8 BOM、RFC 4180 转义、`= + - @ \t \r` 开头文本前置单引号防 Excel 公式注入，文件名 `maharness-audit-<ISO>.csv`，响应 `Cache-Control: no-store`。
   - 管理动作写审计：Provider 创建/更新/删除与 Key 轮换（`provider.create` / `provider.update` / `provider.key.rotate` / `provider.delete`）、卡片保存密钥（`secret.store`）、保管库轮换/吊销（`secret.rotate` / `secret.revoke`）；仅记录 capability/object/reason 摘要，不落任何密钥明文。
   - SecretVault 生命周期：条目视图新增 `createdAt/rotatedAt/rotationCount/version`，`set` 保留创建元数据并递增版本，`rotate` 记录轮换时间与次数，`describe` / `VaultEntryNotFoundError` 支撑 404 语义；旧格式条目读取时向后兼容。
3. **统一权限与审计中心界面**
   - 设置页新增「权限与审计」一级分类（`SettingTab = 'security'`，系统分组位于「高级」之前）：`SecurityCenterSection` 汇聚安全姿态（原 `SettingsSecuritySection`）、权限总览 6 指标 + 网络边界、工作区权限、规则/审批策略、工具权限、插件运行时、MCP 连接与策略、密钥清单/轮换/吊销、授权审计；原「高级」页移出安全与工作区权限并同步标题序号/文案，避免重复配置。
   - 独立 `security-types.ts` / `security-api.ts` 控制 `ui/src/api.ts` 基线不增长；新组件拆分至 `ui/src/components/security-center/`，满足复杂度门禁（文件 ≤400 行 / 函数 ≤60 行 / 圈复杂度 ≤15 / 导出 ≤12）。
   - `SecretsCard` 提供轮换对话框（输入新值、失败保留重试、toast）与吊销二次确认（不可逆提示），成功后刷新快照与审计统计；`AuditLogCard` 提供关键字/结果/能力/时间范围筛选、25 条分页、加载/失败重试/空态与 CSV/JSON 下载（按 Content-Disposition 取文件名）。
4. **测试与验证**
   - 后端新增 `server/tests/security-center.spec.ts` 9 passed：快照无明文/无密文、secrets 清单、只读 token 403、轮换元数据与审计、吊销重复 404、参数边界 400/404、审计筛选分页、CSV BOM/转义/公式注入防御。
   - UI 新增 `ui/src/tests/security-center-cards.spec.tsx` 3 passed：中心快照渲染、轮换调用与刷新、审计筛选/CSV 导出；E2E 夹具 `ui/e2e/security-fixture.ts` 覆盖 `/api/security/center|secrets|audit`，`settings-layout.spec.ts` 将权限开关断言迁至「权限与审计」并扩充 tab 遍历。
   - 全量门禁与实机结果见第 6 节；仍不做 OS 级沙箱、卡片历史筛选中心与远程审计归档（保留 P1/P2 清单）。

## 3. 逐域细粒度对标（真实证据 + 缺口 + 评级）

> 证据均指向仓库内真实文件或实机测试；没有实机/自动化证据的能力不写成成熟。

### 3.1 Kernel / 运行时内核
| 子能力 | 开源专精对标 | 现状与证据 | 缺口（P 级） | 评级 |
| --- | --- | --- | --- | --- |
| 分层与依赖边界 | VS Code 内核分层、OpenHands runtime 边界 | `kernel/` 66+ 文件、`core/` 不直接依赖 server/UI；`check:boundaries`、`check:framework`、复杂度基线守护 | 部分内核大文件（plugin-loader/process-host）仍偏大，拆分需防回归（P2） | L3- |
| 效果作用域与取消 | EffectScope、结构化并发 | kernel scope/effect、ExecutionPool、abort 传播、子代理级联取消；Wave 4.1 并行批对抗测试覆盖 abort 后不执行后续写工具、超时与钩子提前拦截 | 跨进程资源取消观测仍有限（P2） | L3 |
| 工具账本/重放/审批 | OpenHands event stream、Claude Code permission model | `tool-journal.ts`、`tool-replay.ts`、`budget.ts`、`capture/approval` 与安全测试；Wave 4.3 统一权限与审计中心聚合工具风险/审批/遮蔽视图 | 账本查询 UI 仍偏粗（P2） | L3 |
| 插件隔离与清单 | VS Code Extension Host、OpenHands runtime plugins | manifest/lock/snapshot/review/trial、进程插件宿主、capability 授权、签名校验；子进程 RSS/CPU 指标与退出事件、崩溃退避重启/窗口熔断/自动禁用面板（Wave 5.2 已完成） | 进程插件 OS 级沙箱资源硬配额（CPU/内存 cgroup 限制）属 OS 边界声明，跨平台硬隔离需原生 sandbox（P2） | L3 |
| 文件/写入原子性 | SQLite WAL、原子写工具实践 | `atomic-file.ts`、write-lock、沙箱路径解析、read-boundary 安全测试 | Windows 文件锁/长路径边界仍以现有测试为准，缺跨卷恢复测试（P2） | L3- |

### 3.2 Agent 循环、规划与上下文
| 子能力 | 开源专精对标 | 现状与证据 | 缺口（P 级） | 评级 |
| --- | --- | --- | --- | --- |
| 主循环与工具批处理 | OpenHands CodeActAgent、OpenCode、Claude Code | `core/chat` 58 文件；只读工具安全并行（上限 4）+ 写串行 + 顺序回填；Wave 4.1 新增 7 例对抗测试（审批/钩子/取消/超时/账本/步数预算/并发上限）；**Wave 5.6** MCP 只读并行：`destructiveHint` 优先于 `readOnlyHint` 安全判定、`parallel`/`parallelReadOnly` 白名单热更新、`McpCallLimiter.acquireAsync` 排队限流、`toolsCall` 自增 `nextId` 修复并发串包、`parallelSafe===false` 阻止并行 | 无 P1 残余（MCP 只读并行已闭环） | L3+ |
| 计划与目标模式 | Claude Code plan/todo、aider architect | `goal-plan`、todo 工具、run sheet / plan 展示与恢复；**Wave 5.6** 稳定 step id、`MAX_PLAN_STEPS=20`、`revision` 乐观锁（409 `PLAN_REVISION_CONFLICT`）、生命周期 `active/completed/cancelled`、`replan_goal`/`cancel_plan` 工具（内联 `ctx.register` 受静态契约扫描）、计划 API（GET/PUT `/plan`、POST `/plan/reorder`、`/plan/cancel`，8 个响应契约）与前端 `PlanEditorPanel`（编辑/上移/删除/二次确认取消/409 刷新） | 无 P1 残余（计划编辑回写与重排/取消已闭环） | L3 |
| 上下文压缩与预算 | Claude Code compaction、Cursor rules | prefix 缓存、compaction、token/budget 统计、diagnostics、规则映射；**Wave 5.6** `compact-facts.ts` 事实锚点块 `buildFactAnchorBlock`、`enforceFactPreservation`（`maxPatchChars` 预算）、`factRetention` 留存率与 14 场景回归样本（`compaction-facts-samples.json`） | 无 P1 残余（压缩事实保护回归样本已补） | L3 |
| 模型探测与兼容 | LiteLLM tool-support 探测、OpenRouter 兼容层 | provider 配置、模型目录、tool-support 探测、usage 归一化 | 多供应商工具调用/流式/错误码实机矩阵覆盖不均；provider 限流退避观测不足（P1） | L3- |
| Agent 子代理/并行 | Claude Code subagents、OpenHands delegation | `core/subagent`、`core/parallel`、隔离 worktree、父取消级联、结果回流 | 子代理成本/延迟实时可视化与 ACP live session 未做（P1） | L3- |

### 3.3 工具框架与内置工具
| 子能力 | 开源专精对标 | 现状与证据 | 缺口（P 级） | 评级 |
| --- | --- | --- | --- | --- |
| 工具协议与发现 | MCP、OpenAI tool schema、Claude Code tools | 统一 ToolDef/sideEffect/contentTrust/timeout/outputSchema；插件工具契约测试；动态发现管理 | 工具延迟/失败率/成本画像与按需禁用策略 UI 缺（P1） | L3- |
| 文件与终端工具 | Claude Code Read/Edit/Bash、OpenHands bash | `tools-fs` 14 文件、`powershell` 4 文件；路径沙箱、审批绕过安全测试 | PowerShell 以 Windows 为主；跨平台 shell 适配与长命令预算策略不足（P2，用户本地 Windows 可接受） | L3- |
| 搜索/抓取 | Tavily/Firecrawl、SearXNG | `core/search`、SSRF 安全测试、web_fetch、引用链路；**Wave 5.6** `quality.ts`（trigram 近似去重、质量评分、域名多样性重排）、`rate-limit.ts`（站点级礼貌限速）、`cache_mode/cache_ttl` 缓存策略、`verify.ts` 多源交叉核验 `research_verify`（变体查询、独立域名证据抽取、corroborated/contested/insufficient 结论与引用）；`tools.ts` 执行内核 + `register.ts` 内联注册四工具受静态契约扫描 | 无 P1 残余（搜索质量/限速/缓存/多源核验已闭环） | L3 |
| 浏览器自动化 | Playwright MCP（tabs/upload/evaluate/dialog/network/trace/video）、browser-use | 23 个浏览器工具：open/snapshot/network/console/download/click/type/press/back/forward/reload/hover/select/wait_for/tabs/upload/evaluate/dialog/screenshot/close + **Wave 5.7** `browser_network_mock`（规则 list/add/remove/clear、glob/子串 URL、method/status/contentType/headers/body/delayMs/abort、hits、50 条上限、route fallback）、`browser_trace`（Playwright tracing zip 落盘 evidence 目录）、`browser_video`（recordVideo 配置 + saveAs webm 后同 context 重开页重挂观测）；自动探测本机 Chromium；`browser-evidence.spec.ts` 3 passed；完整 Chromium（`chromium-1243`）+ `MAHARNESS_TEST_DOWNLOAD=1` 下 `browser.spec.ts` **5 passed / 0 skipped**（含真实下载 `report.txt` 与网络观测）；`browser-extended.spec.ts` 2 passed | 无 P1 残余（Wave 5.7 已清零；完整 Chromium 下载实机回归已闭环） | L3 |
| 代码智能 | LSP 官方语义（VS Code）、Aider repo map、tree-sitter | tree-sitter repo_map/find_symbol、project_diagnostics；Wave 4.0 definition/references/documentSymbols/hover/diagnostics 共 5 个 LSP 工具；**Wave 5.7** 新增 `lsp_workspace_symbols`（200 条上限、root 外跳过）/`lsp_code_actions`（只读 100 条上限）/`lsp_call_hierarchy`（incoming/outgoing 100 条上限）/`lsp_rename`（prepareRename+rename、默认 dry-run、apply 才写沙箱并 refreshDocument、仅 apply 审批、50 文件/500 编辑）；`lsp.ts` 初始化能力与通用 call/版本化文档同步、proc error/失败清理；`lsp-admin.ts` 5 语言预设与真实握手诊断；`server/routes/lsp-servers.ts` 5 条配置/测试 API + 7 契约类型；设置「高级」第 04 段 `LspServersPanel`（预设/草稿/握手诊断/行内测试/删除/reload 回显）；mock LSP `lsp-advanced.spec.ts` 1 passed + `lsp-servers.spec.ts` 3 passed + UI Vitest 3 passed + Playwright 1 passed；真实临时安装 typescript-language-server/pyright 实测 TS 握手 24 caps/325ms + workspace/symbol/codeAction 2 条/incomingCalls caller,run/跨文件 rename 应用成功，pyright 握手 16 caps/318ms + workspace/symbol greet | 无 P1 残余（Wave 5.7 已清零；真实 multi-language 握手与 TS 全操作实测已补） | L3 |
| 文档/资料/OCR | MarkItDown、LibreOffice、Stirling-PDF、Tesseract | `core/document` 11 文件、`core/present` 10 文件、materials 版本化、PDF/Office 读取与定点修改、OCR 配置 | 批量模板/格式校验报告/复杂 Word 结构明确不支持；OCR 依赖外部引擎且无质量评分（P2，文档已如实声明边界） | L3- |
| 学术/技能工作流 | ARS、Semantic Scholar/Crossref 生态 | `core/academic`、内置学术技能、DOI 核验/BibTeX、学术回执 | 学术检索深度依赖联网与来源覆盖，离线评测样本有限（P2） | L2+ |
| Todo/工作台内置工具 | Todoist/Things 工具生态 | `core/todo` + `workbench_*`/`item_*` 复用 `PersonalItems`；Wave 4.0 依赖与阻塞保护；**Wave 5.5** 项目归档联动（`archiveProjectCascade` 最新 revision 防冲突+级联依赖收敛）、批量编辑与 `blockedBy` 无环原子提交（`batchEditDependencies`） | 依赖继承跨模板深化（持续打磨，非 P1 阻断） | L3 |

### 3.4 插件、技能、MCP 与自扩展
| 子能力 | 开源专精对标 | 现状与证据 | 缺口（P 级） | 评级 |
| --- | --- | --- | --- | --- |
| 插件热加载与回滚 | VS Code Extension Host、Obsidian plugins | plugin-loader 快照/回滚/失败隔离、lock/sign/validate、scaffold 模板；插件资源占用/错误率画像、systemd 式重启策略与自动熔断禁用面板（Wave 5.2 已完成） | 更细粒度的插件间依赖拓扑可视化（P2） | L3 |
| 插件开发 SDK | VS Code API、Figma plugin API | `kernel/plugin-api.ts`/`plugin-sdk.ts`、`plugin:scaffold`、`plugin:validate`、`plugin:lock`、`self-extend` | 自定义卡片/页面 API 文档与示例仍少；端到端发布/升级演练缺（P1） | L3- |
| 技能安装/版本/市场 | Socket.dev / OSV-Scanner / Semgrep、Sigstore policy-controller / cosign、npm arborist、VS Code 扩展信任策略 | skills sync/lock/sign/snapshot/rollback、skill-eval、skill-train；**Wave 5.1** 17 条静态风险规则（critical/high/medium 分级评分）、Ed25519 目录树签名与受信公钥指纹、`off/warn/enforce-trusted` 签名强制门禁、四类依赖冲突诊断（requires/bins/env/tools）、四条安装链路 staging 前原子阻断与 409 确认重试、在线市场预检不落盘、`skill-security` 设置面板（`wave51-skills-security.spec.ts` 8 passed + Playwright 实机闭环） | 静态规则可继续扩充生态样本库（持续项，非 P1/P2 阻断缺口） | L3 |
| MCP 客户端与服务端 | MCP 官方 Inspector、FastMCP、VS Code MCP 管理 | stdio/http、OAuth、resources、sampling、loopback 回桥、安全测试；Wave 4.1 三级工具策略与 `mcp_status` 诊断；**Wave 5.1** 独立「MCP 服务」设置面板：服务器状态/env 仅键名脱敏展示、工具启用/审批热重载矩阵（在线零重连重注册）、远程 Prompt allowlist + untrusted 标记、Prompt 模板工作台（CRUD/变量渲染/JSON 导入导出三冲突策略/200 配额）、指数退避+jitter 自动重连监督器（熔断上限、auth-required 不拉起、手动复位），15 条 REST 接口与 `wave51-mcp-admin.spec.ts` 7 passed + Playwright 闭环；**Wave 5.6** 工具策略表新增并行开关与只读/可并行徽标（`parallelReadOnly` 热更新） | 无 P1/P2 残余 | L3 |
| 黑盒自扩展/任务插件 | OpenHands microagents、OpenAI custom GPTs | `core/self-extend`、task-plugins 安全测试、插件任务工作区/运行隔离 | 扩展失败后的回滚证据链和用户可读诊断还不够产品化（P2） | L3- |

### 3.5 记忆、规则与知识
| 子能力 | 开源专精对标 | 现状与证据 | 缺口（P 级） | 评级 |
| --- | --- | --- | --- | --- |
| 长期记忆与检索 | Mem0、Letta/MemGPT、Zep、Langfuse | `core/memory` 36 文件：事实/记忆块/向量/评分/隐私；管理 UI、导入导出、冲突合并（Wave 2/3）；Wave 4.4 补齐规则抽取/指纹幂等/自动晋升与配额回滚、否定/反义/取值矛盾语义冲突预检与互链、遗忘队列扫描/保留/遗忘撤回、本地 OpenAI 兼容 embedding（环境变量名存密钥、月度 token/成本预算、失败回退 bigram）及治理/候选/遗忘/Embedding 设置 UI（14 端点），`memory-governance.spec.ts` 7 例、`memory-embedding.spec.ts` 3 例、`memory-settings.spec.ts` 7 例 E2E | 模型驱动的 LLM 抽取/精炼、记忆质量评测基准与多跳冲突推理仍缺（P2）；不引入跨租户共享/多机同步（超出单机边界） | L3 |
| 规则/人格注入 | Claude Code CLAUDE.md/AGENTS.md、Cursor rules | `rules`、persona、规则诊断、内容安全、前缀稳定 | 规则命中审计与精简建议、跨工作区规则继承预览缺（P2） | L3- |
| 黑色板/协作事实 | Agent blackboard / shared memory | `core/blackboard`、`blackboard_get`、轨迹引用 | 面向单机多子代理的冲突合并与过期清理策略较弱（P2） | L2+ |

### 3.6 会话、CodingSession 与产物
| 子能力 | 开源专精对标 | 现状与证据 | 缺口（P 级） | 评级 |
| --- | --- | --- | --- | --- |
| 会话管理 | ChatGPT/Claude/OpenCode session | 列表/搜索/FTS/分页/重命名/归档/置顶/批量删除、会话事件、恢复；Wave 4.2 消息菜单按消息分支与编辑重发；Wave 5.3 新增分支谱系持久化与树弹窗（`/lineage` + `SessionLineageDialog`）及用户消息底部 `< n/m >` 版本切换（ChatGPT branch navigator 对标）、Canvas 分享长图 PNG 导出 | 会话跨家族合并/搬迁属后续增强（P2） | L3 |
| 会话分支/导出/合并 | ChatGPT branches、Claude Code resume/fork、ChatGPT ZIP export | session-branch（messageId + boundary through/before）、导出 Markdown/JSON；Wave 5.3 新增保留图片含图 ZIP（`session.md`/`session.json`/`images/`，零依赖 Store ZIP + CRC32）与多页 PNG 分享图导出 | 无 P1/P2 残余（Wave 5.3 已清零） | L3+ |
| CodingSession | Claude Code worktrees、Codex CLI、GitLens / GitHub Resolve conflicts、Vibe Kanban | worktree、轮次提交/diff/回滚、丢失恢复、搜索筛选、合并预检与审批；Wave 5.3 新增会话 worktree 内人工冲突解决（segments 解析/ours-theirs-both 三选一/路径与标记校验/双亲 merge commit/abort，主工作区零污染）、批量合并审批与复述确认批量清理（隔离失败汇总）、GitHub PR 状态同步（Vault token、mergeable 状态徽标） | 无 P1/P2 残余（Wave 5.3 已清零） | L3+ |
| 通用卡片/密钥请求 | Anthropic tool use cards、1Password secret refs / usage history | `ask_user` / `request_secret` / 审批卡片；SecretVault 本地加密；Wave 4.3 密钥清单/轮换/吊销 UI、版本/轮换元数据与 `secret.store/rotate/revoke` 审计；**Wave 5.4 新增** 卡片历史中心（`GET /api/cards/history` 关键字/类型/状态/游标筛选、状态计数、工作台 `CardHistoryCenter` 渐进披露面板、超时过期与 N 天前终态清理）与 Vault 密钥使用追溯（`SecretVault` use hook 写 `secret.use` 审计不含明文、`GET /api/security/secrets/usage` 按 ref/卡片/编码会话过滤 + `SecretUsageCard`） | 无 P1 残余 | L3+ |

### 3.7 自动化与治理
| 子能力 | 开源专精对标 | 现状与证据 | 缺口（P 级） | 评级 |
| --- | --- | --- | --- | --- |
| 触发器与调度 | n8n、Dagu、Temporal、Huginn | triggers（manual/once/daily/weekdays/weekly/monthly/file/url）、run history、审批/恢复、旧数据迁移；**Wave 5.5** 外部通知中心 `automation-notifications`（SMTP STARTTLS/SSL、Webhook 自定义 header、飞书 HMAC 加签/钉钉/企微机器人，凭据强制 SecretVault 引用零明文落盘，SSRF 默认拦截私网与每次重定向校验，HTTP 200 业务错误码判失败，投递流水与降级重发） | 无 P1 残余（外部渠道凭据与 SSRF/降级已闭环） | L3 |
| 失败重试/告警/幂等 | Prometheus Alertmanager、Temporal retry policy、n8n error workflow | 重试/退避/misfire、失败告警聚合、并发排队、幂等键、导入导出、draft 确认（Wave 2/3）；**Wave 5.5** Alertmanager 级 `policy.ts`：silence 时间窗静默、active critical 抑制 warning、quietHours 免打扰（非 critical 挂起 `quiet_held` 结束后自动恢复合并）、`groupIntervalMs` 聚合合并、正则/关键字 matchers 按错误类型分流主备渠道、`sendResolved` 与 `escalateAfterMs` 超时升级（联动告警仓储 `escalate`）及 `America/New_York` 春秋 DST 精确边界单测 | 无 P1 残余（远程跨机告警路由属单机边界外） | L3+ |

### 3.8 工作台 / 个人事项 / UI 体验
| 子能力 | 开源专精对标 | 现状与证据 | 缺口（P 级） | 评级 |
| --- | --- | --- | --- | --- |
| 任务视图与日历 | Obsidian Tasks、Vikunja、AppFlowy、Todoist | React 工作台：列表/看板/四象限/时间轴/月历、搜索、番茄钟、项目、笔记、复盘、导入导出、回收站；依赖 `blockedBy` + 阻塞徽标 + 完成保护 + 归档清理 + JSON 导出/合并导入；Wave 4.1 E2E 8 passed；**Wave 5.5** 到期提醒条（IANA 时区/DST 精确换算、延后 15/60 分钟 snooze）与折叠批量工具（项目归档联动、模板 CRUD/相对到期/拓扑依赖回填/从现有事项提取、批量 `blockedBy` 与字段编辑） | 跨设备同步（非单机本地范围，明确不做） | L3 |
| 事项服务/API/旧数据迁移 | Todoist API、Things URL scheme | `items` 版本/revision/幂等/重复/附件/执行结果确认/旧 workbench 迁移/HTTP API/插件服务；Wave 4.1 `dependency-roundtrip.spec.ts` 6 passed 覆盖导入合并/归档清理/项目删除/重复任务/循环收敛 | 归档项目下的依赖展示与提醒联动仍可打磨（P2） | L3- |
| 全局 UI/UX/无障碍 | Claude/ChatGPT 桌面端、Linear、Raycast | `ui/src` 584 文件，45 单测、43 E2E 规格；响应式 390/768、键盘/快捷键、motion、axe 检查、工作台视觉体系 | 长会话虚拟滚动、复杂卡片键盘全链路、视觉回归基线不齐；本次修复了工作台一处对比度（P1/P2） | L3- |
| 前端架构与数据层 | Linear 前端分层、TanStack 模式 | plugin-host 隔离、React 插件、typed contracts、query/cache 约定、边界检查 | 大组件拆分与 bundle 分析报告未纳入门禁（P2） | L3- |

### 3.9 缓存、成本、可观测与持久化
| 子能力 | 开源专精对标 | 现状与证据 | 缺口（P 级） | 评级 |
| --- | --- | --- | --- | --- |
| 上下文缓存 | Anthropic prompt cache、LiteLLM cache | L1/L2/L3 缓存、prefix 稳定、cache ledger/预算/统计接口与 UI；按 cacheChangeReason 桶的可避免/结构性失效诊断、未命中 Token 估算与优化建议（Wave 5.2） | 显式缓存真实供应商命中/Breakpoint 实测（P2，Wave 5.10 处理） | L3 |
| Trace/成本/统计 | Langfuse、OpenTelemetry、LiteLLM/Helicone | trace 事件、usage/cost、stats/cache-admin、运行统计；OTLP 批处理队列背压/429 Retry-After 退避重试/TraceID 确定性采样/热更新与掩码配置 UI；月/日多级阈值去重告警、忽略抑制与 model/provider/session/day 归因 CSV 导出（Wave 5.2）；工具延迟/失败率/成本画像与热启停（Wave 5.2） | 跨会话 Trace 火焰图搜索与自定义仪表盘（P2） | L3+ |
| 存储/迁移/备份 | SQLite WAL 运维实践、Litestream/restic 备份校验与恢复前快照、Vaultwarden 本地恢复体验 | schema v30、不可变迁移校验、`db:verify/upgrade/export/maintain`；**Wave 5.0**：备份分类保留策略（启动 auto 7 / 人工 10 / 恢复前安全快照 5）、人工与安全备份 `.partial` 原子落盘 + SHA-256/`integrity_check`/必需表校验、下载/校验/删除（需 `confirm` + 最后一份与 pending 引用保护）、`confirm:true` 暂存恢复 + 下次启动二次校验原子替换（失败隔离不阻断启动、记录历史）、迁移前备份扫描、只读五类存储占用与 SQLite/WAL/freelist/表体积统计；设置 →「备份与恢复」总览/清单/历史/占用 UI | 租户工作区备份的界面创建/恢复未纳入（当前仅统计占用）；多备份定时计划与异地/加密归档未纳入（P2） | L3- |

### 3.10 安全、认证、SDK、CLI 与评测
| 子能力 | 开源专精对标 | 现状与证据 | 缺口（P 级） | 评级 |
| --- | --- | --- | --- | --- |
| 本地安全边界 | OpenHands sandbox、Claude Code permissions | loopback Host/Origin 校验、mutation token、审批、SecretBox、路径/SSRF/插件授权安全测试（`test:security`）；Wave 4.3 统一权限与审计中心（工具/插件/MCP/规则/网络/密钥/审计一屏 + `GET /api/security/center`） | OS 沙箱不做，已在威胁模型声明边界（P2） | L3 |
| 审计与合规 | Langfuse audit、OpenHands logs | approvals/工具账本/迁移审计/社会生命周期审计；Wave 4.3 审计查询/筛选/分页、CSV（BOM/RFC4180/防公式注入）与 JSON 导出、Provider/密钥管理动作审计、保留最近 10000 条 | 保留策略配置 UI 与远程归档未做（P2） | L3- |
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

## 5. 后续（Wave 4.2+）优先级与验收

> **P1/P2 清零总台账**：自 2026-12-28 起，所有未关闭 P1/P2 细项统一按 [P1/P2 清零总台账](p1-p2-closure-backlog-2026-12-28.md)（Wave 5.1–5.10）逐波推进、验收与销项；本节保留各阶段摘要。

### P0（Wave 4.1 已完成收口，保留验收记录）
1. **浏览器工具补齐**（已完成 Wave 4.1）：`browser_tabs` / `browser_upload` / `browser_evaluate` / dialog 处理、自动探测浏览器与实机扩展测试（`browser-extended.spec.ts` 2 passed、`browser.spec.ts` 4 passed/1 skipped）。
2. **框架并发批对抗测试**（已完成 Wave 4.1）：`parallel-adversarial.spec.ts` 7 passed，覆盖混合只读/写/审批、boundary hook 提前拦截、abort 取消、超时、账本顺序、步数预算与并发上限。
3. **MCP 工具级策略与连接诊断**（已完成 Wave 4.1）：`resolveMcpToolPolicy` 三级继承、`planMcpTools` 禁用/冲突/审批计划、连接与重连诊断、`mcp_status` 过滤；`mcp-policy.spec.ts` 3 passed。
4. **工作台依赖验收补全**（已完成 Wave 4.1）：导入/导出保留与收敛 `blockedBy`、归档/取消/删除清理、项目删除保留/恢复、重复任务不继承、循环合并幂等；`dependency-roundtrip.spec.ts` 6 passed、`workbench.spec.ts` 8 passed。
5. **质量门禁全量通过**（已完成 Wave 4.1）：见第 6 节实测数字。

### P1（把 L3-/L2+ 推到可称 L3 的关键产品化）
- 消息级会话分支选择器 / 编辑重发（**已完成 Wave 4.2**）/ 导出图片（含图 ZIP + PNG 分享长图，**已完成 Wave 5.3**）；分支谱系/消息版本切换（**已完成 Wave 5.3**）；CodingSession 人工解决冲突、PR 状态同步与批量管理（**已完成 Wave 5.3**）。
- 统一权限与审计中心：工具、插件、密钥、MCP、网络/审批策略一屏与审计导出；密钥列表/轮换/吊销 UI（**已完成 Wave 4.3**）；卡片历史筛选中心、按卡片/会话追溯密钥使用、审计保留策略配置 UI（**已完成 Wave 5.4**）。
- 记忆自动抽取/晋升/遗忘队列与语义冲突检测；本地 embedding 配置与成本预算（**已完成 Wave 4.4**；剩余模型驱动抽取与记忆质量评测基准，P2）。
- 通知渠道（SMTP/Webhook/IM）按本地边界实施：SSRF/凭据 Vault/失败降级、告警抑制升级/静默窗口/免打扰/按错误类型分流与 DST 边界（**已完成 Wave 5.5**）。
- 搜索去重/评分/站点限速/缓存策略与多源核验、压缩前后关键事实保护回归样本、计划可视化编辑回写与重排/取消、MCP 只读工具并行判定（**已完成 Wave 5.6**）。
- 成本/缓存/OTel：预算告警、归因导出、采样配置与供应商实测；`core/otel` 生产化。
- 备份恢复 UI、迁移前自动备份确认、数据目录占用面板（**已完成 Wave 5.0**；租户工作区备份创建/恢复与定时/加密归档留 P2）；插件资源/错误率、崩溃自动重启策略展示。
- 技能安装前静态风险扫描与来源签名策略（**已完成 Wave 5.1**）；MCP 工具级策略面板与重连诊断（**已完成 Wave 5.1**，另含 Prompt 模板工作台与远程 Prompt allowlist）。
- 长会话虚拟滚动、视觉回归基线、复杂卡片键盘全链路。

### P2（打磨与边界声明）
- kernel 大文件拆分与复杂度基线继续只降不升；Windows 长路径/跨卷恢复测试。
- 学术/搜索/文档工具的边界测试与离线质量样本；规则命中审计与精简建议。
- Windows PowerShell 之外 shell 适配（用户当前 Windows 优先，不阻塞）。

## 6. 验证命令快照（Wave 5.0 收口实测）

```powershell
cd D:\DEEPSEEK\maharness\web-agent
npm test
npm run test:security
npm run check:quality
node --import tsx --test server/tests/maintenance-backup.spec.ts
npm run ui:typecheck
npm run ui:build
npm --prefix ui test -- --run
npm --prefix ui test -- --run src/tests/backup-center-cards.spec.tsx
cd ui
.\node_modules\.bin\playwright.cmd test e2e/backup-settings.spec.ts
```

- 已通过（Wave 5.0 P1 本地收口）：后端全量 `npm test` **2254 例（2253 passed / 1 skipped / 0 failed）**；`npm run test:security` **422/422**；`npm run check:quality` EXIT=0（lint / typecheck / boundaries 7/7 / complexity 基线 139 不上调 / framework kernel 14314 < 14340 / contracts 1223 行一致 / coverage 21 项达标）；备份专项 `maintenance-backup.spec.ts` **7 passed**（状态聚合与存储分类、校验/下载/确认删除/最后一份保护、高 schema 备份拒绝、暂存恢复重启生效与历史、活跃任务 409 `ACTIVE_RUNS`、人工备份 10 份轮转、路径穿越/最后一份删除底线）；UI 单测 **50 文件 / 226 例**（新增 `backup-center-cards.spec.tsx` 5 例）；`ui:typecheck` / `ui:build` 成功；`backup-settings.spec.ts` 实机 E2E **1 passed（12.9s）**，覆盖总览/axe/1440 截图、校验、类型筛选、空搜索清除、暂存恢复确认+banner+禁用+取消、删除确认、立即备份。
- 全量本地 E2E 首轮 **303 passed / 2 failed（10.9m）**：两项失败均在既有 `workbench-redesign.spec.ts`（今日聚焦/复盘），根因是测试夹具 `pomoLog: { [today]: 2, [weekStart]: 3 }` 在周一 `weekStart === today` 时重复键覆盖为 3；修复为 `weekStart === today ? { [today]: 2 } : { [today]: 2, [weekStart]: 3 }` 后定向 `workbench-redesign.spec.ts` **12 passed（39.7s）**，与应用功能无关；推送 `f599b5b` 后 GitHub 实机复核：**E2E `52136220096` success、CI `52136220099` success、CodeQL `52136220150` success、Release `52138011688` success（自动发布 v0.6.0，release commit `76c3ef9`）**。
- 历史记录（Wave 4.4 P1）：后端全量 `npm test` **2247 例（2246 passed / 1 skipped / 0 failed）**；`npm run test:security` **422/422**；`npm run check:quality` EXIT=0（complexity 139 / framework 14314 < 14340 / boundaries 7/7 / contracts 1090 行 / coverage 21）；记忆专项 5 文件 **24 passed**（`memory-governance.spec.ts` 7 + `memory-embedding.spec.ts` 3）；UI 单测 **49 文件 / 221 例**；`memory-settings.spec.ts` **7 passed（23.1s）**。
- 历史记录（Wave 4.3 P1）：后端全量 `npm test` **2237 例（2236 passed / 1 skipped / 0 failed）**；`npm run test:security` **422/422**；`npm run check:quality` EXIT=0（lint / typecheck / boundaries 7/7 / complexity 基线 139 不上调 / framework kernel 14314 < 14340 / contracts 一致 / coverage 21 项达标）；定向 `security-center.spec.ts` **9 passed**；UI 单测 **48 文件 / 217 例**（新增 `security-center-cards.spec.tsx` 3）；`ui:typecheck` / `ui:build` 成功；设置页实机 E2E `settings-redesign.spec.ts` + `settings-layout.spec.ts` **41 passed（2.1m）**，含权限与审计页明暗/768/390 可访问性、密钥与审计卡片渲染、权限开关迁移与 axe 检查。
- 历史记录（Wave 4.2 P1）：后端全量 `npm test` **2228 例（2227 passed / 1 skipped / 0 failed）**；`npm run test:security` **422/422**；`npm run check:quality` EXIT=0（lint / typecheck / boundaries 7/7 / complexity 基线 139 未上调 / framework kernel 14314 < 14340 / contracts 一致 / coverage 21 项达标）；后端定向 `session-branch.spec.ts` **3 passed**；UI 单测 **47 文件 / 214 例**（新增 `message-branch.spec.tsx` 8、`session-branch-export.spec.ts` 2）；`ui:typecheck` / `ui:build` 成功；`e2e/cards-coding.spec.ts` **9 passed（21.0s）**（拆分为 Markdown/JSON 各一次单下载测试，规避 Chromium 同页多文件下载拦截；含消息级分支/编辑重发）。
- 历史记录（Wave 4.1）：后端全量 2228 例（2227 passed / 1 skipped / 0 failed）、`test:security` 422/422、`check:quality` EXIT=0、定向 8 spec 72 tests、工作台 E2E 8 passed、浏览器实机扩展 2 passed + 既有 4 passed / 1 skipped、UI 单测 45 文件 / 204 例。

## 7. 结论

- Wave 4.0/4.1 已把**框架并行与对抗、内置工具（LSP + 20 个浏览器工具）、MCP 工具级策略与诊断、工作台依赖导入导出与边界清理**做成可测试、可实机验证的增量；同时把“整个项目所有细节对齐”拆成了可核查的逐域清单，并诚实下调了提前 L3。
- Wave 4.2 P1 已补消息级分支（`through`/`before`）与编辑重发，并修复 Blob 导出与 CI 双份 E2E 报错；Wave 4.3 P1 已补统一权限与审计中心（工具/插件/MCP/规则/网络/密钥/审计一屏、审计筛选/分页/CSV+JSON 导出、SecretVault 轮换/吊销与管理动作审计）；Wave 4.4 P1 已补记忆自动抽取/晋升/遗忘队列与语义冲突检测，以及本地 OpenAI 兼容 embedding 配置、月度 token/成本预算与回退策略（14 端点 + 候选/遗忘/策略/Embedding 设置界面）；Wave 5.0 P1 已补本地备份恢复与数据运维中心（分类保留策略、原子人工/安全备份、SHA-256/完整性/必需表校验、确认删除与最后一份/pending/活跃任务保护、`confirm:true` 暂存恢复下次启动二次校验原子替换与历史/失败隔离、迁移前备份扫描、五类存储占用与 SQLite/WAL/freelist/表体积统计，设置 →「备份与恢复」全链路 UI），全部保持单机本地边界与复杂度基线不增长。
- 距离“每个功能单拎出来都比别人强”仍保留 P1/P2 缺口，优先是 CodingSession 人工冲突解决、卡片历史中心、OTel/成本告警、技能安装风险扫描、插件资源/错误率与崩溃自动重启展示、长会话虚拟滚动与视觉回归；备份域剩余租户工作区备份界面创建/恢复与定时/加密/异地归档（P2）。
- 后续按第 5 节 P1→P2 顺序推进，每项完成后必须补：专精开源对照、对抗/边界测试、UI/恢复路径、实机验证、文档同步与提交推送。