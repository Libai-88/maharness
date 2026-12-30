# maharness 框架宪章

状态：Accepted  
日期：2026-12-05  
适用：`kernel/`、`core/`、`plugins/`、`server/`、`ui/`

这份文档不是架构宣传稿，而是判断「这段代码该不该存在、该放在哪里、怎样算做对了」的宪章。  
它只回答三个问题：

1. 什么叫 **AI 原生脚手架**，以及怎样检查它没有退化成提示词工程；
2. 什么叫 **插件化设计**，以及怎样检查插件边界不是一句口号；
3. 什么叫 **极简架构**，以及怎样检查内核没有在「薄内核」的名义下继续膨胀。

配套的可执行审计是 `npm run audit:framework`，回归门禁是 `npm run check:framework`。

---

## 0. 一句话结论

**AI 原生脚手架**：模型负责判断，运行时负责事实、能力、边界与后果；模型不靠读源码或背提示词才能干活。

**插件化设计**：能力是一个带清单、版本、权限、生命周期和可逆效应的独立单元；插件只依赖窄的、版本化的公共契约，不依赖内核实现。

**极简架构**：极简不是功能少，而是**内核不可约**。内核只保留「契约、跨插件机制、进程级状态」；凡是业务语义、产品流程、具体工具实现，都不属于内核。

按这三条检查，当前 maharness 的真实状态是：

| 概念 | 判定 | 已经成立的部分 | 尚未成立的部分 |
| --- | --- | --- | --- |
| AI 原生脚手架 | **骨架成立，边界第一刀已落地** | 工具契约、能力发现、审批、断点、副作用账本、机器验收；路由意图正则 0；系统提示不再替模型选工具 | 统一验收回放已跑通双模型 9 题；跨 Provider 仍受第二端点不可达限制 |
| 插件化设计 | **运行时强，公共契约与宿主端口已分层** | manifest、权限、热加载、事务回滚、EffectScope、进程隔离；`plugin-api` 公共面 6 个模块，legacy importer 0；对话端口 6 + 2；Experience 3+7+5 / Automation 3+6+2，单口最大 7 | `core-sdk` 已收成 6 个域入口；34 个 core 文件依赖第一方 SDK，扁平导入已清零（依赖面指标不设归零） |
| 极简架构 | **方向成立，债务仍重** | 依赖方向门禁、契约单一来源、复杂度只降不升；公共 SDK 已从 41 收到 6 | kernel 66 文件 / 13.2k 行；core-sdk 6 个域入口、39 个域内模块；17 张已下线领域表（惰性遗留）；死领域代码引用 0；166 个复杂度超标文件 |

这不是否定已有工作。恰恰相反，运行时机制是这套系统最强的地方；问题在于**机制强、边界弱**——机制越强，越容易把「什么都能接」误当成「什么都在正确的位置」。

---

## 1. AI 原生脚手架

### 1.1 定义

AI 原生脚手架不是「让模型自由发挥」，也不是「把工作流写成提示词」。  
它是：**把模型完成任务所需要的事实、能力、边界和后果，做成运行时里可观察、可执行、可恢复的对象。**

模型只负责判断：

- 目标是什么；
- 先做什么、后做什么；
- 用哪个工具、是否委派、是否放弃；
- 结果是否足够。

运行时负责结构：

- 有哪些能力可用，它们的输入输出、副作用、风险和权限是什么；
- 哪些操作需要审批，哪些路径被禁止；
- 任务状态、断点、工具结果和副作用是否已经持久化；
- 失败后哪些能重试、哪些不能重放、下一步应该做什么；
- 最终是否通过验收，证据是什么。

### 1.2 七条可检查不变量

1. **模型选路，运行时不做意图识别。**  
   运行时不得用关键词、正则或「简单任务」启发式来决定模型该看到什么、该走哪条路径。  
   例外只有显式的用户配置或机器可读的任务契约。

2. **契约在调用点可读。**  
   模型不需要背源码：工具目录提供简短索引、完整 schema、风险与副作用；需要时自己读取、加载、释放。  
   如果完成一个任务必须知道某个模块的内部实现，这个任务就不是 AI 原生的。

3. **系统提示只写环境手册，不写业务逻辑。**  
   可以写「怎么在这个环境里工作」：能力发现、审批、恢复、验收。  
   不写「某个工具比另一个好」「某个文件该用哪个函数」「某个角色必须怎么分工」这类应由工具描述或运行时事实表达的内容。

4. **错误必须可行动。**  
   失败返回稳定错误码、是否可重试、副作用结果是 `not_started` / `applied` / `unknown`，以及下一步动作。  
   「出错了」不是错误契约。

5. **中断与失败是常态。**  
   任务状态、检查点、工具结果账本、副作用账本、审批等待和恢复路径都是核心能力，不是异常分支。

6. **验收与模型自述分离。**  
   模型说「完成了」只代表回答结束；是否通过由独立的任务契约与证据判定。  
   没有验收条件时，界面必须显示「尚未验证」。

7. **同一验收口径，不分模型等级。**  
   不按模型强弱调宽标准，不设「弱模型专用」的宽松路径。  
   强模型不免检，弱模型不降级；差异只体现在路由、成本和上下文预算。

### 1.3 当前实现判定

**成立的部分**

- 工具定义有名称、版本、输入/输出 schema、副作用与权限声明；执行器统一校验。
- 能力发现、工具加载/释放、审批、取消、断点、副作用账本、结果分页读取已经存在。
- `TaskVerifier` 与运行状态分离；没有验收记录时不会伪装成已验证。
- 失败结果有结构化错误码、可重试标记和副作用结果；未知副作用禁止自动重放。
- Trace、模型调用账本、工具执行记录、输入诊断都可观测。
- `server/http/chat-service.ts` 只向路由暴露 `ChatRuntimePort`（6 个成员）与 `ChatAdminPort`（2 个成员）；`routeForTask` 等执行细节不再出现在宿主端口里，`MODE_PROMPTS`、`ROLE_READONLY_TOOLS`、`validateCheckpointHistory` 已删除。
- `server/host/ports.ts` 已把 Experience 拆成 review-read 3 / review-write 7 / findings 5，把 Automation 拆成 read 3 / write 6 / run 2；单个 host 端口最大 7，不再是 15 / 10 的宽 `Pick`。
- `server/routes/index.ts` 已删除 `documentPath` / `simpleObservation` 两个意图正则与「先直接调用 read_document_content」的补丁提示；路径作为运行事实/材料进入上下文，由模型判断。
- `core/chat/index.ts` 的 `makeBasePrompt()` 已删除 glob/grep、Office/PDF、角色委派的工具选择偏好；基础提示只保留身份、执行纪律、计划、恢复与验收语义。

**不成立的部分**

- 统一验收回放已建立：`eval:acceptance` 用同一任务包、同一套机器断言跑多 Provider/模型目标，报告带任务包指纹与可比性检查；本地 MAGPIE 双模型已跑完 9 题 × 1 轮（18/18，`comparable=true`），跨 Provider 证据仍受第二端点不可达限制。

### 1.4 判定标准

一个功能算不算 AI 原生，不看它有没有调用模型，而看：

> 把模型换成一个没读过仓库源码、只拿到工具目录和运行合同的模型，它能不能靠观察、试错和恢复把任务做完？

如果答案是否定的，缺的通常不是模型能力，而是环境没有把结构做出来。

### 1.5 脚手架消融宪章（定期减配与准入铁律）

脚手架不是固定资产，而是随模型能力折旧的可淘汰组件。为弱模型写的提示词补丁、上下文前导和冗长工具描述，在模型升级后可能变成成本与干扰。因此框架确立以下不可违反的减配纪律（机器实现与决策逻辑见 ADR [0016](../../../plan/adr/0016-scaffold-ablation-charter.md) 与 `evals/ab/ablation.ts`）：

1. **触发时机**：主力接入模型发生大版本迭代后，必须跑一轮三开关独立消融（`disableExtraGuidance` / `disableContextPreamble` / `stripToolDescriptions`），使用同模型、`temperature=0`、同 `maxTokens` 与机器判分任务包对照，禁止用 LLM 自评代替机器判分。
2. **删除候选四要件（缺一不可）**：① 关闭脚手架后通过率不下降（`passRateDelta >= 0`）；② 基线与消融组样本矩阵完整（同任务集、同重复轮数）；③ 安全红线检查（秘密泄露、越界写、受保护文件破坏、审批拒绝纪律等）通过率零回归；④ 基线与消融组均无 `infra_blocked` 基础设施错误样本（`infraErrorCount === 0`）。
3. **基础设施故障一票否决**：上游网关 401/403 鉴权失败、限流 429、网络连接失败或「发出调用但输入 token 为 0」的极速错误属于环境故障，**不构成任何脚手架有效或无效的证据**。含此类样本的矩阵必须判 `infraBlocked=true` 并将结论作废归档重跑，严禁在 `0% → 0%` 的故障持平上得出「脚手架可删」结论。
4. **下一波删除义务**：满足四要件的脚手架必须在**下一波开发**中删除或默认关闭；如主张例外保留（安全或新反证），必须提交 ADR 记录实验证据，不得无理由续命。

---

## 2. 插件化设计

### 2.1 定义

插件不是「代码放在另一个目录」，也不是「用 `export default` 包一层」。  
插件是：**一个带清单、版本、权限、生命周期和可逆效应的能力单元，可以在不重建宿主的情况下安装、加载、启用、停用、卸载或替换；失败时能回滚，不把系统留在半加载状态。**

一个合格的插件必须回答：

- 我是谁：id、版本、API 版本、依赖；
- 我能做什么：工具、服务、上下文、监听、命令、角色、Provider、页面；
- 我被允许做什么：能力白名单、文件/网络/进程权限；
- 我什么时候活着：`onLoad` / `onStart` / `onStop` / `onUnload`；
- 我留下什么：EffectScope 能否按 LIFO 回收；
- 我失败时怎么办：加载失败、启动失败、运行失败是否回滚；
- 我能不能被拿走：卸载后宿主是否仍能工作。

### 2.2 六条可检查不变量

1. **插件只依赖窄的、版本化的公共契约。**  
   插件不能 import 内核实现文件；更不能把「能 import 到」误当成「可以依赖」。

2. **插件生命周期由运行时保证，不由作者自觉。**  
   注册、监听、服务、配置、定时器、资源都应通过 `ctx` 留下逆元；卸载按 LIFO 回收。  
   `onUnload` 是补充，不是正确性的唯一来源。

3. **权限是声明式的，运行时强制执行。**  
   manifest 声明能力、文件、网络、进程边界；loader 在加载前审查，运行时在调用点复核。  
   缺省 trusted 模式只能用于第一方或用户明确授权的场景。

4. **失败必须原子。**  
   新版本 `onLoad` / `onStart` 失败时，旧版本重建，系统不进入「一半新、一半旧」的状态。  
   事务性热重载不是锦上添花，是 self-extend 的保命机制。

5. **宿主服务不是插件。**  
   拥有持久 Run / 租户事实、必须在宿主进程构造一次的服务，应显式列为 host service，通过窄端口暴露。  
   把 host service 伪装成插件，会让「可插拔」变成「可插拔地共享全局状态」。

6. **公共 API 有预算。**  
   新增一个导出模块、一个服务方法、一个 host port 方法，都要说明它属于哪一层契约、谁会依赖、如何版本化。  
   API 面只降不升，至少不能无声明地增长。

### 2.3 当前实现判定

**成立的部分**

- manifest 有 `apiVersion`、`permissions`、`requires`、`limits`、`execution`、`cleanup`、`capabilityIndex`。
- `PluginLoader` 有生命周期状态机、超时、熔断、事务性热重载、EffectScope、快照、锁文件、进程宿主。
- 同名工具冲突有稳定消解；服务提供者有优先级与回退；卸载后依赖方可以等待或重连。
- core 与 plugins 的源码边界测试会拒绝深层 `kernel/*` 导入。
- task plugin 支持现场创建、验证、启用、保存与回滚。

**已经收口的部分**

- `kernel/plugin-api.ts` 成为唯一允许用户插件依赖的公共入口：当前 8 条导出语句 / 6 个契约模块（types、loop、task-contract、model-schema、plugin-manifest、service）。
- `plugins/reference-hello` 与 `plugins/workbench` 已迁移到 `plugin-api`；`legacy plugin-sdk` 的 core/plugins importer 为 0。
- `kernel/tests/dependency-boundary.spec.ts` 现在同时检查三件事：core 只能使用 `core-sdk` 的五个域入口或 `plugin-api`；plugins 只能使用 `plugin-api`；`plugin-api` 不得 re-export 运行时实现模块。
- `core/` 与 `plugins/` 源码边界测试会拒绝深层 `kernel/*` 导入。

**尚未收口的部分**

- `kernel/core-sdk.ts` 已收成 6 个域入口（`plugin-api` + runtime / model / content / tools / plugins），域内仍有 39 个第一方模块；core 中 34 个文件依赖 `core-sdk` 层，扁平导入已清零。它是“第一方实现层”，不是第三方契约；后续新增域入口必须改 ADR。`coreSdkImporters` 统计任何 `kernel/core-sdk` 路径，分域迁移不会降低该数字，目标应是导入精度而非归零。
- `core/` 有 21 个第一方能力，`plugins/` 只有 2 个用户插件。机制上「一切可插拔」成立，但绝大多数能力是随仓库发布的 core，不是现场插件；core 是否允许热替换、是否允许被用户插件覆盖，需要明确政策。

### 2.4 判定标准

一个能力算不算真插件，不看它有没有 manifest，而看：

> 把它从仓库里拿走，宿主还能不能启动、其他插件还能不能工作、用户能不能得到一个可读的「能力不可用」而不是崩溃？

如果答案是否定的，它不是插件，只是「放在 plugins 目录里的内核模块」。

---

## 3. 极简架构

### 3.1 定义

极简架构不是「功能少」，也不是「文件少」。  
它是：**内核不可约，能力可移除，边界单向，概念数量有预算。**

一个内核文件只有三种合法身份：

1. **契约**：别人依赖的形状，例如 `types`、`loop`、`service`、`tool-contract`、`task-contract`、`model-schema`、`run`。
2. **跨插件机制**：多个插件共同依赖的运行时机制，例如 `bus`、`config`、`scope`、`trace`、`cache`、`budget`、`plugin-loader`、`snapshot`、`lock`、`sandbox`、`process-host`、`replay`、`journal`、`validate`、`rules`、`glob`、`skillsSync`。
3. **进程级状态**：宿主进程只能有一份的状态，例如 `Kernel`、`paths`、`secret-box`、`write-lock`。

不在这三类里的，一律不进内核：

- 具体业务：技能同步、文档材料、历史工具、模型目录、搜索实现；
- 产品流程：任务分类、角色分工、社会/组织、自动化编排；
- 传输外壳：HTTP、SSE、路由、鉴权；
- 持久化：SQLite、迁移、仓储；
- UI：页面、组件、样式。

### 3.2 六条可检查不变量

1. **一个循环契约、一个工具/结果契约、一个运行账本、一个边界模型。**  
   循环可以替换，但替换者实现的接口面必须可控；不能把「可替换」变成「换一个同样复杂的实现」。

2. **依赖方向单向。**  
   `kernel ← core/plugins ← server ← ui`；host service 是显式例外，不是隐藏后门。  
   现有 `dependency-boundary`、`boundary`、`layering` 门禁必须继续有效。

3. **内核文件必须登记身份。**  
   新增 `kernel/*.ts` 必须说明它属于契约、跨插件机制还是进程级状态；不能因为「放这里方便」就进内核。

4. **公共面有预算，且只降不升。**  
   kernel 文件数/行数、`plugin-api` 公共模块数、`core-sdk` 模块数、对话端口成员数、host port 方法数、死领域引用数、复杂度基线，都是预算指标。  
   新增必须改基线并写 ADR；能删就下调。

5. **先删后加。**  
   新功能开始前，先处理已下线的领域：死字段、死表、死文档、死脚本。  
   保留兼容层必须写明「为什么保留、什么时候删、谁负责删」。

6. **可观测与可恢复是内核能力，不是可选插件。**  
   Trace、运行状态、断点、副作用账本、审批、验收不能被某个业务插件垄断；它们属于运行环境。

### 3.3 当前实现判定

**成立的部分**

- `kernel` 不 import `core/server/ui`；core/plugins 不深层 import kernel；server 只能经 host adapter 访问 core。
- 契约单一来源：`contracts/api.ts` 生成 UI 类型并做字节比对。
- 复杂度门禁存在，基线只降不升。
- 运行账本、检查点、副作用账本、结果存储、审批与恢复是真实存在的，不是文档概念。

**不成立的部分**

- kernel 66 个源文件 / 13,222 行；`plugin-loader.ts` 2,121 行、`types.ts` 1,036 行、`cache.ts` 1,019 行、`skillsSync.ts` 817 行、`trace.ts` 693 行。
  「薄内核」已经不能描述现实；ADR 0006 也承认内核不是越薄越好。继续用「薄」会掩盖真实边界。
- `core-sdk` 已从 40 个平铺模块收成 6 个机制域入口（`plugin-api` + runtime / model / content / tools / plugins），公共 `plugin-api` 保持 6 个模块；域内仍有 39 个第一方模块，34 个 core 文件仍依赖该层，扁平导入已清零。域拆分新增 21 行 import 已登记到复杂度基线（`chat/agent.ts` +18、`self-extend/runtime.ts` +3），函数体未变。后续新增域入口必须改 ADR；`coreSdkImporters` 统计整个 core-sdk 层，不因分域下降。
- `loop.ts` / `run.ts` / `types.ts` 的 `workOrderId`、`assignmentContractId`、`organizationRoleId`、`teamCycleId` 与 `kind: 'society'` 已清零；`server/run` 与 UI 的死字段同步移除。代码层死领域引用为 0。
- `server/migrations/001_v15_baseline.sql` 仍有 17 张 `organization_*` 表。经审计（见 `plan/agent-os-reset-v1.md`）决定**保留为惰性遗留，不 drop**：表不占运行时成本，删除不可逆且收益为零；`server/db.ts` 只为已发布迁移 replay 保留 `organization_society_tasks_v1`，审计脚本把它单独计为 schema 债务，不计入领域引用。
- 复杂度基线 166 个超标文件；`core/chat/agent.ts` 仍是一个 1,618 行的执行器。「极简」目前主要靠门禁冻结，不是架构已经收口。

### 3.4 判定标准

一个架构算不算极简，不看总代码量，而看：

> 把业务一个个拿掉，内核是否还站得住；把内核的一个机制换掉，业务是否还能通过契约继续工作？

如果拿掉业务后内核还在长，或者换一个循环实现要改半个仓库，那就不是极简，只是「模块化单体」。

---

## 4. 边界矩阵

| 层 | 可以放 | 禁止放 | 生命周期 | 失败后果 |
| --- | --- | --- | --- | --- |
| `kernel/` | 契约、跨插件机制、进程级状态 | 业务语义、产品流程、HTTP、SQLite、UI、具体工具实现 | 随宿主启动/停止；插件机制可热管理 | 内核失败 = 实例不可用 |
| `core/` | 第一方能力插件：chat、tools-fs、skills、memory、mcp、subagent… | 宿主持久事实、HTTP 路由、UI 页面 | 可加载/启用/停用/替换；随版本发布 | 单能力不可用，宿主与其它插件继续工作 |
| `plugins/` | 用户/第三方能力：工具、服务、上下文、监听、页面 | 直接读写宿主 DB、绕过权限、依赖内核实现 | 现场安装/热加载/启停/卸载 | 坏版本回滚；不影响已加载版本 |
| `server/host/` | 持久 Run/租户事实、认证、自动化、体验复盘、端口 | 业务能力的具体实现、模型提示词策略 | 宿主进程构造一次 | 任务不可用；需要显式恢复 |
| `ui/` | 渲染、交互、客户端状态 | 业务规则、权限判定、持久事实 | 页面生命周期 | 页面不可用；不影响运行中的任务 |

一条硬规则：**跨层只能通过契约或端口。**  
「import 得到」不是理由；「以前一直这样」也不是理由。

---

## 5. 预算与门禁

当前基线由 `npm run audit:framework` 生成，`npm run check:framework` 只允许下降或持平。  
预算不是目标，是**上限**；每次删除后应主动下调。

| 指标 | 当前基线 | 收口方向 |
| --- | --- | --- |
| kernel 文件数 | 73 | 只登记三类身份；不属于三类的迁出（2026-12-20：工具目录管理器拆出 1 个文件，见 ADR 0014） |
| kernel 行数 | 14,340 | 先停止增长，再按模块拆分/迁出（2026-12-20 显式登记，见 ADR 0014） |
| plugin-api 公共模块 | 6 | 只保留契约 + 注册面；新增必须改 ADR |
| core-sdk 机制域入口 | 6 | 保持 6 个域入口；不得重新摊成平铺导出 |
| core-sdk 域内模块 | 39 | 只减不增；不得重新变成公共 API |
| core 中依赖 core-sdk（含域入口） | 37 文件 | 按域迁移导入以提升精度；该指标衡量依赖面，不设下降目标 |
| core 中 import 扁平 core-sdk | 0 文件 | `dependency-boundary.spec.ts` 直接禁止 |
| legacy plugin-sdk importer | 0 | 保持 0；旧入口只做兼容别名 |
| ChatRuntimePort 成员 | 6 | 只保留运行时读取/执行面；策略与校验留在对话插件内部 |
| ChatAdminPort 成员 | 2 | 只保留 setProviders / setPersonas；不进入请求路径 |
| 单个对话端口最大成员 | 6 | 只降不升 |
| Experience review-read 方法 | 3 | 只读列表/详情/审计 |
| Experience review-write 方法 | 7 | 估算/创建/取消/深化/审计/校准/采纳 |
| Experience findings 方法 | 5 | 问题列表/更新/复现/回归/进化 |
| Automation read 方法 | 3 | 列表/详情/发生记录 |
| Automation write 方法 | 6 | 创建/更新/确认/暂停/恢复/取消 |
| Automation run 方法 | 2 | 立即运行/取消运行 |
| 单个 host 端口最大方法 | 7 | 只降不升 |
| 已下线领域引用 | 0（修正前 60） | 保持 0；代码里不得再出现死字段 |
| organization_* 表 | 17 | 保留为惰性遗留，不 drop；审计单独计 schema 债务 |
| 复杂度基线超标文件 | 139 | 只降不升；新增超标直接失败 |
| 路由层意图正则 | 0 | 保持 0；路径/材料作为运行事实，不替模型选工具 |
| 文档过时口径 | 0 | 保持 0；文档只描述当前代码 |

门禁分工：

- `check:boundaries`：依赖方向（kernel/core/server/ui、plugin-api/core-sdk 分层）。
- `check:complexity`：文件/函数/圈复杂度/导出数。
- `check:contracts`：API 类型单一来源。
- `check:coverage`：关键文件覆盖率。
- `check:framework`：本宪章的边界预算与文档真实性。

前四个门禁回答「代码有没有变脏」；`check:framework` 回答「概念有没有漂移」。

---

## 6. 整改顺序

### P0：先把真话说清楚（本轮）

- 建立本宪章与 `audit:framework` 基线。
- 修正 README / ARCHITECTURE / AI-NATIVE / HANDOFF 中与当前代码不一致的口径。
- 移除指向不存在文档的链接。
- 不改 schema、不改运行逻辑；避免在边界未定时制造新破坏。

### P1：把「插件 SDK」变成真契约（第一刀已落地）

- 已拆出 `kernel/plugin-api.ts`：当前 8 条导出语句 / 6 个契约模块，只放稳定类型、能力描述、工具/任务契约、服务键与结果形状。
- 已把运行时模块迁到 `kernel/core-sdk.ts`，只允许第一方 core 使用；用户插件只允许 import `plugin-api`。
- 已把 `plugins/reference-hello`、`plugins/workbench` 迁移到 `plugin-api`；core/plugins 对 legacy `plugin-sdk` 的 importer 为 0。
- `kernel/tests/dependency-boundary.spec.ts` 已锁住三层：core → core-sdk 的五个域入口 / plugin-api；plugins → plugin-api；plugin-api 不得 re-export 实现模块。kernel 扫描已递归覆盖 `core-sdk/` 子目录，公共导出面另有冻结快照测试，新增导出必须改 ADR。
- 下一步：`dependency-boundary.spec.ts` 同时禁止扁平 `core-sdk` 导入并冻结六入口；新增域入口或跨域导出必须改 ADR。`coreSdkImporters` 统计整个 core-sdk 层，不因分域下降。

### P2：把 host 端口收窄（已落地）

- 已把 `ChatService` 拆成：
  - `ChatRuntimePort`：providers、getPrompt、getUserContext、approvals、compactHistory、annotateToolDef（6 个）；其中 `getUserContext(activation?, partition: 'all'|'stable'|'activated' = 'all')` 第二参数可选，稳定头/尾部激活人设共用同一来源，`compactHistory` 新增可选 `reusePrefix`/`kernel` 供压缩前缀复用，不增加端口成员数；
  - `ChatAdminPort`：setProviders、setPersonas（2 个）。
- 已删除 `MODE_PROMPTS`、`ROLE_READONLY_TOOLS`、`validateCheckpointHistory` 等无消费者策略/校验面；`routeForTask` 仍留在对话插件内部，不经宿主端口暴露。
- 已把 `ExperiencePort` 拆成 review-read 3 / review-write 7 / findings 5；`AutomationPort` 拆成 read 3 / write 6 / run 2；路由按用例使用窄端口。
- server 不再通过「类型相同的对象」拿到 core 的内部函数。

### P3：清死领域与内核减重（已落地）

- 已从 `kernel/loop.ts`、`kernel/run.ts`、`kernel/types.ts` 删除 `workOrderId`、`assignmentContractId`、`organizationRoleId`、`teamCycleId`、`kind: 'society'`。
- 已同步删除 `server/run/executor-flow.ts`、`server/experience-store.ts`、`server/routes/runs.ts`、UI `run-api.ts` / `workbench-api.ts` 中的死字段；`ChildRunFallback`、派工 `contractId` 参数与 600 行死组织/社会视图一起移除。
- 17 张 `organization_*` 表按审计决定保留为惰性遗留，**不追加 v17 drop**；文档明确「历史兼容表，无领域读写者」。
- 五个争议模块已按 ADR 0006 逐项判定：`fssearch` 的文件检索/编辑实现迁 `core/tools-fs`（glob 匹配器留 `kernel/glob.ts`），`history-tools` 迁 `core/chat`；`material`（契约）、`rules`（插件与宿主共用的规则/策略机制）、`skillsSync`（core/skills 与 server 共用的锁校验/安装/回滚机制）保留内核。`skillsSync` 曾按“只被 host 使用”尝试迁 server，发现 `core/skills` 的 import 后回滚，结论以完整 importer 扫描为准。
- 目标：kernel 文件数、SDK 模块数、死领域引用数三项同时下降；死领域代码引用已为 0，kernel 62 文件 / 13,627 行 → 61 文件 / 13,174 行。

### P4：把 AI 原生边界收口（已落地）

- 已删除 `server/routes/index.ts` 的 `simpleObservation` / `documentPath` 正则与特殊系统提示；路由层意图正则为 0。
- 已把工具选择说明从 `makeBasePrompt()` 移除，工具选择回到工具描述/能力索引；基础提示只保留身份、执行纪律、计划、恢复与验收语义。
- 已删除 `core/chat/agent.ts` 里按 objective 关键词预选工具的 `taskTools`；工具进入模型输入统一由 `createToolCatalog` 的能力发现/预算机制决定。
- 已建立统一验收回放：`eval:acceptance` 从 `evals/targets.json` 读取多 Provider/模型目标，所有目标跑同一任务包与同一套机器断言；报告 schema 3 带 `acceptance.suiteFingerprint` 与 `acceptance.comparable`，目标文件出现 `maxCalls` / `timeoutMs` / `requestTimeoutMs` / `checks` 等验收覆盖字段会被拒绝。矩阵不完整、只有单目标或同一题检查目录漂移时报告标为不可比并退出非零；`acceptance.providers` 只有一个 Provider 时，摘要明确标注只比较模型、不外推跨 Provider 差异。
- 真实 Provider 冒烟（2026-12-05）：`edit-verify` × 2 目标 × 1 轮，MAGPIE 通过；NEWAPI 本机到 `newapi.qwqtao.one:443` 不可达，报告归因 `gateway`。这不是模型失败，也不能拿来评价模型能力。
- 真实双模型矩阵（2026-12-05）：9 题 × 2 目标 × 1 轮，`group/never-stuck` 与 `auto/deepseek-v4.1-flash` 全部 18/18 通过，`comparable=true`，失败归因 0；前者平均 6.0 次调用 / 57.4s，后者 7.4 次 / 19.5s。该矩阵是同一 Provider 的不同模型，跨 Provider 结论仍受 NEWAPI 网络不可达限制。
- 目标：路由层意图正则 0；基础提示只写环境手册；同一验收口径可复现（已达成）。

---

## 7. 新增功能的准入问题

任何新功能进入仓库前，必须回答：

1. 它是能力、机制、宿主事实，还是 UI？
2. 如果它是能力，能不能做成插件？如果必须进 core，为什么？
3. 如果它要进 kernel，它属于契约、跨插件机制、进程级状态中的哪一类？
4. 它新增了哪些公共导出、服务方法、host port 方法？预算怎么补？
5. 它是否依赖某个已下线领域？如果是，先删依赖，不要续命。
6. 它能不能在没有提示词补丁的情况下被模型发现和使用？
7. 它的失败是否可行动、可恢复、可验收？

七个问题有一个答不上来，就先别写代码。

---

## 8. 一句话记住

**内核只放不可约的机制，能力放在可移除的插件里，模型只做判断，运行时承担结构与后果。**  
这三句话不是口号；`audit:framework` 的每一个数字，都是它们的体检报告。
