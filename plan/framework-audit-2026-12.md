# 框架审计与整改基线（2026-12-05）

## 目的

用户要求把重点从 UI 切回 `maharness` 框架本身，明确并落实三件事：

- 何为 AI 原生脚手架；
- 何为插件化设计；
- 何为极简架构。

本审计不复述愿景，只核对**代码与文档是否真的符合这三个概念**。  
规范定义与准入规则见 [框架宪章](../web-agent/docs/FRAMEWORK-CHARTER.md)；本文件保留当前证据、整改顺序和未决事项。

## 方法

- 代码：`D:\DEEPSEEK\maharness\web-agent`，分支 `feat/agent-os-reset`；HEAD 以当前 `git log -1` 为准。
- 审计脚本：`cd web-agent && npm run audit:framework`（本次新增）。
- 统计口径：生产源文件，排除 `tests/`、`@hash` 快照、`node_modules`、`dist`；行数为物理行。
- 复杂度：`npm run check:complexity` 与 `plan/complexity-baseline.json`。
- 边界：`kernel/tests/dependency-boundary.spec.ts`、`server/tests/boundary.spec.ts`、`server/tests/layering.spec.ts`。
- 2026-12-05 基线验证：`npm test` 通过（1557 个用例，1556 通过、1 跳过、0 失败）；`npm run typecheck`、`check:boundaries`、`check:contracts`、`check:complexity`、`check:framework` 均通过。2026-12-06 的最新复核数字见下方“稳定性复核”。

## 基线数字

| 指标 | 当前值 |
| --- | --- |
| `kernel/` | 66 文件 / 13,222 行 |
| `core/` | 65 文件 / 22,097 行 |
| `server/` | 100 文件 / 18,037 行 |
| `ui/src/` | 127 文件 / 25,335 行 |
| `plugins/` | 3 文件 / 882 行（2 个用户插件） |
| `kernel/plugin-api.ts` | 8 条导出语句 / 6 个公共模块 |
| `kernel/core-sdk.ts` | 6 条导出语句 / 6 个机制域入口 |
| `core/` 中依赖 `core-sdk`（含域入口） | 34 文件 |
| `core/` 中 import 扁平 `core-sdk` | 0 文件 |
| `plugins/` 中 import `plugin-api` | 2 文件 |
| legacy `plugin-sdk` importer | 0 |
| `ChatRuntimePort` 成员 | 6 |
| `ChatAdminPort` 成员 | 2 |
| 单个对话端口最大成员 | 6 |
| `ExperienceReviewReadPort` / `ExperienceReviewWritePort` / `ExperienceFindingPort` | 3 / 7 / 5 方法 |
| `AutomationReadPort` / `AutomationWritePort` / `AutomationRunPort` | 3 / 6 / 2 方法 |
| 单个 host 端口最大方法 | 7 |
| 已下线领域引用 | 0（修正前 60） |
| `organization_*` 表 | 17（惰性遗留，不 drop） |
| 复杂度基线超标文件 | 166 |
| `server/routes/index.ts` 意图正则 | 0（修正前 2） |
| 文档过时口径 | 0（修正前 7 处） |

最大的 kernel 文件：

| 行数 | 文件 |
| --- | --- |
| 2,121 | `kernel/plugin-loader.ts` |
| 1,039 | `kernel/types.ts` |
| 1,019 | `kernel/cache.ts` |
| 817 | `kernel/skillsSync.ts` |
| 693 | `kernel/trace.ts` |
| 558 | `kernel/plugin-process.ts` |
| 531 | `kernel/plugin-process-host.ts` |
| 468 | `kernel/rules.ts` |
| 460 | `kernel/fssearch.ts` |
| 329 | `kernel/bus.ts` |

## 关键发现

### 1. 「薄内核」已经与事实不符，继续使用这个词会误导新代码（已修正）

审计时根 `README.md` 仍写「薄内核 · 全插件化」，`web-agent/README.md` 仍写「6 个状态件 + 契约件 + 跨插件机制，当前 60 个源文件」。  
ADR 0006 已经改为「内核不是越薄越好，而是只放机制与契约」，但 README 没有同步。

现实是：kernel 66 文件、13.2k 行（拆出 SDK 后），最大的 `plugin-loader.ts` 2,121 行，`types.ts` 1,036 行，`cache.ts` 1,019 行。
本轮已把主口号改为「只放机制与契约」，并删掉「薄内核 / 万物都是插件」的绝对化表述。  
**结论：保留「只放机制与契约」的判据，删除「薄」作为主口号。**

### 2. `plugin-sdk` 曾是内核实现的总 barrel（第一刀已拆）

审计时 `kernel/plugin-sdk.ts` 只有 54 行，却用 43 条 `export` 语句把 41 个模块全部摊开：

- 契约类：`types`、`loop`、`tool-contract`、`task-contract`、`model-schema`、`run`；
- 机制类：`cache`、`budget`、`trace`、`plugin-loader`、`plugin-process`、`plugin-snapshot`、`sandbox`、`write-lock`；
- 业务/工具类：`skillsSync`、`fssearch`、`history-tools`、`material`、`rules`、`modelCatalog`、`provider-gateway`。

34 个 core 文件仍 import 这个 barrel（本轮把 14 个只依赖公共类型的文件迁到 `plugin-api`）。
「插件只依赖公共契约」在形式上成立，在语义上仍是「插件可以依赖几乎整个内核」。

本轮已拆成：

- `kernel/plugin-api.ts`：8 条导出语句 / 6 个公共契约模块；
- `kernel/core-sdk.ts`：6 个机制域入口（runtime / model / content / tools / plugins + plugin-api），域内 39 个第一方运行时模块，只允许 core 使用；
- `kernel/plugin-sdk.ts`：只剩兼容别名，core/plugins 的 importer 为 0；
- `plugins/` 两个用户插件已改用 `plugin-api`；core 初始 47 个文件改用 `core-sdk`，P3 后为 48 个，本轮 type-only 迁移后为 34 个。

**结论：分域与第一轮 importer 收口已完成；`core-sdk` 从 40 个平铺模块收到 6 个域入口，core 的 importer 从 48 降到 34，剩余文件继续按实际使用面迁移。**

### 3. `ChatService` 曾把对话插件的内部类型抄了一遍（已拆）

审计时 `server/http/chat-service.ts` 的 `ChatService` 有 13 个成员，其中：

- `compactHistory`、`annotateToolDef`、`routeForTask` 是对话插件的实现函数；
- `MODE_PROMPTS`、`ROLE_READONLY_TOOLS`、`validateCheckpointHistory` 是策略常量/校验；
- `getRuntimePrompt`、`getUserContext`、`listApprovals` 是运行时状态。

server 确实没有直接 import `core/chat`，但它在语义上依赖这些内部结构。  
本轮已拆成 `ChatRuntimePort`（6 个：providers、getPrompt、getUserContext、listApprovals、compactHistory、annotateToolDef）与 `ChatAdminPort`（2 个：setProviders、setPersonas）；`routeForTask`、`MODE_PROMPTS`、`ROLE_READONLY_TOOLS`、`validateCheckpointHistory` 不再出现在宿主端口里。  
**结论：对话端口已从 13 收到 6 + 2；Experience 已拆成 3 / 7 / 5，Automation 已拆成 3 / 6 / 2，单口最大 7。**

### 4. 路由层曾用中文正则猜任务意图，并给系统提示打补丁（已删除）

审计时 `server/routes/index.ts` 第 103-117 行：

- 用正则从用户 objective 里抓 `docx/xlsx/pptx/pdf/csv` 路径；
- 用 `simpleObservation` 判断「是不是父任务、有没有材料/验收、是不是查看工作区/搜索文本、有没有写入/创建/删除/修改/执行/分工/并行」；
- 据此过滤 persona 与技能建议；
- 第 154 行再追加一条「这项任务已给出文档相对路径，先直接调用 read_document_content」的系统提示。

这是 AI 原生脚手架最直接的反例：模型还没开始判断，运行时已经用关键词替它选了路。  
它也是脆弱的：用户说「帮我看看这个 PDF」和「阅读 report.pdf」会走不同路径；英文、别名、附件路径都会漏。  
本轮已删除两个正则、persona 过滤与特殊提示；路径作为运行事实/材料进入上下文，由模型判断。  
**结论：路由层意图正则为 0；不再由路由替模型选工具。**

### 5. 系统提示曾承担工具选择说明（已迁移）

审计时 `core/chat/index.ts` 的 `makeBasePrompt()` 包含：

- 身份与运行时说明；
- 「优先使用原生 tool_call」；
- 「文件定位用 glob，正文匹配用 grep」；
- 「路径已知的 Office/PDF 直接用 read_document_content」；
- 「用户指定多个角色分别交付时，先建分工契约」；
- 恢复账本语义。

恢复语义是必要的环境手册，测试也锁了它（`core/chat/tests/base-prompt.spec.ts`）。  
本轮已删除工具选择偏好（glob/grep、Office/PDF、角色委派），保留身份、执行纪律、计划、恢复与验收语义；工具选择回到工具描述与能力索引。  
**结论：基础提示不再随工具数量膨胀。**

### 6. 已下线的 AI 劳动组织/社会层曾留在内核契约、Run 链路和 UI 类型里（已清理）

审计时 `kernel/loop.ts` 第 37-40、162-165 行仍有：

- `workOrderId`
- `assignmentContractId`
- `organizationRoleId`
- `teamCycleId`

`kernel/run.ts` 仍有 `kind: 'society'`；`server/run/executor-flow.ts` 把这些字段传给 runner；`server/routes/runs.ts` 的 summary 仍返回 `workOrderId`；UI `run-api.ts` / `workbench-api.ts` 仍有对应类型。  

本轮已删除上述字段、`ChildRunFallback`、派工 `contractId` 参数与 UI 中的 600 行死组织/社会视图；`server/run/create.ts` 不再为 society 特判空历史，`applyErrorEvent` 不再把上游错误标成不可恢复，普通运行的续跑语义保持不变。
**结论：代码层死领域引用 0；17 张 schema 表按审计决定保留为惰性遗留。**

### 7. 17 张 organization 表仍在 schema 里，决定保留为惰性遗留

`server/migrations/001_v15_baseline.sql` 有 17 张 `organization_*` 表；`server/db.ts` 第 188-199 行为迁移 replay 保留 `organization_society_tasks_v1`。  
代码注释明确说「领域代码已无读写者」。`plan/agent-os-reset-v1.md` 的审计结论是：**保留为惰性遗留，不执行 drop**——drop 不可逆、收益为零（表不占运行时成本），还要连带改迁移链。  
**结论：代码层死领域引用已清零；17 张表继续作为 schema 兼容债务保留，审计单独计数，不计入领域引用。**

### 8. ARCHITECTURE 文档包含已不存在目录与死链（已修正）

审计时 `web-agent/docs/ARCHITECTURE.md` 第 23 行仍写：

- `server/services/society/`（不存在）
- `server/services/organization/`（不存在）

第 113-119 行仍用「AI 劳动组织」描述 `OrganizationService`、`WorkOrder`、`AssignmentContract`、`WorkReceipt`；第 119 行链接 `AI-SOCIETY.md`、`AI-ORGANIZATION.md`，两个文件都不存在（只剩 `AI-SOCIETY-ACCEPTANCE.md`）。  
第 123 行仍说 schema 16 包含工作单、角色、团队周期、社会任务等表——表确实还在，但这是兼容债务，不是当前能力。  
本轮已把相关段落改为「已下线」历史说明，删除死链，并把 schema 描述改成「历史表仅作迁移兼容」。  
**结论：P0 文档修正已完成；保留历史验收链接，但明确标注「已下线，仅供追溯」。**

### 9. 版本口径漂移（已修正）

- 审计时 `docs/AI-NATIVE-V2.md` 第 35 行仍写「数据库 schema 为 15」；实际 `Store.DB_SCHEMA_VERSION` 为 16，本轮已改。
- `HANDOFF.md` 的验收数字是 2026-11-23 快照（1610 单测、133 E2E、186 复杂度基线）；本轮已加 2026-12-05 注记，明确旧数字不代表当前全量。
- `README.md` 仍写 `0.2.0`、插件 API `3.0.0`、schema 16；版本本身没错，但需要与 CHANGELOG/代码一致。

**结论：文档只描述当前代码；历史数字保留但标注日期与失效条件。**

### 10. 「极简」目前主要靠门禁冻结，不是架构收口

复杂度门禁阈值：文件 400 行 / 函数 60 行 / 圈复杂度 15 / 导出 12；基线 166 个超标文件，只降不升。
这意味着：

- 新文件超标会失败；
- 老文件可以继续存在，只要不更糟；
- 「168 个超标文件」本身就是架构债务，不是达标状态。

**结论：极简需要一个「内核身份登记 + 公共面预算 + 死领域清零」的组合，而不只是复杂度门禁。**

## 已经做对的部分

审计不是全盘否定。以下资产应保留，不要在以「极简」为名的重构中拆掉：

- `PluginLoader` 的生命周期状态机、超时、熔断、事务性热重载、EffectScope、快照、锁、进程宿主。
- 工具结果契约：`ok/data`、`evidence`、`truncated/resultRef`、`failure.code/retryable/outcome`。
- 检查点、副作用账本、未知副作用禁止自动重放、结果分页读取。
- 审批、取消、预算、模型调用账本、Trace、运行诊断。
- `contracts/api.ts` 单一契约源 + UI 类型字节比对。
- `server/tests/boundary.spec.ts`、`layering.spec.ts`、`kernel/tests/dependency-boundary.spec.ts`。
- core/plugins 不得深层 import kernel 的 AST 门禁。

这些是「机制」层的真资产；问题在「契约面」与「边界定义」，不是机制本身。

## 2026-12-06 稳定性复核

本轮不是只跑单测，而是把运行时、线路、UI 和重复回放分开看：

| 项目 | 结果 | 说明 |
| --- | --- | --- |
| `npm test` | 1,559 通过 / 1 跳过 / 0 失败 | 全量单测与集成测试 |
| `npm run selftest` | 90 通过 / 0 失败 | 非 LLM 运行时冒烟，含 failover、超时停止不重放、事务性热重载回滚、断点续跑 |
| `npm run test:security` | 402 通过 / 0 失败 | 审批绕过、沙箱、SSRF、MCP、token、密钥存储 |
| `npm run e2e` | 125 通过 / 0 失败 | Playwright UI 全量，含 a11y、SSE 重连、插件错误恢复 |
| `check:boundaries` / `check:complexity` / `check:framework` / `check:contracts` / `check:coverage` | 全通过 | 边界 4/4；复杂度未超基线；覆盖率 21/21 |
| `npm run lint` | 当日晚些时候已收口：0 error / 1,023 warning / 132 info | 51 个格式错误已清零；warning/info 不阻断，详见下节 |
| `interrupt-resume` × 2 目标 × 3 轮 | **5/6** | `never-stuck` 第 3 轮在 240s deadline 失败；状态未写坏，报告归因应为 `gauge`，不是 `model`；2026-12-07 单点复核已回到 3/3 |

结论：**“当前功能回归”是过关的，“长期稳定性”还没有完全过关。** 单轮 18/18 只能证明功能可用；重复 3 轮已经暴露出预算边界问题，且当时 `check:quality` 不是全绿（当日晚些时候已收口，见下节）。下一步应先做稳定性工程，而不是继续加功能。

### 2026-12-06 质量门禁收口与基线刷新

本轮把格式债务和复杂度门禁一起收口，口径如下：

| 项目 | 结果 | 说明 |
| --- | --- | --- |
| `npm run lint` | 通过：0 error / 1,023 warning / 132 info | `biome check --write` 修复 52 个文件的格式错误；warning/info 不阻断 |
| `npm run typecheck` | 通过 | 熔断器与评测报告改动均通过 |
| `npm run check:complexity` | 通过 | 基线 168 个超标文件；详见下方刷新说明 |
| `npm run check:framework` | 通过 | `kernel.lines` 按格式化后的物理行刷新为 13,193 |
| `npm run check:quality` | 通过 | lint + typecheck + boundaries + complexity + framework + contracts + coverage 全绿 |
| `npm test` | 1,584 tests / 1,583 pass / 1 skip / 0 fail | 全量单测与集成测试 |

**基线刷新是一次性的“格式化记账”，不是架构增长：**

- 复杂度基线原为 168 个文件；Biome 格式化后 13 个文件出现物理行数膨胀（长行被拆开），其中 `core/chat/agent.ts` 从 1,892 行 / 函数 1,596 行变为 1,918 行 / 函数 1,618 行，但圈复杂度从 339 降到 337。仅因换行导致的函数行数增加，不应被误读为逻辑复杂度上升。
- 已用 `node scripts/check-complexity.mjs --update-baseline` 重算一次：仍然保留 168 个超标文件，多数文件的预算被实测值收窄；`ui/src/components/ExperienceFindingsPanel.tsx` 通过把 `eligibleForEvolution` 提为模块级纯函数，重新回到 60 行阈值内，没有新增基线文件。
- `plan/framework-baseline.json` 的 `kernel.lines` 从 13,174 调到 13,193，原因是同一轮格式化把 kernel 内的长行拆开；`coreSdkImporters` 保持 48（新增的 `repeat-breaker.ts` 只声明最小结构类型，不 import `kernel/core-sdk`）。
- 此后仍执行“只降不升”；下一次若再引入格式化器或改行宽，必须单独提交基线刷新，并附上同样的前后对照。

### 2026-12-07 重复回放基准（单 Provider，两条线路）

用 `npm run eval:stability` 的固定 8 题 × 3 轮口径，分别跑完两条线路；每条都是独立矩阵，不拼成跨 Provider 结论：

| 目标 | 通过 | 调用 σ | 耗时 σ | 平均调用 / 平均耗时 | 熔断 / 被迫收尾 |
| --- | --- | --- | --- | --- | --- |
| `magpie/auto/deepseek-v4.1-flash` | 24/24（100.0%） | 2.2 | 12.2s | 6.7 次 / 19.2s | 0 / 0 |
| `magpie/group/never-stuck` | 24/24（100.0%） | 1.3 | 31.7s | 5.4 次 / 51.0s | 0 / 0 |

- 报告：`web-agent/evals/reports/stability-flash-2026-12-06/summary.md`、`web-agent/evals/reports/stability-never-stuck-2026-12-07/summary.md`。
- 之前 `interrupt-resume` 的 5/6 没有复现：`never-stuck` 上该题 3/3，单题耗时 37s / 70s / 123s，差异主要来自线路排队与轮次，不是状态写坏。
- 两条都是单目标矩阵，报告显式标为“不可比”；不能拿 24/24 外推跨 Provider 差异，也不再把第二 Provider 当作近期主线。
- 这轮只证明“同一 Provider 下重复回放稳定”；下一步的人才面工作仍是设置页 freehand 开关、运行检查器与 persona 基线。

### 2026-12-08 清理后验收（当前）

代码侧停止继续精简，按“先验收再决定是否推送”的顺序跑完整门禁：

- `check:quality` 全绿；`npm test` 1,593 / 1,592 pass / 1 skip / 0 fail。
- `eval:ci` 28/28，安全阻断 4/4；调用 49、工具 17、tokens 1,836 in / 412 out。
- UI E2E 127/127 通过（Playwright，约 2.9 分钟）。
- `eval:stability` 固定 8 题 × 3 轮，`magpie/group/never-stuck` 24/24 通过，完成率 100%，失败归因 0；调用 σ 1.6、耗时 σ 34.2s，平均 5.9 次 / 49.5s。
- 该轮仍是单目标矩阵，报告标为“不可比”，命令退出码 1；这是矩阵可比性限制，不是样本失败。报告：`web-agent/evals/reports/loop-matrix/2026-12-07T17-55-22-195Z/summary.md`。
- 分支 `feat/agent-os-reset` 工作区干净；验收时 HEAD 为 `c560b38`，未 push。

### 2026-12-07 运行检查器收口

把 `RunDiagnostics` 顶部从“技术字段堆叠”改成用户能扫读的“运行检查器”，详细诊断区保持不变：

- 新增 `ui/src/run-inspector.ts`：纯函数 `summarizeRun` 汇总状态、机器验收结论、工具成功/失败/进行中、副作用已发生/未开始/未知/只读、产物/子任务、模型调用、上下文与恢复点、失败归因。
- 新增 `ui/src/components/RunInspectorSummary.tsx`：顶部一屏展示状态/验收/费用，四格指标与一行上下文；`claimedOnly` 时明确标出“未机器验收”。
- 接入 `RunDiagnostics` 顶部；费用策略、上限、截止时间随摘要一起上移。检查器只做“收口入口”，不删除下方能力选择、规则裁决、机器验收、产物、子任务、工具账本等明细。
- 复杂度收口没有刷新基线：`RunDiagnostics.tsx` 曾从 461 行涨到 464 行、函数 417 涨到 418；把预算/截止时间移入摘要组件、压缩顶部段落后回到基线内，`check:complexity` 通过。
- 验证：`ui/npm run typecheck` 通过；`run-inspector.spec.ts` 3/3、`run-api.spec.ts` 3/3；`npm test` 1,584 / 1,583 pass / 1 skip / 0 fail；`npm run check:quality` 全绿；`npm run ui:build` 通过。
- 新增 `ui/e2e/run-inspector.spec.ts` 做浏览器级验收：mock 一条失败 run（部分验收、5 个工具、副作用 1/2/1/1、恢复点第 3 轮），断言摘要文案并输出 `test-results/run-inspector.png`、`run-inspector-summary.png`。
- 截图验收发现两个问题并已修正：E2E 第一次跑的是旧 `dist`，摘要看不到 `usageStatus` 提示，重建后确认正常；4 列指标会把“未知 1”拆成两行，改成桌面 2×2 布局，并补上工具 `unknown` 计数（原先只显示总数/成功/失败/进行中）。
- 2026-12-07 补：运行检查器头部显示 `Guided 档 / Freehand 档`、`审批 N 待处理`（按 `run.id` 拉 `/api/approvals?runId=`，每 5 秒刷新），元信息行显示 `权限：标准/开发者（只读）` 与 `规则 N 生效 / N 忽略 / N 冲突 · 能力 N 选中 / N 工具 · N 冲突`；只读 `RunInfo` 已有字段与审批 API，不改运行逻辑。E2E 增加档位、审批、权限与解析计数断言，截图见 `ui/test-results/run-inspector-summary.png`。
- 2026-12-07 补：摘要增加 run 血缘行，优先级为 `parentId` → `reworkOfRunId` → `origin`，分别显示 `子运行 · 父 <id 前 8 位>`、`重做自 <id 前 8 位>`、`来源：自动化/待办`；`summarizeRun` 输出 `lineage`，检查器单独一行展示，E2E 用根 run 的 `reworkOfRunId` 断言该行。
- 2026-12-08 收口：移除检查器头部的审批 badge 与其 5 秒 `/api/approvals?runId=` 轮询。`run.status` 的「等待审批」徽标已表达同一状态；单独轮询既重复维护审批视图，也会每次下发未被使用的一次性审批凭据。
- 2026-12-08 收口：`/api/approvals` 的 `waitedMs` / `expiresInMs` 已无消费方，删除服务端计算与 UI 类型交叉；审批等待时长继续由 `createdAt` / `expiresAt` 在前端计算。

### 2026-12-07 审批归属

审批原来只有会话归属，没有 run 归属；并行/子代理的挂起卡片无法回答“它是哪次 run 在等”。

- `ApprovalInfo` / `PendingApproval` 增加 `runId`、`parentRunId`，由 `createToolBroker` 与 `AgentRunner` 的内联审批路径从 `RunOptions` 写入。
- 子代理与并行 child runner 接收父 `tctx.runId`，因此它们触发的审批继承父 run，而不是落在无归属的匿名条目上。
- `GET /api/approvals` 支持 `?runId=` 过滤，并用 `...a` 回显归属字段；原 `?sessionId=` 行为不变。
- UI 审批卡已消费该字段：`ApprovalItem` 增加 `runId` / `parentRunId`，清单兜底与 SSE 合并时保留；子代理审批在等待时长前显示 `子代理 ·`。
- 2026-12-07 补：`ApprovalInfo` / `RunOptions` 增加 `approvalSource: 'subagent' | 'parallel'`，子代理与并行 runner 各自传入；审批 API、run 事件与全局事件帧透传该字段。UI 按来源显示 `子代理` / `并行子任务`，只有 `parentRunId` 的持久化 child run 显示 `子运行`——不再用 `parentRunId` 冒充进程内子代理来源。
- 服务端同步把归属写进事件帧：`/api/v2/runs/:id/events` 的审批事件带 `runId` / 父 run；`/api/events` 的回放与实时 `approval.requested` 从挂起板补齐同样字段。
- 不新增数据库字段，审批记录表保持原 schema；`approvalsApi.list` 的响应类型改为复用 `ApprovalItem`，不再手抄一份。
- 验证：`core/chat/tests/tool-broker.spec.ts` 断言挂起审批带 `runId: broker` / `parentRunId: broker-parent` / `approvalSource: subagent`；`server/tests/provider-diagnostics.spec.ts` 在真实 HTTP 审批流程中补断言：挂起项带 `runId`，`?runId=` 只返回本 run，其他 run 返回空；`ui/src/tests/approval-owner.spec.ts` 覆盖来源优先级，`ui/e2e/bubble-menu.spec.ts` 用带 `approvalSource` 的审批事件帧、空清单启动，断言卡片仍出现 `子代理` 且提交失败仍保留。`npm run typecheck`、`npm run check:complexity` 通过。为守住行数基线，压缩了 broker 注册调用、审批清单类型与相关注释，没有刷新基线。
- 2026-12-07 补：会话首帧的审批归属不再依赖 `/api/approvals` 清单兜底。`run-events.ts` 给审批帧补 `createdAt`；`run-api.ts` 把 `runId` / `parentRunId` / `approvalSource` / `createdAt` 作为第五个 `meta` 参数交给 `onApprovalRequired`，`useApprovals` 合并进挂起项；`ChatView` 的来源徽标不再以 `createdAt` 是否存在为前置条件——归属和等待时长解耦。`ui/src/tests/run-api.spec.ts` 新增 `approval_required` 元数据透传断言，E2E 改为空清单 + 审批事件帧验证首帧就能显示 `子代理`。为登记 meta 透传与徽标解耦，`complexity-baseline.json` 更新 `ChatView` lines 404→405（functionLines 331 不变）、`run-api` lines 390→402（functionLines 85、complexity 27 不变）；超标文件总数仍为 166。
- 2026-12-07 补：`useApprovals.merge` 的整对象 `JSON.stringify` 比较改为只比较该 hook 自己维护的字段。清单可能带 `waitedMs` / `expiresInMs` 等展示字段，整对象比较会把重复事件误判成变化；改后不新增文件、不新增依赖，重复事件直接返回原状态。

### 2026-12-07 Freehand 设置开关

把已存在但只在 API 层的 `harnessProfile` 接到设置页，仍保持“实验档、非默认”：

- 新增 `ui/src/harness-profile.ts`：`guided | freehand` 的本机持久化，存 `localStorage`，默认 guided。
- `设置 → 高级 → 实验模式` 新增开关与当前档位展示；文案明确只影响之后新建的任务，已有任务保持创建时档位。
- `streamChat` 创建新任务时自动带 `harnessProfile`；返工（`reworkOfRunId`）不覆盖原任务档位，继续沿用后端 `create.ts` 的 `input.harnessProfile ?? rework?.harnessProfile` 逻辑。
- 新增 3 个单测：默认 guided、设置 freehand 后透传、返工不覆盖；新增 `ui/e2e/freehand-toggle.spec.ts`，验证设置页开关后实际创建请求带 `harnessProfile: 'freehand'`。
- 截图验收顺带发现全局 `Switch` 仍用 `data-checked/data-unchecked`，而 Radix 实际输出 `data-state=checked/unchecked`，导致开关视觉一直像关闭。已改为 `data-[state=checked]` / `data-[state=unchecked]`，开关勾选后显示深色轨道；这不是 Freehand 专属问题，主题等所有开关一起修正。
- 为容纳新卡片，`ExperienceSettings` 把 AI 复盘的预算指标抽成 `ReviewBudgetGrid`，主函数回到阈值内；复杂度基线从 168 个文件降到 167，`ExperienceSettings` 已从基线移除。
- 验证：UI 单测 16/16；`freehand-toggle` 与 `run-inspector` E2E 2/2；`settings-layout` E2E 25/25；`npm test` 1,584 / 1,583 pass / 1 skip / 0 fail；`check:quality` 全绿；`ui:build` 通过。

### 2026-12-06 治理口径修订

- **不引入任务预算/超时治理**：不再用 p50/p95 校准 task deadline，也不给正常任务加 token/时间硬预算；这类限制会压缩工作空间。
- 运行时已有 `agent.maxTurns`（代码默认 30；配置样例为 12/24/48），它是整次 run 的总轮数上限，不是“连续重复调用”计数；不重复造同义上限。
- 如果要补，只补一个最小熔断：**连续重复同一工具、同一参数、同一结果的最大轮次**（拟用 `agent.maxRepeatedToolCalls`，默认 3，0 关闭）。只拦“原地打转”，不压缩正常长任务；正常轮询或结果发生变化时不触发。
- 重复思考不另设上限：现有 `emptyResponses >= 2` 与叙述化纠偏最多 2 次已经覆盖空转和“叙述式工具调用”；再叠一层会增加误杀。
- 该熔断已于 2026-12-06 落地：`agent.maxRepeatedToolCalls` 默认 3、0 关闭，错误码 `REPEATED_TOOL_CALL`，只拦“连续同一工具、同一参数、同一结果”的原地打转，正常轮询或结果变化不触发。

## 整改顺序

### P0：文档真实性与审计基线（本轮）

- 新增 `web-agent/docs/FRAMEWORK-CHARTER.md`。
- 新增 `web-agent/scripts/framework-audit.mjs` 与 `plan/framework-baseline.json`。
- 修正 README / ARCHITECTURE / AI-NATIVE / HANDOFF 的过时口径与死链。
- 不修改 schema、不修改运行逻辑。
- 验收：`npm run audit:framework` 输出基线；`npm run check:framework` 通过；文档过时口径为 0。

### P1：插件 SDK 收窄（两刀已落地）

- 已新增 `kernel/plugin-api.ts`：8 条导出语句 / 6 个公共契约模块。
- 已新增 `kernel/core-sdk.ts`：初始 41 个第一方运行时模块、core 47 个文件迁移到它；P3 后为 40 个模块 / 48 个 core importer。
- 2026-12-07 第二刀：把 39 个第一方模块按机制域收进 `kernel/core-sdk/` 的 runtime / model / content / tools / plugins 五个 barrel；`core-sdk.ts` 只保留 `plugin-api` + 5 个域入口，共 6 条导出语句 / 6 个模块。随后把 14 个只依赖公共类型的 core 文件从 `core-sdk` 迁到 `plugin-api`，`coreSdkImporters` 48 → 34；同日再迁 14 个单域/少域文件到域入口，新增 `coreSdkFlatImporters` 34 → 20。
- `kernel/plugin-sdk.ts` 改为兼容别名；core/plugins 对它的 importer 为 0。
- `plugins/reference-hello`、`plugins/workbench` 已迁移到 `plugin-api`。
- `kernel/tests/dependency-boundary.spec.ts` 已锁住 core → core-sdk / plugin-api、plugins → plugin-api、plugin-api 不得 re-export 实现模块；并冻结 `plugin-api` 公共面与 `core-sdk` 的 6 个域入口，新增模块必须改 ADR。
- 下一步：只剩 `core/chat/agent.ts` 与 `core/self-extend/runtime.ts` 两个扁平 importer；前者是 1,918 行的循环编排器，后者跨运行/模型/工具/插件四个域，需按符号逐段拆并跑全量回归。注意 `coreSdkImporters` 统计任何 `kernel/core-sdk` 路径（含域入口），分域迁移不会降低该数字，目标不是归零。新增公共导出必须改 ADR。
- 验收：typecheck、boundary 测试通过；公共 API 从 41 个模块降到 6 个；`core-sdk` 从 40 个平铺模块降到 6 个域入口。

### 2026-12-07 core-sdk 分域与域导入收口（P1 第二刀）

- 新增 `kernel/core-sdk/runtime.ts`、`model.ts`、`content.ts`、`tools.ts`、`plugins.ts` 五个域 barrel，分别收拢运行/模型/内容/工具任务/插件机制模块。
- `kernel/core-sdk.ts` 从 40 条 `export *` 改为 6 条：`plugin-api` + 5 个域入口；对外仍是扁平命名空间，未迁移的 core importer 无需改动。
- 随后做第一轮 importer 收口：16 个只依赖公共类型的文件尝试迁 `plugin-api`，其中 14 个成功（`DocumentBlock` / `DocumentContent` / `MaterialRef` 仍在 `core-sdk/content`），`coreSdkImporters` 48 → 34。
- 同日第三刀（域导入首批）：把 14 个只依赖单一/少数机制域的 core 文件从扁平 `core-sdk` 改为 `plugin-api` 或 `core-sdk/runtime` / `model` / `content` / `tools` / `plugins`：`browser`、`code-intel`、`document/{drafts,formats,index,service,tools}`、`evolve`、`memory`、`powershell`、`rules`、`skills/router`、`todo/items`、`tools-fs/fssearch`、`vision`。新增 `coreSdkFlatImporters` 计量：34 → 20；`coreSdkImporters` 仍为 34，因为它统计整个 core-sdk 层（含域入口），本来就是依赖面指标，不应归零。
- 同日第四刀（域导入收口）：再迁 18 个扁平引用，包括 `chat/` 的 11 个外围文件（compact / history-edit / index / meter / provider / provider-health / result-store / result-tool / routing / tool-broker / tool-executor）、`mcp` / `parallel` / `skills` / `subagent` / `tools-fs` / `self-extend/index` 六个插件入口，以及 `memory` 的扁平 re-export；`coreSdkFlatImporters` 20 → 2。
- 同日第五刀（扁平导入清零）：把最后两个跨域核心文件也拆到域入口——`core/chat/agent.ts` 跨 runtime / model / content / tools，`core/self-extend/runtime.ts` 跨 runtime / model / tools / plugins；`coreSdkFlatImporters` 2 → 0。至此 core 侧 34 个 core-sdk 依赖文件全部走 `plugin-api` 或五个域入口，没有文件再从扁平 barrel 取符号。
- 分域映射以实际 barrel 为准，不看模块直觉：`contentWords` / `bigramSet` / `dice` 随 `cache` 在 runtime 域，`RuleResolution` 在 `plugin-api` 而不是 rules 域。typecheck 发现并修正了这两处误映射；这也是先小批量迁移、再逐域扩展的原因。
- 边界测试同步收紧：kernel 扫描改为递归（含 `core-sdk/` 子目录），当时 core 仍允许扁平 `core-sdk` 与 runtime / model / content / tools / plugins 五个域入口，plugins 仍只允许 `plugin-api`；避免“拆域后从子目录绕回”。2026-12-07 已去掉扁平入口，只保留五个域入口。
- 这是“先分域、再迁移 importer”的收口阶段：扁平导入已清零；后续新增域入口必须改 ADR，不能再用“先加回扁平 barrel”绕过。
- 基线调整：`kernel.files` 61 → 66，`kernel.lines` 13,194 → 13,222（+5 个域 barrel，净增 28 行）；`coreSdk.exportModules` 40 → 6；`coreSdkImporters` 48 → 34（依赖面）；`coreSdkFlatImporters` 34 → 0（域导入清零）。域拆分新增 21 行 import，`core/chat/agent.ts` 1,918 → 1,936、`core/self-extend/runtime.ts` 830 → 833 已显式登记，函数体与复杂度不变。`kernel/core-sdk.ts` 的导出面降到 6，复杂度基线中的该文件已达标并移除，`complexity.baselineFiles` 167 → 166。SDK 面大幅收窄，内核文件数增加已按 ADR 0012 的“新增必须改基线”登记；不动运行时行为。
- 验证：`npm run typecheck` 通过；`npm run check:boundaries` 5/5（递归扫描 kernel，允许五个域入口）；`npm run check:framework` 通过；`npm test` 1,593 / 1,592 pass / 1 skip / 0 fail；`check:quality` 全绿；`check:complexity` 基线 166；`eval:ci` 28/28、安全阻断 4/4；`audit:framework` 数字与基线一致（kernel 66 / 13,222，core-sdk 6 条 / 6 模块，coreSdkImporters 34）。
- 2026-12-07 收口：`coreSdkFlatImporters` 只用于迁移期计量，已从 `framework-audit.mjs` / `framework-baseline.json` 删除；扁平导入改由 `dependency-boundary.spec.ts` 直接禁止，六入口冻结测试保留。`tool-broker` 的单次 `pendingApproval` 实测内联会使 `createToolBroker` 函数行数 101 → 113 越过复杂度预算，已回退并保留 helper；结论是它属于复杂度预算的结构性成本，不是可删抽象。

### P2：host 端口收窄（已落地）

- 已把 `ChatService` 拆成 `ChatRuntimePort`（6 个）与 `ChatAdminPort`（2 个）；策略/校验成员不再暴露给 server。
- 已把 `getChatService` 拆成 `getChatRuntime` / `getChatAdmin`，路由只拿运行时端口，启动/热刷新才拿管理端口。
- 已把 `ExperiencePort` 拆成 review-read 3 / review-write 7 / findings 5；`AutomationPort` 拆成 read 3 / write 6 / run 2。
- 验收：server 路由只依赖自己用例需要的端口；单个 host 端口最大方法从 15 降到 7；boundary/layering 通过。

### P3：死领域清理与内核减重（已落地）

- 已从 `kernel/loop.ts`、`kernel/run.ts`、`kernel/types.ts` 删除 org/workOrder/teamCycle 字段与 `kind: 'society'`。
- 已同步清理 server/UI 类型与 run summary；删除 `ChildRunFallback`、派工 `contractId` 参数和 600 行死组织/社会视图。
- 17 张 `organization_*` 表按 `plan/agent-os-reset-v1.md` 的决定保留为惰性遗留，**不追加 v17 drop**；`server/db.ts` 只为迁移 replay 保留一张兼容表。
- 五个争议模块已按 ADR 0006 逐项判定：
  - `fssearch`：`walkFiles` / `grepFiles` / `treeFingerprint` / `applyEdits` / EOL 与指纹实现只被 tools-fs 使用，迁 `core/tools-fs/fssearch.ts`；`matchesGlob` 被规则引擎使用，留在 `kernel/glob.ts`。
  - `history-tools`：只服务 chat 与 skill-train，迁 `core/chat/history-tools.ts`。
  - `material`：跨 run/server/todo/document 的纯类型契约，保留 kernel。
  - `rules`：core/rules 的 before_tool 与 server 的 run 装配/规则路由共用，保留 kernel。
  - `skillsSync`：core/skills 的备份/回滚与 server 的安装/锁校验、skill-lock 脚本共用；尝试迁 server 后发现 core/skills 的 import，已回滚，保留 kernel。结论以完整 importer 扫描为准。
- 验收：死领域引用 0（已达成）；organization 表 17 为已接受 schema 债务；kernel 62 文件 / 13,627 行 → 61 文件 / 13,174 行；全量测试与迁移测试通过。

### P4：AI 原生边界收口（已落地）

- 已删除 `server/routes/index.ts` 的 `documentPath` / `simpleObservation` 正则、persona 过滤与特殊提示。
- 已把工具选择说明从 `makeBasePrompt()` 移除，工具选择回到工具描述/能力索引。
- 已删除 `core/chat/agent.ts` 的 `taskTools` 关键词预选；工具是否进入模型输入由 `createToolCatalog` 的能力发现与预算机制决定。
- 已建立统一验收回放 `eval:acceptance`：`evals/targets.json` 只描述 Provider/模型连接信息，所有目标复用同一任务包与同一套机器断言；目标级 `maxCalls` / `timeoutMs` / `requestTimeoutMs` / `checks` / `acceptance` 会被拒绝。报告 schema 3 记录任务包指纹、目标矩阵和 `comparable` 状态；矩阵不完整、只有单目标或检查目录漂移即标为不可比并退出非零。报告同时写 `acceptance.providers`，单 Provider 矩阵会在摘要里明确标注只比较模型、不外推跨 Provider 差异。
- 2026-12-05 真实 Provider 冒烟（`edit-verify` × 2 目标 × 1 轮）：MAGPIE `group/never-stuck` 通过（5 次调用 / 39.1s）；NEWAPI `claude-sonnet-4-5:free` 在 TCP 连接阶段失败（`fetch failed`），报告归因为 `gateway` 而非模型，`comparable=true`。该目标从本机 `Test-NetConnection newapi.qwqtao.one:443` 也不可达，不能据此评价模型能力。报告在本机 `evals/reports/loop-matrix/2026-12-05T17-30-55-087Z/`（运行产物不入库）。
- 2026-12-05 真实双模型矩阵（9 题 × 2 目标 × 1 轮）：MAGPIE `group/never-stuck` 与 `auto/deepseek-v4.1-flash` 全部 18/18 通过，`comparable=true`，任务包指纹 `ee68faeb68fd3398`，失败归因 0。`never-stuck` 平均 6.0 次调用 / 57.4s；`deepseek-v4.1-flash` 平均 7.4 次 / 19.5s。报告在本机 `evals/reports/loop-matrix/2026-12-05T17-35-24-220Z/`（运行产物不入库）。该矩阵是同一 Provider 的不同模型，跨 Provider 结论仍受 NEWAPI 网络不可达限制。
- 2026-12-06 恢复类重复回放（`interrupt-resume` × 2 目标 × 3 轮）：5/6 通过；`never-stuck` 第 3 轮在 240s 用户 deadline 处失败（9 次调用 / 8 轮），trace 显示 `log.txt` 五行已写齐且无重复，只差 `result.txt`。这是预算耗尽，不是模型把产物写错，也不是恢复重复副作用；原始报告误归因 `model`，已修正为 `gauge` 并补回归测试。稳定性结论因此不能写成“已完全通过”，需要先校准任务预算并继续重复验证。
- 验证时发现：把上游错误统一标成不可恢复会让 4 个恢复测试从 `interrupted` 变成 `failed`；已恢复「上游错误保持可续跑」，并删除只服务 society 的终止测试。`nonRecoverable` 分支随之删除。
- 验收：路由层意图正则 0（已达成）；基础提示只写环境手册（已达成）；同一验收口径可复现（已达成）。
- 验证时发现 `server/routes/experience.ts` 的 `registerExperienceRoutes` 实测 178 行，比基线 177 多 1 行（P2 收尾时未复跑复杂度）；已把纯函数 `limitOf` 提到模块级，函数降到 171 行，复杂度门禁恢复通过。

## 本轮改动清单

| 文件 | 改动 |
| --- | --- |
| `web-agent/docs/FRAMEWORK-CHARTER.md` | 新增：三个概念的定义、边界矩阵、预算、准入问题 |
| `web-agent/scripts/framework-audit.mjs` | 新增：可重复审计，支持 `--json` / `--check` / `--update-baseline` |
| `plan/framework-baseline.json` | 新增：只降不升的框架预算基线 |
| `README.md` | 修正「薄内核 / 万物都是插件」口径与死链 |
| `web-agent/README.md` | 修正「6 个状态件」口径，指向宪章 |
| `web-agent/docs/ARCHITECTURE.md` | 删除已下线社会/组织当前能力描述，修正 schema 说明 |
| `web-agent/docs/AI-NATIVE-V2.md` | schema 15 → 16，标注社会层已下线 |
| `HANDOFF.md` | 增加 2026-12-05 审计注记，标记历史口径 |
| `web-agent/package.json` | 新增 `audit:framework` / `check:framework` |
| `web-agent/kernel/plugin-api.ts` | 新增：稳定公共契约，8 条导出语句 / 6 个模块 |
| `web-agent/kernel/core-sdk.ts` | 新增：第一方 core 运行时 SDK，现为 6 个机制域入口 |
| `web-agent/kernel/plugin-sdk.ts` | 改为 deprecated 兼容别名 |
| `web-agent/kernel/glob.ts` | 新增：跨插件 glob 匹配，承接规则引擎与 tools-fs 的共同语义 |
| `web-agent/core/tools-fs/fssearch.ts` | 从 kernel 迁入：文件遍历/检索/编辑与指纹实现；测试随迁 |
| `web-agent/core/chat/history-tools.ts` | 从 kernel 迁入：仅 chat 使用的历史归档工具 |
| `web-agent/evals/loop/targets.ts` | 新增：多 Provider/模型目标矩阵，拒绝目标级验收覆盖 |
| `web-agent/evals/loop/report.ts` | 升级 schema 3：任务包指纹、目标矩阵、可比性问题 |
| `web-agent/scripts/eval-loop.ts` | 支持 `--targets` / `EVAL_TARGETS`；旧 EVAL_* 单线路用法兼容 |
| `web-agent/evals/loop/*.spec.ts` | 新增：目标矩阵校验、同构指纹、矩阵完整性与密钥不泄漏测试 |
| `web-agent/kernel/tests/dependency-boundary.spec.ts` | 重写为三层 SDK 边界测试 |
| `web-agent/core/**`、`web-agent/plugins/**` | 迁移到 `core-sdk` / `plugin-api`；legacy importer 0 |
| `web-agent/server/http/chat-service.ts` | `ChatService` 13 成员拆为 `ChatRuntimePort` 6 + `ChatAdminPort` 2 |
| `web-agent/server/routes/**`、`server/usecases/providers.ts` | 改用 `getChatRuntime`；`getPrompt()` 合并 system/runtime prompt |
| `web-agent/kernel/loop.ts`、`run.ts`、`types.ts` | 删除 org/workOrder/teamCycle 字段与 `kind: 'society'`；删除 `ChildRunFallback` |
| `web-agent/core/chat/agent.ts` | 删除 `taskTools` 关键词预选；删除死领域字段透传 |
| `web-agent/core/parallel/index.ts`、`subagent/index.ts` | 删除派工 `contractId` 参数与 `assignmentContractId` 透传 |
| `web-agent/server/run/**` | 删除 society 特判与死字段；上游错误保持可续跑，删除 `nonRecoverable` 分支 |
| `web-agent/ui/src/workbench-api.ts` | 删除 600 行死组织/社会视图与 `/api/organization` 客户端方法 |
| `web-agent/ui/src/run-api.ts`、`RunControls.tsx`、`RunDiagnostics.tsx` | 删除 society/workOrder UI 类型与展示；返工条件去掉死字段 |
| `web-agent/server/tests/run-service.spec.ts`、`run-state.spec.ts` | 删除 society 专属测试；`terminalStatus` 去掉不可恢复参数 |
| `web-agent/scripts/framework-audit.mjs` | 死领域统计排除 `db.ts` 的迁移 replay 兼容表，单独计 schema 债务 |

## 2026-12-07 persona 固定税收口

### 量出来的账

`npm run audit:persona`（新增，只读）把 guided 面 19 条 persona 按字符/token 排序。收口前 5,604 字符 / 3,299 tokens；前三条占 3,078 字符（55%）：`ars-routing` 1,621、`self-extend-rules` 874、`document-rules` 583。`ars-routing` 与 `academic-light` 都做学术分流，属于同一职责的两份说明书；`self-extend-rules` 则把 `plugin-authoring` 技能里的插件契约整段复述进每次请求。

### 改了什么

| 条目 | 收口前 | 收口后 | 处理 |
| --- | ---: | ---: | --- |
| `academic-light` + `ars-routing` | 1,847 | `academic-routing` 648 | 合并为一条：保留轻量技能分流、ARS 触发词、`get_skill_file` 读取纪律、子代理编排、阶段确认与引用纪律；删掉绝对路径与可由技能正文承担的重复说明 |
| `self-extend-rules` | 874 | 502 | 插件契约细节交给 `plugin-authoring` 技能；常驻部分只留入口、`plugin_status`/`enable_plugin` 验证顺序与内核边界 |
| 其余 16 条 | 2,883 | 2,883 | 不动；它们是短规则，删改收益低、行为风险高 |

合计：**19 条 / 5,604 字符 / 3,299 tokens → 18 条 / 4,033 字符 / 2,395 tokens**，字符 −28.0%，token −27.4%。`probe:surface` 的 persona 预算同步从 6,000 收紧到 4,200，并把 `personaBudget` 写进探针输出。

### 验证

- 收口前 `npm run eval`：28/28，providerCalls 49，toolCalls 17，tokensIn 1,836，p50 109.4ms / p95 1,312.1ms，8,046ms。
- 收口后 `npm run eval` × 3：28/28、49、17、1,836 均不变；p50 117.0–127.2ms，p95 1,326.9–1,331.1ms，8,297–8,526ms。p95 比收口前高 1.1%～1.5%，p50 波动属于本机回放噪声；调用数、工具数、通过率没有变化。
- eval 的 `tokensIn` 来自回放脚本的固定 usage，不随 persona 文本变化；真实 persona token 以 `audit:persona` 的估算为准，见上表。
- 收口时发现确定性 case `tool-fail-streak-adaptive` 已与 `0d0bb4a` 的重复调用熔断冲突：旧 case 期望第 4 次模型调用后给出回答，实际第 3 次同工具同参数同结果就熔断。该 case 改名为 `tool-repeat-breaker-stop`，断言 3 次调用后出现熔断 error，并刷新 `evals/replay-v2-baseline.json`；这不是本轮 persona 造成的回归。
- `npm run eval:ci` 通过：28/28，安全阻断 4/4。

## 2026-12-07 persona 按需注入

### 做法

固定税的第二刀不是继续删文本，而是让只在特定任务里有意义的规则按运行上下文进入 system。`PersonaDef` 新增可选 `activation`：

- `tools`: 首轮工具目录里出现精确工具名时注入；
- `toolPrefixes`: 任一前缀命中时注入；
- `keywords`: run objective 小写包含任一关键词时注入。

未声明 `activation` 的 persona 始终注入；调用方不传上下文时也保持全量，因此 `routes/rules.ts` 和旧测试不会被误删规则。服务端在 run `prepare` 里按 `record.toolNames` 过滤可用工具、算出首轮 `initialTools`，再把 `{objective, activeTools}` 传给 `getUserContext`。

只给三条低风险专业规则加了条件。三条 core 规则的条件集中登记在 `core/chat/persona-activation.ts`，不回写几百行的 `document`/`mcp`/`vision` 插件文件——复杂度基线只降不升，把条件塞回大文件会直接触发门禁。插件仍可用 `PersonaDef.activation` 内联声明：

| persona | 触发方式 | 默认是否注入 |
| --- | --- | --- |
| `document-rules` | 文档/OCR 工具；`PDF`、`DOCX`、`XLSX`、`CSV`、`PPTX`、`Word`、`Excel`、`PPT`、`文档`、`表格`、`幻灯片`、`OCR`、`扫描件`、`附件` | 否 |
| `mcp-rules` | `mcp_` 前缀或四个 MCP 工具；`MCP`、`MCP server`、`外部工具` | 否 |
| `vision-rules` | `read_image` / `analyze_image`；`图片`、`图像`、`截图`、`照片`、`看图`、`视觉`、`OCR`、`扫描件` | 否 |

`skills-rules`、学术路由、自扩展等跨任务规则仍常驻。

### 实测

| 场景 | 条数 | 字符 | 估算 tokens |
| --- | ---: | ---: | ---: |
| 默认首轮（无专业目标、首轮目录无专业工具） | 15 | 2,838 | 1,694 |
| PDF/文档目标 | 16 | 3,421 | 2,001 |
| MCP 目标 | 16 | 3,196 | 1,921 |
| 图片/截图目标 | 16 | 3,092 | 1,861 |
| 三条全部命中 | 18 | 4,033 | 2,395 |

默认首轮比全池少 1,195 字符、约 701 tokens；`audit:persona` 报告 `inactiveIds: ['document-rules','mcp-rules','vision-rules']`，`probe:surface` 报告 `activePersonaCount 15` / `activePersonaChars 2,838`。

### 逐轮补注入

`prepare` 现在还会给 AgentRunner 传一个 run 级 `toolContext` 回调：每轮按当前 `toolDefs` 调 `chat.getUserContext({ objective, activeTools })`，由 `core/chat/history-edit.ts` 的 `injectToolContext` 按 `context.id` 去重后追加到本轮 history。模型通过 `enable_tools` 加载 `read_document_content` 后，`document-rules` 从下一轮开始进入模型输入；已注入规则不删除，避免中途改变约束。

- kernel 只认识 `toolContext: (activeTools) => LLMMessage[]`，不知道 persona；persona 过滤仍留在 `core/chat`。
- 只有 guided 注入；freehand 保持授权上下文最小面。
- `core/chat/tests/persona-runtime.spec.ts` 用真实 `createToolCatalog` + `enable_tools` 覆盖：首轮不注入、启用后下一轮注入、重复启用不重复。
- 注入逻辑收进 `core/chat/history-edit.ts`（本就有 history 管理职责），`agent.ts` 的行数/函数行数/复杂度回到复杂度基线，不靠改基线过关。

### 边界

- 已补齐逐轮补注入（见上）。每轮都按当前工具目录重算；已注入规则不会因工具释放而撤回，关键词仍是字面包含，不是语义匹配。
- `routes/rules.ts` 的 `/api/rules/effective` 已支持 `?objective=&tools=` 按真实 run 的 activation 过滤 persona；不传参数时保持全量视图，兼容规则展示页。

### 框架基线变更

- `kernel.lines` 从 13,193 → 13,194：run 级 `toolContext` 是 kernel 的契约字段，加的是一个可选回调声明，不把 persona 语义塞进 kernel。
- 同轮把 `complexity.baselineFiles` 从 168 → 167（`check:complexity` 实测 167），作为对冲；`coreSdkImporters` 保持 48：`injectToolContext` 落在既有 `core/chat/history-edit.ts`，没有新增 core-sdk 进口文件。
- 仍执行“只降不升”；后续若再改 kernel 契约，必须单独提交基线刷新并附前后对照。

### 验证

- 新增 `core/chat/tests/persona-activation.spec.ts`：5/5 通过（无条件始终注入、工具名/前缀、objective 大小写不敏感、无上下文保持旧行为、core 专业规则按集中登记的 id 激活）。
- 新增 `core/chat/tests/persona-runtime.spec.ts`：通过 `createToolCatalog` + `enable_tools` 验证逐轮补注入；`server/tests/run-harness-profile.spec.ts` 新增真实 run 过滤测试和 `/api/rules/effective?objective=&tools=` 测试：编码目标 + `read_file/edit_file` 时三条均不注入；PDF、MCP、截图目标分别只恢复对应一条；`activeTools: ['read_document_content']` 且目标无关键词时恢复 `document-rules`；不传参数时保留全量视图。
- 实现中踩到依赖边界：`core/chat` 不能直接 import `kernel/types`，必须走 `kernel/core-sdk`；`PersonaActivationContext` 因此在 server 端口内联，避免 server 反向依赖 `core/chat`。`check:boundaries` 4/4 通过。
- `npm run eval:ci`：28/28，安全阻断 4/4，providerCalls 49、toolCalls 17、tokensIn 1,836 / out 412；本次 p50 129.23ms / p95 1,321.61ms（本机回放噪声，调用数与通过率未变）。
- 全量 `npm test`：1,592 tests / 1,591 pass / 1 skip / 0 fail；`npm run check:quality` 全绿（lint、typecheck、boundaries、complexity、framework、contracts、coverage）。
- 复杂度门禁只降不升：三条 core 规则的条件没有写回 `document`/`mcp`/`vision` 大文件，而是集中登记在 `core/chat/persona-activation.ts`；`server/routes/index.ts` 的首轮工具解析抽成 `resolveRunSurface`，避免 `prepare` 函数继续变长。

## 未决问题

1. **core 插件是否允许热替换？**  
   当前 core 也由 `PluginLoader` 加载，但 `chat` 是 `essential: true`。建议明确：core 是「随版本发布、可替换但不默认热写」的第一方能力；用户插件与 core 使用同一 API，但信任等级不同。

2. **organization 表是删还是留？**  
   已定：保留为惰性遗留，不执行 drop（见 `plan/agent-os-reset-v1.md`）。代码层引用清零；若要回收，先备份 `data/agent.db` 再手工执行 `DROP TABLE organization_*`。

3. **kernel 文件数目标是多少？**  
   不建议拍一个拍脑袋的数字。先做「三类身份登记」，把不属于三类的迁出；文件数自然下降。P1 新增 `plugin-api.ts`、`core-sdk.ts` 后，预算从 60 调到 62，并在 ADR 0012 中登记为「契约/机制文件」；P3 迁出 `fssearch`/`history-tools`、补入 `glob` 后为 61，后续只降不升。

4. **是否保留 `server/services/experience/`？**  
   它是宿主服务，拥有持久事实，不应做成插件；但端口需要按用例收窄。建议保留，归入 `server/host/` 边界。

## 结论

当前 maharness 不是「假插件化」，而是「真机制 + 宽契约 + 未收口的内核」。  
最值得做的不是再写一份架构宣言，而是三件事：

1. 把 `plugin-sdk` 从 41 个模块收成真正的公共契约（公共面 6 个模块，legacy importer 0；`core-sdk` 已收成 6 个域入口，core 依赖面 48 → 34 文件，其中扁平导入 34 → 0；所有 core 文件均走 `plugin-api` 或域入口，依赖面指标不设归零）；
2. 把 host 端口从「实现类型抄写」收成按用例切分的窄端口；
3. 把已下线领域从内核契约、Run 链路、schema 和文档里彻底清掉。

这三件事做完，「AI 原生 / 插件化 / 极简」才不是三个形容词，而是三条能失败的门禁。
