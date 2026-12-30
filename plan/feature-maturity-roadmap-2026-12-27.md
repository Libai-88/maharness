# maharness 功能成熟度路线图（2026-12-27）

> 目标：把 maharness 的每个功能域都做到「成熟产品级」，并且**单独拎出来能对标该领域的专精开源项目**。
> 边界不变：单机、本地、自包含的 Agent Harness；不引入多主机、配对、心跳、runtime JWT、Team Room。
> 评级是内部排期尺子（L1 原型 / L2 可用 / L3 成熟 / L4 专精级），不是对外宣传结论。

> **后续总规划指针（2026-12-29）**：产品功能波次（Wave 1–5.10 及办公补强 Wave A–D）已闭环；下一阶段面向“顶级 Agent Harness 框架核心能力”的总规划已切换至 [harness-excellence-roadmap-2026-12-29.md](harness-excellence-roadmap-2026-12-29.md)（Wave 6.0–6.6），本文档保留为功能域成熟度历史台账。

> **评级校正（2026-12-27，Wave 4.0/4.1/4.2/4.3）**：第 2 节矩阵是 Wave 1–3 的历史排期快照，不再作为当前成熟度结论。用户明确要求“整个项目所有细节逐项对齐专精开源”，已另行完成 [全项目细粒度对标审计](whole-project-alignment-audit-2026-12-27.md)，逐域列出子能力、专精开源基准、代码/测试证据、P0/P1/P2 缺口与保守评级。Wave 4.1 已关闭审计中全部 P0；Wave 4.2 已补消息级分支（through/before）与编辑重发并修复导出/CI 回归；Wave 4.3 已补统一权限与审计中心（工具/插件/MCP/规则/网络/密钥/审计一屏、密钥轮换/吊销与管理动作审计、CSV/JSON 导出）。后续以审计文档第 3、5 节为权威清单，按 P1→P2 推进，不提前标 L3。

## 1. 评级口径

一个功能域达到 L3「成熟产品级」至少同时满足：

1. **真实入口**：用户能在工作台界面完成核心闭环，不依赖读代码或手工调 API。
2. **数据与状态**：持久化、事务/失败回滚、跨租户隔离、配额/边界校验齐全。
3. **失败分支**：超时、冲突、过期、重复操作、权限不足都有明确拒绝或可恢复路径。
4. **安全边界**：外部副作用需要显式确认/审批；本机密钥不落日志、不回显明文。
5. **测试证据**：后端单测/集成测试 + UI 单测或 E2E 覆盖主路径与关键失败路径。
6. **契约与文档**：`web-agent/contracts/api.ts` 是唯一线上契约源；README/HANDOFF 同步。
7. **工程门禁**：`typecheck`、`check:quality`、`check:complexity`、全量测试与安全测试通过。

「对标专精项目」不是照搬范围，而是逐项检查：专精项目里被用户视为标配的能力，我们是否已经以本地、自包含的方式补齐；缺失项必须进入路线图并带验收标准。

## 2. 成熟度矩阵

| 功能域 | 专精对标（开源项目/系统） | 当前等级 | 现有证据（代码/测试） | 主要缺口 | 波次 |
|---|---|---|---|---|---|
| 聊天会话与导出 | OpenHands、opencode、LibreChat、ChatGPT branch navigator / 导出 | L3+ | `server/routes/sessions.ts` 全量管理；Wave 1 分叉与 Markdown/JSON 导出；Wave 4.2 消息级分支/编辑重发；**Wave 5.3 新增** `session-lineage.ts` 谱系树与同位版本组 + `SessionLineageDialog` + `UserMessageFooter` `< n/m >` 切换、`session-archive.ts` 零依赖含图 ZIP 导出与 Canvas 多页 PNG 分享长图 | 无 P1/P2 残余（Wave 5.3 已清零） | 已闭环（Wave 5.3） |
| 编码会话 CodingSession | Vibe Kanban、OpenHands、Conductor、GitLens / GitHub conflict editor | L3+ | `server/coding/*` 持久 linked worktree、轮次提交/diff/回滚、冲突预检与 merge 审批、丢失恢复、搜索筛选；**Wave 5.3 新增** 会话 worktree 内冲突人工解决（`coding-conflict.ts` 三选一/手工解决/校验/双亲提交/中止，主工作区零污染 + `CodingConflictDialog` 并排可视化）、批量合并审批与复述确认清理（`POST /coding/sessions/batch` + `CodingBatchBar`）、GitHub PR 状态同步（`pr-status.ts` + Vault token + `CodingPrStatusPanel`） | 无 P1/P2 残余（Wave 5.3 已清零） | 已闭环（Wave 5.3） |
| 通用交互卡片与密钥库 | OpenHands confirmation mode、Open WebUI tools approval、1Password item usage history | L3+ | `core/chat/card-*`、`server/cards/*`、`SecretVault` 本机加密、question/secret/approval 卡片、卡片 token/幂等/过期、密钥轮换/吊销；**Wave 5.4 新增** `card-history.ts` 卡片历史中心（筛选/游标/状态计数/超时过期/终态清理 + 工作台 `CardHistoryCenter`）与 Vault 密钥使用追溯（`secret.use` 审计零明文 + `SecretUsageCard`） | 无 P1/P2 残余（Wave 5.4 已清零） | 已闭环（Wave 5.4） |
| 记忆 Memory | Mem0、Letta（MemGPT）、Zep、portable-memory | L3 | `core/memory/*` 支持 facts/blocks/向量/打分/隐私与 Agent 工具 `remember_fact` / `recall_facts` / `forget_fact`；**Wave 2** `MemoryAdminService` + `server/routes/memory.ts`（列表搜索/筛选/新建/编辑/置顶/撤回/恢复/删除/批量清理/核心块 CRUD + 容量与权限校验）与设置页 `MemorySection`；**Wave 3 续批** 增加带 SHA-256 完整性校验的 JSON/Markdown 导出与三策略导入（merge/overwrite/skip）、逐项预览与配额提示、Mem0 外部数组兼容、冲突检测/合并/保留/忽略面板；`memory-admin.spec.ts` 6 例、`memory-portability.spec.ts` + `memory-conflicts.spec.ts` 8 例、`memory-settings.spec.ts` 5 例 | 长期记忆自动提炼策略（从对话中自动抽取/晋升/遗忘的定时治理与可解释候选队列） | Wave 4 |
| 自动化 Automations | n8n、Huginn、Temporal（本地轻量替代 Dagu） | L3 | `server/automations.ts`、`automation-delivery/*`、`automation-schedule.ts`、`scheduler.ts` 基础触发/投递/风险提示；**Wave 2** schema v29 可配置 `retryPolicy`/`misfireGraceMs`、`retrying` 状态与 `attempts/nextRetryAt`、`tickRetries` 自动重试/投递终态回调、工具 schema 3.1.0、起草台「失败与补跑」区与履历重试展示；**Wave 3 续批** schema v30 增加失败告警聚合/确认/解决/严重阈值、并发策略 `skip`/`queue`（排队上限 1）与 `queued` 状态、`Idempotency-Key` 幂等重放/冲突检测、带 SHA-256 的导入导出（skip/overwrite/copy + 逐项决策，导入强制待确认草稿）、告警中心/迁移备份栏/导入对话框；`automation-governance.spec.ts` 7 例、`automation-resilience.spec.ts` 5 例、`automations-view.spec.ts` 8 例；**Wave 5.5** 外部通知中心（SMTP/飞书加签/钉钉/企微/Webhook，Vault 引用存钥、SSRF 默认拒私网、降级重发）与 Alertmanager 级 silence/inhibit/quietHours/group_interval/matchers 分流/sendResolved/超时升级（10 条后端专项测试通过） | 无 P1 残余（远程跨机渠道属单机边界外） | 已闭环（Wave 5.5） |
| MCP 生态 | modelcontextprotocol/servers、MCP Inspector、FastMCP、mcp-use | L3 | `core/mcp/*`：stdio/http 连接、OAuth、协议、resources、sampling、server 端、registry 与安全测试；Wave 4.1 三级工具策略与连接/重试/耗时诊断；**Wave 5.1** 「MCP 服务」独立面板：工具热重载策略矩阵、服务器默认审批/白名单/退避重连配置、自动重连监督器（指数封顶+jitter、熔断与手动复位）、远程 Prompt allowlist 浏览（untrusted 标记）与本地 Prompt 模板工作台（CRUD/变量渲染/导入导出三策略） | 无 P1/P2 残余（Wave 5.1 已清零） | 已闭环（Wave 5.1） |
| 技能 Skills | Anthropic Agent Skills、Socket.dev / Semgrep、Sigstore cosign / policy-controller | L3 | 技能注册/锁定/版本/依赖/回滚、5 份快照、评测与市场；**Wave 5.1** 17 条供应链风险规则扫描评分、Ed25519 目录树签名与受信公钥库（`enforce-trusted` 强制门禁）、四类依赖冲突诊断、四安装链路 staging 前原子拦截 + 409 风险确认弹窗重试 + 在线预检只读扫描 | 无 P1/P2 残余（Wave 5.1 已清零） | 已闭环（Wave 5.1） |
| 插件 Plugin | OpenHands runtime、VS Code Extension Host、systemd 思路 | L3 | `plugins/*` 清单、进程隔离、原子重载与回滚、授权 grants、诊断与测试；`plugin-grants.spec.ts`；子进程 RSS/CPU 指标、退避重启/窗口熔断/自动禁用与资源面板（Wave 5.2 已完成） | 插件状态导出与依赖拓扑可视化（P2） | Wave 3（P2） |
| 工具与安全执行 | OpenHands runtime、Aider、Claude Code tools、Playwright MCP、VS Code LSP | L3+ | `core/tools-fs`、`core/powershell`、`core/search`、`core/browser`、`core/vision`、`core/code-intel`；沙箱、审批、SSRF、路径边界与安全测试；Wave 4.1 浏览器 20 工具（含 tabs/upload/evaluate/dialog 与自动探测 Chromium）；Wave 5.2 工具画像/按需禁用；**Wave 5.6** 搜索质量评分/近似去重/站点限速/缓存策略与 `research_verify` 多源核验；**Wave 5.7** 浏览器 23 工具（`browser_network_mock`/`browser_trace`/`browser_video` 证据 + 完整 Chromium 下载实机 5 passed）与 LSP 高级能力（`lsp_workspace_symbols`/`lsp_code_actions`/`lsp_rename`/`lsp_call_hierarchy`、5 预设握手诊断、配置 API/面板 UI；mock LSP 全流程 + 真实 TypeScript/Python 语言服务器实测通过） | 无 P1/P2 残余（Wave 5.7 已清零） | 已闭环（Wave 5.7） |
| 文档与材料 | LibreOffice、Stirling-PDF、MarkItDown、Tesseract | L3 | Office/PDF 读取编辑、PDF 预览与 OCR、materials 注册/导入、生成式 UI 视图；多组单测与 UI 预览 | 批量文档模板与格式校验报告、导出链路一致性抽查 | Wave 4（P2 回归/打磨） |
| 搜索与抓取 | SearXNG、Firecrawl、Playwright | L3 | 内置搜索/抓取工具、SSRF 防护、超时与限额；`ssrf.spec.ts`、搜索测试；**Wave 5.6** `quality.ts` 近似去重/质量评分/域名多样性、`rate-limit.ts` 站点级礼貌限速、`cache_mode`/`cache_ttl` 缓存策略、`verify.ts` 多源交叉核验 `research_verify`（四工具内联注册受契约扫描） | 无 P1/P2 残余（Wave 5.6 已清零） | 已闭环（Wave 5.6） |
| 子代理、并行与本地引擎 | OpenHands delegation、opencode、ACP（Agent Client Protocol） | L3- | `core/subagent`、`core/parallel`、本地引擎适配与调度器、隔离 worktree 写任务与 diff/证据回流、设置界面与 API 契约 | ACP 实时会话接入完善、按引擎能力矩阵选择读写/续聊、失败重试与成本上限 UI | Wave 3（P1） |
| 目标/计划与工作台 | Obsidian Tasks、Vikunja、AppFlowy、Todoist | L3 | `plugins/workbench/*`、`server` 工作台路由、repeat（daily/weekly/weekdays/monthly）、tags/projects/notes、30 天事件、卡片提醒、导入导出与月视图；**Wave 5.5** 到期提醒与 snooze（IANA 时区 DST 精确换算）、项目归档联动（revision 安全级联）、模板 CRUD/相对到期/拓扑防环展开/提取与批量依赖原子编辑（前端 `WorkbenchDueReminders`/`WorkbenchBatchTools`）；**Wave 5.6** 目标计划可编辑回写：稳定 step id、`revision` 乐观锁（409 `PLAN_REVISION_CONFLICT`）、`active/completed/cancelled` 生命周期、`replan_goal`/`cancel_plan` 工具、`/api/plugins/goal-plan/plan*` 路由与 `PlanEditorPanel` | 跨设备同步属单机边界外（明确不做） | 已闭环（Wave 5.5/5.6） |
| 缓存、成本与可观测 | Langfuse、LiteLLM、Helicone、OpenTelemetry | L3+ | `server` stats/trace/cache、L1/L2/L3 缓存、成本统计、checkpoint、运行诊断；OTel 生产级批导出/TraceID 采样/背压与重试/热配置 UI、预算多级告警与去重抑制、四维归因 CSV 导出、缓存失效诊断与工具画像启停（Wave 5.2 已完成） | 跨会话火焰图搜索与自定义看板（P2） | Wave 4（P2） |
| SDK / CLI / Headless | opencode、OpenAI Codex CLI、OpenHands SDK | L3- | typed approvals、`answerUserInput`、CLI 参数与交互审批、协议 fixture 对照、受控 loopback MCP 回桥与 turn 凭据撤销、ACP Server（stdio JSON-RPC）与 IDE 审批/取消 | ~~与 ACP 客户端联调的端到端脚本~~（**Wave 6.4 已闭环**：`scripts/acp-client-e2e.ts` 独立子进程 stdio 全链路联调，覆盖读文件、IDE 审批写文件、流式回复、`session/cancel` 取消恢复与 `session/load` 历史重放，见 `docs/ACP-SERVER.md`）；SDK 事件流订阅示例、离线协议兼容报告（其余非联调项不在 Wave 6.4 关闭范围内） | ACP 联调已闭环（Wave 6.4）；其余列 Wave 3（P1/P2） |
| 安全、权限与审计 | OpenHands security、本机 least-privilege 实践、Langfuse audit / retention | L3+ | local/trusted/remote 模式、读/写角色、mutation token、审批 token、密钥加密、审计表、422 条安全测试；Wave 4.3 统一权限与审计中心与导出；**Wave 5.4 新增** 审计保留策略配置（`audit-retention.ts` 按天数+最大行数精确预览/自动裁剪/立即清理 + `AuditRetentionCard`） | 无 P1/P2 残余（审计保留策略已清零；远程审计归档属单机边界外） | 已闭环（Wave 5.4） |
| 本地持久化与迁移 | SQLite WAL 运维实践、Litestream/restic 备份校验与恢复前安全快照、Vaultwarden 本地恢复体验 | L3- | SQLite + 不可变迁移 SQL + manifest checksum（schema v30）、`db.spec.ts` 升级/分页/迁移测试；**Wave 5.0** 分类保留策略（auto 7 / manual 10 / pre-restore 5）、人工/安全备份 `.partial` 原子落盘 + SHA-256/`integrity_check`/必需表校验、下载/校验/需 `confirm` 删除（最后一份与 pending 引用保护）、`confirm:true` 暂存恢复 + 下次启动二次校验原子替换与恢复历史/失败隔离、迁移前备份扫描、五类存储占用与 SQLite/WAL/freelist/表体积统计、设置 →「备份与恢复」总览/清单/历史/占用 UI；`maintenance-backup.spec.ts` 7 例、UI 5 例、E2E 1 例 | 租户工作区备份创建/恢复界面、定时计划与加密/异地归档（P2） | Wave 5.0 已补齐 P1 主体 |
| UI/UX 与无障碍 | shadcn/ui、Radix UI、Motion、LibreChat/LobeChat | L3 | 侧栏 5 入口、渐变/层级设计系统、响应式与布局单测、键盘 `/` 搜索、E2E 全量回归；本轮新增分支/导出/合并/清理入口 | 复杂长会话的虚拟滚动打磨、审批卡键盘可达性专项回归、空态引导补齐 | Wave 3（P2） |

## 3. Wave 1（本轮已落地）

### 3.1 会话分叉与导出
- 后端：`POST /api/sessions/:id/fork`（可不传 `messageId` 复制整段非 system 对话；传 `messageId` 复制到该条可见消息含；保留工具调用/回填配对，剥离旧 `traceId`/token/cost；保留工作区、模型、模式、角色与 agentMode；事务化写入新会话消息；配额/租户/隐藏消息校验）。`GET /api/sessions/:id/export?format=markdown|json`（仅输出可见对话，Markdown/JSON 均可下载；租户隔离）。
- 契约：`SessionForkRequest`、`SessionForkResponse`、`SessionExportFormat`、`SessionExportPayload`；生成物已同步。
- UI：`SessionHeader` 旁「会话操作」菜单 → 创建分支会话 / 导出 Markdown / 导出 JSON；分叉后通过事件刷新侧栏并切到新会话。
- 测试：`server/tests/session-branch.spec.ts` 3 例；`ui/e2e/cards-coding.spec.ts` 新增 1 条真实下载 E2E。

### 3.2 CodingSession v2：合并回基准分支与清理
- 合并动作：`merge` 进入审批卡体系；payload 绑定 session `headSha` + 全量 diff `digest` + `branch` + 目标 `baseBranch` + 目标基准提交 `targetBaseSha`。请求前校验主工作区已切到目标分支且干净；批准执行前再次校验摘要、分支、干净状态与基准提交（基准移动则拒绝）；以 `git merge --no-ff` 合并，冲突/失败自动 `merge --abort` 回滚并返回冲突文件，不改动会话 worktree。成功后会话标记 `merged`，仍可查看 diff，但禁止再开轮次/动作。
- 清理动作：`DELETE /api/coding/sessions/:id`，必须提交与分支名一致的 `confirmBranch`；运行中轮次拒绝；移除 linked worktree 与本地分支并标记 `deleted`；重复清理幂等；发送 `coding.updated` 事件。
- UI：编码会话面板新增「合并回基准分支」审批表单（无远端/密钥字段）、审批结果摘要、清理确认区（必须复述分支名）；会话状态显示「已合并/已清理」；审批卡元信息展示 `base` 短 SHA。
- 测试：`server/tests/coding-merge.spec.ts` 3 例覆盖合并成功/基准移动/审批后过期/脏工作区/分支不符/冲突回滚/清理确认与运行中拒绝；既有 `coding.spec.ts` 7 例回归通过；`coding-panel.spec.tsx` 6 例；`cards-coding.spec.ts` 新增 1 条合并审批 + 清理 E2E。

## 4. Wave 2（本轮已落地，2026-12-27）

### 4.1 记忆管理面（P0，对标 Mem0/Letta）
- Core/Admin：`MemoryAdminService`（`core/memory/admin.ts`、`admin-helpers.ts`、`admin-types.ts`）提供列表/统计、事实新建/编辑/撤回/恢复/永久删除/批量清理与核心块读写；沿用事实上限、核心块 32 上限、敏感内容拒绝、冲突引用过滤与事务持久化；`server/host/adapters/memory.ts` 走宿主端口，不让路由直接 import core。
- API：`GET /api/memory?q=&filter=all|active|pinned|expired|revoked&limit=&offset=`、`POST /api/memory/facts`、`PATCH /api/memory/facts/:id`、`POST /api/memory/facts/:id/revoke|restore`、`DELETE /api/memory/facts/:id`、`POST /api/memory/cleanup`、`GET /api/memory/blocks`、`PUT/DELETE /api/memory/blocks/:name`；错误码覆盖 `MEMORY_SENSITIVE`、`MEMORY_LIMIT_REACHED`、`MEMORY_BLOCK_LIMIT`、`MEMORY_CONFLICT_NOT_FOUND` 等；只读写走既有 403 `USER_AUTHORIZATION_REQUIRED`。
- UI：设置新增「记忆」页（`MemorySection`，导航 04 记忆 / 05 规则与技能 / 06 高级）——容量与置顶/核心块统计条、搜索 200ms 防抖 + 状态筛选、新建/编辑内联表单、置顶、撤回/恢复、删除确认、批量清理确认、核心块新增/编辑/删除确认；写操作串行防重入，失败保留表单并显示后端错误。
- 测试：`server/tests/memory-admin.spec.ts` 6 例（列表筛选/CRUD/撤回恢复/清理/核心块/敏感拒绝与只读 403）；`ui/e2e/memory-settings.spec.ts` 3 例（完整事实管理闭环、核心块 CRUD、保存失败保留表单）；设置页既有 E2E mock 与 tab 数组已补齐「记忆」。

### 4.2 自动化韧性（P0，对标 n8n/Temporal/Dagu）
- 数据/迁移：schema v29（`015_v29_automation_resilience.sql`，表重建幂等加列）——`automations.retry_max_attempts/retry_backoff_ms/retry_backoff_multiplier/misfire_grace_ms`，`automation_occurrences.attempts/next_retry_at` 与重试索引；默认 `maxAttempts=1`、`backoffMs=60s`、`multiplier=2`、`misfireGraceMs=24h`，兼容旧行为。`AUTOMATION_SCHEMA` 保持 v28 基础列，避免新库重放 v29 冲突。
- 调度/状态：新增 `retrying` 状态与 `attempts/nextRetryAt`；`tickRetries` 按退避策略重试（上限 1–5 次、等待 0–1h、倍率 1–10、单次延迟上限 24h），自动化暂停/取消/未确认时停止重试，活跃 run 冲突时延后 60 秒；`tickDue` 按每条自动化自己的补跑窗口跳过错过计划并记录原因（0 表示关闭补跑）；投递协调器把 `retrying` 视为冻结终态，run 失败终态回调幂等调度重试；`automation_update` 修改重试/补跑策略会重新进入待确认并清空 `nextDueAt`。
- 工具/UI：`automation_create` / `automation_update` 工具 schema 3.1.0 暴露 `retryPolicy` 与 `misfireGraceMs`；`AutomationDraftPanel` 新增「04 失败与补跑」区（最大尝试次数、首次等待秒数、退避倍率、补跑窗口），`AutomationRow` 显示策略摘要，执行履历显示「等待重试」、第 N 次尝试、下次重试时间与失败原因。
- 测试：`server/tests/automation-resilience.spec.ts` 5 例（默认值/非法参数/更新重确认、指数退避完整时钟推进与上限、暂停中断重试、补跑窗口 0/自定义/超窗、工具 schema）；`ui/e2e/automations-view.spec.ts` 11 例（新增策略字段创建/回填/保存断言、等待重试履历）。

### 4.3 Wave 3 P1：CodingSession 2.1（本轮已落地，2026-12-27；对标 Vibe Kanban / Conductor）
- 范围边界：仍是单机本地 Agent Harness，只补本地编码会话闭环；不引入多主机、配对、心跳、Team Room。
- 按轮次 diff：`GET /api/coding/sessions/:id/rounds/:roundId/diff` 只对 `completed/rolled_back` 且存在 `headSha` 且与 baseSha 不同的轮次返回 `computeRoundChangeState(baseSha, headSha)`（`ROUND_NO_DIFF` 400、`CODING_ROUND_NOT_FOUND` 404、`ROUND_COMMIT_MISSING` 404）；前端每轮按需展开 `CodingRoundDiff`，显示 base/head/文件数/changeId、文件列表与统一 diff。
- 单轮回滚：`POST /api/coding/sessions/:id/rounds/:roundId/rollback` 必须 `confirm === true`（400 `CONFIRM_REQUIRED`）；校验运行中轮次 409 `ROUND_RUNNING`、仅 completed 可回滚 409 `ROUND_NOT_ROLLBACKABLE`、worktree 干净 409 `WORKTREE_DIRTY`、目标/当前提交在历史中 409 `ROUND_NOT_IN_HISTORY`；执行 `git reset --hard round.baseSha` + `git clean -fd`，把最新到目标之间 completed 轮次标记 `rolled_back`，更新会话 `headSha` 并广播 `coding.updated`；主工作区不动。UI 二次确认面板说明“撤销本轮及之后、主工作区不受影响、工作树必须干净”，成功后行状态显示「已回滚」。
- 合并冲突预检：`resolveMergeTarget` 在 `assertMergeReady` 后调用 `git merge-tree --write-tree --name-only baseSha headSha`；有冲突时直接抛 409 `MERGE_CONFLICT`，响应 `details: { baseBranch, targetBaseSha, conflicts }`，不生成审批卡、不改主工作区；`executeMerge` 执行阶段冲突仍 `merge --abort` 回滚并返回结构化 `result: { action:'merge', baseBranch, branch, conflicts, failure:'merge_conflict' }`。UI 表单显示冲突文件清单与「重新检查冲突并重试」，失败审批卡展示冲突文件且不再误显示「已合并」。
- 外部丢失 worktree 安全清理：`DELETE /api/coding/sessions/:id` 路径严格限定 `codingRoot/<id>/worktree` 且拒绝 symlink/junction 逃逸（`WORKTREE_SYMLINK_ESCAPE`）；worktree 目录已被外部删除时走 `recoverMissingWorktree`（原仓库存在则 `git worktree prune` + `git branch -D`，再清理 context 目录），否则正常强制移除；清理说明文案同步提示该行为。
- 会话搜索与状态筛选：`GET /api/coding/sessions?q=&status=all|active|merged`（排除 deleted；对 title/branch/id/workspace_path/轮次 objective/summary 做不区分大小写子串匹配；非法 status 400 `INVALID_SESSION_STATUS`；按 `updated_at` 倒序 LIMIT 100）；UI 搜索框 200ms 防抖、状态下拉、清除按钮与过滤态空文案。
- 契约/测试：`contracts/api.ts` 增 `rolled_back` 与 `CodingRoundRollbackResponse` 并重生成 `ui/src/generated/{contracts,ui}.ts`；新增 `server/tests/coding-v21.spec.ts` 5 例（轮次 diff/回滚、搜索筛选、worktree 丢失与 symlink 拒绝、真实 HTTP 路由含 400/404/409 `details.conflicts`），更新 `coding-merge.spec.ts`；UI 单测新增 4 例（`coding-panel.spec.tsx` 10 例），E2E `cards-coding.spec.ts` 新增 1 条覆盖搜索/筛选/清除、轮次 diff/回滚确认、冲突提示与改回 main 重试。
- 门禁：后端全量 2189 例（2187 passed / 2 skipped / 0 failed）、`test:security` 422/422、`check:quality` EXIT=0（复杂度基线 139 未上调）、UI 单测 45 文件 / 204 例、`ui:typecheck` / `ui:build` 通过、全量 Playwright E2E **291 passed（8.3m）**；schema 保持 v29 无迁移。

### 4.4 Wave 3 续批：记忆可迁移与自动化治理（本轮已落地，2026-12-27；对标 Letta / Zep / Mem0 / portable-memory / n8n / Temporal）
- 范围边界：仍是单机本地自包含 Agent Harness；只补本地记忆和自动化治理闭环，不引入多主机、配对、心跳、Team Room。

#### 4.4.1 记忆导入导出与冲突治理（对标 Letta AgentFile、Zep 冲突/双时间线、Mem0 export/import、portable-memory）
- 数据与格式：`core/memory/{io-types,io-format,io-plan,io-apply,conflicts}.ts` 提供 `maharness.memory.bundle` v1（规范化 JSON + SHA-256 完整性摘要），支持导出 JSON / Markdown；导入解析兼容本机 bundle 与 Mem0 外部记忆数组，严格校验格式/版本/完整性、忽略危险/无效字段并生成结构化 warnings。
- 导入计划与写入：`POST /api/memory/import/preview` 不落库返回逐项计划（new/duplicate_text/id_conflict/block_conflict 等、处理动作、配额与 warnings），`POST /api/memory/import` 支持 `merge`（默认）/`overwrite`/`skip` 三策略，在事务内应用并对冲突项给出明确动作与结果计数；保留事实上限、核心块上限、敏感内容拒绝与租户隔离；写路由保持只读角色 403。
- 冲突治理：`GET /api/memory/conflicts` 列出未解决双向冲突（去重/稳定排序/租户隔离），`POST /api/memory/conflicts/resolve` 支持 `keep_a`/`keep_b`/`merge`/`dismiss`：保留一方会撤回另一方并清冲突引用，合并生成新的长期记忆并保留来源/时间，忽略仅清除冲突标记；已解决/不存在冲突有明确错误码。
- UI：设置 → 记忆新增「记忆冲突」卡片（并排展示 A/B 来源、置信度、置顶与正文；可保留 A/B、合并为新文本（预填 `A；B` 且限长可编辑）、忽略冲突；解决后立即刷新统计与列表）和「备份、导出与导入」卡片（下载 JSON/Markdown、打开导入对话框，支持选择文件或粘贴内容、三策略选择、预览计划/配额/warnings、确认导入后刷新并 toast 汇总）。`memory-settings.spec.ts` 新增冲突合并与导出/导入 2 条 E2E，共 5 例覆盖完整闭环。
- 测试：`server/tests/memory-portability.spec.ts` 与 `memory-conflicts.spec.ts` 共 8 例覆盖导出格式/完整性篡改/策略计划/事务写入/Mem0 兼容/冲突检测与合并/跨租户/权限。

#### 4.4.2 自动化告警聚合、并发排队、幂等键与迁移备份（对标 n8n error workflow/package、Temporal retry policies / durable alert dispatch）
- 数据/迁移：schema v30（`016_v30_automation_governance.sql`，manifest 登记 checksum）新增 `automations.overlap_policy`、自动化告警表/策略/持久化状态与 `automation_idempotency_keys`（含过期时间与请求指纹）。
- 失败告警聚合：自动化的最终失败按「每租户+每自动化至多一条未解决告警」聚合；`warning` 达阈值（默认 3 次，可调 1–20）升为 `critical`；`open → acknowledged → resolved` 状态机；相同 occurrence 重试/回调幂等不重复计数，重试期间不告警；后续运行成功自动解决并写入「后续运行成功，自动恢复」；已解决告警不可再确认（409 `AUTOMATION_ALERT_RESOLVED`），保留最近 200 条已解决记录；告警保留最近 200 条已解决。API：`GET /api/automations/alerts?status=&limit=`、`GET/PUT /api/automations/alerts/policy`、`POST /api/automations/alerts/:id/ack`、`POST /api/automations/alerts/:id/resolve`（可带说明），写端点只读 403。
- 并发策略：`overlapPolicy: 'skip' | 'queue'`，默认 `skip`（前一次未结束时拒绝并记录跳过原因）；`queue` 时前一次运行仍在执行则把本次 occurrence 置为 `queued` 排队，队列上限 1，超限跳过并写原因；运行结束后自动启动排队项；暂停/取消/删除自动化会清理 queued 项并说明原因；`queued` 在履历中展示排队状态与原因。工具/契约/表单同步字段与展示。
- 幂等键：`POST /api/automations` 与运行触发端点支持 `Idempotency-Key`（1–128 非空白/控制字符）；同 key 同指纹在 7 天内直接回放原结果（含 HTTP 状态/响应体），同 key 异载荷 409 `IDEMPOTENCY_KEY_CONFLICT`，失败请求不占用 key，非法 key 400 `INVALID_IDEMPOTENCY_KEY`，过期 key 自动清理。
- 自动化导入导出：`GET /api/automations/export` 导出 `maharness.automation.bundle` v1（规范化 JSON + SHA-256，最多 200 项，不含运行态 `state`/审批/下一次排期），文件名 `maharness-automations-YYYY-MM-DD.json`；`POST /api/automations/import/preview` 与 `/import` 支持 `skip`（默认）/`overwrite`/`copy` 以及逐项 `resolutions` 覆盖；严格校验格式/版本/完整性/重复 id/策略/触发器，整包解析失败原子不写入；导入结果一律强制为 `draft`（待用户确认）、`approval='pending'`、清空 `nextDueAt`；`overwrite` 保留原 id 并重置草稿，`copy` 生成新 id 新 UUID；跨租户 id 自动新建并给出 warning。
- UI：自动化页新增「失败告警」中心（未解决/全部/已解决筛选、计数、严重/状态徽标、首次/最近/确认/解决时间、确认、填写说明后标记解决、严重阈值表单保存）与「迁移与备份」栏（导出全部下载、导入对话框：文件/粘贴、策略、预览计划、逐项 skip/replace/copy 决策后重新预览、确认导入并提示导入项均为待确认草稿）；起草台新增并发策略选择，行卡与履历显示并发策略与 `queued` 状态。`automations-view.spec.ts` 新增告警、排队、导出导入 3 条 E2E 并回归旧 5 例，共 8 例。
- 架构/契约/测试：`AutomationReadPort`/`AutomationWritePort` 保持原有窄接口（3/6 方法），新增独立 `AutomationGovernancePort` 并由路由按 `alerts`/`portability` 子端口访问，框架审计基线不上调；`contracts/api.ts` 新增告警、导入导出、overlap 与 idempotency 相关类型并重生成；`server/tests/automation-governance.spec.ts` 7 例覆盖并发、告警幂等/阈值/成功恢复/权限、幂等键冲突与隔离、导入导出校验与草稿强制、HTTP 路由顺序与 schema v30 新列。

#### 4.4.3 本轮门禁与实机证据
- 后端：全量 `npm test` **2204 例（2202 passed / 2 skipped / 0 failed）**；`npm run test:security` **422/422**；`npm run check:quality` EXIT=0（lint / typecheck / boundaries / complexity 基线 139 未上调 / framework 未超基线 / contracts 一致 / coverage 21/21）；记忆专项 8 例、自动化治理 7 例、旧自动化三件套回归通过。
- UI：`ui` 类型检查通过、`npm test` **45 文件 / 204 例**、`npm run build` 通过；定向 Playwright `memory-settings.spec.ts` **5 passed**、`automations-view.spec.ts` **8 passed**；全量 Playwright E2E **296 passed（10.0m）**（含全部既有页面与 axe/响应式回归）。
- 仍待后续：长期记忆自动提炼策略、自动化外部通知通道（如 Webhook/邮件，需另行评估 SSRF/凭据/单机边界）；不改变现有本地范围。

### 4.5 Wave 4.0（本轮已落地，2026-12-27；全项目逐项对齐首批）

> 详细逐域清单、缺口评级与下一波排序见 `plan/whole-project-alignment-audit-2026-12-27.md`；本节只记录本轮实做与验证。

- **框架并行只读工具**：`agent-tool-preflight.ts` 增加静态只读安全判定；`agent-tool-turn.ts` 将连续只读工具按最多 4 个并行、写/外部/审批工具保持串行，结果与事件严格按原调用顺序回填；提前 boundary 预检消息延迟到对应调用位置；新增 `core/chat/tests/parallel-tool-calls.spec.ts` 2 例通过。
- **LSP 工具对齐**：`lsp.ts` / `index.ts` 增加 `lsp_references` 与 `lsp_symbols`（1-based 行列、最多 200 条、`truncated`、`contentTrust: untrusted`）；补齐 `core/code-intel/plugin.json` 工具授权（修复插件加载时“未获准注册 capability tool:lsp_references”）；新增插件 handler 测试（含路径越界拒绝）通过。
- **浏览器操作对齐**：新增 `browser_back/forward/reload/hover/select/wait_for/console`，页面会话采集 console/pageerror（上限 200 条）；实机 `browser.spec.ts` 4 passed / 1 skipped（下载用例需 `MAHARNESS_TEST_DOWNLOAD=1` 与完整 Chromium，测试浏览器 1243 需通过 `MAHARNESS_TEST_BROWSER` 指定）。
- **工作台任务依赖**：任务 `blockedBy`（最多 8 个、去重、无自引用/环/悬空）、阻塞完成保护（`ITEM_BLOCKED` 409）、删除清理、重复任务不继承依赖、导入/合并后依赖图收敛；`workbench_add_task`/`workbench_update_task` 工具与 UI 编辑前置任务、任务行阻塞徽标、完成勾选框禁用、批量完成阻塞保护；修复浅色主题 `--wb-amber` 对比度（4.34→5.03）通过 axe；`plugins/workbench/tests/merge.spec.ts`、`core/todo/tests/items.spec.ts` 新增依赖用例通过，UI 单测与 `e2e/workbench.spec.ts` 6 例通过。
- **全项目审计**：新增 `plan/whole-project-alignment-audit-2026-12-27.md`，覆盖内核/框架循环/上下文/工具/浏览器/代码智能/插件/技能/MCP/记忆/会话/CodingSession/卡片密钥/自动化/工作台/UI/缓存可观测/安全/SDK/评测等逐项缺口，反转提前 L3；Wave 4.1+ P0 已列出（浏览器 tabs/upload/evaluate/dialog、MCP 工具策略与诊断、并行批对抗测试、工作台依赖导入导出与边界、全量门禁）。
- **复杂度收口**：为满足“基线只降不升”拆分新模块（`core/chat/agent-parallel.ts`、`core/code-intel/lsp-{symbols,tools}.ts`、`core/browser/{actions,console-tool}.ts`、`core/todo/{dependency,errors,fingerprint}.ts`、`plugins/workbench/{dependencies,merge-list}.ts`、`ui/src/plugins/workbench/TaskCheck.tsx`），复杂度基线保持 139 个文件不上调，框架/边界/契约/覆盖检查全部通过。
- **全量门禁**：后端全量 `npm test` **2210 例（2208 passed / 2 skipped / 0 failed）**；`npm run test:security` **422/422**；`npm run check:quality` EXIT=0（lint / typecheck / boundaries / complexity / framework 14314 < 14340 / contracts / coverage 21 项）；UI 单测 **45 文件 / 204 例**、`ui:typecheck` / `ui:build` 通过、`e2e/workbench.spec.ts` **6 passed**（含依赖阻塞、键盘与 axe 明暗回归）；浏览器实机 `browser.spec.ts` **4 passed / 1 skipped**（下载用例需完整 Chromium 与 `MAHARNESS_TEST_DOWNLOAD=1`）。

### 4.6 Wave 4.1（P0 已完成收口，2026-12-27）

- **框架并行对抗**：`parallel-adversarial.spec.ts` 7 例通过——混合只读+写+审批串行、boundary hook 先于批内 handler 且拦截项按原序回填、批内 abort 不执行后续写工具、超时快慢混合不拖慢批次、账本/finish/工具结果按调用序、`maxTurns` 预算耗尽禁工具、并发峰值实测 ≤4。
- **浏览器扩展**：`browser_tabs` / `browser_upload` / `browser_evaluate` / `browser_dialog` 落地并注册；dialog/console/pageerror 观测、自动探测本机 Chromium（`MAHARNESS_BROWSER_PATH` / `PLAYWRIGHT_*` / 缓存 / 系统浏览器 / PATH）、`browser_close` 回收 browser 进程，插件工具授权补齐 20 工具；实机 `browser-extended.spec.ts` 2 passed、`browser.spec.ts` 4 passed / 1 skipped。
- **MCP 工具策略与诊断**：`core/mcp/tool-policy.ts` 三级继承解析；`planMcpTools` 处理 allowlist/禁用/重名冲突与工具状态；`diagnostics.ts` 记录 attempt/failure/reconnect 与耗时；`mcp_status` 支持 server 过滤并输出策略/健康；`mcp-policy.spec.ts` 3 passed（含真实 stdio fixture 与坏 server 重连诊断）。
- **工作台依赖闭环**：导入/导出保留并收敛 `blockedBy`；删除/归档/取消/项目删除清理依赖并推进版本；恢复与重复任务语义固化；`dependency-roundtrip.spec.ts` 6 passed；`e2e/workbench.spec.ts` 扩展至 **8 passed**（键盘阻塞完成/Enter/Escape 编辑、JSON 导出 Blob 断言与合并导入、axe）。
- **全量门禁**：后端全量 `npm test` **2228 例（2227 passed / 1 skipped / 0 failed）**；`test:security` **422/422**；`check:quality` EXIT=0（lint / typecheck / boundaries 7/7 / complexity 基线 139 未上调 / framework kernel 14314 < 14340 / contracts / coverage 21 项）；定向回归 8 spec 72 tests 通过；UI 单测 45 文件 / 204 例、`ui:build` 通过、工作台 E2E 8 passed；浏览器实机扩展 2 passed + 既有 4 passed / 1 skipped。

### 4.6.1 Wave 4.2 P1（消息级分支与编辑重发，2026-12-27）

- **后端与契约**：`POST /api/sessions/:id/fork` 增加 `boundary?: 'through' | 'before'`（through 默认包含目标消息，before 排除目标消息）；无 messageId 传 before 或非法值 400；`contracts/api.ts` 与生成类型同步；`session-branch.spec.ts` 3 passed。
- **消息级 UI**：气泡菜单新增「从此消息分支」「编辑并重发」（用户消息可编辑、流式中隐藏）；`MessageEditDialog` 预填/校验/错误内联/保留图片提示；`session-branch-events.ts` Promise 化请求 + 60s TTL 一次性草稿；`use-session-load` 历史装载完成后消费草稿广播就绪，`use-chat-send` 自动发送到新分支避免竞态；抽离 `use-message-branch-edit.ts`、`MessageMenuItems`、`useEditState` 保持复杂度基线 139 不上调。
- **导出/CI 修复**：Blob URL 回收延迟 1000ms + `session-branch-export.spec.ts` 2 passed 回归；`ci.yml` concurrency 取消旧运行、`e2e.yml` 收敛为 bubble-menu 冒烟；E2E 将连续两次 Blob 下载拆为 Markdown/JSON 两条单下载用例，规避 Chromium 同页多文件下载拦截。
- **全量门禁**：后端全量 `npm test` **2228 例（2227 passed / 1 skipped / 0 failed）**；`test:security` **422/422**；`check:quality` EXIT=0（complexity 139 / framework 14314 < 14340 / boundaries 7/7 / contracts / coverage 21）；UI 单测 **47 文件 / 214 例**、`ui:typecheck` / `ui:build` 通过、`e2e/cards-coding.spec.ts` **9 passed（21.0s）**。

### 4.6.2 Wave 4.3 P1（统一权限与审计中心，2026-12-27 续批）

- **后端与契约**：`server/security-center/snapshot.ts` 聚合 8 类权限视图（无 apiKey/密文/明文）；`server/routes/security-center.ts` 提供 `GET /api/security/center`、`GET /api/security/secrets`、`POST /api/security/secrets/vault/:ref/rotate`、`DELETE /api/security/secrets/vault/:ref`，纳入 admin 守卫并登记契约；审计查询下沉 `server/store/audit-repo.ts`，`GET /api/security/audit` 支持过滤/分页/JSON 与 CSV（BOM、RFC 4180、防 Excel 公式注入）。
- **密钥与管理动作审计**：SecretVault 新增版本/轮换次数/轮换时间/创建时间元数据与 `rotate`/`describe`，兼容旧文件；Provider 创建/更新/Key 轮换/删除、卡片保存密钥、保管库轮换/吊销均写审计（仅 capability/object/reason 摘要，不写密钥）。
- **界面**：设置页新增「权限与审计」一级分类（位于「高级」前），汇聚安全姿态、权限总览 6 指标 + 网络边界、工作区权限、规则/审批策略、工具/插件/MCP 权限卡、密钥轮换/吊销与审计筛选分页/CSV+JSON 导出；原「高级」页移除安全与工作区权限并同步序号文案；独立 `security-types.ts` / `security-api.ts` 不增长 `api.ts` 基线，复杂度门禁全过。
- **测试与全量门禁**：后端 `security-center.spec.ts` **9 passed**；UI `security-center-cards.spec.tsx` **3 passed**；后端全量 `npm test` **2237 例（2236 passed / 1 skipped / 0 failed）**；`test:security` **422/422**；`check:quality` EXIT=0（complexity 139 / framework 14314 < 14340 / boundaries 7/7 / contracts / coverage 21）；UI 单测 **48 文件 / 217 例**、`ui:typecheck` / `ui:build` 通过；`settings-redesign.spec.ts` + `settings-layout.spec.ts` **41 passed（2.1m）**，含明暗/768/390 可访问性与 axe。

### 4.6.3 Wave 4.4 P1（记忆自动抽取/晋升/遗忘队列与语义冲突 + 本地 embedding，2026-12-27 续批）

- **对标与边界**：对照 Mem0 自动抽取/语义查重与预算控制、Letta/MemGPT 记忆块与睡眠整理、Zep 双时间线/冲突消解、OpenAI Embeddings 兼容接口与 Ollama 本地部署；保持单机本地自包含边界，不引入多主机/团队共享/云端依赖，未配置 embedding 时零模型成本运行。
- **后端核心（`core/memory` 扩展至 36 文件）**：新增 `extract-rules.ts`（命令前缀/偏好/约束/身份/决策/经验规则、问句与敏感内容跳过、4–240 字边界、sha256 指纹幂等）、`governance-extract.ts`（候选创建/同源重复见次增强、拒绝后不再重复创建、零模型词法冲突预检、`after_llm` 钩子自动抽取与 autoPromote 策略）、`semantic-conflicts.ts`（bigram/cosine 相似 + 否定、反义词、回复语言/代码语言/居住地取值矛盾检测）、`governance-promote.ts`（查重合并 reinforceCount/lastConfirmedAt、配额回滚候选仍 pending、冲突互链、auto 模式有冲突保持待审）、`forget-queue.ts`（过期/低置信/陈旧扫描、保留 snooze、遗忘撤回并清向量、可恢复、孤儿清理与容量上限）、`governance.ts` 与 `governance-store.ts`（策略持久化、租户隔离、候选 TTL/上限 300、遗忘队列上限 200）、`embedding-*` 与 `runtime-embedding.ts`（OpenAI 兼容 `/embeddings`、`apiKeyEnv` 仅存变量名、4 秒–120 秒超时、维度校验、批大小 1–16、月度 token/成本预算 + 价格估算、超限拒绝不发请求、失败/维度不符/空向量自动回退本地 bigram、6 位成本精度容差）。
- **HTTP 契约与路由（14 端点）**：`GET /api/memory/governance`、`GET/POST /api/memory/candidates*`（列表筛选分页、分析、晋升、拒绝）、`POST /api/memory/extract`、`GET /api/memory/forget-queue`、`POST /api/memory/forget-queue/{scan,:id/keep,:id/forget}`、`GET/PATCH /api/memory/embedding`、`POST /api/memory/embedding/test`、`PATCH /api/memory/governance/policy`；写接口走 `requireWrite`，租户隔离、参数/配额/错误码与事务回滚测试覆盖；`contracts/api.ts` 新增治理 wire 类型并重生成 `ui/src/generated/contracts.ts`（1090 行）。
- **设置页 UI**：`MemoryGovernanceGroup` 串联四张卡片——治理策略（自动抽取/自动晋升开关、4 个阈值、陈旧天数、候选保留天数与总览指标）、候选队列（状态筛选/搜索、从文本抽取、分析冲突、晋升、带可选原因拒绝、冲突事实互链）、遗忘队列（陈旧天数/包含过期开关、扫描、保留 30 天、遗忘并撤回、状态筛选）、本地 Embedding（启用开关、Base URL/模型/环境变量名/超时/维度/批大小/预算/单价、连接测试、预算进度条与月度用量、失败与超预算状态）；独立 `memory-governance-api.ts` 不增长 `api.ts` 基线；草稿同步按配置切片 key 处理，避免其他操作刷新用量时覆盖未保存编辑。
- **测试与全量门禁**：后端新增 `memory-governance.spec.ts` 7 例 + `memory-embedding.spec.ts` 3 例（记忆 5 文件共 24 passed）；UI 新增 `memory-governance-draft.spec.ts` 4 例；`memory-settings.spec.ts` E2E 扩至 **7 passed（23.1s）**（覆盖策略保存、抽取/分析/晋升互链/拒绝、遗忘扫描/保留/遗忘、Embedding 前端校验/连接测试/保存与预算状态）；后端全量 `npm test` **2247 例（2246 passed / 1 skipped / 0 failed）**、`test:security` **422/422**、`check:quality` EXIT=0（complexity 139 / framework 14314 < 14340 / boundaries 7/7 / contracts 1090 行 / coverage 21）；UI 单测 **49 文件 / 221 例**、`ui:typecheck` / `ui:build` 通过。
- **剩余缺口（P2）**：模型驱动的 LLM 抽取/精炼与记忆质量评测基准、多跳矛盾推理、embedding 密钥接入 SecretVault（当前仅环境变量名）；不改变单机本地边界。

### 4.6.4 Wave 5.0 P1（本地备份恢复与数据运维中心，2026-12-27 续批）

- **对标与边界**：对照 SQLite WAL 运维实践（在线热备/完整性/`user_version` 检查）、Litestream/restic 的备份校验与恢复前安全快照、Vaultwarden/Synology 类本地恢复体验；严格保持单机本地自包含，不引入多主机/云端对象存储/定时守护进程；恢复采用「暂存 + 下次启动生效」，不对运行时 SQLite 连接做原地替换。
- **后端核心（`server/maintenance/*`、`server/store/sqlite/backup.ts`）**：`backup-names.ts` 定义 `AUTO_BACKUP_KEEP=7`、`MANUAL_BACKUP_KEEP=10`、`SAFETY_BACKUP_KEEP=5`、兼容旧启动备份 `agent-YYYY-MM-DDTHH-MM-SS.db`、新人工/安全备份 `agent-<ISO毫秒>-manual|pre-restore|pre-migration.db`、`allocateBackupPath` 毫秒避冲突与 `backupPath` 路径穿越拒绝；`backup-inspect.ts` 校验文件名/存在性/SHA-256/`integrity_check`/必需表与行数并返回 tables/sessions/messages；`backup-service.ts` 人工/安全备份先写 `.partial` 再原子改名并校验、删除需 `confirm:true` 并拒绝被 pending 引用/最后一份备份；`restore-apply.ts` 暂存 `data/restore-pending.json` 并在 `Store.autoMaintain` 打开 DB 前二次校验（完整性与 sha256/schema）、刷新安全快照、备份复制到临时文件校验后移走旧库并原子换入、清 `-wal/-shm`、写 `data/restore-history.json`（保留 20 条）；非法/失败 pending 隔离为 `restore-pending.failed-<ts>.json` 不阻断启动；`storage-report.ts` 只读汇总 database/backups/tenant-backups/migration-backups/other 五类占用、topEntries 前 8、磁盘容量与 SQLite/WAL/freelist/页大小/表体积；`Store.maintenanceStats` 复用 `databaseStats`。
- **HTTP 契约与路由（`server/routes/maintenance.ts` + `server/api-contract.ts`）**：`GET /api/maintenance/db` 聚合 schemaVersion/integrity/issues/backups(kind)/pendingRestore/lastRestore/restoreHistory/migrationBackups/backupPolicy/database/storage；新增 `GET /api/maintenance/db/backups/:name/download`、`POST .../:name/verify`、`DELETE .../:name`（body `confirm:true` 或 query）、`POST /api/maintenance/db/restore`（`{name, confirm:true}`）、`POST /api/maintenance/db/restore/cancel`；写操作单飞 busy（并发 409 `MAINTENANCE_BUSY`、closing 503），活跃 run 存在时暂存恢复 409 `ACTIVE_RUNS`，已有 pending 409 `RESTORE_ALREADY_PENDING`，高 schema 409 `BACKUP_SCHEMA_AHEAD`，缺 confirm 400 `CONFIRM_REQUIRED`，未知/损坏 404/422；审计能力 `maintenance.backup.create/delete`、`maintenance.restore.stage/cancel`；`contracts/api.ts` 与生成物同步（`ui/src/generated/contracts.ts` 1223 行）。
- **设置页 UI（`ui/src/backup-api.ts` 与 `ui/src/components/backup-center/*`）**：设置新增一级分类「备份与恢复」（系统组位于「权限与审计」之后、「高级」之前，原高级编号 07→08）；页面包含健康总览（完整性、schema、策略、issues、pending 恢复 banner 与取消、最近恢复结果）、备份清单（类型筛选/搜索/校验结果/下载/暂存恢复与删除二次确认、无资格禁用与提示、空态与无筛选结果态）、恢复历史与迁移前备份、存储占用（磁盘容量条、五类占用条、顶层排行、SQLite 主库/WAL/页数与 freelist、前 6 表体积条）；动作单飞门闩、迟到响应防污染、Blob 下载 60s 回收、Axios 风格错误提示与 toast。
- **测试与全量门禁**：后端 `maintenance-backup.spec.ts` **7 passed**；UI 新增 `backup-center-cards.spec.tsx` **5 passed**；E2E 新增 `backup-settings.spec.ts` **1 passed（12.9s）**（含 axe 与 1440 截图、筛选/搜索、校验、暂存确认/banner/禁用/取消、删除确认、立即备份），并同步 `settings-redesign.spec.ts` / `settings-layout.spec.ts` 的 TABS 与 fixtures；后端全量 `npm test` **2254 例（2253 passed / 1 skipped / 0 failed）**、`test:security` **422/422**、`check:quality` EXIT=0（complexity 139 / framework 14314 < 14340 / boundaries 7/7 / contracts 1223 行 / coverage 21）；UI 单测 **50 文件 / 226 例**、`ui:typecheck` / `ui:build` 通过；全量本地 E2E 首轮 303 passed / 2 failed（`workbench-redesign.spec.ts` 周一重复键夹具 bug，修复后定向 **12 passed / 39.7s**）；推送 `f599b5b` 后 CI `52136220099` / E2E `52136220096` / CodeQL `52136220150` / Release `52138011688` 全 success，自动发布 v0.6.0（`76c3ef9`）。
- **剩余缺口（P2）**：租户工作区备份（`tenant-backups`）目前仅纳入占用统计，未提供界面创建/恢复；定时计划、加密归档与异地副本未纳入；不改单机本地边界。

### 4.7 下一批（Wave 4.2+ 候选）

- P1：自动化外部通知与告警抑制升级（**已完成 Wave 5.5**）、搜索质量/限速/缓存/多源核验、压缩事实保护样本、计划编辑回写、MCP 只读并行（**已完成 Wave 5.6**）、长会话虚拟滚动、浏览器 trace/video 与网络 mock（导出图片与分支谱系/消息版本切换、CodingSession 人工冲突解决与卡片历史中心密钥使用追溯已完成 Wave 5.3/5.4；备份恢复 UI/迁移前备份/占用面板已完成 Wave 5.0；记忆自动提炼/遗忘与语义冲突已完成 Wave 4.4；技能安装前风险扫描/签名策略与 MCP 策略/重连/Prompt 面板已完成 Wave 5.1；可观测预算告警/OTel 生产化/归因导出/缓存诊断/工具画像/插件崩溃自愈监督已完成 Wave 5.2）。
- P2：kernel 大文件拆分继续只降不升、Windows 长路径/跨卷恢复、视觉回归基线、复杂卡片键盘全链路。
- 不再使用“已达 L3 不盲目加范围”的旧表述：是否继续加固一律以审计文档逐项缺口和实测证据为准，未过 P0/P1 对照的域不标 L3。

## 5. Wave 3 续批 / Wave 4（P1/P2 储备）

- **会话体验**：消息级分支 UI 与编辑重发（Wave 4.2 已完成，through/before + 自动发送）；剩余分支谱系/消息版本切换、导出保留图片。
- **卡片与密钥中心**：密钥列表/轮换/吊销与审计导出已完成（Wave 4.3）；剩余审批/密钥历史检索、按卡片/编码会话追溯密钥引用。
- **引擎与 ACP**：ACP 端到端联调脚本、按引擎能力配置、失败重试/成本上限。
- **工作台**：导入导出、月视图、提醒升级与 snooze、项目归档联动、模板与批量依赖编辑（**已完成 Wave 5.5**）。
- **记忆治理**：Wave 4.4 已完成自动抽取/晋升/遗忘队列、语义冲突检测、本地 OpenAI 兼容 embedding 与月度预算/回退；剩余 LLM 抽取与记忆质量评测（P2）。
- **可观测/备份**：预算告警、成本归因导出、OTel 生产化、缓存失效诊断、工具画像启停与插件重启监督已完成 Wave 5.2（备份恢复 UI/校验/暂存恢复与占用面板已完成 Wave 5.0；剩余租户工作区备份创建恢复与定时/加密归档）。
- **持续回归**：以 `whole-project-alignment-audit-2026-12-27.md` 的逐域缺口为准，先关闭 P0/P1 再讨论 L3；每批同样通过全量门禁与 E2E。

## 6. 验收与门禁（每批通用）

```powershell
Set-Location D:\DEEPSEEK\maharness\web-agent
npm run typecheck
npm run check:quality
npm run check:complexity
npm test
npm run test:security
Set-Location .\ui
npm run typecheck
npm test
npm run build
.\node_modules\.bin\playwright.cmd test <新增或相关 spec>
```

- 新增/修改契约必须运行 `node scripts/check-contracts.mjs --write` 并提交生成物。
- 新增复杂度违规文件必须拆分，不提高 `plan/complexity-baseline.json` 基线。
- 完成前同步 `HANDOFF.md` 与相关 README，提交并推送 `origin maharness`，确认 `git status --short` 为空。