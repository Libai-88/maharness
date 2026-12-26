# Cumora 调研与 maharness 本地 Agent Harness 整合方案（范围校准版）

- 日期：2026-12-26（同日按用户纠偏修订范围）
- 调研对象：[yetone/cumora](https://github.com/yetone/cumora)
- 目的：判断 Cumora 哪些机制/实现值得被 **本地 Agent Harness** 的 maharness 缝合；不把 Cumora 的多主机、团队聊天、云端产品层带进当前范围。

> **范围校准（2026-12-26 用户纠偏）**：初版把 Cumora 的「Computer 一等宿主 + 配对/心跳/短时凭据 + 多 Agent 房间」当成了 P1/P3 路线，这超出了「本地 Agent Harness」的范畴。maharness 现在要做的，是**单机、本地、自包含的 Agent Harness**：管理本地会话/运行/工具/MCP/外部引擎/隔离 worktree/审批/预算/恢复/SDK/界面。本文已据此收窄：**Computer 多主机抽象、远程配对、daemon 心跳、runtime JWT、Team Room、协调硬门禁、多 Agent 房间全部移出当前路线**，降级为「了解 Cumora 时的参考事实」；当前只保留与本地 harness 直接相关的 EngineAdapter、CodingSession、Question/Approval/Secret 卡、本地并发治理四项。

## 0. 结论先行

1. **收回初版过度外延的判断。** Cumora 是「跨平台 Agent 团队聊天产品」，它的 Computer 宿主、配对/心跳、多副本 server、Team Room 协调门禁，服务的是「多人 + 多机 + 多个 Agent 在一个房间里协作」；而 maharness 当前定位是本地 Agent Harness，不需要也不应该先造这些。
2. **本地 harness 真正值得借鉴的只有四类机制：**
   - **EngineAdapter 可插拔本地大脑**：把本机 Claude Code、Codex、OpenCode 等 CLI 作为可选引擎接进 maharness，provider key 留在本地，不交给远端 server。
   - **Coding Machines 的本地版**：每 session 独立 linked worktree、每轮宿主 commit、diff/changeId/digest、push/PR/delete_branch 走审批并钉住 headSha、GitHub token 只留本机。
   - **Question / Approval / Secret 卡**：问答卡首答胜出；审批绑定精确变更状态；秘密值不进聊天/数据库/模型 prompt。
   - **本地并发与节流**：同一台机器同时跑多个 Run/外部引擎时的并发信号量、spawn 间隔、限流冷却、超时/取消——只做本机资源治理，不引入 daemon、SSE wake 集群或远程心跳。
3. **明确不纳入当前路线**：Computer 宿主注册表、远程配对、`deviceToken`/runtime JWT、30s 心跳、90s 离线判定、多主机管理端点、Team Room、seen-cursor/去重 HOLD/hold token/stall 单飞等团队协调门禁、Cloud K8s pod、FUSE、Postgres/Redis、Cloudflare/邮件/移动壳。这些是 Cumora 作为团队产品需要的，不是本地 harness 的核心。
4. **maharness 现有底座已经足够本地化。** 本轮完成的 B、C2、D、C3 分别提供证据/风险、隔离 worktree 写任务、typed 审批 SDK、受控 loopback MCP 回桥；下一步只做两段：
   - **P1**：本地 `EngineAdapter v1`（含本地引擎探测/持久会话/超时取消与本地并发治理），把 C2/C3/D 接成外部 Agent 可运行闭环；
   - **P2**：`CodingSession v1` + `Question/Approval/Secret 卡`。
5. **不重启已下线的 AI 劳动组织层。** maharness 在 `2026-12-05` 已明确下线 `OrganizationService` / `WorkOrder` / `AssignmentContract` / `?view=society`（见 [架构文档](../web-agent/docs/ARCHITECTURE.md) 与 `plan/agent-os-reset-v1.md`）。本地 harness 的会话与多 Run 协调走现有 Session/Run/Event，不再造部门、制度版本、组织账本。
6. **团队模式仅作背景记录，不是当前产品方向。** Cumora 的团队模型没有独立证据优于单 Agent（[daviddh.dev](https://blog.daviddh.dev/posts/cumora-makes-agent-coordination-the-product-not-a-chat-feature)），本地 harness 先把单机执行质量、隔离和安全审批做好。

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

## 2. Cumora 机制 × 本地 harness 取舍

| # | Cumora 机制 | 本地 harness 取舍 | 说明 | 状态 |
| --- | --- | --- | --- | --- |
| 1 | Computer 宿主 + 配对/心跳/短时凭据 | **不纳入** | 多主机/远程配对属于团队产品层；本地 harness 只需本机配置里的引擎探测结果 | 仅事实记录 |
| 2 | EngineAdapter 可插拔引擎 | **纳入 P1** | 保留旧 `ExternalAgentAdapter`，向上扩可选持久会话能力；provider key 只留本机 | P1 |
| 3 | 本地并发/限流/唤醒合并 | **纳入 P1（仅本地资源治理）** | 只做本机同时运行外部引擎的并发信号量、spawn 间隔、限流冷却、超时/取消；不做 daemon/心跳/wake stream | P1 小件 |
| 4 | 协调硬门禁（seen-cursor / 去重 HOLD / hold token / stall） | **不纳入** | 只在多 Agent 房间里有意义；本地 harness 没有房间消息面 | 仅事实记录 |
| 5 | Question / Approval / Secret 卡 | **纳入 P2** | 扩成本地 Card 协议：问答首答胜出；审批绑定 digest；秘密不进 DB/聊天/模型 | P2 |
| 6 | Coding Machines：worktree + commit + 外发审批 | **纳入 P2** | 本地 `CodingSession`：持久 worktree、每轮 commit、push/PR 审批钉 headSha、本地 GitHub 凭据 | P2 |

### 2.1 Computer（宿主）抽象：了解即可，不纳入本地 harness

**Cumora 一手事实（BYOA.md）：**

- 每个 Agent 必属于一个 Computer：内置 Cumora Cloud（`kind=cloud`，托管），或用户配对机器（`kind=local|vps`）。
- `computers` 表存设备凭据哈希（SHA-256）、`pair_token`、`available_engines`、`status/last_seen`、`daemon_version` 等。
- 配对流程：workspace pairing code → `POST /api/computers/pair` 得 `computerId/deviceToken`（存 `~/.cumora/computer.json`）→ daemon 每 60s 拉取 roster；每 Agent 只有 2h runtime JWT，且只在 daemon 内存；30s heartbeat，90s 无心跳离线、Agent 进入 sleeping；删除 Computer 会作废设备凭据及其派生 JWT。
- 管理端点包括 `GET/POST /api/computers`、`POST /api/computers/:id/repair`、`POST /api/computers/pairing-code/rotate`、`DELETE /api/computers/:id`、`POST /api/agents/:id/computer`。

**对本地 harness 的结论：不新增 `Computer` 对象、配对流程、心跳或远程主机表。**

- maharness 本地运行只需要「本机可用引擎/进程状态」：由 P1 的 `EngineAdapter.probe()` 在启动或配置时探测本机 CLI 与版本，会话/运行记录继续挂在现有 workspace / session / run 上。
- 不引入 `pair_token`、`deviceToken`、runtime JWT、heartbeat 这些跨机信任设施；C3 loopback MCP 的每父轮次随机凭据 + 终态撤销已经够本地外部引擎调用，不扩成远程 daemon 鉴权。
- 以后若真要做远程执行节点，再单独立项做安全边界，不在本次本地 harness 方案里预埋。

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

### 2.3 本地引擎并发与节流（只保留本地部分）

**Cumora 一手事实（BYOA.md / COORDINATION.md）：**

- 每 Agent 独立 SSE wake-stream（token A/B），收到 wake 后 debounce/coalesce（500ms 起）；turn 进行中合并成单个 pending rerun；DM/@/human 可 same-turn steering。
- 小脑 triage 先用本地小模型（haiku / gpt-5.4-mini）判断是否 `actionable=true`；human 相关永远 actionable；纯 agent 闲聊且无 claim 才抑制；并设确定性循环底线（claimed 20 条上限、unclaimed lapping、agent↔agent DM 每 8 条检查）。
- 每 Computer 并发上限：big-brain 默认 6、triage 默认 8；最小 spawn 间隔 500ms；限流时 `AdaptivePacer` 翻倍至 8s，连续 5 次正常后减半；per-agent 限流冷却 60s；steer 预算 8 次/64KB per turn；20s inbox 轮询兜底。
- 运行中状态 thinking/working（带 tool kind）20s 续报；`POST /runtime/runs` 60s heartbeat；用量上报 `/runtime/llm-calls` 进同一账本。

**本地 harness 只取「本机资源治理」这一小块：**

- maharness 已有 RunService 事件日志、SSE 断线补读、崩溃恢复、自动化触发与预算/账本；缺的是同一台机器同时拉起多个外部引擎时的并发上限和节流。
- P1 在 server 宿主层加一个**本地并发治理器**，只围绕本机外部引擎调用做：
  - 进程内并发信号量（外部引擎与模型调用分开计）、最小 spawn 间隔、限流冷却、调用超时与 AbortController；
  - 同一会话重复触发时沿用现有 Run 队列/补充消息语义，不引入 SSE wake-stream、多主机 roster 或 daemon 心跳；
  - 状态与用量沿用 maharness 现有 `RunRecord`/`ModelCallRecord` 账本，不另建 `llm_calls`。
- 不引入 Redis、不引入 daemon 进程、不做远程心跳；SQLite 写队列 + 进程内单写者足够本地运行。
- 小脑 triage、wake 合并、同轮 steering 仅作远期为本地多 Run 优化时的参考，当前不实现。

### 2.4 协调硬门禁：不纳入本地 harness

**Cumora 一手事实（COORDINATION.md / QUESTION_CARDS.md）：**

- 服务端 seen-cursor freshness preflight（Redis `cumora:seen:<agentId>:<convoId>`，TTL 10min；不是 inbox cursor）；`HELD` envelope exit 2，`--send-anyway` 可绕但必须持有 prior HELD 的 hold token（绑定 seq、turn 结束/ack/2min TTL 失效）。
- 发送事务内原子 verbatim-dup HOLD 不可绕过；核心原则：**任何绕过门禁的 flag 必须是对 server 已展示状态的确认，不能是客户端自由通行证**。
- 小脑 triage 纯门禁 + 确定性循环底线；HELD 预算 3 次后提示停下而非继续重读。
- stall 检测（5min–6h）→ classifier 分类 + Redis NX claim，每 stall 仅一人 nudge + 45min/5min 冷却 + 3 次 decline cap + classifier 503 时的窄确定性 fallback + 30min remembered no。
- `GLANCE_YIELD_RULES` 当前 5 条 shape-level 原则：识别 human 点名对象、按真实已发布状态回复、乐观发送由 server 安全网兜底 HELD 后重算重发、不重复并完成按任务项数计且成员缺席时顶上、不要为聊天游戏占 claim。并明确「人类意图优先于字面漏洞」「协调不是任务本身」。

**结论：当前不建 Team Room、不做这些门禁。** 这些规则都建立在「多个独立 Agent 在同一房间各自决策、互相抢话」的前提上；本地 harness 当前的执行单元是单个 Run 及其受控子任务，已有批准/预算/父子 run/副作用账本足以约束。若未来真的做本地多 Agent 协作，再单独立项并先做 A/B 评估，不在这份方案里预埋房间表或门禁状态机。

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
  - `push/pr/delete_branch` 只能由审批动作发起，`delete_branch` 永远逐次确认；若做「记住信任」，作用域不能超过 C2 的 workspace/session/agent + 当前本地 Git 凭据指纹；
  - GitHub token 本机安全存储，不进 SQLite、不写日志/轨迹、不暴露给模型 turn；
  - 先不做 Cumora 的 T3 Code MCP、DNS-pinned SSRF 网关和 12 个引擎的遥测适配；这些都是后续按需项。

## 3. 与 maharness 现有能力的对照（避免重复造轮子）

| 已有能力（2026-12-26 已完成） | 提交 | 可直接支撑的 Cumora 借鉴点 |
| --- | --- | --- |
| 体验复盘深引用证据包、自动化确认风险提示 | `4f977ed` | 卡片证据、自动化/外部触发风险提示、未答/待确认审计 |
| C2 外部代理写模式：隔离 worktree、diff/changeId/digest、待确认 apply、pending 校验、`external_agent` 证据与风险 | `6861360` | CodingSession 的隔离与审批基础；EngineAdapter 写模式落点 |
| C3 受控 loopback MCP：仅 `127.0.0.1`、每父轮次随机 `turnRef` + 凭据只存 SHA-256、只读/低副作用白名单、`spawn/wait/cancel` 子任务、祖先链与深度 2、写工具逐项审批默认拒绝、父轮次终态自动撤销、`MAHARNESS_MCP_LOOPBACK=1` 显式开启 | `df97c5b` | 本地外部引擎的「模型进程外持有凭据、通过 MCP 回桥调宿主能力」机制；EngineAdapter 的宿主工具面 |
| D SDK/Headless：`onApproval` typed 回调、`answerUserInput`、`maxTurns`、`budgetUsd/Tokens/Policy`、协议 fixture、交互 CLI | `3739d27` | Headless/EngineAdapter 的审批与用户输入协议；后续 Question/Secret 卡的统一入口 |

**现状诚实边界：**

- C3 的 loopback 凭据签发目前只提供 `getLoopbackBridge()`，尚未接入具体外部主 Agent 适配器/配置界面；凭据与子任务登记仅在进程内存；写工具未开放执行。
- C2 的 pending apply 是「确认后应用变更」，不是完整 Git 托管会话（还没有 push/PR/远端凭据/跨轮 commit 生命周期）。
- D 的 Headless CLI 是单轮/事件流客户端，不是常驻 daemon；没有心跳、wake 合并、引擎探测。
- 本项目运行在本地 Windows，无 Docker，不能直接复用 Cumora 面向 Linux/macOS 的 `bwrap`/FUSE/K8s 隔离；Windows 的隔离能力必须以真实可用机制（独立 worktree + 受限工具面 + 显式审批 + 宿主进程分离）为准，不能把「有 worktree」宣称为 OS 级沙箱。

## 4. 建议的分阶段路线（仅本地 Agent Harness）

### P1：本地 EngineAdapter v1 + 本地并发治理（最小可运行闭环）

**目标**：让 maharness 能在本机接上一个外部 CLI 引擎，并把现有的 C2/C3/D 拼成一条可运行的本地外部 Agent 闭环；不新增任何多主机/远程配对概念。

- 接口：定义可选能力的 `EngineAdapter`（兼容旧 `ExternalAgentAdapter`），保留本机引擎探测（命令是否存在、版本、支持能力），实现：
  1. 原生 maharness 引擎适配器（内部走现有 RunService/SDK）；
  2. 一个外部 CLI 引擎适配器（探测命令、one-shot/可选持久会话、超时/取消、错误分类）。
- 接线：外部父轮次开始时由 `startLoopbackBridge` 签发 turn 凭据，凭据只通过受控环境/文件交给本机引擎子进程；模型 prompt 和聊天记录不出现凭据。
- 本地资源治理：进程内并发信号量 + 最小 spawn 间隔 + 限流冷却 + AbortController 超时；不建 `Computer` 表、不做心跳/配对/远程主机管理。
- 验收：
  - fake engine 契约测试覆盖探测、运行、超时、取消、写模式 worktree、审批回调；
  - loopback 签发→调用只读工具→父轮次终态撤销全链路集成测试；
  - 不破坏 `npm run check:quality`、`npm test`、`npm run test:security`；
  - 所有新 API 走 `contracts/api.ts` 单一来源并重新生成 UI 契约（如涉及 UI/API）。

### P2：CodingSession v1 + Question/Secret 卡（把本地写任务做扎实）

**目标**：把 C2 的「一次性 worktree 写 + apply」升级成可持续的本地编码工作单元，同时把审批/问答/秘密入口统一成安全协议。

- CodingSession：
  - 每 session 持久 linked worktree（路径固定在 maharness 数据目录）；每轮宿主 commit；
  - 变更审阅沿用 C2 `changeId/digest`；`push` / `pr` / `delete_branch` 走审批卡并绑定 `headSha`；
  - GitHub 凭据本机保存（Windows 优先 DPAPI/凭据管理器或 ACL 限制文件），不出现在 SQLite/聊天/模型环境；
  - Windows 路径 junction/symlink 逃逸测试、`.git` 只读保护测试、过期审批拒绝测试。
- Cards：
  - 扩展 approval 事件/接口为通用 `Card`：`question`（≥2 选项、首答胜出、过期/提醒）、`approval`（绑定 changeId/digest）、`secret`（仅认证 UI 提交、宿主安全存储、模型只见引用）；
  - SDK/Headless 暴露统一 callback 与幂等键；保留原有 approval API 兼容。
- 验收：定向单测 + 安全回归 + UI 构建；若改 UI，按现有风格做真实浏览器验收；不抬高复杂度基线（必要时按 ADR 拆文件/登记）。

### 当前不做的候选（已移出本地 harness 路线）

- **Team Room / 多 Agent 房间 / 协调硬门禁 / 调度器**：这是 Cumora 作为团队产品的能力，不是本地 harness 当前必须项；未来若真要做，单独立项并先过本地 A/B 评估。
- **Computer 宿主表 / 远程配对 / heartbeat / runtime JWT / 多主机管理**：属于跨机执行层，移出范围。
- **Cloud K8s pod / Go FUSE / Postgres + Redis / Cloudflare Workers / Electron + 移动壳 / 邮件、日历、看板**：与本地 harness 核心无关，不搬。

### 明确延后 / 不做的清单

| Cumora 资产 | 建议 | 原因 |
| --- | --- | --- |
| Computer 宿主抽象、配对、心跳、runtime JWT、多主机端点 | 不做 | 超出本地 Agent Harness 范围；本机只需引擎探测与本机并发治理 |
| Team Room、seen-cursor / 去重 HOLD / hold token / stall 单飞 | 不做 | 只在多 Agent 房间协作中有意义；当前没有房间消息面，单 Run 已有审批/预算/副作用账本约束 |
| Postgres + Redis + outbox + 无状态多副本 | 不搬 | maharness 本地 SQLite 单写者足够；无 Docker、优先自包含 |
| 每 Agent K8s pod + Go FUSE | 不搬 | 本地 Windows 不适用；当前单机进程隔离 + worktree 更现实 |
| Cloudflare email-gate/r2-gate、Resend、APNs/FCM | 不搬 | 与本地 harness 无关，增加外部依赖 |
| Electron / PWA / iOS / Android / 管理台全套前端 | 不搬 | maharness 已有自己的 UI 与信息架构，不重做聊天 App |
| 邮件/看板/日历/社交式 Agent 聊天 | 不做 | 不扩产品面，保持本地 harness 聚焦 |
| T3 Code MCP 注册中心、DNS-pinned SSRF 网关 | 延后 | 需要真实的远程 MCP 使用场景与密钥管理需求后再做 |
| AI 劳动组织/社会运行层 | 不做 | 2026-12-05 已审计下线，避免走回头路 |

## 5. 「缝合」代码/思路的具体边界

### 5.1 先借思路、再借代码

- Cumora 是 MIT 许可，理论上允许复用代码（保留版权与许可声明即可），但它的服务端实现与 Postgres/Redis/K8s 强耦合，**直接复制移植的成本高于按 maharness 架构重写**。
- 适合「借代码/算法」的候选（仍需逐个读源码确认依赖与测试）：
  - `AdaptivePacer`、信号量、spawn 间隔与冷却逻辑（只用于本机并发治理）；
  - worktree Git 隔离、引用校验、外发审批状态机；
  - `EngineAdapter` 能力边界与 `probe/classify` 设计；
  - question/approval/secret 卡的状态机与幂等语义。
- 适合只「借思路」的部分：
  - 本地引擎进程的超时、取消、错误分类与失败诊断字段；
  - 外部引擎 provider key/登录态只留本机、不进 server/DB/prompt 的边界；
  - 变更审批绑定精确 headSha/digest、过期即失败的产品语义。
- 不纳入本地 harness 的部分：Computer 配对/心跳/短时 JWT、SSE wake-stream、Team Room 协调门禁、stall 单飞 claim、`GLANCE_YIELD_RULES` 等团队房间机制（仅事实记录，不实现）。
- 不直接借用的部分：UI 组件与视觉资产、Cumora 的品牌/角色设定、与 Cloudflare/K8s/Postgres 绑定的服务端路由与迁移。

### 5.2 合入 maharness 的工程约束

- 新机制按层次落位：`CodingSession` 与本地并发治理属于 `server/` 宿主服务；`EngineAdapter` 接口与外部适配器归 `core/subagent/external/` 或 SDK 边界；不把业务逻辑塞进 `kernel/`（见 ADR 0006 / `check:boundaries`）。
- 任何新契约先进 `contracts/api.ts`，用 `node scripts/check-contracts.mjs --write` 生成 UI 契约，跑 `check:contracts`。
- 复杂度基线只降不升（文件 400 行/函数 60 行/圈复杂度 15/导出 12）；新增模块先拆小，若确需增基线，按 ADR 流程说明理由。
- 安全回归必须覆盖：`127.0.0.1` 监听、凭据哈希存储与撤销、审批过期/伪造、路径逃逸/符号链接、秘密不进 DB/日志、外部引擎 provider key 不泄露。
- 许可证合规：若复制任何 Cumora 代码片段，在文件头保留原版权与 MIT 声明，并在仓库 `NOTICE`/文档中注明来源 URL、commit 与日期。

## 6. 风险与诚实边界

1. **Windows 隔离弱于 Linux/macOS**：Cumora 的 secure default 依赖 Claude Code/Codex 的受限模式与 `bubblewrap`/`socat`（Linux/WSL2）；原生 Windows Claude 只有 `CUMORA_BYOA_ALLOW_UNSANDBOXED=1` 兼容退出阀。maharness 在 Windows 上必须把「兼容模式」写明，用 worktree + 审批 + 工具白名单兜底，不宣称 OS 级沙箱。
2. **范围蔓延风险（本次已发生并纠正）**：Cumora 是完整团队产品，不是可整体嵌入的 SDK；初版把 Computer 多主机/团队房间误当成了 P1/P3。后续只按本地 P1→P2 吸收；凡是「远程主机、配对、心跳、房间、团队调度」的新增建议，一律先问是否属于本地 harness，否则不做。
3. **本地并发/成本风险**：同一台机器同时跑多个外部引擎会放大 token 消耗与进程资源占用；并发信号量、spawn 间隔、限流冷却、预算/审批/副作用账本必须继续走服务端强制，不靠 prompt 约束。
4. **外部引擎能力不齐**：本地 CLI 是否支持非交互、持久会话、取消和用量回报各不相同；EngineAdapter 必须显式声明 `unsupported`，不能静默降级，写模式仍必须走 C2 隔离 worktree + 待确认 apply。
5. **团队能力并非禁止研究，但不在当前路线**：若未来真的需要多 Agent 协作，应单独立项并先过本地 A/B 评估，本次不预埋房间表、门禁状态机或调度 daemon。

## 7. 验证与下一步

- 本轮已完成：接手收尾 B / C2 / D / C3（提交 `4f977ed`、`6861360`、`3739d27`、`df97c5b`）；最终全量复验捕获并修复 C3 loopback 直连 core 的分层违例（新增 `server/host/adapters/mcp.ts`，并把 `server/tests/boundary.spec.ts` 纳入 `check:boundaries`）。本报告已按「本地 Agent Harness」范围修订并与 `HANDOFF.md` / `plan/handover-2026-12-26.md` / `plan/openbitfun-borrow-plan-2026-12-20.md` 同步。
- **P1 已落地（2026-12-26）**：本地 `EngineAdapter v1` + 本地并发/节流治理 + 本地引擎设置闭环。
  - 核心：`core/subagent/external/types.ts` 扩展 `EngineAdapter`（`engineVersion: 1`、`maxConcurrency`、`sessionResume`、`probe()`、`status()`）与 `rate_limited` / `engine_busy` 失败码、`queueWaitMs` / `retryAfterMs`；新增 `LocalEngineScheduler`（并发上限、最小启动间隔、FIFO 排队上限、取消排队、429/Retry-After 冷却，`EngineQueueError`）、`local-engine-utils.ts`（仅读探测 PATH/PATHEX、`Retry-After` 解析、非零退出分类）与 `LocalEngineRuntime`（配置变化才重建适配器，保留未变引擎的 scheduler/会话状态）；`process-adapter.ts` 重写为 `JsonlExternalAgentAdapter implements EngineAdapter`，保留原 JSONL 解析、隔离环境、Windows taskkill/进程组终止与隔离 worktree 写模式；`sessionResume` 采用按 workspace 记住并透传 `sessionId` 的 CLI 续接，交互式 `steer/stop` 留给 P2。
  - 配置与接口：`externalAgents` 经 `normalizeExternalAgentConfigs` 校验/夹紧（最多 32 个，坏项与重复 id 跳过并返回错误列表，默认关闭）；新增 `service:local-engines` 宿主服务与 `GET/PUT /api/local-engines`、`POST /api/local-engines/probe`（revision 乐观并发，409/400/503 语义明确）；`contracts/api.ts` 增加本地引擎 wire 类型并重新生成 UI 契约；`externalAgents` 热更新时重建 runtime 并撤销/重挂 `run_external_agent` 与 `apply_external_changes`。
  - 界面：设置 → 模型页签新增「本地引擎」管理区（`LocalEnginesSection` + 卡片/表单/编辑器 hooks），支持新增/编辑/删除、测试命令、启停、写模式与连续会话开关，并展示运行中、排队、冷却、最近失败与最近耗时；同时修复技能市场在异常响应下 `items` 缺失导致页面崩溃的防御问题。
  - 验收：本地引擎核心 9 例 + 既有外部代理 11 例（定向 **20 passed**）、服务端 local-engines **5 passed**、UI local-engines **3 passed**；后端全量 **2146 例（2144 passed / 2 skipped / 0 failed）**、`npm run test:security` **422/422**、UI 单测 **43 文件 / 186 例**、`ui:typecheck` / `ui:build` 通过、`settings-redesign.spec.ts` **10 passed**、`npm run check:quality` EXIT=0（边界 7/7）。
- 下一步进入 **P2：`CodingSession v1` + Question/Approval/Secret 卡**（尚未开始）；**不做 Computer 多主机/Team Room/P3**。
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