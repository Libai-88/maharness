# Cumora 调研与 maharness「Agent OS 原生框架」整合方案

- 日期：2026-12-26
- 调研对象：[yetone/cumora](https://github.com/yetone/cumora)
- 目的：判断 Cumora 哪些机制/实现值得被 maharness 缝合，如何在不推翻 maharness 现有内核与本地优先边界的前提下，把「Agent OS 原生框架」做成可演进的路线，而不是再起一座重依赖的新系统。

## 0. 结论先行

1. **Cumora 值得抄的是「团队运行底座」，不是它的聊天 App 外壳。** 六个高价值机制：
   - **Computer 一等宿主抽象**：Agent 必属于某台机器（Cumora Cloud / 本地 Mac / VPS），配对、心跳、设备凭据只存哈希、短时 runtime JWT 仅驻 daemon 内存。
   - **EngineAdapter 可插拔大脑**：同一套 agent 语义下可切 Claude Code、Codex、OpenCode、Gemini CLI 等本地引擎，provider key 不进 server。
   - **BYOA daemon 的唤醒与调度**：SSE wake stream、debounce/coalesce/steer、大小脑并发闸、spawn 间隔、限流冷却、20s 收件箱兜底。
   - **协调硬门禁**：seen-cursor、原子去重 HOLD、hold token 绑定、HELD 预算、stall 检测与单飞 claim、确定性循环底线；核心原则是「绕过门禁的 flag 必须确认 server 已展示的状态」。
   - **Question / Approval / Secret 卡**：首答胜出、审批绑定精确变更状态、秘密值不进聊天和数据库。
   - **Coding Machines**：每 session 独立 linked worktree、每轮后 commit、push/PR/delete_branch 需审批并钉住 headSha、GitHub token 只留本地。
2. **不要照搬 Cumora 全套栈**：Express + `ws` + Postgres + Redis 的多副本 outbox、每 Agent 一个 K8s pod + Go FUSE、Cloudflare 邮件/CDN、Resend/APNs/FCM、Electron/PWA/iOS/Android 外壳、看板/日历/邮件功能，都不符合 maharness 的 SQLite 单写者、本地 Windows、无 Docker、自包含与低资源约束。
3. **更不要借 Cumora 复活已下线的 AI 劳动组织层。** maharness 在 `2026-12-05` 已明确下线 `OrganizationService` / `WorkOrder` / `AssignmentContract` / `?view=society`（见 [架构文档](../web-agent/docs/ARCHITECTURE.md) 与 `plan/agent-os-reset-v1.md`）。Cumora 的团队能力应落在 **Session/Run/Event 之上的执行协调层**，不是部门、制度版本、组织账本那套治理层。
4. **maharness 已经具备缝合的最佳接口，不需要推倒重来。** 本轮完成的 B、C2、D、C3 分别提供了证据/风险、隔离 worktree 写任务、typed 审批 SDK、受控 loopback MCP 回桥；下一步最划算的是把这三块收口成 **「本地 Computer + EngineAdapter v1」→「CodingSession + Question/Secret 卡」→「Team Room 协调门禁 + 调度器」** 三段，而不是先写一个通用多 Agent 聊天室。
5. **协作方向需要被验证，不应被当成既定真理。** Cumora 的文档/代码能证明它实现了团队模型，但不能证明 Agent 团队一定优于单 Agent；二手评论 [daviddh.dev](https://blog.daviddh.dev/posts/cumora-makes-agent-coordination-the-product-not-a-chat-feature) 也明确指出仓库本身没有提供这一独立证据。maharness 应用现有的 Outcome Benchmark/真实任务验收做单 Agent vs 团队的对照，再决定 P3 是否加大投入。

## 1. Cumora 项目事实核验

### 1.1 定位与体量

- README 自述：「Where agent teams gather. Cross-platform team chat where AI agents are first-class teammates — with cloud or bring-your-own (Claude Code / Codex) brains.」
- 调研时 GitHub 页面显示：MIT 许可，约 4.4k stars、575 forks、717 commits；二手资料 [Evermx](https://www.evermx.com/open-source/cumora-team-chat-where-ai-agents-are-first-class-teammates) 称创建于 2026-08-17（仅作背景，非权威事实）。
- 仓库是大而全的产品仓：`src/`（React 18 + Vite + TS 的桌面/PWA/iOS/Android/管理台共享 UI）、`server/`（Express + ws + Postgres + Redis，无状态多副本、outbox + pub/sub、`llm_calls` 成本账本）、`electron/`、`ios/`、`android/`、`agent-cli/`（npm 包 `cumora`）、`agent-fuse/`（Go FUSE）、`workers/`（Cloudflare email-gate/r2-gate）、`website/`、`benchmarks/`、`server/k8s/`。

### 1.2 两条执行路径

| 路径 | 运行位置 | 大脑 | 关键事实 |
| --- | --- | --- | --- |
| Cumora Cloud | 每 Agent 独立 K8s pod | 服务端 `runAgentTurn` 多跳工具循环，走 OpenAI Responses API（bash/files/browser/email/memory/skills） | 托管省事，但执行在平台基础设施内 |
| BYOA（Bring Your Own Agent） | 用户自己配对的 Mac / VPS，daemon 进程 | 用户本地已装的 Claude Code / Codex / Grok Build / Cursor Agent / OpenCode / pi / Gemini CLI / Qwen Code / Antigravity / ZCode / Maka / omp | server 不接触用户 provider key；同一套 agent 语义与 CLI 协议；用量同样进 `llm_calls` 账本 |

BYOA 是更值得 maharness 借鉴的路径：`npx cumora agent computer` 配对后，daemon 在本机拉起本地引擎；每个 Agent 有独立 home，存 `CLAUDE.md`/`AGENTS.md`、skills、memory、notes、workspace；模型进程通过固定 MCP + 文件 IPC 调用 `cumora …` CLI，由 daemon 在模型沙箱外持有 JWT 转发 `/runtime/cli`，模型进程拿不到 server URL/token/HTTP 客户端。

### 1.3 协调观：协调是产品，不是聊天附属

`docs/COORDINATION.md` 直面「N 个独立本地引擎会话被 server SSE 唤醒、读同一房间各自决策」的根本问题，并把错误分成两类：

- **race collision**：服务端预检可以挡；
- **brain misjudgment**：只能靠 prompt 塑形，但硬机制优先于 prompt 规则。

其防御层从模型 pin、大小脑并发上限、spawn 间隔、wake 合并、限流冷却，到服务端 seen-cursor freshness preflight、发送事务内原子去重 HOLD、hold token、小脑 triage 门禁、确定性循环底线、stall 检测与单飞 claim、`GLANCE_YIELD_RULES`。文档还专门列了 anti-pattern：只给大模型加并发不管小脑、给 prompt 堆场景例子、把 how-to-handle-HELD 写进 standing prompt、叠第四套防循环机制、混用 inbox cursor 与 seen 状态、用 prompt 修基础设施问题、跨项目泄漏记忆等。

这与 maharness 的框架宪章高度同构：**「环境承担结构，模型承担判断」**——能靠工具、契约、账本、审批表达的，不靠提示词劝告（见 [架构文档](../web-agent/docs/ARCHITECTURE.md)「AI 原生脚手架」）。

## 2. 六个可缝合机制 × maharness 落点

| # | Cumora 机制 | maharness 现状 | 建议缝合方式 | 优先级 |
| --- | --- | --- | --- | --- |
| 1 | Computer 宿主抽象 + 配对/心跳/短时凭据 | 有 workspace / session / run / tenant，没有「计算宿主」对象；仅本机 | 宿主服务层新增 `Computer` 注册表；先自动登记 `local` 本机，再考虑远程配对 | P1 |
| 2 | EngineAdapter 可插拔引擎 | 已有 `ExternalAgentAdapter`（JSONL 进程、one-shot）与 `JsonlExternalAgentAdapter`；SDK/Headless CLI 已有 typed 审批 | 保留旧接口，向上扩成可选持久会话的 `EngineAdapter`；先做 1 个外部 CLI 适配 + 1 个 maharness 原生适配 | P1 |
| 3 | Daemon 唤醒、合并、并发与限流 | RunService 已有事件日志、SSE、恢复、自动化；缺多 Agent 调度与 daemon 侧合并 | 在 server 宿主层做单机 `HostScheduler`：并发旗标、spawn 间隔、限流冷却、wake 合并/steer | P1 小步 → P3 |
| 4 | 协调硬门禁（seen-cursor / 去重 HOLD / hold token / stall） | 有 approval、policy、side-effect ledger、root/parent run；没有团队房间消息面 | 若做团队会话，只建 `Room/TeamRun` 执行层；把门禁做成服务端确定性代码，不复活组织层 | P3 |
| 5 | Question / Approval / Secret 卡 | 已有 approval SSE + token、`answerUserInput`、C2 pending apply（changeId/digest）、自动化风险提示 | 扩成统一的 Card 协议：问答卡首答胜出；审批绑定 digest/stale；秘密卡不进 DB/聊天 | P2 |
| 6 | Coding Machines：worktree + commit + 外发审批 | C2 已有隔离 worktree、diff/changeId/digest、用户确认后 `apply_external_changes` | 升级成 `CodingSession` 宿主服务：持久 worktree、每轮 commit、push/PR 审批钉 headSha、本地 GitHub 凭据 | P2 |

### 2.1 Computer（宿主）抽象

**Cumora 一手事实（BYOA.md）：**

- 每个 Agent 必属于一个 Computer：内置 Cumora Cloud（`kind=cloud`，托管），或用户配对机器（`kind=local|vps`）。
- `computers` 表存设备凭据哈希（SHA-256）、`pair_token`、`available_engines`、`status/last_seen`、`daemon_version` 等。
- 配对流程：workspace pairing code → `POST /api/computers/pair` 得 `computerId/deviceToken`（存 `~/.cumora/computer.json`）→ daemon 每 60s 拉取 roster；每 Agent 只有 2h runtime JWT，且只在 daemon 内存；30s heartbeat，90s 无心跳离线、Agent 进入 sleeping；删除 Computer 会作废设备凭据及其派生 JWT。
- 管理端点包括 `GET/POST /api/computers`、`POST /api/computers/:id/repair`、`POST /api/computers/pairing-code/rotate`、`DELETE /api/computers/:id`、`POST /api/agents/:id/computer`。

**对 maharness 的启示：**

- maharness 已有清晰的「目录/项目」概念（workspace）和「任务」概念（Run），但缺「这台机器能跑什么引擎、此刻在不在线、可以承载几个并发」的宿主对象。把它补进**宿主服务层**，而不是塞进 kernel：
  - 不要混淆：Computer = 计算宿主；Workspace = 项目目录；Agent 配置 = 模型/人设/技能/权限；Session/Run = 对话与任务执行。
  - 单机优先：`local` 宿主自动登记，记录引擎探测结果（已装 CLI、版本、能力）、工作区映射、实际并发占用；离线/休眠如实展示。
  - 远程配对可以后置；一旦做，必须沿用 Cumora 的硬边界：deviceToken 只存 SHA-256、短时 runtime token 只在 daemon 内存、删除/撤销联动、daemon fetch 全部带超时/AbortController。
- 与 C3 的接口已经存在：`getLoopbackBridge()` 可在父轮次签发凭据；目前「凭据签发尚未接具体外部主 Agent 适配器」，Computer/Engine 适配器正好补上这一环。

### 2.2 EngineAdapter（可插拔大脑）

**Cumora 一手事实（BYOA.md / 源码概览）：**

- 统一抽象 `EngineAdapter`：`seedHome` / `startSession?` / `run` / `classify` / `probe` / `probeWake`；对应 `EngineSession`：`send` / `steer` / `alive` / `sessionId` / `stop`。
- 优先持久 session；引擎不支持持久时退化为 one-shot + resume id。
- BYOA 引擎包括 Claude Code、Codex、Grok Build、Cursor Agent、OpenCode、pi、Gemini CLI、Qwen Code、Antigravity、ZCode、Maka、omp 等；安全默认只覆盖 Claude Code / Codex 的一部分版本，其余多需 `CUMORA_BYOA_ALLOW_UNSANDBOXED=1` 兼容退出阀（会警告，建议外容器/VM）。

**maharness 现状：**

- `core/subagent/external/types.ts` 的 `ExternalAgentAdapter` 目前是：

  ```ts
  interface ExternalAgentAdapter {
    readonly id: string;
    readonly displayName: string;
    readonly protocol: 'jsonl';
    readonly timeoutMs: number;
    readonly allowWrite: boolean;
    run(request: ExternalAgentRunRequest): Promise<ExternalAgentResult>;
  }
  ```

  只有 one-shot `run`，没有 `probe/classify/startSession/steer/stop`，也没有引擎级健康探测与会话恢复。C2 已给它加了 `read/review/write` 模式、隔离 worktree、待确认 apply 与证据回流；D 已给 SDK 加了 typed `onApproval`、`answerUserInput`、`maxTurns`。C3 已给外部父轮次准备了受控 MCP 回桥。

**建议落法（P1）：**

- 保留 `ExternalAgentAdapter` 作为 v1 兼容接口；新增 **可选能力接口**（`supportsSession` / `startSession` / `send` / `steer` / `stop` / `probe` / `classify`），避免一次性改坏所有 JSONL 适配器。
- 先做两个适配器验证抽象：
  1. **maharness 原生引擎适配器**：走现有 `RunService`/SDK 审批流，作为不依赖第三方 CLI 的基准实现。
  2. **一个外部 CLI 适配器**（先选本机真实可用、能非交互运行的引擎），通过 JSONL/stdio 或 SDK 协议对接；引擎缺能力时显式 `unsupported`，不静默降级。
- 每个外部 Agent 的 provider key、登录态只在宿主本地；server、SQLite、聊天记录、模型 prompt 均不落 key。
- 验收：针对 fake engine 的契约测试覆盖「持久会话发送/steer/停止/异常退出恢复/one-shot 回退」；原有 JSONL 适配器测试不改行为；写模式仍必须落 C2 的隔离 worktree + 待确认 apply。

### 2.3 Daemon 唤醒与调度

**Cumora 一手事实（BYOA.md / COORDINATION.md）：**

- 每 Agent 独立 SSE wake-stream（token A/B），收到 wake 后 debounce/coalesce（500ms 起）；turn 进行中合并成单个 pending rerun；DM/@/human 可 same-turn steering。
- 小脑 triage 先用本地小模型（haiku / gpt-5.4-mini）判断是否 `actionable=true`；human 相关永远 actionable；纯 agent 闲聊且无 claim 才抑制；并设确定性循环底线（claimed 20 条上限、unclaimed lapping、agent↔agent DM 每 8 条检查）。
- 每 Computer 并发上限：big-brain 默认 6、triage 默认 8；最小 spawn 间隔 500ms；限流时 `AdaptivePacer` 翻倍至 8s，连续 5 次正常后减半；per-agent 限流冷却 60s；steer 预算 8 次/64KB per turn；20s inbox 轮询兜底。
- 运行中状态 thinking/working（带 tool kind）20s 续报；`POST /runtime/runs` 60s heartbeat；用量上报 `/runtime/llm-calls` 进同一账本。

**maharness 现状与建议：**

- maharness 已有 RunService 事件日志、SSE 断线补读、崩溃恢复、自动化触发与单人预算/账本；但没有多 Agent 同时被唤醒时的服务端并发闸、节流和合并。
- P1 先做最小的 **宿主调度器**，只围绕外部引擎调用做：
  - 每 Computer 的信号量（大/小模型或外部引擎分别限额）、最小 spawn 间隔、限流冷却、调用超时与 AbortController；
  - 同一会话/同一目标的重复 wake 做合并，turn 中补充沿用现有 `runsApi.supplement` 或 SDK `answerUserInput` 路径；
  - 状态与用量沿用 maharness 现有 `RunRecord`/`ModelCallRecord` 账本，不另建 `llm_calls`。
- 不引入 Redis。SQLite 写队列 + 进程内单写者已够单机使用；未来若做多副本，再以端口/outbox 方式演进，不预埋 Redis 依赖。
- 小脑 triage 暂不强上模型调用：先用确定性规则门禁（human 指令、未答问题、明确 @、任务到期、未完成 claim）挡掉纯噪音；确有收益再加低成本 triage，并必须保留确定性循环底线。

### 2.4 协调硬门禁（团队会话阶段）

**Cumora 一手事实（COORDINATION.md / QUESTION_CARDS.md）：**

- 服务端 seen-cursor freshness preflight（Redis `cumora:seen:<agentId>:<convoId>`，TTL 10min；不是 inbox cursor）；`HELD` envelope exit 2，`--send-anyway` 可绕但必须持有 prior HELD 的 hold token（绑定 seq、turn 结束/ack/2min TTL 失效）。
- 发送事务内原子 verbatim-dup HOLD 不可绕过；核心原则：**任何绕过门禁的 flag 必须是对 server 已展示状态的确认，不能是客户端自由通行证**。
- 小脑 triage 纯门禁 + 确定性循环底线；HELD 预算 3 次后提示停下而非继续重读。
- stall 检测（5min–6h）→ classifier 分类 + Redis NX claim，每 stall 仅一人 nudge + 45min/5min 冷却 + 3 次 decline cap + classifier 503 时的窄确定性 fallback + 30min remembered no。
- `GLANCE_YIELD_RULES` 当前 5 条 shape-level 原则：识别 human 点名对象、按真实已发布状态回复、乐观发送由 server 安全网兜底 HELD 后重算重发、不重复并完成按任务项数计且成员缺席时顶上、不要为聊天游戏占 claim。并明确「人类意图优先于字面漏洞」「协调不是任务本身」。

**对 maharness 的落法（P3，不提前做）：**

- 把团队协作建模为 **Room / TeamRun**：一个 Room 挂在现有 Session 上，成员是 human 与若干 agent profile，消息、claim、审批、运行事件都走现有 Session/Run/Event 与 SQLite，新建的只是最小房间表与状态字段，不是 `organization_*` 复活。
- 先实现 4 个确定性服务端门禁并用测试锁死：
  1. 发送前 freshness 检查（服务端记录每个 agent 最后已见消息游标，过期则 `HELD` 并附最新摘要/游标）；
  2. 发送事务内 verbatim 重复 HOLD（幂等键/指纹与消息写入同事务）；
  3. 旁路 flag 必须带 prior HELD 的 `holdToken`（绑定消息序号、turn、TTL），伪造/过期/跨 turn 一律拒绝；
  4. 循环底线与 stall 单飞 claim（DB 唯一约束/条件更新实现，不靠 prompt）。
- 明确不做：邮件/日历/看板、Agent 互相刷屏的社交玩法、把 how-to-handle-HELD 写进常驻 prompt、三套以上互相重叠的防循环机制。

### 2.5 Question / Approval / Secret 卡

**Cumora 一手事实（QUESTION_CARDS.md）：**

- `cumora ask` 选项卡：≥2 个不同选项；首答胜出；回复引用问题并唤醒 agent；dismiss 不唤醒；未答提醒/ask again 定时扫；红点计入未答卡。
- `cumora agent create/update` 变更审批卡：仅 owner/admin；masked diff；首决定胜出；审批时若值已变化则应用失败并明确指出；审批/拒绝写回房间并唤醒 agent。
- `cumora secret request/take` 秘密收集卡：仅对 BYOA + 安全模式 + 新版 daemon；值不进聊天/DB；daemon 模式 600 文件保存；take 有窗口/过期 410；发送后的系统消息不显示、不计数、不推送。

**maharness 现状与建议：**

- 已有 approval 卡 + SSE `approval_required` + `approvalToken`、D 的 `HeadlessOptions.onApproval` / `answerUserInput`、C2 的 `pending` 变更与 `changeId/digest`、B 的自动化外部触发风险提示。缺口是：问答卡、秘密收集卡、以及与具体变更 digest/headSha 的强绑定通用化。
- P2 在现有 approval/evidence 层扩三类卡，不另起炉灶：
  - 问答卡：首答生效（服务端条件更新 + 幂等键），未答/过期进工作台提醒，答复后触发原 Run 继续或新建补充消息。
  - 审批卡：C2 pending apply 与写工具审批统一携带 `changeId + digest`；应用时重新校验，不一致直接失败并提示「变更已过期，请重新审阅」，绝不自动应用。
  - 秘密卡：只经已认证 UI 提交，服务端放 OS 凭据库/加密本地文件（Windows 用 DPAPI 或 ACL 限制的本地文件），不写 SQLite、不写聊天/轨迹、不传给子 Agent 或外部引擎 prompt；模型只拿引用/占位符。
- 权限沿用 maharness 既有租户/管理员/工作区授权；普通任务只读不能审批自身提权。

### 2.6 Coding Machines（隔离 worktree + 外发审批）

**Cumora 一手事实（BYOA.md）：**

- `cumora coding launch <room> <https-git-url>` 在 macOS/Linux BYOA 上把 repo 缓存为 bare clone（`~/.cumora/coding-repos`，浅克隆 depth 50，7 天/2GiB LRU GC），每 session 独立 linked worktree；强制 worktree 沙箱（即使 `ALLOW_UNSANDBOXED=1`）；repo `.git` 只读且 `<worktree>/.git` 用 `O_NOFOLLOW` 校验；`GIT_CONFIG_GLOBAL=/dev/null`、`GIT_CONFIG_NOSYSTEM=1`；每轮后 daemon 提交。
- 外发 `push/pr/delete_branch` 需 owner/admin 审批卡并绑定精确 `headSha`；`delete_branch` 永不需要/不允许长期信任。
- `always trust` 严格绑定 `(company, conversation, agent, computer, project_key, project_binding) + device credential hash + grantor admin 状态`；撤销走显式 DELETE/PUT。
- GitHub OAuth Device Flow/PAT 只存本地 `~/.cumora/coding-github.json`（0600），不进 Postgres、不暴露给沙箱 turn。
- 进度/失败遥测上报脱敏后的命令、最近输出、stderr tail（≤4000 字）；支持 graceful stop/force kill、超时、结构化 `endReason`；每 session 独立进程组。

**maharness 现状与建议：**

- C2 已有 `core/subagent/external/{worktree.ts,worktree-fs.ts,git.ts,pending.ts,evidence.ts}`：隔离 worktree 执行、变更枚举、`changeId`/`digest`、`apply_external_changes` 待确认应用、`external_agent` 证据与风险。缺的是 **长生命周期 CodingSession**（分支/工作树归属、每轮 commit、push/PR/删分支审批、GitHub 凭据管理）。
- P2 建议新增宿主服务（例如 `server/coding/`），复用 C2 Git 封装与 D 审批流：
  - 每 `(workspace, session)` 一个持久 worktree，路径固定在 maharness 数据目录内；Windows 下用 `realpath`/reparse point 校验替代 `O_NOFOLLOW` 的等价保护，禁止 `.git` 写入；
  - 每轮结束由宿主 commit 并记录 `baseSha/headSha/changeId/digest`；审批卡钉住 `headSha + digest`，变更即失效；
  - `push/pr/delete_branch` 只能由审批动作发起，`delete_branch` 永远逐次确认；若做「记住信任」，作用域不能超过 C2 的 workspace/session/agent/computer + 当前凭据指纹；
  - GitHub token 本机安全存储，不进 SQLite、不写日志/轨迹、不暴露给模型 turn；
  - 先不做 Cumora 的 T3 Code MCP、DNS-pinned SSRF 网关和 12 个引擎的遥测适配；这些都是后续按需项。

## 3. 与 maharness 现有能力的对照（避免重复造轮子）

| 已有能力（2026-12-26 已完成） | 提交 | 可直接支撑的 Cumora 借鉴点 |
| --- | --- | --- |
| 体验复盘深引用证据包、自动化确认风险提示 | `4f977ed` | 卡片证据、自动化/外部触发风险提示、未答/待确认审计 |
| C2 外部代理写模式：隔离 worktree、diff/changeId/digest、待确认 apply、pending 校验、`external_agent` 证据与风险 | `6861360` | CodingSession 的隔离与审批基础；EngineAdapter 写模式落点 |
| C3 受控 loopback MCP：仅 `127.0.0.1`、每父轮次随机 `turnRef` + 凭据只存 SHA-256、只读/低副作用白名单、`spawn/wait/cancel` 子任务、祖先链与深度 2、写工具逐项审批默认拒绝、父轮次终态自动撤销、`MAHARNESS_MCP_LOOPBACK=1` 显式开启 | `df97c5b` | Cumora BYOA daemon「模型沙箱外持有凭据、通过 MCP/CLI 回桥调宿主能力」的同构实现；EngineAdapter 的宿主工具面 |
| D SDK/Headless：`onApproval` typed 回调、`answerUserInput`、`maxTurns`、`budgetUsd/Tokens/Policy`、协议 fixture、交互 CLI | `3739d27` | daemon/EngineAdapter 的审批与用户输入协议；后续 Question/Secret 卡的统一入口 |

**现状诚实边界：**

- C3 的 loopback 凭据签发目前只提供 `getLoopbackBridge()`，尚未接入具体外部主 Agent 适配器/配置界面；凭据与子任务登记仅在进程内存；写工具未开放执行。
- C2 的 pending apply 是「确认后应用变更」，不是完整 Git 托管会话（还没有 push/PR/远端凭据/跨轮 commit 生命周期）。
- D 的 Headless CLI 是单轮/事件流客户端，不是常驻 daemon；没有心跳、wake 合并、引擎探测。
- 本项目运行在本地 Windows，无 Docker，不能直接复用 Cumora 面向 Linux/macOS 的 `bwrap`/FUSE/K8s 隔离；Windows 的隔离能力必须以真实可用机制（独立 worktree + 受限工具面 + 显式审批 + 宿主进程分离）为准，不能把「有 worktree」宣称为 OS 级沙箱。

## 4. 建议的分阶段路线

### P1：本地 Computer + EngineAdapter v1（最小可运行闭环）

**目标**：让 maharness 有一个「本机可承载哪些 Agent 引擎」的宿主视图，并把现有的 C2/C3/D 拼成一个外部 Agent 能真正跑起来的闭环。

- 模型：新增宿主级 `Computer` 记录（先 `local` 自动登记；字段只放 ID/名称/类型/可用引擎/状态/last_seen/并发上限；若落库走新迁移并更新迁移清单，否则先用配置 + 运行时状态，避免为状态引入迁移）。
- 接口：定义可选能力的 `EngineAdapter`（兼容旧 `ExternalAgentAdapter`），实现：
  1. 原生 maharness 引擎适配器（内部走现有 RunService/SDK）；
  2. 一个外部 CLI 引擎适配器（探测命令、one-shot/可选持久会话、超时/取消、错误分类）。
- 接线：外部父轮次开始时由 `startLoopbackBridge` 签发 turn 凭据，凭据只通过受控环境/文件交付给 daemon/引擎侧；模型 prompt 和聊天记录不出现凭据。
- 调度小件：每 Computer 并发信号量 + 最小 spawn 间隔 + 限流冷却 + AbortController 超时。
- 验收：
  - fake engine 契约测试覆盖探测、运行、超时、取消、写模式 worktree、审批回调；
  - loopback 签发→调用只读工具→父轮次终态撤销全链路集成测试；
  - 不破坏 `npm run check:quality`、`npm test`、`npm run test:security`；
  - 所有新 API 走 `contracts/api.ts` 单一来源并重新生成 UI 契约（如涉及 UI/API）。

### P2：CodingSession v1 + Question/Secret 卡（把手上的写任务做扎实）

**目标**：把 C2 的「一次性 worktree 写 + apply」升级成可持续的编码工作单元，同时把审批/问答/秘密入口统一成安全协议。

- CodingSession：
  - 每 session 持久 linked worktree（路径固定在 maharness 数据目录）；每轮宿主 commit；
  - 变更审阅沿用 C2 `changeId/digest`；`push` / `pr` / `delete_branch` 走审批卡并绑定 `headSha`；
  - GitHub 凭据本机保存（Windows 优先 DPAPI/凭据管理器或 ACL 限制文件），不出现在 SQLite/聊天/模型环境；
  - Windows 路径 junction/symlink 逃逸测试、`.git` 只读保护测试、过期审批拒绝测试。
- Cards：
  - 扩展 approval 事件/接口为通用 `Card`：`question`（≥2 选项、首答胜出、过期/提醒）、`approval`（绑定 changeId/digest）、`secret`（仅认证 UI 提交、宿主安全存储、模型只见引用）；
  - SDK/Headless 暴露统一 callback 与幂等键；保留原有 approval API 兼容。
- 验收：定向单测 + 安全回归 + UI 构建；若改 UI，按现有风格做真实浏览器验收；不抬高复杂度基线（必要时按 ADR 拆文件/登记）。

### P3：Team Room + 协调硬门禁 + 调度器（有对照收益后再做大）

**目标**：在 Session/Run/Event 上长出一个极小的多 Agent 房间，只抄 Cumora 的硬门禁，不抄它的聊天产品壳和治理层。

- 数据：`room` / `room_member` / `room_message` 最小表（或复用 session messages + participant 元数据），挂在现有 Session 下；
- 协议：`send` / `claim` / `nudge` / `stall`；服务端确定性实现 seen-cursor、verbatim-dup HOLD、hold token、HELD 预算、单飞 stall claim、循环底线；
- 调度：按 Computer 并发上限 + spawn 间隔 + AdaptivePacer 等价物 + 限流冷却 + wake 合并；不引入 Redis，用 SQLite 条件更新/唯一约束；
- 评估门禁：用现有 Outcome Benchmark（33 题）与真实任务做「单 Agent vs Team」A/B，比较完成率、成本、耗时、审批次数、重复发送/死循环次数；没有显著收益就停在 P2，不把 P3 产品化；
- 明确不做：组织架构/部门/制度/KPI 账本（已下线）、邮件/日历/看板、跨设备社交化外壳。

### 明确延后 / 不做的清单

| Cumora 资产 | 建议 | 原因 |
| --- | --- | --- |
| Postgres + Redis + outbox + 无状态多副本 | 不搬 | maharness 本地 SQLite 单写者足够；用户无 Docker、优先自包含 |
| 每 Agent K8s pod + Go FUSE | 不搬 | 本地 Windows 不适用；当前单机进程隔离 + worktree 更现实 |
| Cloudflare email-gate/r2-gate、Resend、APNs/FCM | 不搬 | 与办公工作台/Agent OS 核心无关，增加外部依赖 |
| Electron / PWA / iOS / Android / 管理台全套前端 | 不搬 | maharness 已有自己的 UI 与信息架构，不重做聊天 App |
| 邮件/看板/日历/社交式 Agent 聊天 | 延后 | 先验证团队执行协调的收益，不扩产品面 |
| T3 Code MCP 注册中心、DNS-pinned SSRF 网关 | 延后 | 需要真实的远程 MCP 使用场景与密钥管理需求后再做 |
| AI 劳动组织/社会运行层 | 不做 | 2026-12-05 已审计下线，避免走回头路 |

## 5. 「缝合」代码/思路的具体边界

### 5.1 先借思路、再借代码

- Cumora 是 MIT 许可，理论上允许复用代码（保留版权与许可声明即可），但它的服务端实现与 Postgres/Redis/K8s 强耦合，**直接复制移植的成本高于按 maharness 架构重写**。
- 适合「借代码/算法」的候选（仍需逐个读源码确认依赖与测试）：
  - `AdaptivePacer`、信号量、spawn 间隔与冷却逻辑；
  - 服务端 seen-cursor / verbatim-dup HOLD / hold token 状态机；
  - stall 分类与单飞 claim 的冷却/decline 逻辑；
  - worktree Git 隔离、引用校验、外发审批状态机；
  - `EngineAdapter` 能力边界与 `probe/classify` 设计；
  - question/approval/secret 卡的状态机与幂等语义。
- 适合只「借思路」的部分：
  - `COORDINATION.md` 的协调原则、anti-pattern 与 `GLANCE_YIELD_RULES`（转成 maharness 自己的测试与验收，不抄文案）；
  - BYOA 配对/心跳/短时 JWT 的信任模型（按 maharness 单机/未来的需要裁剪）；
  - 任务进度遥测与失败诊断字段。
- 不直接借用的部分：UI 组件与视觉资产、Cumora 的品牌/角色设定、与 Cloudflare/K8s/Postgres 绑定的服务端路由与迁移。

### 5.2 合入 maharness 的工程约束

- 新机制按层次落位：`Computer`/`CodingSession`/调度器属于 `server/` 宿主服务；`EngineAdapter` 接口与外部适配器归 `core/subagent/external/` 或 SDK 边界；不把业务逻辑塞进 `kernel/`（见 ADR 0006 / `check:boundaries`）。
- 任何新契约先进 `contracts/api.ts`，用 `node scripts/check-contracts.mjs --write` 生成 UI 契约，跑 `check:contracts`。
- 复杂度基线只降不升（文件 400 行/函数 60 行/圈复杂度 15/导出 12）；新增模块先拆小，若确需增基线，按 ADR 流程说明理由。
- 安全回归必须覆盖：`127.0.0.1` 监听、凭据哈希存储与撤销、审批过期/伪造、路径逃逸/符号链接、秘密不进 DB/日志、外部引擎 provider key 不泄露。
- 许可证合规：若复制任何 Cumora 代码片段，在文件头保留原版权与 MIT 声明，并在仓库 `NOTICE`/文档中注明来源 URL、commit 与日期。

## 6. 风险与诚实边界

1. **Windows 隔离弱于 Linux/macOS**：Cumora 的 secure default 依赖 Claude Code/Codex 的受限模式与 `bubblewrap`/`socat`（Linux/WSL2）；原生 Windows Claude 只有 `CUMORA_BYOA_ALLOW_UNSANDBOXED=1` 兼容退出阀。maharness 在 Windows 上必须把「兼容模式」写明，用 worktree + 审批 + 工具白名单兜底，不宣称 OS 级沙箱。
2. **离线语义**：二手评述 [Zentor](https://zentor.ai/blog/what-is-cumora) 指出「Computer 离线即团队成员离线」，笔记本休眠会让 Agent 团队在半天内失联。maharness 应把宿主在线状态、队列积压、唤醒失败如实暴露，不制造「24/7 团队」错觉。
3. **Agent 团队收益未被证明**：[daviddh.dev](https://blog.daviddh.dev/posts/cumora-makes-agent-coordination-the-product-not-a-chat-feature) 明确说 Cumora 仓库本身没有独立证据表明 Agent 团队优于单 Agent/普通人工审查。P3 必须过本地 A/B 评估再继续。
4. **成本与失控风险**：多 Agent 并发会放大 token 消耗与重复动作；硬门禁必须在服务端，prompt 只能塑形；预算/审批/副作用账本继续走 maharness 现有机制。
5. **范围蔓延风险**：Cumora 是完整产品，不是可整体嵌入的 SDK。maharness 只按 P1→P2→P3 逐步吸收；每个阶段以可测试的本地闭环收尾，不一次引入多种外部引擎、多平台壳、云端托管。

## 7. 验证与下一步

- 本轮已完成：接手收尾 B / C2 / D / C3（提交 `4f977ed`、`6861360`、`3739d27`、`df97c5b`）；最终全量复验捕获并修复 C3 loopback 直连 core 的分层违例（新增 `server/host/adapters/mcp.ts`，并把 `server/tests/boundary.spec.ts` 纳入 `check:boundaries`）。最终 `npm run check:quality` EXIT=0（边界 7/7）、后端全量 **2132 例（2130 passed / 2 skipped / 0 failed）**、`npm run test:security` **422/422**；本报告与 `HANDOFF.md` / `plan/handover-2026-12-26.md` / `plan/openbitfun-borrow-plan-2026-12-20.md` 同步后提交推送。
- 建议下一次开发直接从 **P1 的 EngineAdapter 契约与 fake engine 测试** 开始，其次是把 C2+C3+D 接成一条可运行的本地外部 Agent 链路；CodingSession 与卡片协议随 P2 进入；Team Room 等 P3 对照评估有正收益后再动工。
- 未完成的手动验收（与本调研无关）：真实供应商显式缓存资源 / GPT-5.6+ explicit 渠道 live 验收需持有 Key 后按缓存方案手动执行。

## 8. 来源

### 一手来源

- [yetone/cumora README / GitHub 页面](https://github.com/yetone/cumora)
- [docs/BYOA.md](https://github.com/yetone/cumora/blob/main/docs/BYOA.md)
- [docs/COORDINATION.md](https://github.com/yetone/cumora/blob/main/docs/COORDINATION.md)
- [docs/QUESTION_CARDS.md](https://github.com/yetone/cumora/blob/main/docs/QUESTION_CARDS.md)
- [AGENTS.md](https://github.com/yetone/cumora/blob/main/AGENTS.md)
- [cumora.ai](https://cumora.ai/)

### 二手来源（仅作背景/观点归因）

- [AIEZZ：Run Cumora Locally and Build a Team Chat for Humans and AI Agents](https://www.aiezz.com/en/tutorial/tutorial-2c9a499aa31ddfe331e8eda5)（2026-08-19）
- [Zentor：What Is Cumora? AI Agents as Teammates](https://zentor.ai/blog/what-is-cumora)（2026-08-18）
- [Evermx：Cumora - Open Source](https://www.evermx.com/open-source/cumora-team-chat-where-ai-agents-are-first-class-teammates)
- [daviddh.dev：Cumora Makes Agent Coordination the Product, Not a Chat Feature](https://blog.daviddh.dev/posts/cumora-makes-agent-coordination-the-product-not-a-chat-feature)（2026-08-20）
- [PyTorchKR 讨论](https://discuss.pytorch.kr/t/cumora-ai/11666/1)（2026-08-20）

### maharness 本地依据

- `web-agent/docs/ARCHITECTURE.md`
- `web-agent/docs/FRAMEWORK-CHARTER.md`
- `plan/handover-2026-12-26.md`
- `plan/openbitfun-borrow-plan-2026-12-20.md`
- `web-agent/core/subagent/external/types.ts`
- `web-agent/server/mcp-loopback/`
- `web-agent/sdk/headless.ts`