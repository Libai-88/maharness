# 四条产品线的功能级处置清单

目的：上一版写的"组织/社会/自动化/经验迁出 core"是架构口令，落到执行时无法判断"删了会不会掉功能"。
本清单换成可裁决的粒度：**一行 = 一个用户能点到的功能**，附它占的表、给模型的工具、代码行数、删掉的后果、以及怎么验证。

所有数字为仓库实测（2026-12-03，分支 `feat/agent-os-reset`），非估算。

---

## 一、AI 社会（侧边栏一级入口）

| 项 | 内容 |
| --- | --- |
| 用户路径 | 侧边栏「AI 社会」→ 页头"角色、任务、协作与交付"；右栏"制度、角色负载、费用账本与历史调度"；空态"暂无任务" |
| 实际行为 | 把任务派给多个角色，各自起 run，回执汇总；含一组"配对净收益实验"（同题单干 vs 组队对比） |
| 给模型的工具 | 无专属工具；靠常驻的 `run_subagent` / `run_parallel` 落地 |
| 代码 | `server/services/society/` 3,157 行；`routes/organization-society.ts` 113 行；`routes/organization-governance.ts` 147 行；`ui/.../SocietyView.tsx` 362 行 |
| 数据 | 3 张表：`organization_society_audit_v1` / `_schedules_v1` / `_tasks_v1` |
| 删掉会失去 | 多角色协作的调度页面与配对实验；侧边栏少一项 |
| 删掉不影响 | 并行子代理（在 core，独立模块）、组织弹窗、todo/goal-plan |
| 验证方式 | 删后 `grep -rn society server core ui/src`，预期只剩迁移脚本的兼容分支；`node scripts/run-tests.mjs` 全绿 |
| 预估收益 | −3.9k 行、−4 个 API 路径、−1 个一级导航 |

## 二、组织（工作台内的「组织」弹窗）

| 项 | 内容 |
| --- | --- |
| 用户路径 | 侧边栏「工作台」→ 弹窗，标签页：成员 / 分工契约 / 待处理异常 / 工作回执 / 费用 / 协调 / 岗位版本与审计 / 跨任务记忆 |
| 实际行为 | 定义角色与岗位版本，把任务写成"合同"派出去，回执与异常挂账，记分卡评分 |
| 给模型的工具 | 6 件，合计 1,022 tokens：`role_directory` 101 / `role_assume` 113 / `team_create` 395 / `work_contract_deliver` 151 / `raise_exception` 190 / `role_scorecard` 72。前三件此前**每轮无条件加载**（已修，见批次 1） |
| 代码 | `organization-store.ts` 1,763 + `organization-tools.ts` 275 + `services/organization/` 2,225 + 3 个路由 444 + `OrganizationDialog.tsx` 518 ≈ 5.2k 行 |
| 数据 | 23 张 `organization_*` 表（roles / role_memories / role_relations / contracts / exceptions / institutions / institution_audits / ledger / proposals / receipts / work_orders / team_cycles / versions / version_audits 等） |
| 删掉会失去 | AI 组队、角色分工、合同交付、回执与账本；新旧手都看不到这 8 个标签页 |
| 删掉不影响 | todo、goal-plan、subagent、parallel、记忆 |
| 验证方式 | 同上；另需确认 `server/routes/contracts` 里的 table contract 清单同步移除 |
| 预估收益 | −5.2k 行、−23 张表、−1,022 tokens（仅在触发意图时才付） |

## 三、自动化（侧边栏一级入口）

| 项 | 内容 |
| --- | --- |
| 用户路径 | 侧边栏「自动化」→ 表单：运行时间 / 周期（每天·工作日·每周·每月）/ 星期 / 每月日期 / 时区 / 工作区相对路径；触发类型 `schedule`、`file`（文件变动）、`url`（页面变动）；「立即运行」 |
| 实际行为 | 到点或文件/URL 变化时自动起一个 run，产出落回会话 |
| 给模型的工具 | 无。模型不能自己建自动化，只能由用户在 UI 配 |
| 代码 | `automations.ts` 1,419 + `routes/automations.ts` 107 + `routes/schedules.ts` 41 + `AutomationsView.tsx` 539 ≈ 2.1k 行 |
| 数据 | 3 张表：`automations_v3` / `automation_occurrences_v3` / `automation_trigger_baselines_v3` |
| 结论 | **建议保留**。四条线里唯一"个人当天就能用上"的功能（例：每天早上汇总某目录的资料），且完全不占模型面 |
| 已知成本 | 文件轮询 5s 一次、URL 轮询 300s 一次（`automation.filePollMs` / `urlPollMs`），大目录下是持续 I/O |

## 四、经验复盘（藏在运行页与设置里）

| 项 | 内容 |
| --- | --- |
| 用户路径 | 运行详情里的「AI 使用复盘」抽屉：本次复盘范围 / 替代复盘模型 / 预算与取证路径 / 带证据的改进建议 / 人工校准"认可·不认可" |
| 实际行为 | 拿一次 run 的事实与证据，让（可换的）模型给改进建议，人再校准；结论进审计表 |
| 触发 | **手工发起**，不是每轮自动 → 不产生静默 token 开销 |
| 代码 | `experience.ts` 1,226 + `services/experience/` 659 + `routes/experience.ts` 195 + `ExperienceReviewPanel.tsx` 587 + `ExperienceSettings.tsx` 85 ≈ 2.75k 行 |
| 数据 | 4 张表：`experience_audits_v1` / `_findings_v1` / `_regressions_v1` / `_reviews_v1` |
| 结论 | 建议降级为"可选工具"：不进主流程、新手默认看不到；确认无人使用后整条下线 |
| 预估收益 | −2.75k 行、−4 张表 |

---

## 五、可执行批次（每批单独提交、单独可回滚）

| 批次 | 动作 | 状态 | 收益 | 代价 |
| --- | --- | --- | --- | --- |
| 1 | 组织 3 件工具退出每轮常驻，改为意图触发 | 已完成（`97a79f5`） | 首轮 15→12 件、2,762→2,153 tokens（−609） | 模型不再默认会"组队"，话里出现团队/分工/角色/组队/组织 才加载 |
| 2 | 下线「AI 社会」 | 待你点头 | −3.9k 行、−4 路由、−1 导航、−3 表 | 失去多角色协作页与配对实验 |
| 3 | 经验复盘退出默认路径 | 待你点头 | 新手面少一个抽屉 | 复盘仍需手动 |
| 4 | 组织整条下线 | 需产品决策 | −5.2k 行、−23 表、−1,022 tokens | 失去组队/合同/回执/账本 |

批次 2 与 4 不要在同一个提交里做：26 张表一次删，出问题无法定位是"社会"还是"组织"。

## 六、"AI 社会"为什么会长成这样（证据）

不是一次决策，是**一天之内**完成的固化。11-18 当天有 8 个社会相关提交：

| 提交 | 标题 |
| --- | --- |
| `9d68feb` | feat: add AI society operating layer（首次出现，同时新增 `docs/AI-SOCIETY.md`、`docs/AI-ORGANIZATION.md`） |
| `af543bd` | feat: measure AI society welfare and net benefit |
| `808e89c` | feat: harden AI society acceptance evidence |
| `0875c8e` | feat: complete AI society operating loop |
| `b5e60a9` | feat: validate AI society paired economics |
| `e21f131` | feat: verify real-model society acceptance |
| `aabcf07` | fix: complete reliable society delivery and task workflows |
| `acb0906` | test: recover society runs after restart |

`docs/AI-SOCIETY.md` 的写法是关键一步：它把"AI 适合工作的环境"翻译成"人类角色、工作单、契约、制度、角色履历"。**术语一旦进文档，UI 就会照着文档做**——于是侧边栏出现「AI 社会」，页头写"角色、任务、协作与交付"。

之后 11-19 `88a51b6`、11-21 `3c51de9`、11-23 `1981654` 都在这套术语上继续加固与重构：偏离被反复装修，而不是被质疑。

机制可以概括成一条链：抽象理念 → 为了"可验收"先量化（福利、净收益、配对实验）→ 量化指标需要面板 → 面板需要角色/制度/部门 → 制度变成数据结构（26 张表）→ 数据结构需要模型工具（6 个）→ 偏离落地成代码。

## 七、删它之前必须知道的三个硬耦合

1. **复盘没有自己的家。** `ui/e2e/experience-review.spec.ts` 里，"体验问题池"的分诊、复现、修复、验证、提交自进化，全部在 `?view=society` 的 `society-observations` 面板里操作。直接把社会入口摘掉，等于让复盘功能在 UI 上消失。
2. **复盘复用了组织的评价制度。** `server/services/experience/facts.ts:5` 从 `organization-store` 引入 `EvaluationVersion`，评分卡的置信门槛来自组织制度版本。
3. **社会是执行层，组织是数据层。** `server/run/society.ts` 负责按角色派 run，`organization-store.ts` 1,763 行负责 23 张表；接线在 `container.ts:56`、`scheduler.ts:71`、`run-service.ts:115` 三处。删一半必断。

## 八、下线顺序（每步独立可验证，不可跳步）

| 步 | 动作 | 验证 |
| --- | --- | --- |
| 1 | 搬家：把问题池与复核抽屉从 `WorkbenchView` 的 societyOnly 区块抽成 `ExperienceFindingsPanel.tsx`，挂进工作台首页；e2e 三处 `?view=society` 改 `?view=workbench` | `ui/e2e/experience-review.spec.ts` 全绿 |
| 2 | 解耦：`EvaluationVersion` 移到 `services/experience/types.ts`，`organization-store` 反向引用 | `tsc` + `experience.spec` |
| 3 | 摘壳：Sidebar 去「AI 社会」、AppView 分支、删 `SocietyView.tsx`、`app-shell` 预取；`WorkbenchView` 删 societyOnly 的两块（约 531–1038、1212–末尾）及其状态 | `tsc` + ui e2e |
| 4 | 断线：`routes/index.ts` 去 organization/society 注册，`container/ports/scheduler/run-service` 去接线，组织 6 件工具移出 run 工具表 | 单测（同步删对应 spec） |
| 5 | 删域：`services/society` 2,940 行、`services/organization` 2,225 行、`organization-store` 1,763 行、`organization-tools` 275 行、`run/society.ts` | `tsc` 无残留引用 |
| 6 | 停写 → 删表：26 张表先停写一个版本，再走迁移 drop | `db.spec` + 契约检查 |

合计约 −15k 行、−26 张表、−6 件工具（−1,022 tokens）、−1 个一级导航。**经验复盘与自动化全程保留。**

第 1 步必须在第 3 步之前：先给复盘搬家，再拆它现在寄居的那间屋子。

## 九、当前取舍（2026-12-03 已确认）

- 保留：经验复盘（可能用得上）、自动化（唯一日常可用）。
- 下线：AI 社会 + 组织（同一条产品线：社会是执行层，组织是数据层）。

## 十、执行记录：第 1–3 步已完成（2026-12-03）

| 提交 | 内容 |
| --- | --- |
| `b6a1d36` | 新建 `ExperienceFindingsPanel.tsx`（约 330 行，拆成 6 个函数以过复杂度门禁），复盘的问题池与指标卡从社会页搬进工作台；e2e 两处 `?view=society` 改 `?view=workbench` |
| `09b261f` | `services/experience/evaluation.ts` 定义 `ReviewEvaluationPolicy`，`facts.ts` 不再 import `organization-store`，复盘在类型上独立 |
| `7d73525` | 删 `SocietyView.tsx`（365 行）、导航项、`AppView` 分支、`app-shell` 预取；删除已失去入口的 `ui/e2e/organization.spec.ts`；主导航 e2e 改为四项 |
| `a0f4043` | `WorkbenchView` 摘掉 societyOnly 控制台（`制度/部门/配额/福利/账本/组织回执`）与相关状态、7 个 handler、`OrganizationDialog`：1,453 → 461 行 |

合计 13 个文件、+452 / −1,731（净 −1,279 行）；`tsc`、复杂度门禁、1,612 个单测全绿。

**第 4 步的一个前置发现**：把 6 件组织工具从 `runTools()` 里摘掉会直接打红 4 个测试（并行/子代理的取消与因果链），它们依赖这些工具名出现在子 Run 的授权面里。所以模型的工具面下线必须和服务层删除、测试断言更新放在同一个提交，不能单独先摘。

第 4–6 步（路由与接线、服务层 9k 行、26 张表）尚未动，代码保持可运行。

**第 4 步（同日，第二刀）：社会执行层删除完成**

- 提交 `668527e`：32 个文件，+2 / −11,764。
- 删掉：`server/services/society/` 12 个文件、`server/run/society.ts`、`routes/organization.ts` / `organization-governance.ts` / `organization-society.ts`、`scripts/ai-society-acceptance.ts`、3 个组织实操脚本、`docs/AI-SOCIETY.md`、`docs/AI-ORGANIZATION.md`，以及 5 个领域 spec（society×3、organization×2）。
- 断线：`routes/index.ts`（注册与 `attachRunService`）、`container.ts`（SocietyService）、`ports.ts`（SocietyPort）、`scheduler.ts`（`attachSociety` 与 tick）、`run-service.ts`（`startSocietyAssignment`）、`routes/workbench.ts`（`society` 快照字段）。
- e2e 与单测同步：`scheduler.spec` 删除 2 个社会调度用例；`tsc`、契约检查、复杂度门禁通过；单测 1,533 通过 0 失败（原 1,612 减少的 79 个全部属于已删社会/组织 spec）。

**第 5 步未做，原因是三条真实耦合还在**（这是组织的"残留骨架"，不是社会）：

1. `run/create.ts:255` 在带 `organizationBinding` 时调用 `prepareSocietyRun`；
2. `run/delegate.ts` 用 `store.organization` 的契约做委派授权，`run/executor-support.ts`、`run/recovery.ts` 同样依赖；
3. `services/experience/facts.ts` 仍读 `store.organization.contractsForRun` / `workOrderByRun` 作为复盘证据。

另外，模型面那 6 件组织工具仍留在 `runTools()`：把 `team_create` 换成别的工具名会让 4 个并行/子代理测试的 mock 失真（它们用这个工具名当"可启用的按需工具"夹具）。所以第 5 步要连着改 `run/create`、`delegate`、`recovery`、`facts` 与那 4 个夹具，才是完整的一刀。

**至此已完成第 1–4 步**：用户可见的「AI 社会」从导航、页面、控制台、路由、执行层全部消失；复盘搬到工作台；代码从 1,453 行的 `WorkbenchView` 降到 461 行。组织数据层 23 张表与 5k 行服务仍在，但已无任何 UI 或 HTTP 入口。

**第 5 步（同日，第三刀）：组织数据层删除完成**

- 提交 `9c08554`：31 个文件，+110 / −6,410。
- 删掉：`server/services/organization/`（3 文件）、`organization-store.ts`（1,763 行）、`organization-tools.ts`、`ui/src/components/OrganizationDialog.tsx`（533 行）、`scripts/optimization-live.ts`。
- 解耦 run 层：`create.ts` 不再有 `organizationBinding`/`prepareSocietyRun`；`delegate.ts` 只按请求预算预留、删除契约预算校验与 collapse-to-solo；`executor-support.ts` 的 `deliveryGaps`/`finalizeRun` 钩子消失，交付完整性改由 `verification` 推导；`recovery.ts` 的 `resumeChildren` 改为按断点恢复，不再看契约状态与角色门槛。
- 复盘自持 rubric：`services/experience/evaluation.ts` 提供 `DEFAULT_REVIEW_POLICY` 与 `defaultReviewEvaluation()`，`experience.ts` 不再 `new OrganizationService(...).ensureEvaluation`，复盘仍冻结版本号、哈希与三档预算。代价是：制度自定义入口（原本只在社会控制台里）随控制台一起消失，复盘固定用内置 rubric。
- 工具面：`runTools()` 去掉 6 件组织工具（`team_create`/`work_contract_deliver`/`raise_exception`/`role_directory`/`role_assume`/`role_scorecard`，共 1,022 tokens 的按需 schema）。默认面不变：12 件 / 2,153 tokens。
- 数据库：新建库不再建 23 张组织表；保留一张 `organization_society_tasks_v1` 只为让已发布的 `002_v16.sql` 能 replay（它 ALTER 这张表），删表留给下一条迁移。
- 契约表：`api-contract.ts` 删掉 48 条已无路由的 work-order/组织/社会端点。
- 测试：删 10 个组织专属用例；并行取消、子代理因果链、恢复队列 3 个 spec 的夹具改写到 `run_subagent`/`run_parallel`。**1,522 通过 0 失败**（跳 1）。

**过程中发现的两个既有问题（都已修）**

1. `WorkbenchView.tsx` 从 `a0f4043` 起就没有编译过：删控制台时留下孤立 JSX 与一个空 `useEffect(() => {`，`ui:typecheck` 一直红。此前每步只跑 `tsc`（服务端）与单测，没跑 `ui:typecheck`，所以没被发现。**今后每步必须跑 `npm run ui:typecheck`。**
2. `api-contract.ts` 里 48 条已删端点从第 4 步起就是死条目，契约检查只比对生成文件、不比对路由，所以一直"一致"。

**行为变化（不是 bug，需记住）**

- 恢复不再复用"已交付的分支"：中断的父任务重启后，会按断点重新委派子任务，已完成的子分支不会自动复用（契约是复用依据，契约没了）。代价是重跑成本，收益是不再靠角色/契约判断授权。
- 无契约预算上限：子任务预算只受请求预算与父预算约束，不再有"契约预算"这一层。

**后续（第 6 步，已决定不做）**：原计划写 `003_v17.sql` 删掉 `organization_*` 表。`plan/agent-os-reset-v1.md` 的审计结论是保留为惰性遗留、不执行 drop：表不占运行时成本，drop 不可逆且要连带改迁移链。代码层引用已清零；若要回收，先备份 `data/agent.db` 再手工执行 `DROP TABLE organization_*`。
