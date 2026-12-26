# 非缓存方向：OpenBitFun 可借鉴开发方案

> 日期：2026-12-20  
> 调研基线：OpenBitFun `main` 浅克隆 commit `9eb7f6c`；maharnesss commit `8058bba`（缓存前缀稳定 M0–M4 已提交）。  
> 目标：避开缓存方向，只讨论 maharnesss 作为「办公/学习 AI 工作台 + 本地 Agent OS」还值得从 OpenBitFun 借鉴的产品机制与工程约束。  
> 事实边界：OpenBitFun 文档中部分章节明确标注为提案/未完成；本方案只借用其机制与约束，不把提案当作已交付事实，也不照搬其 Rust/NSH/多端形态。

## 1. 结论与推荐顺序

推荐 **3 条主线 + 1 条中期平台化方向 + 1 条工程原则**：

| 优先级 | 方向 | 借鉴来源 | 适配判断 | 预估 |
| --- | --- | --- | --- | --- |
| **P0** | A. 后台任务结果投递与运行代次 | `docs/features/background-result-delivery.zh-CN.md` | 直接补 maharnesss 自动化「跑完是否打扰用户」的短板，独立可做 | 3–5 天 |
| **P0/P1** | B. 交付证据包 + 变更风险画像 | `docs/sdlc-harness/architecture/evidence-pack.md`、`features/risk-classifier.md` | 复用现有 Artifact / 机器验收 / 体验复盘 / 框架修改审阅，最贴合 maharnesss 的严谨工程取向 | 5–8 天 |
| **P1** | C. 外部 Agent 互操作（ACP 子代理 + 受控 MCP 回桥） | `docs/architecture/agent-delegation.md` | 把 Claude Code / Codex / OpenCode 等当可委派能力，是 Agent OS 差异化长线；安全边界要重设计 | 2–3 周，分阶段 |
| **P2** | D. 多入口与 Agent SDK 最小闭环 | `docs/architecture/agent-sdk-product-architecture.md`、`app-server-architecture.md` | 现有 RunService 已具备核心，只加薄协议/CLI/SDK，不新建 Runtime 或 Agent Loop | 1–2 周 |
| **原则** | E. 单写者 Turn 投影与位置游标 | `docs/architecture/session-projection.md` | 不单独立项；在 D 或后续多窗口/多端前落到 SSE 与 UI 状态层 | 随 D 或 2–3 天加固 |

**建议先做 A + B**：两者不改变 maharnesss「本地单机 + 插件内核」的基本形态，直接复用现有 `Automations`、`RunArtifact`、`Experience Review`、`FrameworkChanges`，投入小、收益可验证。C 作为差异化长线单独立项；D 在 A/B 稳定后推进；E 作为 D 的硬约束先写进契约测试。

---

## 2. OpenBitFun 与 maharnesss 的非缓存差异对照

| 维度 | OpenBitFun（调研基线） | maharnesss 现状 | 可借鉴结论 |
| --- | --- | --- | --- |
| 运行入口 | GUI/TUI/CLI/Web/Server/ACP/SDK 共享同一 Runtime，adapter 只做语义转换 | Web UI + HTTP/SSE；核心在 `server/run/` 与 `RunService`，无 headless CLI / 公开 SDK | 借「一个 Runtime、薄适配层」；无需复制 App Server 全套 wire |
| 委派 | 内置子代理 + ACP 外部 Agent 双向委派；子会话隔离、共享工作区、深度/祖先链/权限上限、父轮次结束撤销委派凭据 | `core/subagent`、`core/parallel`、`server/run/delegate.ts`：内部子代理，深度上限 4、共享账本、只读/全量工具、插件继承 | 现有协调器可扩展外部 Agent adapter，但要补进程清理、写隔离与成本未知语义 |
| 后台任务 | 投递策略 + `pending/quiet/report/attention` 四态；判定绑定任务/运行/代次；静默不吞失败/提问/审批；未读收据独立 | 自动化有触发器、occurrence、执行历史；无投递策略、无静默判定、无按代次的未读收据 | A 方向可直接补一个明确的小而深契约 |
| 质量与证据 | EvidencePack（fresh/partial/stale/blocked/superseded、展示层级、跳过项、风险接受、失效规则）+ 风险策略分类器 | 有 RunArtifact、工具 evidence、机器验收、体验复盘、框架修改隔离 worktree 与质量门禁；缺统一证据包与新鲜度/风险接受模型 | B 方向高度适配，但要缩到 maharnesss 的办公任务 + 自修改场景 |
| 会话投影 | 单写者 Turn、位置游标（runtime streamId+cursor / history turn ordinal）、read fence、去重不合并 | 有持久事件 journal、SSE `Last-Event-ID`、持久化 Run；UI 仍按本模块自行合并实时/历史状态 | 借位置与所有权契约，先固化为边界测试，不急着全量重写 UI |
| 交付形态 | 多设备 mesh、Relay、P2P、手机/鸿蒙、MiniApp 市场、NSH 原生前端 | Windows-first 本地 Web 工作台，工作台/插件/GenUI/自动化围绕单机 | **不照搬**：多端同步、Relay、市场、Rust/NSH 重写均不是当前瓶颈 |
| 工程方法 | 文档明确 owner、成熟度分级、契约/边界测试、可回滚与兼容读取 | 已有框架宪章、复杂度预算、ADR、契约单一来源、安全/回归门禁 | 继续借「显式登记成本、诚实区分提案与交付」的纪律 |

---

## 3. 主线 A：后台任务结果投递与运行代次（P0）

### 3.1 借鉴机制

OpenBitFun 把后台运行拆成三个独立问题：**执行得怎样、是否需要报告、记录是否读取成功**，并规定：

- 策略：按任务说明 / 每次报告 / 符合条件才报告 / 无法识别保留原值并显示。
- 投递状态：`pending`（待判定）/ `quiet`（无需汇报）/ `report`（需要报告）/ `attention`（需要关注）。
- 判定绑定 **任务 ID + 运行 ID + 执行代次**，先持久化判定再发完成事件；失败、中断、待回答、待审批、未知状态永远可见，模型的静默提议不能覆盖失败。
- 模型只能提交结构化「投递提议」，不能靠关键词或口头“保持静默”直接吞结果；无法确定就显示结果。
- 未读收据与「最近一次执行」分开保存：11 点静默完成不清除 9 点未读；读取旧结果也不清除后来新结果。
- 恢复执行使用新代次，旧静默决定不能遮住恢复结果。

### 3.2 maharnesss 适配设计

落在现有自动化链路（`server/automations.ts`、`server/scheduler.ts`、执行完成事件、工作台摘要、自动化页），不新造调度器。

1. **契约（`contracts/api.ts`）**
   - `AutomationDeliveryPolicy = 'inherit' | 'report' | 'conditional'`（未知字符串原样保留并显示“未知策略”）。
   - `AutomationDeliveryState = 'pending' | 'quiet' | 'report' | 'attention'`。
   - `AutomationResultReceipt`：`automationId`、`occurrenceId`、`runId`、`attempt/generation`、`state`、`reason`、`decidedBy`（rule/model/user）、`decidedAt`、`readAt?`、`decisionUsage?`。
   - `AutomationDefinition` 增 `deliveryPolicy`、`previousUnreadReceipt?`（或独立表）；`AutomationOccurrence` 关联当前 `deliveryState`。

2. **判定顺序**
   - 运行结束且终态**已持久化**后，由执行所属主机判定并保存收据，再发完成事件/通知/刷新工作台。
   - 硬规则优先：失败/取消/中断/`EFFECT_OUTCOME_UNKNOWN`/待审批/待回答 → `attention`；用户显式 `report` → `report`；`inherit` 且无明确静默授权 → `report`。
   - `conditional` 只接受本自动化 run 作用域内的结构化提议（如仅对 automation run 挂载一个轻量控制工具 `report_delivery({intent, reason})`，只记录提议，不结束运行，不进普通聊天工具面）。没有有效提议或判定失败 → `report`，**静默必须是显式、可审计结论**。
   - P0 不做自由文本语义判定；后续如需兼容模型口头“保持静默”，再按 OBF 做法加有超时/字节预算的 fast 模型判定，且不确定时显示。

3. **代次与未读**
   - 每次新建或恢复执行生成新的运行/代次标识；旧代次 `quiet` 不覆盖新代次。
   - 工作台当前「最近运行」与「未读结果」分开：`quiet` 记录可展开查看原始结果，但不产生新未读、不清除旧未读；失败/待处理仍进入待关注。
   - 自动化页显示策略选择、投递状态、静默原因、判定来源与判定用量。

4. **UI**
   - 自动化执行历史：静默运行默认收起模型说明，保留展开入口与原始输出。
   - 工作台聚合：`attention` 进入待处理区；`report` 进未读；`quiet` 仅留执行记录。

### 3.3 改动面与测试

- 改动：`contracts/api.ts`、`server/automations.ts`、`server/scheduler.ts`、`server/run/*`（终态后钩子）、`server/store`（新表或 JSON 字段 + 迁移）、`server/routes/automations.ts`、`ui/src/components` 自动化与工作台、`scripts/check-contracts` 生成物。
- 测试重点：
  - 失败/中断覆盖模型静默提议；未知策略保留并显示；重复终态事件幂等；
  - 恢复执行新代次不被旧 quiet 遮住；静默不产生新未读/不清除旧未读；
  - 旧任务缺策略默认 `inherit`；未知策略旧客户端降级可见；
  - 判定落库失败时仍显示结果（不能因判定故障丢结果）。

### 3.4 风险与回滚

- 需要一次 schema 迁移：新增投递收据表/字段，旧记录按默认策略读取；可回滚为只读旧字段，不影响 Run 与账本。
- 不引入新的后台守护进程；判定挂在现有终态钩子上。

### 3.5 实施记录（2026-12-20）

**状态：已完成代码、迁移、UI、定向测试与质量门禁。**

- 数据层：新增独立表 `automation_delivery_policies_v1`、`automation_delivery_proposals_v1`、`automation_delivery_receipts_v1`，不改旧自动化表；迁移 `011_v25_automation_delivery.sql`，schema version 24 → 25。
- 服务拆分：新增 `server/automation-delivery/{types,schema,repository,decision,tool,coordinator}.ts` 与 `server/automation-schedule.ts`，`server/automations.ts` 保持编排入口；HTTP 路由拆出 run/delivery 两个注册器；host ports 新增独立 `AutomationDeliveryPort`，未扩大既有端口与 `hostPorts.max` 基线。
- 判定语义：`inherit` 默认每次汇报；`report` 每次汇报；`conditional` 只接受 automation run 作用域内 `report_delivery` 提案（`quiet` / `report`），无有效提案保守 `report`；未知策略原样保留并显示“未知投递策略（xxx）”。
- 硬规则优先：非 `completed` 状态（失败/取消/中断）、`EFFECT_OUTCOME_UNKNOWN`、`verification.status === 'failed'`、`waiting_approval` 一律 `attention`，模型静默提议不可覆盖；失败仍保留 proposal 供审计。
- 代次：`generation = max(1, run journal 中 start 事件数)`；`interrupted` 后保留订阅，用户恢复产生新代次并隔离；终态后停止订阅并清理；重启后 `attach()` 重新挂接活动/待恢复 occurrence，并可通过 `reconcile()` 幂等补判定。
- 未读：只统计 `state in ('report','attention') && read_at IS NULL`；`quiet` 不产生新未读也不清除旧未读；`markDeliveryRead` 幂等；工作台摘要最多返回 8 条。
- 工具面：`report_delivery` 只在 automation origin 的 Run 可见，`toolVisibleForRun` 过滤普通 Run，handler 再校验 origin 与 occurrence 匹配，不直接结束运行。
- 测试与门禁：`automations.spec.ts` 36/36、`workbench.spec.ts`（含聚合）、`db.spec.ts` 39/39 迁移校验、前端 `automation-view.spec.ts` 8/8 通过；`npm run typecheck`、`npm run ui:typecheck`、`npm run check:quality`（lint/typecheck/boundaries/complexity/framework/contracts/coverage）全部通过。

---

## 4. 主线 B：交付证据包与变更风险画像（P0/P1）

### 4.1 借鉴机制

OpenBitFun 的 EvidencePack / 风险分类器有两个值得借的核心思想：

1. **证据是带状态与失效规则的快照，不是一段模型自述**：
   - 状态：`fresh` / `partial` / `stale` / `blocked` / `superseded`；
   - 展示层级：`none` / `summary` / `evidence_refs` / `full_pack`；
   - 记录 `source_events` / `evidence_refs`、跳过检查与原因、开放风险、风险接受，且 **风险接受与安全放行分开**；
   - 目标版本/输入变化 → 标记 `stale`；缺证据 → `partial`，不能伪装成 `fresh`；验证失败 → `blocked`。
2. **风险/策略提示可解释且不越权**：
   - 多维度标签（任务、动作、变更、环境、项目策略、历史）+ 原因 + 证据 + 置信度；
   - 区分推荐检查与强制检查，输出审查强度/证据展示提示；
   - `unknown` 不降级为 `low`；分类器只给建议，**安全允许/拒绝仍由确定性安全边界决定**。

### 4.2 maharnesss 适配设计

不做 OpenBitFun 式 PR/团队合规全流程，缩到 maharnesss 三个真实消费场景，共用一套 schema：

| 场景 | 消费方式 | 现有事实源 |
| --- | --- | --- |
| 高要求任务交付 | 结果卡默认 `summary`：已做/未做/已验证/未验证/残余风险；诊断页 `evidence_refs` | RunArtifact、工具 `evidence`、机器验收、MaterialRef 版本、模型输入/调用诊断 |
| 体验复盘 | 复盘输入引用证据包，只读 summaries/refs，不复制大段 prompt | Trace、tool 记录、model-call 账本、已有 experience facts |
| 框架修改审阅 | `full_pack`：diff 指纹、worktree 验证、质量门禁结果、风险标签、用户接受记录 | `server/framework-changes.ts`、worktree 审阅、检查结果 |

1. **契约（放 `contracts/api.ts`，服务放 `server/services/evidence/`，不进 kernel）**
   - `EvidenceStatus`、`EvidenceDisplayTier`、`EvidenceReference`（kind: material/tool/verification/trace/diff/command/review；id、version/hash、locator、freshness）。
   - `RunEvidencePack`：`runId`、`version`、`generatedAt`、`status`、`displayTier`、`summary`（已完成/未验证/风险）、`artifacts`、`sources`、`verification`、`skippedChecks[]`、`openRisks[]`、`riskAcceptances[]`、`reviewTarget?`（框架修改用 diff 指纹/工作区绑定/完整度）、`sourceEvents[]`。
   - `RiskPolicyHint`：`level`、`tags[]`、`reasons[]`、`evidenceRefs[]`、`confidence`、`recommendedChecks[]`、`requiredChecks[]`、`reviewProfile`。

2. **确定性收集优先**
   - P0 只用确定性事实生成：扫描 Run 终态、产物、工具结果 evidence、机器验收、MaterialRef 版本、Trace/成本、框架修改 diff/门禁输出。
   - 新鲜度规则：材料版本变化、验收记录对应文件 hash 变化、diff/head 变化 → `stale`；事件缺失/工具记录不完整 → `partial`；必需验收失败或安全拒绝 → `blocked`。
   - 证据包只存摘要和引用；原始日志/prompt 仍按现有权限和隐私策略留在原 owner，不进入普通日志。

3. **风险画像（先规则后校准）**
   - 初始标签示例：`framework_kernel`、`security_sensitive`（auth/权限/沙箱/密钥）、`external_side_effect`（网络/命令/外部写）、`material_mutation`（改写原文件/结构化文件定点修改）、`automation_external_trigger`（URL/文件监听自动执行）、`prompt_injection_sensitive`（外部网页/文档/MCP 内容）、`generated_large_diff`、`docs_only`、`ui_behavior`。
   - 每条输出必须有 reason + evidence；未知风险不自动当低风险；分类器不得改写权限/审批结论，也不得触发自动执行。
   - 在框架修改审阅与自动化创建确认中显示风险提示与推荐验证；高风险未验证只提示/要求确认，不新增隐藏阻断。

4. **失效与审计**
   - 旧证据包保留，不原地改写；输入变化后生成新 `version`，旧包标 `superseded`。
   - 用户风险接受单独记录（谁、何时、接受范围、剩余风险），与安全审批/放行分开；不能覆盖安全拒绝。

### 4.3 改动面与测试

- 改动：`contracts/api.ts`、新 `server/services/evidence/`（collector、freshness、risk-rules）、`server/experience.ts`、`server/framework-changes.ts`、`server/routes/runs.ts` / `workbench.ts` / `experience.ts`、`ui` 运行结果卡/诊断/框架审阅/体验复盘。
- 测试重点：
  - 缺验收记录 → `partial`；验收失败 → `blocked`；材料版本或 diff 变化 → `stale`；
  - 风险接受不能把安全拒绝改成通过；未知风险不降级为 low；
  - 证据包不含原始 prompt/大日志；历史 run 无证据字段时旧接口兼容；
  - 证据生成失败不阻塞任务终态，只降级显示“证据不可用”。

### 4.4 风险与回滚

- 功能开关可按端点/UI 灰度；新 schema 为附加字段/端点，不改既有 Run/验收记录语义。
- 风险规则可能误升级：记录分类来源与规则版本，后续按用户确认/返工数据校准；P0 不因提示自动阻塞。

### 4.5 实施记录（2026-12-20）

**状态：P0 证据包底座 + 确定性风险画像 v1 + 运行检查器摘要已落地；体验复盘深引用与自动化确认风险提示留待后续补强。**

- 契约：`contracts/api.ts` 新增 `EvidenceStatus`、`EvidenceDisplayTier`、`EvidenceReference`、`EvidenceCheck`、`EvidenceSkippedCheck`、`EvidenceOpenRisk`、`EvidenceRiskAcceptance`、`RiskPolicyHint`、`RunEvidencePack`；生成物已同步。
- 数据层：迁移 `012_v26_evidence_pack.sql`（schema 25 → 26）新增 `evidence_packs_v1`（按 tenant + subject + version 保存不可变快照，新版本生成时旧包标 `superseded_at`）与 `evidence_risk_acceptances_v1`（风险接受独立留存）。
- 服务：
  - `server/evidence/collect.ts`：Run 证据包确定性收集（机器验收、产物引用、失败/未知副作用工具风险、跳过项；不保存原始 prompt/大日志）。
  - `server/evidence/collect-change.ts`：框架修改 full pack（审阅 diff 指纹、文件 hash、验证命令、审阅/验证摘要不一致判 `stale`）。
  - `server/evidence/risk.ts`：`risk-rules-v1` 规则分类器，输出 level/tags/reasons/evidenceRefs/recommendedChecks/requiredChecks/reviewProfile；`unknown` 不降级为 low，分类器只给建议。
  - `server/evidence/service.ts` + `repository.ts`：相同源版本复用当前包；输入/风险接受变化生成新版本并取代旧包；`acceptRisk` 只记录责任边界，不改变 `blocked` 状态。
- 路由：`GET /api/v2/runs/:id/evidence`、`POST /api/v2/runs/:id/evidence/risk-acceptances`、`GET /api/v2/framework/changes/:id/evidence`、`POST /api/v2/framework/changes/:id/evidence/risk-acceptances`（框架端点需要开发者权限）。
- UI：`RunEvidenceSummary` 在运行检查器展示证据状态、版本、风险等级/标签、已验证与未验证项、未关闭风险与跳过检查；证据读取失败只降级提示，不阻塞任务结果。
- 测试与门禁：新增 `server/tests/evidence.spec.ts` 6/6（fresh/partial/blocked、风险接受不越权与版本取代、同源复用、框架修改 stale/fresh、风险未知不降级/高危升级）；`db.spec.ts` 39/39；`npm run check:quality` 全绿（含迁移校验、复杂度、框架边界、契约）。

#### 补强记录（2026-12-26）

**状态：体验复盘深引用证据包、自动化创建确认中的风险提示已补齐。**

- 体验复盘证据深引用：新 `server/services/experience/evidence-pack.ts`（`evidencePackView` 只保留摘要与引用，剥离 `sourceVersion`/`sourceEvents` 与原始 prompt/大日志；`collectEvidencePacks`/`withEvidencePacks` 在每个 goal 引用后插入 `run:<runId>:evidence`）；`server/experience.ts` 的候选选择与 `loadEvidence` 支持 `kind='evidence'` 深引用；`server/services/experience/messages.ts` 承接复盘消息构建（抵减 `experience.ts` 行数基线）。
- 自动化风险提示：`contracts/api.ts` 的 `EvidenceRiskTag` 新增 `automation_external_trigger`（生成物已同步）；`server/evidence/risk.ts` 新增 `classifyAutomationRisk`（url/file 触发 → 外部触发高风险；网页/抓取关键词 → 提示注入敏感；写入/发送等 → 外部副作用；密钥类 → 安全敏感）；`server/routes/automation-routes-shared.ts` 以 `riskHint` 装饰自动化读写响应（只提示，不改状态、不阻断操作）；`ui/src/components/automations/AutomationRiskHint.tsx` 在 `AutomationRow` 展示风险等级、标签、原因、建议验证与启用前确认。
- 测试：`experience.spec.ts` 新增深引用用例；新 `server/tests/automation-risk.spec.ts`（3 例分类与端口装饰）、`ui/src/tests/automation-risk-hint.spec.tsx`（2 例）；定向 27/27 + 3/3，`npm run check:quality` 全绿。

---

## 5. 主线 C：外部 Agent 互操作（P1，长线差异化）

### 5.1 借鉴机制

OpenBitFun 的统一 Agent 委派设计：

- 用户选谁做主 Agent，谁就负责拆任务；内置 Agent 与外部 ACP Agent 可互相委派，子 Agent 在获准时可继续向下委派。
- **每个委派创建独立子会话**，共享工作区但不共享对话上下文；结果只交给直接父级。
- 权限与安全：目标必须已启用且允许作为子 Agent；只读调用者不能派活；`reject_once` 调用方只能用同等信任目标；派发和启动时都检查权限与祖先链；父轮次结束撤销委派凭据并取消未完成子任务。
- `turn_ref` 是当前轮次不透明引用，子任务有独立任务 ID；默认等待 30 秒、可重查；不向运行中的子 Agent 插话。
- 不向外部 Agent 注入模型、密钥或专用配置目录，沿用其自身登录；远端/容器工作区暂不支持该路径。

### 5.2 maharnesss 适配设计

maharness 已有内部委派基础设施（`core/subagent`、`core/parallel`、`server/run/delegate.ts`：独立子 Run、父子账本、取消传播、深度 4、工具权限过滤）。不要在外部再写一套协调器，而是增加 **External Agent Adapter SPI**，分三步走：

#### 阶段 C1：只读外部子代理（MVP，默认关闭）

- 新适配接口（建议放 `core/subagent/external/`）：
  - `ExternalAgentAdapter`：`id`、显示名、协议（先 ACP；如某 CLI 只能 JSONL，则适配器内部转换，不污染上层）、能力探测、启动参数/环境白名单、输出解析、取消/等待。
  - 配置由用户显式添加并启用，不在运行中自动发现/自动安装外部 CLI；不读取/复制外部 Agent 的模型密钥。
- 调用入口：配置了外部 Agent 时才在工具目录暴露 `run_external_agent`（或扩展委派工具但不改默认工具面）；参数 `objective`、`agentId`、`mode: 'read' | 'review'`。
- 执行语义：
  - 作为受管子进程运行，stdout/stderr 有界；取消信号传递；Windows 下用作业对象/进程树回收（复用或补齐 `kernel/plugin-process` 的进程树终止机制），避免残留孤儿进程。
  - 默认只读：共享工作区只读访问；独立子会话，结果只返回父级；纳入子任务卡/Trace，外部会话 ID 作为引用。
  - 成本：若外部 CLI 返回 usage 则记录，无法验证时标 `unknown`，**不得伪造为 0 或假装 enforce 预算可保证**；外部代理 run 的预算策略显示 advisory/unknown。
  - 限制：仅根任务/内部子任务可委派，外部代理不能再委派外部代理（或最多一层，按配置且默认关闭），防止递归成本失控。

#### 阶段 C2：写任务隔离与证据回流

- 外部 Agent 需要写工作区时，不在用户当前工作区直接并发写：
  - 在独立 Git worktree/工作区副本中执行，返回 diff/变更文件列表；与主线 B 的证据包对接（diff 指纹、外部进程输出摘要、验证结果）。
  - 由用户/父任务确认后再应用差异；不绕过 maharnesss 的权限、写锁与审批模型。
- 外部 Agent 产生的结果进入 `RunEvidencePack`，标记 `external_agent` 来源与未知成本。

#### 阶段 C3：受控 MCP 回桥（外部主 Agent 调用 maharnesss）

- 借 OpenBitFun 的 loopback + 轮次凭据思路，但不做跨设备委派：
  - 仅当外部主 Agent 场景显式开启时，宿主启动**仅监听 127.0.0.1** 的 MCP 端点，每个父轮次独立随机凭据 + 不透明 `turn_ref`，绑定会话/任务/工作区/轮次；父轮次结束立即撤销并取消未完成子任务。
  - 初始只暴露只读/低副作用能力，例如 `search_materials`、`get_skill`、`run_internal_subagent`（Spawn/Wait）；写工具如未来开放必须逐项审批，不能仅凭 token 放行。
  - 校验祖先链防回派、最大嵌套深度（外部链建议 2 层，低于内部 4 层）；会话凭据只存在内存，不写日志。

### 5.3 改动面与验证

- 改动：新 `core/subagent/external/`、`server/run/delegate.ts`（或外部 run kind）、`server/run/executor-*`（子进程生命周期/事件）、`contracts/api.ts`、设置页与子任务卡 UI、本地配置存储。
- 验证必须用**可重复的假外部 Agent fixture**（脚本模拟 ACP/JSONL 协议）验证：
  - 父子会话隔离、结果只到直接父级、取消传播与进程树清理、超时后不重复启动；
  - 无权/只读调用拒绝派活、父轮次结束撤销凭据、祖先链与深度拒绝；
  - 外部未报 usage 时成本为 unknown；写任务 diff 只在隔离 worktree 产生。
- 真实 CLI 适配测试默认跳过，需用户显式设置环境与凭据后运行，不作为 CI 依赖。

### 5.4 风险、反证与回滚

- 最大风险：Windows 子进程树残留、外部 CLI 版本/协议漂移、外部 Agent 不遵守 maharnesss 权限。对应策略：adapter 版本探测、输出限流与超时、默认只读与隔离 worktree、全程 feature flag。
- 不兼容承诺：不承诺 Claude Code / Codex / OpenCode 全量配置兼容，不导入其密钥，不把它们当 model provider；仅把经实测的 adapter 作为显式启用的外部能力。
- 回滚：移除外部 adapter 与工具注册即可，内部子代理与现有 Run 不受影响。

### 5.5 实施记录（2026-12-20）

**状态：C1 只读外部子代理 MVP 已落地（默认关闭）；C2 隔离 worktree 写回流与证据回流已补齐（2026-12-26）；C3 loopback MCP 回桥与 turn 凭据撤销已补齐（2026-12-26，默认关闭，需 `MAHARNESS_MCP_LOOPBACK=1` 显式开启）。**

- 新模块 `core/subagent/external/`：
  - `types.ts`：`ExternalAgentAdapter` / `ExternalAgentRunRequest` / `ExternalAgentResult` SPI。
  - `process-adapter.ts`：JSONL 子进程适配器；stdout/stderr 各 256KB 有界；环境变量白名单（不透传父进程密钥）；超时与 AbortSignal 取消；Windows 用 `taskkill /T /F` 回收进程树，POSIX 用进程组 SIGKILL；非法输出、非零退出、spawn 失败均结构化失败；usage 缺失或没有 costUsd 时 `costStatus='unknown'`，不伪造 0。
  - `registry.ts`：只有显式 `enabled: true` 的配置才注册，默认空；重复 id 跳过；不自动发现/安装外部 CLI。
  - `tool.ts`：`run_external_agent` 工具（`objective`、可选 `agentId`、`mode: read|review`），结果只返回当前父级；未配置外部代理时不注册、不出现在工具目录。
- 接线：`core/subagent/index.ts` 在插件加载时读取配置 `externalAgents`，仅当有启用代理时注册工具；`plugin.json` 工具能力白名单加入 `run_external_agent`。
- 假外部 Agent fixture：`core/subagent/external/tests/fixtures/fake-agent.mjs`，支持正常输出、未知成本、非零退出、非法 JSON、慢任务超时/取消与环境泄漏探针。
- 测试：`core/subagent/external/tests/external-agent.spec.ts` 4/4 通过（默认关闭与去重、usage/未知成本与密钥不透传、失败/超时/取消、工具父级隔离与不存在代理拒绝）。
- 局限（诚实登记）：C1 的只读/审查目前依赖工具语义与外部 CLI 自律，尚未做 OS 级只读隔离；写任务隔离 worktree 与证据回流（C2）、loopback MCP 回桥与 turn 凭据撤销（C3）已于 2026-12-26 补齐（见下）。

#### C2 实施记录（2026-12-26）

**状态：隔离 worktree 写任务、diff/待确认应用、RunEvidencePack 外部来源回流已落地。**

- 写模式开关：`ExternalAgentConfig.allowWrite`（默认 false，只有显式 `allowWrite: true` 的启用代理才允许 `mode: 'write'`）；`run_external_agent` 增加 `mode: 'write'`，`assessApproval` 对写模式要求用户审批（只读/审查不额外加审批）。`apply_external_changes` 工具风险 high + approval，沿用执行器审批模型。
- 隔离执行：`core/subagent/external/worktree.ts` 在系统临时目录创建 detached Git worktree，叠加当前工作区未提交改动/未跟踪文件（跳过凭据、`data`、`node_modules` 等受限路径与符号链接）后提交基线；外部代理的 `workspace` 指向 worktree 内的对应子目录，原工作区不被直接写入；执行结束立即 `git worktree remove --force`，不残留 worktree。
- diff/应用：`capture` 用基线 commit 生成 `--name-status -z` 与有界 diff（≤200KB，超出标记 `diffTruncated`）；变更文件快照存临时目录并计算 `digest`（≤300 文件才 `applyable`）。`pending.ts` 进程内保存待确认变更（30 分钟 TTL，最多 8 条），`apply_external_changes` 校验 `changeId`/`digest`/租户/任务归属、变更快照 hash 与原工作区基线（并发改动时拒绝“原工作区已变化”），写入失败回滚备份，应用后清理快照。
- 证据回流：`run_external_agent` 与 `apply_external_changes` 返回 `ToolEvidence`（`kind: custom`，`value.type: external_agent_result|external_agent_apply`，`source: external_agent`，只带 answer 摘要≤300 字、diff 指纹/文件清单与 `costStatus`，不塞完整 diff/大日志）；新增 `server/evidence/external-evidence.ts` 接入 `collectModuleEvidence`：引用 `kind: external_agent`，未知成本与待确认变更分别产生 `EXTERNAL_AGENT_COST_UNKNOWN` / `EXTERNAL_AGENT_CHANGES_PENDING` 风险（tag `external_agent`），待确认变更令证据 `gap=true`（fresh → partial），应用后记 `external_agent_apply` 通过并解除缺口；`contracts/api.ts` 的 `EvidenceRefKind` / `EvidenceRiskTag` 加入 `external_agent` 并重新生成 UI 契约；`risk.ts` 为含 `run_external_agent`/`apply_external_changes` 的运行加 `external_agent` 标签（不改变既有 `external_side_effect` 高危判定）。
- 测试：`core/subagent/external/tests/external-write.spec.ts` 4 例（默认关闭与审批、非 Git/未授权拒绝、隔离 worktree diff + 指纹/并发/归属校验 + 应用、删除与空变更）；`server/tests/external-evidence.spec.ts` 3 例（待确认缺口、应用后闭环、只读未知成本）；外部代理回归 11/11。
- 诚实边界：写模式要求工作区是至少有一次提交的 Git 仓库；被 `.gitignore` 忽略的文件与符号链接不纳入变更；pending 只在当前服务进程内有效（重启/过期需重跑）；未运行变更后的验证命令，验证结果仍以任务自身的验收记录为准。

#### C3 实施记录（2026-12-26）

**状态：受控 loopback MCP 回桥已落地（默认关闭，`MAHARNESS_MCP_LOOPBACK=1` 显式开启时随宿主启动）。**

- 端点与凭据：新增 `server/mcp-loopback/`。`bridge.ts` 的 `McpLoopbackBridge` 硬编码仅监听 `127.0.0.1`（端口 0 临时分配，URL `/mcp/<turn_ref>`，仅 POST JSON-RPC，请求体上限 64KB，复用 `core/mcp/server.ts` 的 `handleMcpRpc`，其工具入参放宽为结构描述 `McpToolSchema`）。`registry.ts` 为每个父轮次签发独立随机 `turnRef` 与 32 字节随机凭据（返回给宿主一次，表内只存 SHA-256 哈希，不写磁盘、不打印日志），绑定租户/会话/父任务/工作区/父任务 id/深度/祖先链；认证用 `timingSafeEqual`，过期、撤销、未知/错误凭据分别拒绝。
- 工具白名单：`tools.ts` 只暴露 `search_materials`（工作区有界只读搜索，跳过 `.env`/密钥/依赖目录/数据目录/符号链接，最多 300 文件、5 层、512KB/文件）、`get_skill`（已安装技能只读读取）、`run_internal_subagent`（只读/低副作用；支持 `spawn`/`wait`/`cancel`，内部只读子任务映射到 `RunService.delegate` 的 `tools:'read'`、`maxTurns:12`）。只读身份（`principalRole:'readonly'`）在 `tools/list` 中隐藏且调用返回 `FORBIDDEN_READONLY`；写工具永不进入白名单，即使未来登记也走 `approveWriteTool` 逐项审批，仅凭 turn 凭据直接返回 `APPROVAL_REQUIRED`；`wait`/`cancel` 只能操作本 turn 直接派生的子任务（`CHILD_NOT_OWNED`），结果只回直接父级。
- 深度与祖先链：外部链最大嵌套 2 层（`LOOPBACK_MAX_DEPTH=2`），depth=2 再派发返回 `DEPTH_LIMIT`；签发时拒绝祖先链包含当前 runId/sessionId 的 `LOOPBACK_ANCESTRY_CYCLE`，spawn 前再次校验防回派。
- 父轮次结束撤销：`RunService` 新增 `onTerminal(listener)`，在终态 `state` 事件发布后通知；`bridge-host.ts` 的 `startLoopbackBridge` 注册该监听，父任务进入 completed/failed/cancelled/interrupted 即按 runId/祖先链撤销整个 turn 家族，凭据立即 401 `Turn credential revoked`，并对登记的子任务逐个 `abort` + `RunService.cancel` 回收。`bridge.close()` 也会撤销全部活动 turn；`getLoopbackBridge()` 供宿主/外部适配器签发父轮次凭据。
- 接线与能力声明：`server/index.ts` 在 `registerRoutes` 之后调用 `startLoopbackBridge({ enabled: process.env.MAHARNESS_MCP_LOOPBACK === '1', ... })`，并通过 `lifecycle.defer` 关闭；`server/capabilities.ts` 新增 `host.mcpLoopbackBridge: 'conditional-flag'`，`mcp-loopback-bridge` 从 `unsupported` 移除。
- 测试：`server/tests/mcp-loopback.spec.ts` 5 例（仅 127.0.0.1 绑定与 401 校验/白名单/写工具 `APPROVAL_REQUIRED`、只读不能派活、Spawn/Wait 归属/深度 2/祖先链/父轮次撤销并取消子任务、`startLoopbackBridge` 显式开启与终态回调撤销、工作区有界搜索跳过敏感路径）；`capabilities.spec.ts` 更新并全部通过；`core/mcp` 与 `run-service` 回归合计 49/49；`npm run check:quality` 全绿（日志 `D:\Temp\maharness-c3-quality.log`）。
- 边界纠错（2026-12-26 最终全量测试）：全量 `npm test` 暴露 C3 两处 server 直连 core 的违例（`mcp-loopback/bridge.ts` 引入 `handleMcpRpc`、`mcp-loopback/tools.ts` 引入 `McpToolSchema` 类型）；此前 `check:boundaries` 未覆盖该规则，由 `server/tests/boundary.spec.ts` 捕获。已新增 `server/host/adapters/mcp.ts` 作为唯一适配出口（并加入 `boundary.spec.ts` 允许列表），两处改为从宿主适配器导入；`check:boundaries` 同步纳入 `server/tests/boundary.spec.ts`，避免质量门禁再漏检；`boundary.spec.ts` + `mcp-loopback.spec.ts` + `capabilities.spec.ts` 8/8 通过。
- 诚实边界：凭据签发目前是宿主进程内 API（`getLoopbackBridge()?.issueTurn(...)`），尚未接入具体的外部主 Agent 适配器配置界面；回桥工具只含只读/低副作用与内部只读子任务，写工具仍只做逐项审批拒绝策略未开放执行；凭据与子任务登记均在进程内存，重启即失效（符合“不写磁盘”约束）；`run_internal_subagent` 依赖父任务在执行中（`PARENT_NOT_ACTIVE` 时拒绝）。

---

## 6. 主线 D：多入口与 Agent SDK 最小闭环（P2）

### 6.1 借鉴机制

OpenBitFun Agent SDK 设计的核心不是某个语言包，而是：

- 一个 Runtime，多种入口 adapter（GUI/TUI/CLI/ACP/SDK）共享同一套用例与权威状态；
- 公开心智收敛为 `Agent / Session / Turn / Query / Message / Event / Result / Permission / Hook`，不暴露内部端口、协议和装配；
- 协议版本、能力协商、稳定/实验分层；SDK 只提供精选高层用例，不镜像全量 Server 路由；
- 内置部署直接调用同进程 typed API，只有真的需要进程/网络边界时才走连接协议，不为了形式多加一层 wire。

### 6.2 maharnesss 适配设计

maharness 不需要新 Runtime；以现有 `RunService` + `contracts/api.ts` + HTTP/SSE 为唯一事实源，补薄入口：

1. **最小公共句柄（TS 类型 + HTTP）**
   - 先冻结一组稳定的高层用例：`createSession`、`startRun`（返回 Query/Run 句柄）、`events(afterCursor)`、`cancel`、`resume`、`approve/deny`、`answerUserInput`、`result`；保持现有 `/api/v2` 路由兼容，不重命名既有资源。
   - 能力握手：`GET /api/v2/capabilities` 返回协议版本、宿主能力（是否有桌面通知、审批通道、工作区能力等），不支持的能力显式 `unsupported`，不静默降级。
2. **Headless CLI（`maharnesss exec` / `maharnesss run`）**
   - 薄客户端：连接已运行服务或启动/复用本地服务；输出 JSONL 事件流与终态 Result；`--workspace`、`--prompt`、`--max-turns`、`--budget`、`--json`。
   - 权限：非交互默认 **deny 写操作/审批**，只读/显式 allowlist 才继续；需要审批时返回结构化 `waiting_approval` 而非悄悄放行；交互模式可在终端确认。
   - 取消/断线：遵循现有取消与“未知副作用不重放”语义；CLI 断线不等于后端任务死亡（沿用现有后台运行）。
3. **TypeScript SDK（首版，不追求多语言）**
   - 零 UI 依赖的 `runQuery()` / `Session` / `EventStream` / `Result`，封装 HTTP+SSE 与重连游标；审批/用户输入以 typed callback 暴露。
   - 只封装真实有需求的高层用例，不把插件管理、模型设置、统计等全量路由塞进 SDK；与 CLI 共用协议 fixture 做行为一致性测试。
4. **不做的部分**
   - 不做第二套 Agent Loop、不复制 SQLite/store、不先建跨进程 Shared App Server、不写 Python binding、不做公网认证网关。

### 6.3 验收与风险

- 同一条任务分别由 UI 与 CLI/TS SDK 发起，终态、事件顺序、取消、审批和恢复语义一致（共享 fixture 测试）。
- CLI 非交互模式永远不会自动批准写操作；SSE 重连不重复展示已完成工具结果；协议升级遇未知字段按前向兼容处理。
- 回滚：CLI/SDK 是纯附加入口，删除不影响现有 Web 服务。

### 6.4 实施记录（2026-12-20）

- 能力握手：新增 `server/capabilities.ts`（`AGENT_PROTOCOL_VERSION = '2026-12-20.1'`）并在 `server/routes/health.ts` 注册 `GET /api/v2/capabilities`；显式声明 9 个 supported 高层用例、`streamCursor: 'Last-Event-ID'`、宿主能力，以及 `python-sdk` / `multi-device-relay` / `mcp-loopback-bridge` 三项 unsupported（2026-12-26 C3 落地后 `mcp-loopback-bridge` 已从 unsupported 移除，改为 `host.mcpLoopbackBridge: 'conditional-flag'`，见 5.5 C3 记录）。
- TS SDK：新增 `sdk/`（`client.ts`、`sse.ts`、`headless.ts`、`index.ts`），零 UI/服务端依赖：
  - `MaharnessClient` 封装 capabilities / createSession / startRun（自动 `Idempotency-Key`）/ getRun / cancelRun / resumeRun / respondApproval / events(afterCursor)，错误统一抛带状态码与 `code` 的 `MaharnessApiError`。
  - `readSse` 支持分块、CRLF、注释、多行 data；`events` 显式发送 `Last-Event-ID`，只产出带合法整数 seq 的事件。
  - `runHeadless` 结构上不依赖 `respondApproval`：遇到 active `approval_required` 立即中断消费并返回 `waiting_approval`（不批准、不取消、不重放）；流结束后用 `getRun` 兜底权威终态；支持 `sessionId` 复用与 `maxEvents` 上限。
- Headless CLI：新增 `scripts/headless-cli.ts`，并在 `bin/maharness.js` 增加 `exec` / `run` 子命令转发。参数：`--message/-m`、`--model`、`--provider`、`--session`、`--workspace-id`、`--agent-mode`、`--url`、`--json`、`--no-spawn`。连接不上且允许启动时通过现有 launcher 以 `MAHARNESS_NO_OPEN=1` 启动本地服务并轮询能力握手，随后复用不关闭；`--json` 输出逐行事件与终态 Result；退出码：completed=0、waiting_approval=2、其他=1。
- 工程修正：`biome.jsonc` / `tsconfig.json` 纳入 `sdk`；`core/subagent/external/process-adapter.ts` 拆分结果构造函数以满足复杂度门禁（C1 行为不变）。
- 验证：`sdk/tests/sdk.spec.ts` + `server/tests/capabilities.spec.ts` 7/7；连带外部代理回归 11/11；`npm run check:quality` 全绿（日志 `D:\Temp\maharness-quality-d3.txt`）。
- 诚实边界：SDK 尚未提供审批/用户输入的 typed callback 与 `answerUserInput` 高层方法；CLI 尚无 `--max-turns` / `--budget` / `--workspace` 别名与交互式终端审批；UI 与 SDK 共用同一协议 fixture 的对照测试未做；Python binding、公网认证网关、跨进程 Shared App Server 按非目标未做。

### 6.5 收尾实施记录（2026-12-26）

- SDK typed 审批与用户输入：`sdk/headless.ts` 新增 `ApprovalRequest` / `ApprovalDecision` / `ApprovalCallback` 类型与 `onApproval` 选项（`HeadlessClient.respondApproval` 可选），仅当回调返回 `approve`/`deny` 才回传服务端并继续消费同一 SSE 流，返回 `wait`、未提供回调、回调抛错或回传失败时保持 `waiting_approval` 非交互语义不自动批准；`HeadlessOptions` 支持 `maxTurns` / `budgetUsd` / `budgetTokens` / `budgetPolicy` 并透传 `startRun`。`sdk/client.ts` 新增 `answerUserInput(runId, message, requestKey?)` 映射 `POST /api/v2/runs/:id/messages`（自动携带 `Idempotency-Key`，返回 `{ messageId }`）。
- 服务端 `maxTurns` 入参：`CreateRunInput` 增加 `maxTurns?: number`，`server/run/create.ts` 以 `input.maxTurns ?? mode.budget.maxTurns` 落库（执行端 `executor-start` 本就优先 `record.maxTurns`）；`server/routes/run-input.ts` 新增 `positiveInteger` 校验（1–500 整数），`routes/runs.ts` 在 `runModeInput` 透传，不突破复杂度基线。
- Headless CLI：`scripts/headless-cli.ts` 新增 `--prompt/-p`（=message）、`--workspace`（=workspace-id 别名）、`--max-turns`（1–500 整数）、`--budget`（正数美元 → `budgetUsd` + `budgetPolicy: 'enforce'`）、`--interactive/-i`（TTY 内用 readline 逐次询问 y/N，默认拒绝；非 TTY 报错；与 `--json` 互斥）；非交互模式继续永不自动批准，退出码 completed=0 / waiting_approval=2 / 其他=1。
- 共享协议 fixture：新增 `contracts/fixtures/agent-protocol-v1.json`（12 帧 SSE：running → start → 工具读写 → active 审批（含 token/元信息）→ running → delta → task_verified → completed → done，附 terminalRun）。SDK 测试 `sdk/tests/protocol-fixture.spec.ts` 验证审批回调、`POST /api/approvals/:id` 请求体 `{approved, approvalToken}`、参数透传、事件顺序与游标、非交互 waiting；UI 测试 `ui/src/tests/protocol-fixture.spec.ts` 以同一份 fixture 经 `subscribeRun` 校验审批回调 token/元信息、`task_verified`、`done` 与终态一致；`sdk/tests/headless-cli.spec.ts` 覆盖 CLI 别名与非法参数；`server/tests/run-harness-profile.spec.ts` 增加 `maxTurns` 落库与 400 校验用例。
- 验证：SDK 定向 13/13、UI fixture 1/1、`run-harness-profile.spec.ts` 9/9；`npm run check:quality` 全绿（日志 `D:\Temp\maharness-d-quality.log`，期间将 `server/run/create.ts` 压回 400 行并将 CLI `main` 的打印/退出码拆成 `reportResult`/`exitCodeOf` 以满足复杂度门禁）。
- 剩余边界：缓存方案真实供应商 live 验收仍需手动持 Key；C3 loopback 回桥的凭据签发尚未接入外部主 Agent 配置界面；Python binding、公网认证网关、跨进程 Shared App Server 仍按非目标未做。

---

## 7. 工程原则 E：单写者 Turn 投影与位置游标（随 D/多端前置）

OpenBitFun `session-projection.md` 解决的正是“多写入者（实时流、磁盘历史、窗口分页、重连快照、交互邮箱）互相覆盖”的问题。maharness 当前已有 Run journal 与 SSE `Last-Event-ID`，不建议照搬其整套 peer/remote 投影，但可先借 4 条硬约束：

1. **每次写携带位置，不倒退**：runtime 事件用 `(streamId, cursor)`，持久历史用 turn 序号；位置不高于已应用值的写入丢弃，不做合并。
2. **一个 Turn 只有一个权威写者**：执行中的 Turn 归 runtime 流；已落盘的 Turn 归持久记录；只允许在“持久化完成栅栏”处按位置交接一次。
3. **读栅栏按会话隔离**：切换/恢复一个会话只 fence 该会话；旧读请求、旧订阅句柄在迟到时不能改写新视图（surface epoch）。
4. **终态丢失可自愈**：客户端漏掉终态事件时，以宿主读回的“已落盘终态”接管，不靠屏幕上的内容猜测。

落地建议：先给现有 UI run 事件 store 补 `streamId/cursor` 与 per-session read fence，并写断线重连/乱序/恢复竞争测试；这比先做多端同步或重写 UI 便宜得多。

### 7.1 实施记录（2026-12-20）

- 投影仓库：新增 `ui/src/run-projection.ts`：
  - `ProjectionSurface` 提供 per-session `epoch` 读栅栏；`openSession()` 只递增目标会话 epoch，`fence(surface)` 仅在该 surface 仍为当前代时失效，避免旧清理误伤新视图。
  - `RunProjectionStore` 为每个 Run 维护单写者租约 `RuntimeStreamLease`：写入携带 `(streamId, cursor)`，重复/乱序 cursor 返回 `stale_cursor` 并丢弃；新租约立即让旧租约返回 `stale_stream`；切换 streamId 也不倒退已应用游标。
  - 持久化交接 `handoff()` 只允许一次，租约未关闭时返回 `runtime_active`；交接后运行时写入返回 `handoff`，`applyPersisted()` 按 turn 单调写入（不高于已应用值丢弃）。导出默认单例 `runProjection`。
- 订阅接线：新增 `ui/src/run-subscription.ts`，`run-api.ts` 的 `subscribeRun` 变为薄封装并保留原签名，`streamChat` 新增可选第 5 参数透传 `{ store, surface }`。订阅每次连接读取 SSE 响应头 `X-Maharness-Stream-Id`（缺失回退 `run:${id}`），断线重连复用租约与 `Last-Event-ID` 已应用游标；流结束由宿主 `getRun` 读取权威终态，`completed/failed/cancelled` 在交接栅栏内只触发一次 `onDone/onError`，`interrupted` 保留可恢复语义不交接。切换/恢复会话后旧 surface 的迟到事件返回 `fenced` 并终止消费。
- 服务端与 UI 接入：`server/routes/run-events.ts` 的 SSE 响应头补 `X-Maharness-Stream-Id: run.id`；`use-session-load` 装载时开启会话 surface 并在清理时按代 fence，`use-run-control` 的恢复/换题重开与 `use-chat-send` 发送路径均改用共享 `runProjection` 并传入 surface。
- 验证：`ui/src/tests/run-projection.spec.ts` 9 项（会话栅栏隔离、乱序/重复丢弃、重连游标、单写者、交接一次与持久 turn 单调、终态丢失宿主兜底、done 不重复、过期 surface 不请求、切换后迟到事件拦截）；连同 `run-api.spec.ts` 9 项、`stream-handlers.spec.ts` 5 项共 23/23；服务端 `events-tenant.spec.ts` + `api-contract.spec.ts` 7/7；`npm run check:quality` 全绿（日志 `D:\Temp\maharness-quality-e2.txt`）。
- 诚实边界：宿主当前未返回独立 turn 序号，交接位置暂用已落盘 `run.eventCursor` 作为单调序号占位，接口字段仍表示为 turn，后续若后端暴露 turn 可直接替换；SSE 的 `streamId` 目前只在响应头，未写入每个事件的 JSON 载荷，SDK/CLI 也尚未暴露该字段；未实现多端同步或历史分页重构，只加固当前标签页内的运行时/持久历史单写者边界。

---

## 8. 路线图与优先级

### 迭代 1（约 1 周）：A + B 的确定性底座

- A：契约 + 判定状态机 + 收据存储/迁移 + 自动化页/工作台展示 + 测试。
- B：EvidencePack schema + 确定性 collector（任务/体验复盘/框架修改）+ 新鲜度规则 + 结果卡摘要展示。
- 退出标准：`npm run check:quality` 绿；新增测试覆盖失败覆盖静默、代次隔离、stale/partial/blocked、风险接受不越权；无新 kernel 文件。

### 迭代 2（约 1 周）：B 完整化 + E 最小加固

- B：风险画像规则 + 框架修改 full_pack + 体验复盘引用证据包；风险提示接入自动化确认/框架审阅。
- E：SSE/UI store 位置与 read fence 契约测试（可与 D 合并）。
- 退出标准：风险规则有版本与 reason/evidence；旧 run 兼容读取；断线重连不重复/倒退。

### 迭代 3（约 2–3 周）：C 外部 Agent 只读 MVP 与写隔离

- C1：ExternalAgentAdapter SPI + 假外部 Agent fixture + 只读外部子代理 + 设置页显式启用。
- C2：隔离 worktree 写任务 + diff/evidence 回流（默认关闭）。
- C3：loopback MCP 回桥仅暴露只读/内部子代理白名单，turn_ref 撤销与祖先链测试。
- 退出标准：进程树清理/取消/超时/凭据撤销测试通过；成本未知不伪装；真实 CLI 测试可选跳过。

### 迭代 4（约 1–2 周）：D 最小多入口

- 高层用例契约冻结 + 能力握手 + Headless CLI + TS SDK 首版 + 跨入口 fixture。
- 退出标准：UI/CLI/SDK 行为一致；非交互不自动批准写操作；协议兼容旧字段。

### 建议不要排进近期的事

- 不把 OpenBitFun 的 Multi-device Link / Relay / P2P、移动端/鸿蒙、MiniApp 市场、Rust/NSH 重写排进近期计划：maharness 的瓶颈是任务可信度与外部能力闭环，不是跨端基础设施。
- 不照搬 OBF 的全量 SDLC Harness 团队治理、PR 门禁、完整 ACP 生态兼容；先做 maharness 自己的任务/复盘/框架修改证据闭环。

---

## 9. 统一非目标（防止抄偏）

| 不借 | 原因 |
| --- | --- |
| Rust/NSH 前端重写 | maharness 当前 Web UI 已满足本地工作台，重写成本远超收益 |
| OpenBitFun Link / Relay / 多设备 mesh / 手机端 | 不是当前核心瓶颈；且涉及账号、加密、穿透等全新基础设施 |
| MiniApp 市场 / 完整 GenUI 运行时 | maharness 已有工作台/插件/GenUI 基础，先补证据与委派可信度 |
| 外部 Agent 配置/密钥导入 | 安全和兼容成本高，违背“沿用用户自有登录、不复制密钥” |
| 全自动团队/PR 治理流程 | maharness 定位是办公学习工作台，不是代码托管治理平台 |
| 新增通用 workflow DSL / 第二套 Agent Loop | 已有 Run/子任务/自动化/插件编排，优先扩现有 owner |

---

## 10. 调研来源

OpenBitFun（`https://github.com/openBitFun/OpenBitFun`，commit `9eb7f6c`）：

- `docs/features/background-result-delivery.zh-CN.md`
- `docs/architecture/agent-delegation.md`
- `docs/architecture/session-projection.md`
- `docs/sdlc-harness/architecture/evidence-pack.md`
- `docs/sdlc-harness/features/risk-classifier.md`
- `docs/architecture/agent-sdk-product-architecture.md`
- `docs/architecture/app-server-architecture.md`
- `docs/architecture/agent-runtime-services-design.md`
- `docs/architecture/generative-ui-architecture.md`
- `docs/architecture/detached-task-dispatch.md`

maharness 当前对应实现：

- `web-agent/server/automations.ts`、`server/scheduler.ts`、`server/run/`
- `web-agent/server/framework-changes.ts`、`server/experience.ts`、`contracts/api.ts`
- `web-agent/core/subagent/`、`core/parallel/`、`server/run/delegate.ts`
- `web-agent/docs/ARCHITECTURE.md`、`RUNTIME-V2.md`、`WORKBENCH.md`

---

## 11. 连续优化台账（2026-12-20，20 处缺陷修复 + 门禁收口）

推进原则（第一性原理）：**正确性/数据一致性/协议可靠性 → N+1/全表扫描/重复查询 → 缓存命中率与内存约束**。每处独立修复、独立测试、独立本地提交；禁止通过抬高基线绕过质量门禁。

| # | 问题与第一性原理 | 修复 | 验证 | 提交 |
|---|------------------|------|------|------|
| 1 | UI SSE 分块拆开 CRLF 时丢帧边界 | `run-subscription.ts` 保留原始换行并按 `/\r?\n\r?\n/` 匹配 | vitest 10/10 | `aae3980` |
| 2 | SDK SSE 结束未 flush 解码器、abort 无法打断挂起读取 | `sdk/sse.ts` 增加 abortReason/readChunk 与尾部 flush | sdk 8/8 | `f4f4d5a` |
| 3 | `res.write=false` 时把已入缓冲事件判失败，drain 后重复投递 | `run-events.ts` 改 `DrainResult{cursor,blocked}`，已写成功即推进游标 | 背压测试 9/9 | `c7bed8b` |
| 4 | 创建 run 时重复查询活动 run，并无条件聚合全租户费用 | `run/create.ts` 复用 guardSession 结果，仅设置费用上限时聚合 | run-service 通过 | `872391e` |
| 5 | 校验失败前提前退出计划模式，留下副作用 | 校验返回 `exitPlan`，状态更新移入 `persistCreate` 事务 | run-service/run-harness-profile 通过 | `673bb02` |
| 6 | `finishTool` 对每条 artifact evidence 全量反序列化产物表（O(k×n)） | 一次读取构建 Map 复用更新，复用预编译 INSERT | model-tool-check 8/8 | `6e61033` |
| 7 | 审批路由每次全量构造会话 Set | 按 sessionId 去重缓存单次租户校验；POST 仅查目标会话 | approvals 2/2、auth A6-c 通过 | `d2d0f07` |
| 8 | 过期审批在凭据比对前返回 `expired`，泄露状态 | `verify` 先恒时比对凭据，再判过期与消费 | approvals 2/2、auth A6-c 通过 | `9e2ef5e` |
| 9 | 每个审批事件都全表扫描挂起列表 | `drainEvents` 内惰性 memo `ApprovalSnapshot` | 背压测试 2/2 | `cfe127d` |
| 10 | 维护接口重复执行两次 `integrityCheck` | 单次取 issues 同时计算状态 | typecheck 通过 | `4b92eb9` |
| 11 | 已发响应头后兜底错误中间件既不响应也不 next，流悬挂 | 新建 `requestErrorHandler`，已发头交回 Express 终止 | error-handler 2/2 | `dad8fcc` |
| 12 | `updateSession` 调 `getSession` 触发多余消息补水查询 | 直查会话行并 `mapSessionRow` | session-search 2/2 | `80628b8` |
| 13 | 删除会话逐个补水查询且事务内重复 prepare | 轻量存在性校验 + 预编译复用 runs 语句 | db 39/39 | `1d7b7de` |
| 14 | L1 写入 embedding 抛错导致未处理 rejection 并丢缓存 | try/catch 降级纯文本条目并 warnOnce | cache 25/25 | `a2b31d5` |
| 15 | 向量/Dice 先选最高分再验动作，异类高分遮蔽同类可命中条目 | 评分前按动作集合过滤 | cache 26/26 | `9a842e6` |
| 16 | 向量路径命中未刷新 L1 LRU | 补齐 delete+set 刷新 | cache 27/27 | `1d1f402` |
| 17 | 启动加载/热更新不做容量截断 | 统一 `trimCaches` 并在 load/setConfig/写入调用 | cache 28/28 | `9e47de7` |
| 18 | L1 条目键未含 scope，全局与会话答案互相覆盖 | 键纳入 scope 并迁移旧 scoped 条目 | cache 29/29 | `9b6bf77` |
| 19 | OpenAI/Anthropic 自研 SSE 结束未 flush、无尾换行末行漏解析 | 抽出行处理并在结束时 flush 尾字节与尾行 | anthropic 26/26 | `c108d05` |
| 20 | `scheduleSave` 防抖定时器阻止 CLI/测试进程退出 | `saveTimer.unref?.()` | cache 30/30、耗时 5.7s→0.7s | `e268dbb` |

门禁收口（未抬高基线）：

- `0594828` 修正错误处理中间件 `noVoidTypeReturn` lint。
- `3cbad4c` 抽取缓存匹配辅助函数到 `kernel/cache-ledger.ts`、收紧 `cache.ts` 注释并确保 kernel 行数不增长。
- `86447dd` 抽取 `core/chat/sse-lines.ts` 与 `usage-normalize.ts`，`provider.ts` 行数/函数行数回到基线内。
- `c2106ff` 抽取 `server/routes/approval-tenant.ts`，审批路由函数行数回到基线内。
- `b37e7c9` 抽取 `server/run/evidence-artifacts.ts`，`run-store.ts` 行数与圈复杂度回到基线内。
- 最终全量 `npm run check:quality` **EXIT=0**：lint、typecheck、boundaries、complexity、framework（kernel 14338 < 基线 14340）、contracts、coverage（关键文件全部达标）均通过。日志：`D:\Temp\maharness-quality-final.txt`。