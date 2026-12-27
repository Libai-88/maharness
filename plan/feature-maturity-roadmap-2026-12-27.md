# maharness 功能成熟度路线图（2026-12-27）

> 目标：把 maharness 的每个功能域都做到「成熟产品级」，并且**单独拎出来能对标该领域的专精开源项目**。
> 边界不变：单机、本地、自包含的 Agent Harness；不引入多主机、配对、心跳、runtime JWT、Team Room。
> 评级是内部排期尺子（L1 原型 / L2 可用 / L3 成熟 / L4 专精级），不是对外宣传结论。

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
| 聊天会话与导出 | OpenHands、opencode、LibreChat、ChatGPT/Claude Code 会话模型 | L3- | `server/routes/sessions.ts`（列表/分页/搜索/改名/归档/置顶/批量删除/checkpoint）；`ui` 侧栏与消息分页；**Wave 1 新增** `session-branch.ts` 分叉与 Markdown/JSON 导出、`SessionBranchMenu`、单测 + E2E | 消息级分叉 UI 与分支谱系视图、编辑后重发、导出保留图片、会话合并/搬迁 | Wave 3 |
| 编码会话 CodingSession | Vibe Kanban、OpenHands、Conductor、Claude Code worktree | L3 | `server/coding/*` 持久 linked worktree、轮次提交、diff/digest；**Wave 1** merge 审批（绑定 headSha/digest/targetBaseSha）、冲突自动中止回滚、`merged` 状态、复述分支名清理 worktree/分支；**Wave 3 2.1 新增** 按轮次 diff 与二次确认回滚（`rolled_back` 状态、必须重置到轮次 baseSha 且工作树干净）、`git merge-tree` 无副作用冲突预检并返回冲突文件（`MERGE_CONFLICT` + `details.conflicts`）、worktree 外部丢失时安全 prune/删分支清理（拒绝 symlink/junction 逃逸）、会话搜索与状态筛选；`CodingSessionsPanel` UI 搜索/筛选、轮次 diff/回滚确认、冲突文件清单与重试按钮；后端 15 例定向 + 新增 1 条 E2E。 | 手动冲突解决编辑流、会话批量管理、PR 状态同步 | 已做 2.1；余项 P2 |
| 通用交互卡片与密钥库 | OpenHands confirmation mode、Open WebUI tools approval、Vaultwarden 类本机密钥生命周期 | L3- | `core/chat/card-*`、`server/cards/*`、`SecretVault` 本机加密、question/secret/approval 卡片、卡片 token/幂等/过期、聊天与工作台提醒；E2E `cards-coding.spec.ts` | 卡片历史中心/按会话筛选、密钥列表与轮换/撤销 UI、卡片过期清理策略、审批审计导出 | Wave 3 |
| 记忆 Memory | Mem0、Letta（MemGPT）、Zep | L3- | `core/memory/*` 支持 facts/blocks/向量/打分/隐私与 Agent 工具 `remember_fact` / `recall_facts` / `forget_fact`；**Wave 2 新增** `MemoryAdminService` + `server/routes/memory.ts`（列表搜索/筛选/新建/编辑/置顶/撤回/恢复/删除/批量清理/核心块 CRUD + 容量与权限校验）与设置页 `MemorySection`（统计条、长期记忆卡、核心块卡、确认弹窗）；`memory-admin.spec.ts` 6 例 + `memory-settings.spec.ts` 3 例 | 记忆导入导出、冲突合并 UI、长期记忆自动提炼策略 | Wave 3 |
| 自动化 Automations | n8n、Huginn、Temporal（本地轻量替代 Dagu） | L3- | `server/automations.ts`、`automation-delivery/*`、`automation-schedule.ts`、`scheduler.ts` 基础触发/投递/风险提示；**Wave 2 新增** schema v29 可配置 `retryPolicy`（含首次 1–5 次、等待 0–1h、退避倍率 1–10）与 `misfireGraceMs`（0–7 天）、`retrying` 状态与 `attempts/nextRetryAt`、`tickRetries` 自动重试/投递终态回调、工具 schema 3.1.0；`AutomationDraftPanel`「失败与补跑」区与履历重试展示；`automation-resilience.spec.ts` 5 例 + `automations-view.spec.ts` 11 例 | 失败告警聚合、并发/幂等键可配置、自动化导入导出 | Wave 3 |
| MCP 生态 | modelcontextprotocol/servers、FastMCP、mcp-use | L3 | `core/mcp/*`：stdio/http 连接、OAuth、协议、resources、sampling、server 端、registry 与安全测试；设置页与审批链路 | 工具级授权策略 UI、prompt 模板面板、连接健康度诊断与自动重连策略 | Wave 3（P1/P2） |
| 技能 Skills | Anthropic Agent Skills、开源 skills 市场生态 | L3- | 技能注册/锁定/版本/依赖/回滚、5 份快照、评测与在线市场；`SkillsOnlineMarket` 与本地市场；UI 重设计测试 | 技能级权限与沙箱差异说明、安装前静态风险扫描、市场来源签名/校验 | Wave 3（P2） |
| 插件 Plugin | OpenHands runtime、VS Code Extension Host 思路 | L3- | `plugins/*` 清单、进程隔离、原子重载与回滚、授权 grants、诊断与测试；`plugin-grants.spec.ts` | 插件资源配额面板、崩溃自动重启策略可视化、插件状态导出 | Wave 3（P2） |
| 工具与安全执行 | OpenHands runtime、Aider、Claude Code tools、Playwright MCP | L3 | `core/tools-fs`、`core/powershell`、`core/search`、`core/browser`、`core/vision`、`core/code-intel`；沙箱、审批、SSRF、路径边界与安全测试 | 浏览器自动化录制/回放、工具调用成本/延迟画像、失败自动降级策略 | Wave 4（P2） |
| 文档与材料 | LibreOffice、Stirling-PDF、MarkItDown、Tesseract | L3 | Office/PDF 读取编辑、PDF 预览与 OCR、materials 注册/导入、生成式 UI 视图；多组单测与 UI 预览 | 批量文档模板与格式校验报告、导出链路一致性抽查 | Wave 4（P2 回归/打磨） |
| 搜索与抓取 | SearXNG、Firecrawl、Playwright | L3 | 内置搜索/抓取工具、SSRF 防护、超时与限额；`ssrf.spec.ts`、搜索测试 | 站点级缓存策略配置、搜索结果去重/引用质量评分 | Wave 4（P2） |
| 子代理、并行与本地引擎 | OpenHands delegation、opencode、ACP（Agent Client Protocol） | L3- | `core/subagent`、`core/parallel`、本地引擎适配与调度器、隔离 worktree 写任务与 diff/证据回流、设置界面与 API 契约 | ACP 实时会话接入完善、按引擎能力矩阵选择读写/续聊、失败重试与成本上限 UI | Wave 3（P1） |
| 目标/计划与工作台 | Obsidian Tasks、Vikunja、AppFlowy | L3- | `plugins/workbench/*`、`server` 工作台路由、repeat（daily/weekly/weekdays/monthly）、tags/projects/notes、30 天事件、卡片提醒、329KB 工作台页面 | 工作台数据导入导出/备份、日历月视图、提醒升级策略、项目归档 | Wave 3（P1/P2） |
| 缓存、成本与可观测 | Langfuse、LiteLLM、OpenTelemetry | L3 | `server` stats/trace/cache、L1/L2/L3 缓存、成本统计、checkpoint、运行诊断；多组测试与 `trace/stats` UI | 预算阈值告警、按功能域成本归因导出、追踪采样策略配置 UI | Wave 4（P2） |
| SDK / CLI / Headless | opencode、OpenAI Codex CLI、OpenHands SDK | L3- | typed approvals、`answerUserInput`、CLI 参数与交互审批、协议 fixture 对照、受控 loopback MCP 回桥与 turn 凭据撤销 | 与 ACP 客户端联调的端到端脚本、SDK 事件流订阅示例、离线协议兼容报告 | Wave 3（P1/P2） |
| 安全、权限与审计 | OpenHands security、本机 least-privilege 实践 | L3 | local/trusted/remote 模式、读/写角色、mutation token、审批 token、密钥加密、审计表、422 条安全测试 | 统一权限中心 UI（当前策略分散在设置页）、审计日志筛选/导出、密钥轮换流程 | Wave 3（P2） |
| 本地持久化与迁移 | SQLite WAL、Litestream 备份思路 | L3 | SQLite + 不可变迁移 SQL + manifest checksum（schema v29）、`db.spec.ts` 升级/分页/迁移测试、复杂度基线 | 一键备份/恢复校验、迁移前自动备份提示、数据目录占用仪表 | Wave 4（P2） |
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

### 4.4 下一批（Wave 3 续批候选）
- 记忆与自动化继续打磨：记忆导入导出/冲突合并 UI/自动提炼策略；自动化失败告警聚合、并发与幂等键配置、导入导出。
- 会话体验、卡片与密钥中心等待选 P1/P2 见第 5 节。

## 5. Wave 3 续批 / Wave 4（P1/P2 储备）

- **会话体验**：消息级分支 UI（后端已支持 `messageId`）、分支谱系、编辑后重发、导出保留图片。
- **卡片与密钥中心**：审批/密钥历史检索、密钥轮换/撤销、审计导出。
- **引擎与 ACP**：ACP 端到端联调脚本、按引擎能力配置、失败重试/成本上限。
- **工作台**：导入导出、月视图、提醒升级、项目归档。
- **可观测/备份**：预算告警、成本归因导出、SQLite 一键备份与恢复校验。
- **持续回归**：MCP/技能/插件/文档/搜索等已达 L3 的模块不盲目加范围，只做真实缺口与回归加固；每批同样通过全量门禁与 E2E。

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