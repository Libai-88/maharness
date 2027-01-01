# maharness 架构（v4）

maharness 是面向办公、学习和轻量自动化的 AI 工作台，同时保持 AI 原生 Agent 操作系统内核。模型负责选择方法，运行时负责提供事实、能力、资源和授权边界。Agent 循环可替换；文件、命令、浏览器、搜索、记忆、技能、委派、自扩展、个人事项、自动化与产品入口均由插件或运行服务提供。

## 层次

```text
React 界面 / HTTP API
          │
       RunService ── SQLite 任务、事件、断点、结果、授权、自动化
          │
   RunnerFactory → AgentLoop
          │
   模型调用边界 / 工具执行器
          │
   Provider / 原生工具 / MCP / 任务插件
```

`kernel/` 定义循环、工具、插件、任务、上下文与持久化适配契约，并提供事件、配置、资源作用域、调度与协议校验机制。它不导入 `core/`、`server/` 或 UI 功能实现。`core/` 只能通过 `kernel/core-sdk` 使用内核机制，`plugins/` 只能通过 `kernel/plugin-api` 使用稳定公共契约；`kernel/plugin-sdk` 是兼容别名，新代码不再使用。边界测试会拒绝越层导入。

内核不是"越薄越好"，而是**只放机制与契约**：契约（types / loop / service / tool-contract / task-contract / model-schema）、跨插件机制（bus、config、scope、trace、cache、budget、loader、snapshot、lock、sandbox、process host、replay、journal、validate、rules、glob、skillsSync）、进程级状态（内核实例、运行目录、密钥盒、写锁），以及两层 SDK 入口（`plugin-api` 公共契约 / `core-sdk` 第一方运行时，后者按 runtime / model / content / tools / plugins 五域组织）。当前共 66 个源文件。任何描述具体业务的模块不进内核，判据与新增文件的登记要求见 [ADR 0006](../../plan/adr/0006-kernel-scope.md)。插件内容寻址快照自 Wave 6.0 起脱离源码目录（不再污染 `core/`、`plugins/`），loader 默认物化在跨实例共享的内容寻址缓存池（`MAHARNESS_SNAPSHOT_DIR` 可指定私有目录，默认 `<os.tmpdir()>/maharness/plugin-snapshots`），使快照路径只随内容哈希变化、跨实例与重启复用物化结果与 tsx 编译缓存；非同级快照先写入临时 staging 目录再原子 `renameSync` 发布（多实例并发安全复用），共享池不按单实例卸载/孤儿逻辑误删其它实例的快照。当快照目录与源插件不同层时，`plugin-snapshot.ts` 在快照根写入 `package.json`（`{"type":"module"}`）确保快照按 ESM 编译、与宿主共享同一模块实例（防止 CJS/ESM 双实例导致 AsyncLocalStorage 隔离与预算准入失效），把跨出插件边界的相对 `import/export`（含动态 `import()`，覆盖 `.js/.mjs/.ts` 等代码扩展名）重算为指向源目标文件的相对路径、把跨边界的 `new URL(rel, import.meta.url)` 解析为源位置绝对 `file://` URL（保持插件内资源推导与宿主根推导与源布局一致），并在快照根目录建立指向宿主 `node_modules` 的目录联接（junction），使第三方包与原生 addon 仍按 Node 原生解析加载；`loadAll` 收尾同时清理 `<dataDir>/plugin-snapshots` 旧版遗留快照与私有快照根孤儿快照。

`core/chat/` 提供默认循环、工具执行器和组合调用代理；默认循环按“上下文组装（`agent-context.ts`）→ 模型调用（`callModelTurn`）→ 工具执行（`agent-tool-preflight.ts` / `agent-tool-invoke.ts` / `agent-tool-turn.ts`）→ 收尾（`agent-finish.ts`）”分阶段，core-sdk 依赖统一经 `agent-runtime.ts` 适配，避免阶段模块各自穿透内核边界。`core/self-extend/` 提供任务插件运行服务。`server/` 负责 HTTP、认证、SQLite、任务生命周期与体验复盘等宿主服务；`server/host/container.ts` 统一装配宿主服务，`server/host/ports.ts` 定义路由可见的窄接口，`server/host/adapters/` 是 server 访问 core 的唯一入口。v4 起 `server/` 内部再分四层：`server/http/`（传输工具：作用域、SSE、SSRF 与安全校验、命令执行、对话服务）、`server/usecases/`（用例编排，不碰 req/res，错误用 `UsecaseError` 表达 HTTP 语义）、`server/run/`（run 引擎：状态收敛、事件 journal、用量账本、断点恢复、执行器）、`server/store/`（仓储端口、SQLite 适配器与进程内单写者），`server/routes/` 只做协议与状态码映射，`server/routes/shared.ts` 是 18 行 barrel（判据见 [ADR 0008](../../plan/adr/0008-run-engine-layering.md) / [ADR 0010](../../plan/adr/0010-routes-to-usecases.md)）。体验复盘实现位于 `server/services/experience/`（`facts.ts` 事实账本、`shared.ts` 通用助手）。AI 劳动组织层与 AI 社会运行层已于 2026-12 下线：`server/services/society/`、`server/services/organization/` 与 `?view=society` 入口均已移除；数据库中的 `organization_*` 历史表仅作为已发布迁移的兼容层保留，领域代码已无读写者，经审计决定不执行 drop（见 [框架审计](../../plan/framework-audit-2026-12.md)）。宿主服务不是可热插拔插件，必须通过显式服务接口访问 RunService、Store 与持久事实。`ui/` 展示持久状态与用户授权入口。

服务端与 UI 的类型契约只有一个来源：`contracts/api.ts`（零 import 的纯类型文件），由 `scripts/check-contracts.mjs --write` 逐字生成 `ui/src/generated/contracts.ts`，CI 做字节比对；`ui/src/types.ts` 只 re-export 生成物并保留 UI 专有类型（[ADR 0009](../../plan/adr/0009-contract-single-source.md)）。存储侧以 `server/store/ports.ts` 的聚合根端口（`SessionPort` / `ProviderPort` / `ModelPort` / `RunPort` / `TenantPort`）作为服务层依赖面，`server/store/sqlite.ts` 是当前适配器；所有 run 写事务经 `server/store/write-queue.ts` 的进程内单写者串行，`SQLITE_BUSY` 只重试一次（[ADR 0007](../../plan/adr/0007-deployment-envelope.md)）。结构性预算由 `scripts/check-complexity.mjs`（文件 400 行 / 函数 60 行 / 圈复杂度 15 / 导出 12，基线只降不升）与 `kernel/tests/dependency-boundary.spec.ts`（`npm run check:boundaries`）共同守护（[ADR 0011](../../plan/adr/0011-complexity-budget.md)）。

`server/` 顶层文件归属：`server/tests/boundary.spec.ts` 冻结当前顶层 `.ts` 清单，**新增服务默认禁止再放 `server/` 顶层**——HTTP 传输放 `server/http/`，用例编排放 `server/usecases/`，run 引擎放 `server/run/`，仓储放 `server/store/`，路由协议映射放 `server/routes/`，领域服务放 `server/services/`。`server/index.ts` 已收敛为薄入口，启动装配在 `server/startup/`（`bootstrap.ts` 内核/存储/密钥/种子、`env-watcher.ts` 环境监听、`cli.ts` 参数解析），认证与请求守卫在 `server/http/api-token.ts` 与 `server/http/request-guards.ts`。存量顶层文件（含 `automations.ts`、`experience.ts` 两处待迁移巨石）只减不增，迁移时先保留原导出薄壳保证路由与测试兼容。

平台与数据兼容边界：桌面端仅 Windows 一等公民（Tauri 2 Rust 壳 + NSIS 安装包 + 便携 zip），Linux/macOS 桌面不承诺；命令执行 OS 沙箱只声明 Windows L1 Job Object / L2 Low MIC。数据库中的 17 张 `organization_*` 历史表仅作已发布迁移兼容层保留，不做不可逆 drop。

## 任务生命周期

`RunService` 是主任务、子任务和恢复执行的统一入口。会话保存对话，任务保存目标、权限快照、模型选择、显式预算、验收条件和结果。任务状态为 queued、running、waiting_approval、stopping、interrupted、completed、failed、cancelled。

页面或 SSE 断开只停止订阅。事件序号递增，客户端按 Last-Event-ID 补读。进程退出取消活动调用并保存断点，重启后由用户恢复。父任务取消传递给子任务；审批等待不占模型或叶工具执行槽位。模型结束回答与机器验收是独立事实。

恢复使用持久工具结果和固定插件源码绑定。副作用账本中的 pending 表示结果未知，不能自动重放。文件写入和外部动作已经发生的影响不会随任务取消、插件卸载或数据库回滚而撤销。

## 默认循环

默认循环执行“组装输入 → 调用模型 → 执行原生工具调用 → 回填观察 → 继续或结束”。规划、研究、审查、记忆与委派由模型按需选用。普通和目标模式共享执行语义；计划模式的变更由执行器要求审批。

连续的只读工具调用在满足安全判定时可并行执行（每批最多 4 个，`agent-tool-preflight.ts` 要求静态 `sideEffect === 'read'`、无审批/风险评估/高风险/嵌套/委派且预检后仍为纯读；`manage_tools`、`ask_user`、`request_secret` 等不参与）。预检仍按调用顺序执行，结果与事件按原调用顺序回填；写操作、外部副作用与审批工具保持串行。提前预检产生的 boundary 错误延迟到对应调用位置追加，避免 tool 消息乱序。Wave 4.1 对抗测试 `core/chat/tests/parallel-adversarial.spec.ts` 覆盖混合只读+写+审批串行、boundary hook 先于批内 handler 且拦截项按原序回填、批内 abort 不执行后续写操作并抛 `TaskStoppedError`、读超时与快读混合不拖慢总批次、账本/finish/工具结果按调用序、`maxTurns` 耗尽禁工具与并发峰值 ≤4。

每次请求前刷新任务能力目录；已发出的调用批次持有原工具版本。启用插件后的能力在下一次模型请求中可发现。释放工具只减少后续输入中的 schema，不取消在途调用或卸载插件。Provider 注册不会自动替换当前任务模型。

模型的原生工具能力以真实往返为准。未知模型先按目录推断值运行；设置页或接口触发 `confirm_tool_support` 探测后，`confirmed` / `not_confirmed` 会经 `refreshChatProviders` 立即进入运行时工具面，`manual` 手工配置优先，URL、协议或密钥指纹变化视为未探测，HTTP/传输失败不改变既有判定。判定 `tools=false` 时 OpenAI 与 Anthropic 两条协议都不发送工具 schema。设置页把未探测状态显示为“未验证”并提供一次模型请求的检测入口，不把推断值伪装成已确认。

## 能力发现与规则裁决

插件契约以 `apiVersion: 3` 为主。v2 清单通过兼容适配层转换；适配只补默认元数据，不扩大原权限。v3 插件可声明 `capabilityIndex`，以业务能力描述适用任务、输入与产出格式、风险、副作用、别名和底层工具。能力索引只负责发现与选择，工具仍是参数校验、权限、审批、取消和副作用账本的执行单元。

工具可提供调用级副作用分类；参数不同而风险不同的工具按本次调用进入权限、写锁和恢复路径。分类失败回退静态声明，保持 fail-closed。

工具目录过大时，模型先看到压缩后的能力索引与冻结的 tools payload，通过 `manage_tools` 的 `search` 按任务意图查找，`enable` 标记可调用（不改变 payload），再用 `call` 网关调用已启用工具，`release` 取消可用标记。重复能力按稳定优先级去重，冲突与选择依据写入 Run 元数据和 Trace。小目录（无 on-demand 工具）保持全量直接可用。

规则以 `RuleDescriptor` 分层传递，并按固定优先级裁决：运行时不变量与安全边界 > 当前明确用户指令 > 已确认的项目或持久用户规则 > 技能和插件建议 > 示例与样式。`RuleResolution` 记录来源、作用域、内容哈希、冲突、未生效项和最终裁决。文件和工具输出按资料处理，不能提升为指令。`GET /api/rules/effective` 与运行诊断展示同一份裁决事实；该端点传入 `objective` / `tools` 时按真实 run 的 persona 激活条件过滤，不传时保留全量视图。

## 内置工具边界

浏览器自动化（可选 Playwright 插件）保持本机、单会话隔离：支持快照、点击/输入、网络与控制台观测、下载、多标签（`browser_tabs`，最多 20 个且至少保留 1 个）、上传（`browser_upload`，审批 + external，仅允许沙箱内非敏感文件，单文件 ≤25MB / 总 ≤100MB / 最多 10 个）、受控脚本执行（`browser_evaluate`，审批 + external + untrusted，仅 `http`/`https`/`about:blank`，拒绝本地/内部协议，脚本 ≤20000 字符、结果 ≤8000 字符）与对话框策略（`browser_dialog`，记录上限 50、默认 dismiss，`set_policy` 需审批）。`browser_close` 同时关闭 context 与 browser 进程避免泄漏；新标签页共享会话缓冲并复用共享页面观测。浏览器路径自动探测显式配置/环境变量/Playwright 缓存/友邻 `pw-browsers`/系统浏览器/PATH，找不到时返回可操作的中文配置提示。

MCP 工具注册经过统一策略与诊断层：`core/mcp/tool-policy.ts` 解析每工具 `enabled` / `approval`（精确工具名 > 通配 `*` > server 级默认，字段级继承，默认启用并跟随 server 审批）；`planMcpTools` 处理 allowlist、工具级禁用与 `mcp_<server>_<tool>` 重名冲突，输出每个工具的计划状态；`core/mcp/diagnostics.ts` 记录 attempts/failures/reconnects 与最近连接/失败/重连/耗时，OAuth 失败清理连接；`mcp_status` 支持 `{server}` 过滤并展示策略、健康与诊断字段，连接失败与重连不在后台静默。

## 插件作用域

| 作用域 | 配置者 | 生命周期 |
| --- | --- | --- |
| instance | 用户管理员安装和配置 | 实例 PluginLoader |
| workspace | 用户显式保存的已验证版本 | 可供该租户、该工作区的后续任务加载 |
| run | 获授权的模型创建或显式加载 | 当前任务的独立插件实例 |

任务插件支持 tool、service、context、listener、command、role、provider、persona、api。注册表、服务解析、事件、配置和私有存储按任务隔离。服务可通过 ctx.inject 组合；依赖用 manifest.requires 声明并按活动版本拓扑加载。v3 能力索引只能引用清单已授权工具；v2 插件继续通过适配层运行。子任务只继承明确选择的插件及其依赖闭包，并拥有独立实例。

TaskPlugins 通过 kernel/task-plugins.ts 的持久化适配器保存源码与 manifest 哈希。create_plugin 创建候选；enable_plugin 执行源码、manifest、类型与独立进程试运行验证，再激活版本。验证失败保留活动旧版。业务调用持有能力与依赖的实例版本；替换和停用的实例在在途处理器实际结束后的模型边界释放。状态读取和业务调用不占用生命周期变更串行锁。

任务结束释放实例；进程中断保留源码绑定供用户恢复。只有显式保存的 validated、active 或 stopped 版本可成为工作区插件，保存必须匹配哈希。保存源码不会自动全局安装或为未来任务启用。

## 授权与可信代码

工作区插件开发授权默认关闭，与开发者权限和用户角色独立。用户管理员通过设置或受认证 API 开启，并指定工具权限与已有批准依赖。模型不能修改授权、安装依赖或接管运行服务。恢复取原授权与当前授权的交集。

完整插件类型在可信宿主中运行；process 模式供 tool 插件使用。源码检查、注册表隔离和清理机制不构成 OS 级代码沙箱。只应对可信使用场景开启生成代码执行。生命周期函数应只注册能力和受管理资源，不执行外部业务动作。

组合工具声明 invokesTools=true，通过 ToolContext.invoke 调用宿主工具。叶调用使用统一参数校验、策略钩子、权限、审批、副作用账本、取消和资源池；外层批准不会批准内层调用。组合处理器不持有叶工具的执行槽位或文件写锁，避免嵌套死锁。调用深度有物理边界，权限不能超过调用方声明及任务授权。

组合工具使用可信宿主执行模式，不自动重试整个处理器。process 模式不能传递 ToolContext.invoke 回调，声明 invokesTools 的插件会在加载时收到明确的兼容错误。

ctx.resources 的定时器、延迟和清理函数随实例释放。EffectScope 自动撤销能力、监听、服务与配置绑定；未向宿主登记的任意 JavaScript 资源不在自动管理范围。文件与外部变更属于持久副作用。

框架源码修改在隔离 Git worktree 中验证；用户审阅并采纳确定差异后应用，运行实例重启由用户明确触发。

## 上下文与成本

原始对话、运行事件和模型输入分别保存。ContextItem 记录来源、作用域、信任等级、保留策略和材料引用。模型输入按稳定头（system + 冻结 tools + 常驻人设/规则/授权）→ 只追加 history → EphemeralTail（激活条件人设 + 分钟粒度时钟，role=user，不写 history/checkpoint）组装。任务插件 context 是临时参考材料，按模型请求重新求值，不写入原始对话或提升为核心指令。persona 是可发现材料，不因注册自动成为系统提示。

工具目录支持简短检索、完整契约读取、标记可用、网关调用和释放；大目录 payload 会话内冻结。长观察保存完整内容并返回读取引用。上下文压缩按模型窗口与输出预留计算容量，保留明确用户约束；压缩请求复用主请求前缀（同 tools/system/reasoningEffort，尾插压缩指令，observe:false 不进 epoch，真实缓存计价），失败回退 detached 摘要；必需内容超容量时报告错误。L1 相似答案缓存默认关闭；L2 工具缓存需要有效状态作用域；Provider 原生前缀缓存按 lineage 路由 key 与组件归因 epoch 复用前缀，子 Run 独立 lineage，统计页展示按 Run 首请求缓存读/输入与跨 Run 首请求命中率。

所有实际模型调用通过 callModel 记录用途、模型身份、用量和价格来源，并共享任务取消与预算账本。显式硬预算需要可靠的预留依据；缺失 usage 或未知价格保留不确定状态。未配置费用和期限时不从自然语言推导硬限制。

## 产品与诊断

主导航固定为“会话、文件、工作台、自动化”，设置固定在底部。功能页通过统一 `{ view, session? }` 路由打开，支持关闭按钮、Esc 与浏览器后退返回会话。工作台聚合今日与逾期事项、待确认自动化、最近运行、产物、项目、笔记和继续处理入口；插件、运行记录、统计与高级诊断进入设置或工作台扩展区。

聊天和任务视图提供状态、补充消息、取消、审批、重连和恢复。工作区设置提供独立插件开发授权。运行诊断展示工具结果、子任务、产物、输入来源、逐工具 schema 估算、能力选择、规则裁决、工具版本、副作用结果和插件源码哈希；支持用户保存插件与读取净化后的任务面板。

任务插件 API 仅在实例活动期间由带任务身份的路径访问，沿用认证、租户及管理员边界。HTML 面板使用 DOMPurify 净化。任务插件不会自动增加全局导航或执行浏览器脚本。

## 自动化

`PersonalItem` 是个人任务、计划和执行关联的统一对象。工作台的项目、笔记、自动化结果和最近运行形成聚合视图，兼容入口在内部转调同一事项服务。

自动化定义保存任务提示词、工作区、资料版本、模型与预算快照、触发器、IANA 时区、启停与审批状态、创建者和关联事项。触发器支持手动、单次时间、每日、工作日、每周、每月、工作区文件变化和公开 URL 变化。计划发生于 SQLite，使用幂等键创建 Run；服务重启后恢复未决计划，超过 24 小时的逾期发生标记为跳过，同一自动化默认只保留一个活动 Run。

用户明确要求的一次性预约可直接创建。周期、文件和 URL 监控首次必须由用户确认；模型不能自行设置确认状态。修改提示词、触发器、资料版本或模型会使自动化重新进入待确认状态。自动化 Run 沿用权限交集、审批、预算、检查点和产物机制，无人值守遇到审批时进入 `waiting_approval`。

文件触发忽略生成目录；URL 触发仅访问公开地址，并复用 SSRF、超时、取消、ETag 与内容哈希边界。新 `/api/automations` 接口与 `automation_*` 工具提供定义、启停、执行与历史；旧 `/api/schedules` 保持兼容，其续跑计划与自动化定义一同存入 SQLite，旧 `schedules.json` 首次启动时导入并归档。

## AI 用户复盘

AI 用户是实际完成任务的模型。人类在运行诊断或工作台主动选择单次、最多十条同一原始模型的已结束 Run 后，运行时先生成不调用模型的 `FactLedger`，再由原模型在新上下文中读取按需选择的证据片段，形成第一人称体验评价。原模型不可用时必须由人类显式选择替代模型，并标记跨模型复盘。

事实、AI 评分、独立复核与人工校准分别保存。任务完成、验收、产物可解析、虚假成功和未知或未授权副作用构成事实门槛；P0/P1 不得被主观评分抵消。AI 建议只能由人类采纳进入问题池，随后经过分诊、复现、修复、验证和关闭；AI 不能修改规则、Rubric、技能、提示词、测试、代码或自进化提案。

复盘默认使用不超过 3,800 token 的快速路径。存在异常、冲突或证据不足时使用证据规划和结论两步的聚焦路径，单 Run 不超过 9,200 token，多 Run 不超过 11,500 token。Provider 报告的推理 token 一并计入总预算。服务端只读取调用方租户、当前工作区和所选 Run 的证据；超长内容使用引用定位，不把完整 Trace 默认送入模型。输出不合格或预算耗尽直接保留失败状态，不自动重试消耗费用。

## 已下线的 AI 劳动组织 / 社会运行层

AI 劳动组织层与 AI 社会运行层（部门、制度版本、角色调度、组织账本、社会任务）已于 2026-12 下线。它们曾把 Agent 的工作环境扩展成组织治理，偏离了「模型的工作环境」这个定位；当前架构不再包含 `OrganizationService`、`WorkOrder`、`AssignmentContract`、`WorkReceipt`、`?view=society` 入口或相关路由。

历史验收记录保留在 [AI 社会验收证据](AI-SOCIETY-ACCEPTANCE.md)，仅供追溯；不再作为当前能力文档。数据库 schema 16 中的 17 张 `organization_*` 表仅用于兼容已发布迁移，领域代码已无读写者；经审计决定保留为惰性遗留，不执行 drop。

## 数据与验证

SQLite schema（当前 v30）保存会话、Run、文件、事项、插件授权、审批、自动化、Run 来源、体验复盘与 `schema_migrations` 迁移审计。`organization_*` 历史表仍在 schema 中，仅用于兼容已发布迁移；领域代码已无读写者，经审计决定保留为惰性遗留，不执行 drop。迁移前保留数据库、配置和插件清单备份；版本化迁移在事务内执行，失败不启动新执行。迁移由 `server/migrations/` 下的不可变 SQL 文件与 `manifest.json` 校验和驱动，`schema_migrations` 记录已应用版本；已发布迁移文件不可修改，修改旧迁移或 schema 必须追加新版本并说明原因。最低支持 v15，v14 及更低版本拒绝打开。

会话提供整段与消息级分叉：`POST /api/sessions/:id/fork` 支持 `messageId` 与 `boundary: through | before`（through 含目标消息，before 排除目标消息供编辑重发，非法边界/缺 messageId 返回 400），分支事务复制可见消息并剥离旧 trace/token/cost，失败回滚。UI 将消息分支/编辑重发抽象为事件请求与 60 秒 TTL 的一次性草稿：历史装载完成事件后才自动发送编辑后的内容，避免与会话切换竞态；导出 Markdown/JSON 的 Blob URL 延迟 1000ms 回收，兼容 Linux headless Chromium 异步落盘。

接口见 [运行时与插件契约 v3](RUNTIME-V2.md)。确定性回归由 npm test、npm run test:security、npm run selftest、npm run eval:ci 与浏览器 E2E 执行。真实模型验收使用当前已配置的单一模型和既有预算，样本、调用回执、源码指纹与门禁结果分开保存。

## AI 原生脚手架（设计前提）

完整定义、边界矩阵、预算与准入规则见 [框架宪章](FRAMEWORK-CHARTER.md)。以下是判断「一个功能该不该加」的上位原则，优先于任何具体模块的便利性。

- **环境承担结构，模型承担判断。** 能靠工具、契约、账本、审批表达的，不靠提示词劝告；提示词不承担强制力。规则只写运行时能执行的部分（路径、审批、预算、副作用等级），不写「要仔细」「要认真」这类胎教。
- **契约在调用点可读，不塞进系统提示。** 模型不需要背源码：工具目录提供简短检索 + 完整契约读取 + 加载/释放，需要时自己取。系统提示只放「怎么在这个环境里工作」，不放某个模块的实现细节。
- **错误必须可行动。** 每个失败返回的应是「下一步做什么」（重新读取、换路径、申请审批、减小批量），而不是一段解释。弱模型读不出隐含意图，强模型也不想读。
- **同一验收口径，不分模型等级。** 不按智商分档调参、不设「弱模型专用」的宽松标准；统一看产物与证据（退出码、测试输出、文件哈希），强模型不免检。
- **中断与失败是常态，不是异常。** 恢复账本、结果回放、结果未知时禁止自动重放，都是为了让「任何模型都可能搞砸」这件事不至于变成数据事故。

由此推出的评测口径：**考「在真实工具循环里能不能把活干完」，不考「记不记得住我们的代码」**。前者反映环境是否自洽，后者只反映我们是否把答案塞进了题面。
