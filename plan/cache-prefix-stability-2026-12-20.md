# Maharness Prompt 前缀稳定工程方案（缓存命中修复）

> 日期：2026-12-20
> 定位：`plan/cache-optimization-2026-12-19.md` 的续篇与纠偏。12-19 基线解决的是"缓存字段怎么发、账怎么记、成本怎么算"；本方案解决"发出去的前缀为什么每轮都在变"。
> 范围：`web-agent` 的上下文装配、工具面（catalog）、压缩调用、缓存身份（routing key / epoch）、Anthropic 断点、请求契约测试与文档。
> 关联对照：OpenBitFun 的 `docs/architecture/cache-friendly-message-structure.md`、`docs/architecture/model-request-cache-reuse.md`（下称"OpenBitFun 缓存契约"）。

---

## 一、结论与目标

### 1.1 当前判断

12-19 基线完成后，**计量层（usage 归一 / L3 账本 / 真实成本 / 降级记忆 / 显式资源）已经成熟**；但命中率瓶颈已经转移到**请求装配层**：

- `server/routes/index.ts` 每 Run 重建 `[systemPrompt, runtimeClockContext, ...persona, ...rules, authorization, ...history]`，其中时钟（秒级）与按 `objective`/工具面激活的 persona 都插在历史之前 → 新 Run 第一个请求从第 2 条消息起前缀全断。
- `manage_tools` 的 `enable/release` 在运行中原地改写 `toolDefs`；tools schema 位于请求最前段 → 每次加载/释放工具都把整段多轮缓存清零。
- LLM 压缩是 `[system: SUMMARIZE_PROMPT, user: 转写文本]` 的独立新请求，不复用当前前缀，也不带 tools / reasoning 设置 / cachePlan。
- `prompt_cache_key` 把前缀指纹哈希进去，前缀一变 key 就变（粘性路由与共享前缀亲和同时丢）；epoch 只存在内存里，子代理与父会话共用 sessionId 会污染 epoch。
- Anthropic 显式断点只有"最后消息 + 最后工具 + system"，缺倒数第二条消息的回看锚点，也未跳过 thinking 块。

12-19 基线第十二节风险表已经写了"动态内容只追加尾部"，但装配层没有落实。本方案按真实代码证据纠正这个偏差，并把规则固化成可测契约。

### 1.2 目标（验收口径）

1. **跨 Run 前缀延续**：同一会话连续两个 Run（间隔 >1 秒、同一模型/模式、规则与授权未变、objective 不同），第 2 个 Run 的首个模型请求与第 1 个 Run 最后一次请求的"稳定前缀"（system + tools + 稳定上下文 + 截至上一条 user/assistant/tool 历史）**逐字节一致**。
2. **工具面不随启停变化**：catalog 模式下 `manage_tools enable/release` 不改变 `tools` payload（名称、顺序、schema 全等）。
3. **压缩请求吃到自己前缀**：压缩调用与主请求同 model、同 tools、同 reasoningEffort，消息为"主请求前缀（截至压缩切点）+ 尾部一条压缩指令"；usage 按真实缓存价入账。
4. **身份稳定**：`prompt_cache_key` / 显式资源 scope key 只跟会话谱系（lineage）与 provider/model 走，不跟前缀指纹走；指纹只用于诊断与 epoch。
5. **回归守护**：上述约束全部有请求契约测试（byte/结构断言）与定向单测，`npm run check:quality` 全绿。

说明：验收以确定性契约测试为主；真实供应商命中率用 `npm run smoke:cache` / 统计页 reported 口径记录改造前后对照，不拍脑袋设"必须 90%"之类的硬指标（新增消息与新输出本来就要 prefill）。

### 1.3 非目标

- 不改 12-19 的 L1/L2/L3 账本口径、usage 归一、pricing、预算结算与 400 降级机制。
- 不加数据库迁移、不做会话分支 UI、不自动预热、不引入 prompt cache 落盘文件（lineage 先用现有 `sessionId` 派生）。
- 不重写 Rust、不改供应商画像，除 Anthropic 显式断点位置与 routing key 公式外不调整请求字段。
- 不追求"零重算"：压缩、history_edit、规则/模式变化、模型切换属于显式失效点，允许重建并记录 changeReason。

---

## 二、问题清单与代码证据

| 编号 | 级别 | 缺陷 | 证据（当前代码） | 后果 | 里程碑 |
|---|---|---|---|---|---|
| P0-1 | P0 | 运行时时钟（秒级、role=system）排在 system prompt 之后、历史之前 | `server/routes/index.ts:224-239`；`server/runtime-context.ts:4-35`；`core/chat/agent-support.ts:55-78`；`core/chat/agent-model-attempt.ts:93-105`（system 参与指纹） | 每个新 Run 第 2 条消息起前缀断裂；system 指纹/anchor 每秒抖动；历史区 KV 全 miss | M1 |
| P0-2 | P0 | 按 objective 关键词/工具面激活的 persona 插在历史前；工具面变化时 `injectToolContext` 再把新激活 persona 追加进 history | `server/routes/index.ts:193,221-240`；`core/chat/persona-context.ts:21-55`；`core/chat/persona-activation.ts:103-116`；`core/chat/history-edit.ts:265-278`；`core/chat/agent-context.ts:99` | 每问激活集合不同 → 前缀断；运行中补注入改写/追加，跨 Run 布局不一致 | M1 |
| P0-3 | P0 | 工具 schema 运行中原地改写：`enable/release` splice `active`；每轮 `refreshToolCatalog` 重建 | `kernel/tool-discovery.ts:213-238,285-302`；`core/chat/agent.ts:598-606` | tools 在请求最前段，一变全断；长任务中多轮缓存反复清零 | M2 |
| P0-4 | P0 | 压缩是 detached 请求：新 system + 文本转写，无 tools / reasoningEffort / cachePlan / settleUsage | `core/chat/compact.ts:216-278` | 压缩输入 0 前缀复用；计费只有 `estimateCost` 粗估；丢失工具调用结构 | M3 |
| P1-1 | P1 | routing key = hash(provider\|model\|sessionKey\|fingerprint)；epoch 仅内存；子代理与父共享 sessionId | `core/chat/cache/policy.ts:84-86,232-237`；`core/chat/agent-model-attempt.ts:106-113`；`core/chat/cache/prefix.ts:113-142`；`server/run/delegate.ts:27-64` | 前缀变 → `prompt_cache_key` 变，共享前缀的路由亲和也丢；子代理污染父会话 epoch | M1 |
| P1-2 | P1 | Anthropic 显式断点缺倒数第二条消息回看锚点；未跳过 thinking/空块 | `core/chat/anthropic-cache.ts:31-52` | 单轮追加很多 block（大工具结果批）时可能超出 20-block 回看窗口，前一断点命不中 | M1 |
| P1-3 | P1 | 压缩后只有 overflow 分支设置了 `cacheChangeHint='compaction'` | `core/chat/agent-model-attempt.ts:308`；`core/chat/agent-context.ts:110-122`；`core/chat/agent-model-budget.ts:31-40` | 预算内压缩的 epoch 归因退化成 `prefix-change`，统计洞察失真 | M3 |
| P2-1 | P2 | 无会话分支 / `/btw` / `fork_context` 前缀复用；子代理冷启动 | `server/run/delegate.ts`（buildChild 只传 instructions） | 派生任务全价重算；本期只预留 lineage，不改行为 | M4/P2 |

附带确认（改造时要守住，不要回退）：工具按码点排序、`canonicalTools` 指纹、`syncHistory` 让 DB 成为发送序列镜像、`withMeter` 只进发送副本、最后一轮保留 tools 用 `toolChoice:'none'`、`modelHistoryOf` 过滤已注入上下文。

---

## 三、设计原则：三层前缀模型

| 层 | 内容 | 稳定性要求 | 落库/checkpoint |
|---|---|---|---|
| **StableHead** | system prompt、tools schema、稳定上下文（常驻 persona、rules segments、authorization） | 同会话内逐字节稳定；只在显式事件（模式/角色/规则/授权/模型变化）时改变，并写 changeReason | system prompt / contextMessages 不入库；由每 Run 确定性重建，重建结果必须同字节 |
| **AppendOnlyHistory** | user / assistant（含 tool_calls）/ tool / 摘要 / 插件观察 | 只追加；DB 镜像；重写仅限压缩、history_edit、中断修复，且必须显式标记 epoch | 入库（checkpoint + onHistorySync） |
| **EphemeralTail** | 当前时间、本轮激活 persona 规则、meter、能力目录 diff、错误提示/观察类 reminder | 每次请求新算，只进发送副本；不写 history、不写 checkpoint、不参与 L1 key（时钟源除外） | 不入库 |

**开发者守则（写进 `docs/缓存体系设计.md`，后续评审引用）：**

1. 任何每轮会变的信息只能进 EphemeralTail；不进 `contextMessages`，更不能用 `role: 'system'` 插在历史之后（DeepSeek 等模板会把 system 提到最前，等于重写头部）。
2. 历史开始后不插入 `system` 角色；尾部提醒用 `user` 角色 + `context` 标签（`scope:'runtime', retention:'ephemeral', trust:'core'`）。
3. 会话内 tools payload 冻结；能力启停走稳定网关 + 目录/service 提示。
4. 会话派生请求（压缩、建议、标题）复用当前前缀，保持同 model / tools / reasoningEffort；在尾部追加一条指令；结束后显式失效并重建。
5. `prompt_cache_key` 用 lineage，不用 fingerprint；fingerprint / epoch 只做诊断与统计归因。
6. 跨 Run 组装必须尽量是上 Run 发送序列的纯超集：任何在头部重建的动态上下文都会破坏 `syncHistory` 建立的"DB=发送序列镜像"。
7. 任何前缀破坏必须有 `changeReason` + trace 证据；禁止静默改写已发送前缀。
8. 所有前缀契约都要有测试：确定性断言优先于真实供应商 smoke。

---

## 四、详细改造方案

### 4.1 M0：先写失败用例（红）

在改代码前新增契约测试 `core/chat/tests/prefix-stability.spec.ts`（或 server 级，视现有测试夹具而定）：

- 构造一个会话，用可控时钟（注入 `nowProvider` 或直接传入时间）顺序发起两次 Run：
  - Run1：objective="帮我搜一下资料"（触发 search-rules 等条件 persona），时钟 T1；
  - Run2：objective="写个排序函数"（不触发同一批 persona），时钟 T1+90s。
- 捕获两次 Run 的 `buildSendHistory()` / 实际 provider 请求体：
  - 断言 Run2 首个请求在 `contextMessages` 之后、到上一条 user 消息为止，与 Run1 末次请求逐字节一致；
  - 断言 `runtime-clock` 不在 `history` / `contextMessages` / checkpoint 里；
  - 断言路由 key 不随 fingerprint 变化。
- 现状预测：第一条断言失败（第 2 条消息即时钟），作为 M1 的红灯基线。

再加 `tools payload` 断言（M2 红灯）：`manage_tools enable/disable` 前后 `tools` 数组 JSON 序列化完全相等。

### 4.2 M1-A：EphemeralTail 机制与时钟迁移

**接口（`kernel/loop.ts`）：**

```ts
export interface EphemeralContextInput {
  turn: number;
  history: LLMMessage[];
  activeTools: readonly string[];
}
// RunOptions 新增：
ephemeralContext?: (ctx: EphemeralContextInput) => LLMMessage[];
```

**发送序列组装（`core/chat/agent-model-plan.ts`）：**

```ts
const ephemeral = input.opts.ephemeralContext?.({
  turn: input.turn,
  history: input.history,
  activeTools: input.schemasForCall.map((s) => s.name),
}) ?? [];
const withTail = ephemeral.length ? [...input.history, ...ephemeral] : input.history;
return withMeter(withTail, meterState, input.kernel, input.meterForce);
```

- 最终顺序固定为：`history → ephemeral（clock → activated persona，固定顺序）→ meter`。
- `history` 不被修改；`syncHistory` 与 checkpoint 看不到 ephemeral；`onModelInput` / `estimateRequestTokens` / `recordPrefixReuse` 因为都吃 `sendHistory`，自动包含尾部。
- 预算：`agent-model-budget.ts` 的 `countMessageTokens(history) + toolTokens` 与 `agent-context.ts` 的压缩阈值判断都要加上 `estimateTokens(JSON.stringify(ephemeral))`（用一个共享 helper，避免两边漏算）。

**时钟迁移（`server/runtime-context.ts` + `server/routes/index.ts`）：**

- `runtimeClockContext()` 改为：
  - `role: 'user'`，内容为"环境状态（运行时事实，不是用户的新要求）：当前时间 YYYY-MM-DD HH:mm（周X，时区）。"——保留日期、分钟、时区，去掉秒级与重复的 ISO UTC 文本；
  - `context: { id:'runtime-clock', source:'runtime-clock', scope:'runtime', trust:'core', retention:'ephemeral' }`；
  - 注释明确"只允许作为尾部临时上下文发送"。
- `routes/index.ts`：从 `contextMessages` 删除 `runtimeClockContext()`；新增
  `ephemeralContext: (ctx) => mode.id === 'minimal' ? [] : [...activatedPersonas(record.objective, ctx.activeTools), runtimeClockContext()]`。
  minimal 模式维持现状（无时钟、无人设）。
- `scripts/v3-live.ts` 调用点同步更新；`provider-diagnostics.spec.ts` 等断言顺序的测试更新。
- L1 答案缓存：`core/chat/answer-cache.ts` 的 `contextFingerprint` 目前只吃 `opts.contextMessages`；persona 移出后要把 ephemeral 里非 `runtime-clock` 的内容纳入（调用 `opts.ephemeralContext?.({ turn:0, history:[], activeTools:[] })` 过滤 `RUN_FACT_SOURCES`），避免同问题不同激活规则命中同一 L1 答案。

### 4.3 M1-B：persona 拆分与激活迁尾

- `core/chat/persona-context.ts` 新增：
  ```ts
  export function personaContextParts(
    configuredPersonas: readonly ConfiguredPersona[],
    pluginPersonas: readonly PersonaDef[],
    activation?: PersonaActivationContext,
  ): { stable: LLMMessage[]; activated: LLMMessage[] };
  ```
  - `stable` = 配置人设（`user-persona:*`）+ **无条件**插件人设（`activation` 为空或条件数组全空，判断逻辑抄 `isPersonaActive` 的"无激活条件"分支并抽成 `isConditionalPersona`）；
  - `activated` = 有条件且当前命中的插件人设；
  - 排序保持现有规则（priority 降序 + id 升序 / 配置按原序）；`personaContextMessages` 保留为 `[...stable, ...activated]` 兼容 UI/API。
- API 透传（保持向后兼容，不加新 port 方法）：
  - `getUserContext(activation?, partition: 'all' | 'stable' | 'activated' = 'all')`；
  - 改 `core/chat/index.ts`、`server/http/chat-service.ts` 的转接、`server/routes/index.ts` 的 `PersonaContextSource` 类型；`run-harness-profile.spec.ts` 的 stub 不用改（第二参数可选）。
- `routes/index.ts`：
  - `contextMessages` = `[...stablePersonas, ...rules.segments, authorizationContext]`（stable 顺序固定）；
  - `activatedPersonas` 放进 `ephemeralContext`（用 `ctx.activeTools` 实时重算，这样运行中工具面变化只需更新尾部提醒，不再改 history）；
  - 删除 `toolContext: ... readPersonaContext(...)` 传参；`RunOptions.toolContext` 字段保留但标记 deprecated，`agent-context.ts:99` 的 `injectToolContext` 调用只在插件显式提供 `toolContext` 时生效（内置路由不再走）；
  - `ruleResolution` / `personaRuleDescriptor` 仍用全量 `userContext` 生成（审计/run 元数据不变）。
- `history-edit.ts` 的 `injectToolContext` 导出保留（插件兼容），不再被内置 persona 使用；`persona-runtime.spec.ts` 的"enable 后补注入一次"用例改为"enable 后尾部出现激活规则且 history 不变"。

### 4.4 M1-C：谱系化 routing key 与 epoch

- `kernel/loop.ts`：`RunOptions` 新增 `promptCacheLineage?: string`。
- 取谱系：`agent-model-attempt.ts` 中 `const lineage = ctx.opts.promptCacheLineage ?? ctx.opts.sessionId ?? ctx.traceId;`
  - 子代理：在子 Run 组装 RunOptions 的地方（`server/run/` 中 `buildChild` 之后的 options 构造处，grep `sessionId: parent.sessionId` / `record.sessionId`）设置 `promptCacheLineage: `${lineageOf(parent)}:sub:${childId}``，让子代理不污染父会话 epoch、且有独立 routing key；`sessionId` 透传保持不变（工具上下文仍用它）。
  - 恢复：同一 sessionId 自然得到同一 lineage；不需要数据库列。
- `core/chat/cache/policy.ts`：
  - `BuildCachePlanInput` 增加 `lineage?: string`（缺省回退 `sessionKey`）；
  - `routingKeyFor(input: { providerId; model; lineage })` → `mh_${sha256(providerId|model|lineage).slice(0,32)}`；
  - `plan.promptCacheKey` 与 `plan.explicitScopeKey` 都用新的 lineage key；`plan.routeLineage = lineage`（`CacheRequestPlan` / `ChatCachePlan` 加字段，Trace 可读）；
  - 部署提示：公式变更会导致升级后第一次请求冷启动一次，属预期。
- `core/chat/cache/prefix.ts`：
  - `CacheEpochTracker.observe` 增加 `lineage` 入参；内部 Map key 用 `lineage`（而不是 sessionKey）；`LastObservation` 增加 `components?: { system?: string; tools?: string; context?: string; anchor?: string }`（见 M4 归因）；epoch hash 包含 routeKey + fingerprint（保持"同一前缀同 epoch"语义即可）。
  - `agent-model-attempt.ts` 把 `lineage`、以及 `system/tools/anchor` 分组哈希传进 observe。
- 注意：`cachePlanForAttempt` 里传给 `buildCachePlan` 的 `sessionKey` 仍可保留用于统计口径，但路由与显式资源只用 lineage。

### 4.5 M1-D：Anthropic 显式断点补全

`core/chat/anthropic-cache.ts`：

- 新增 `lastCacheableBlockIndex(content: ContentBlock[]): number`：跳过 `type === 'thinking' | 'redacted_thinking'`、纯空白 text、空 tool_result；字符串内容先转 `[{ type:'text', text, cache_control? }]` 再判断。
- 断点分配（预算默认 4，按 `plan.breakpoints` 收紧），优先级：
  1. 最后一条消息的最后一个可缓存块（最后消息没有可缓存块则向上找，最多回退 1 条）；
  2. 最后一个 tool（`tools.at(-1)`）；
  3. system 最后一个块（字符串需转 block 数组）；
  4. **倒数第二条消息**（与第 1 个断点不同消息）的最后一个可缓存块——回看锚点。
- `breakpoints=2` 时仍为"最后消息 + 最后工具"，不改变现有降级行为；`top-level` 模式不受影响。
- 新增/扩展 `core/chat/tests/anthropic-cache.spec.ts`：4 断点全量、`breakpoints=2`、skip thinking、最后消息为空时回退、最后两条为同一消息不重复打标。

### 4.6 M2：工具面冻结（schema-stable catalog + call 网关）

**目标**：catalog 大目录模式下，`tools` payload 在会话内恒定 = `首轮默认面 + manage_tools + 静态工具（recall_tool_result/search_history/read_history）`；`enable/release`、恢复的 `restoredEnabledTools`、运行中新出现的插件/MCP 工具都**不**改动 payload。

**4.6.1 `kernel/tool-discovery.ts` 重构 catalog state**

- 把现在的"用 `active` 数组本身当状态"改为显式状态（可仍用 `states: WeakMap<active, CatalogState>` 承载，减少函数签名改动）：
  ```ts
  interface CatalogState {
    enabled: Set<string>;       // 通过 enable 或 initial/restored 激活的可调用名
    released: Set<string>;      // 被 release 的名字
    selectedCapabilities: Set<string>;
  }
  ```
- `createToolCatalog(authorized, initialEnabled, budget, released)`：
  - 返回的 `active` 只由"默认面（`discovery.initial ?? DEFAULT_SURFACE`）+ manage_tools + 预算内初始项"组成，**不再**把 `enabled` 名单里的非初始工具 push 进 `active`；
  - `initialEnabled` / restored 的 enabled 只写进 `state.enabled`；
  - `enable`: 校验存在且授权后 `state.enabled.add(name)`（能力展开为多个工具名），不 `active.push`/不 sort；
  - `release`: `state.enabled.delete(name)` + `state.released.add(name)`；不 `active.splice`；
  - `refreshToolCatalog`: 若没有新的 `initial` 变化且 `active` 名单未变，直接 no-op；不再包一层"执行后 splice active"的 handler；
  - 小目录模式（所有工具都装得下、压根没有 `manage_tools`）保持现状：全量工具直接在 payload，无动态启停。
- 导出 `catalogToolEnabled(active: readonly ToolDef[], name: string): boolean`（读 WeakMap 的 `state.enabled` 且未 released），供 preflight/core 使用。

**4.6.2 `manage_tools` 新增 `call` 动作**

- schema：`action` enum 增 `'call'`；新增 `name: string`、`arguments: object`；描述改成：
  "search 查找已授权工具与能力；enable 标记可用（不改变工具面）；call 调用已启用工具（arguments 为该工具参数对象）；release 取消可用。不能扩大权限。"
- `enable` 返回 `{ enabled, note: '已启用；使用 manage_tools({action:"call",name,arguments}) 调用；参数契约可 search details:true 查看' }`；`release` 后 `call` 返回 `TOOL_NOT_ENABLED` 错误（不可重试，提示先 enable）。
- `call` 的 handler 只做参数形状校验（`name` 必须是非空字符串、`arguments` 必须是对象），返回 `{ ok:false, error:'请通过工具调用执行…' }` 的兜底不会走到——**实际调用在 preflight 层解包成目标工具的原生调用**（见 4.6.3）。
- `search` 的 `enabled` 字段读 `state.enabled`；`details:true` 仍返回完整参数契约与本工具的 `usage` 示例。

**4.6.3 执行链路解包（保持审批/账本/权限不绕过）**

- `core/chat/agent-tool-preflight.ts::resolveTool`：
  - 解析参数后若 `tc.function.name === 'manage_tools' && args.action === 'call'`：
    - `args.name` 必须在 `input.issuedAuthorizedTools` 中存在，且 `catalogToolEnabled(input.issuedTools, args.name)` 为真；
    - 解包为 `effectiveTool = target`、`effectiveArgs = args.arguments`；保留原 `tc`（历史里仍是 manage_tools 调用与对应 tool_call_id）；
    - `resultId` 仍由 `tc.id/runId` 派生；`toolJournal.start` 用目标工具名与副作用标签；`tool_start/tool_result` 事件用目标名（或带 `via:'manage_tools.call'` 字段）便于 UI 显示；
    - 参数校验错误文案追加一句"请检查 manage_tools call 的 arguments 是否匹配目标工具参数契约"。
  - `permissionDenied`：对解包调用，跳过"`opts.resolveTools()` 当前活跃名单必须包含该工具"这一条（目标不在 `active` payload 是常态），改为"必须在 `issuedAuthorizedTools` 且 catalog enabled"；其余 `principalRole` / `admin` 检查原样执行。
  - 审批、副作用账本、只读限制、超时、结果回填全部复用现有路径（它们拿到的就是目标 `ToolDef` 与目标 args）。
- `core/chat/agent.ts`：
  - 去掉每轮无条件 `refreshToolCatalog`：仅当 `opts.capabilityRevision?.()` 变化（或 `resolveTools()` 返回的授权集合 hash 变化）时刷新；刷新只更新"授权表 + 目录搜索可见性"，不改变 active payload；若出现新授权工具，可选地在 ephemeral tail 追加一条 `capability-diff` 提示（列出新增可用名），不注入 schema。
  - 恢复：`restoredEnabledTools/restoredReleasedTools` 传入 `createToolCatalog` 的 state；不再把 enabled 工具塞回 payload。
  - 检查 `toolDefs` 传给 `callModel` 的数组在整轮内是同一引用/同一内容（可用冻结副本 + 单测断言）。
- `core/chat/agent-context.ts` / preflight 对"未加载工具直接调用"的报错：仍走 `TOOL_NOT_FOUND`；若是已授权但未 enabled 的工具名，错误信息提示"该工具存在但未启用，请先 manage_tools enable 再用 call 调用"（可另附 search 建议）。

**4.6.4 测试与文档**

- 重写/新增 `kernel/tests/tool-discovery.spec.ts` 相关用例：
  - enable/release/call 不改 `active` 的 names/order/JSON 序列化；
  - restored enabled 不进 payload 但 `catalogToolEnabled` 为真；
  - released 后不可 call；
  - 小目录模式行为不变。
- 新增 `core/chat/tests/tool-gateway.spec.ts`：解包后的参数校验、审批流、effect journal key 用目标工具、readonly 拒绝写工具、未授权/未启用拒绝、历史里 assistant 仍是 manage_tools；
- 更新 `core/chat/tests/persona-runtime.spec.ts`（配合 M1-B）、`docs/CAPABILITY-BUDGET.md`、`docs/RUNTIME-V2.md`、`docs/ARCHITECTURE.md` 的能力目录说明；同步检查内置提示词/persona 里"enable 后直接调用"的措辞。
- 回归：`npm run test:security`、evals（`evals/loop/harness.ts` 只看是否调用 manage_tools，预期不受影响）。

### 4.7 M3：压缩请求复用前缀

**目标**：预算内压缩与 overflow 压缩都改为"同前缀请求 + 尾插压缩指令"，失败自动回退现有 detached 摘要。

**接口：**

- `kernel/loop.ts` 的 `compactFn` 增加可选第 5 参数：
  ```ts
  export interface CompactRequestContext {
    systemPrompt: string;
    tools: ToolDef[];
    reasoningEffort?: RunOptions['reasoningEffort'];
    sessionId?: string;
    promptCacheLineage?: string;
  }
  compactFn?: (history, maxTokens, signal?, onUsage?, request?: CompactRequestContext) => Promise<LLMMessage[]>;
  ```
- 三个调用点（`agent-context.ts:110`、`agent-model-budget.ts:32`、`agent-model-attempt.ts:298`）透传：`systemPrompt`、传给该轮模型的 `toolDefs`（或 `schemas` 对应的 `ToolDef` 列表）、`opts.reasoningEffort`、`opts.sessionId`、lineage。`compactBeforeCall` 现有入参加 `systemPrompt`、`toolDefs`/`reasoningEffort`。
- `routes/index.ts` 的 `compactFn` 包装把 `request` 透传进 `chat.compactHistory(..., opts)`；`CompactOptions` 增加 `reusePrefix?: CompactRequestContext`。
- 压缩的 cachePlan：把 `core/chat/agent-model-attempt.ts` 里 `cachePlanForAttempt` 的纯构造部分抽成 `buildAttemptCachePlan({ kernel, provider, model, lineage, messages, tools, sessionKey, observe?: boolean })`：
  - 压缩调用用 `messages = [...prefixMessages, instruction]`、同 tools 生成 plan；`observe:false` 不写 `CacheEpochTracker`（避免压缩请求把主会话 epoch 指纹推进）；
  - `settleUsage` 复用 `usageSettlerFor(provider, model, plan)`，压缩 usage 按真实缓存价结算并通过 `onUsage` 进入 meter / run 成本。

**`compactHistory`（`core/chat/compact.ts`）行为：**

1. 继续按现有逻辑计算 `compressibleFrom / cut / compressible / kept / summaryIdx`（不改切点算法与保护规则）。
2. 若 `opts.provider && opts.model && opts.reusePrefix` 且 `compressible.length >= 2`：
   - `prefixMessages = history.slice(0, cut)`（已含头部 system、稳定上下文、旧摘要与 compressible 段；`history[0]` 是 system prompt 时无需再拼 `SUMMARIZE_PROMPT`）；
   - `instruction` = `{ role:'user', content: 压缩指令（要求以 SUMMARY_MARK 开头、合并旧【历史摘要】、只输出摘要不要调用工具）, context:{ id:'compaction-instruction', source:'compaction-instruction', scope:'run', trust:'core', retention:'ephemeral' } }`；
   - 调用 `callModel(provider, [...prefixMessages, instruction], { model, tools: request.tools, toolChoice:'none', reasoningEffort: request.reasoningEffort, maxTokens, signal, cachePlan, settleUsage }, 'compaction')`；
   - 解析输出（仍要求 `trimmed.startsWith(SUMMARY_MARK)`）；返回结构与现在一致（prefix + 新 summary + kept，带 sourceRange/sourceIds，跑 `contextIntegrityPreservesConstraints` 与预算检查）。
3. 失败回退：无 `reusePrefix`（旧调用方/插件/单测）或前缀模式抛非 abort 错误 / 输出不合规 → 走现有 `summarizeSegment` detached 路径，再失败则 `truncate`。
4. 旧 `summarizeSegment` 保留为 `summarizeSegmentDetached`。
5. 所有压缩发生点置 `cacheChangeHint = 'compaction'`（`compactBeforeCall` 返回值处、applyBeforeLlm 替换 history 处、overflow 处），并确保只有真实压缩才置位。
6. 压缩后的重建：现有 `cacheChangeHint` → epoch 变更 + 下一请求重新写缓存；不需要额外失效逻辑。

**测试：**

- 新增 `core/chat/tests/compact-prefix-reuse.spec.ts`：stub provider 捕获 `callModel` 入参：
  - `messages[0..cut-1]` deepEqual `history.slice(0, cut)`；
  - `tools` 与主请求工具数组同一内容、`toolChoice === 'none'`、`reasoningEffort` 与主请求一致；
  - 最后一条是 instruction（role user，source compaction-instruction）；
  - 返回 usage 带 cacheRead 时，`onUsage` 成本按缓存价（可用 `previewCacheSettlement` 预期值断言）；
  - 前缀模式失败自动回退 detached；无 `reusePrefix` 时行为与旧测试一致。
- 更新 `scripts/selftest.ts` 里旧 compact 断言（若仍走 detached 则不用改）；补 `agent-context`/`agent-model-budget` 透传 request 的断言。
- 现有 compact.spec.ts 保持不变（不传 reusePrefix，走旧路径验证向后兼容）。

### 4.8 M4：观测、文档与收尾

- **changeReason 归因**：`CacheEpochTracker.observe` 接收 `components:{ systemHash, toolsHash, contextHash, anchorHash }`；指纹变化且无 hint 时按首个变化的组件给出 `system-changed / tools-changed / context-changed`（历史变化仍 `prefix-change`）；`CacheRequestPlan` 带 `lineage`；Trace 缓存附笺与统计洞察直接消费。仍为内存态（跨重启退化为 `initial`，P2 再考虑落盘，不做 DB 迁移）。
- **统计页**（可选但建议）：在 `server/routes/stats-cache.ts` 的 `byRun` 增加"首请求缓存读/输入"字段，洞察卡增加"跨 Run 首请求命中率"；复用现有 `ModelCallRecord`，不新增表。
- **live smoke**：`scripts/cache-live-smoke.ts` 增加双 Run 场景（同一会话连续两问，打印第二个 Run 首请求的 reported cacheRead / input），人工核对改造前后对照；不设为 CI 门禁。
- **文档**：
  - `web-agent/docs/缓存体系设计.md`：新增"消息分层与缓存契约"章节（三层模型 + 8 条开发者守则 + 消息组装顺序图 + lineage/epoch 说明 + 压缩前缀复用流程）；同步管理页/工具目录语义；
  - `docs/ARCHITECTURE.md`、`docs/RUNTIME-V2.md`、`docs/CAPABILITY-BUDGET.md` 更新上下文装配顺序与 `manage_tools call` 语义；
  - `docs/FRAMEWORK-CHARTER.md`：若 `getUserContext` 签名/`ChatRuntimePort` 描述变化同步更新（第二参数可选，不增方法数）；
  - 本文件持续更新"实施台账"（每完成一个里程碑勾选并登记验证命令/结果）；如实施中发现本方案判断与真实证据不符，按证据修订并记在台账中。
- **P2 预留（本期不做）**：会话分支 / `/btw` / `fork_context` 的前缀复用（克隆 lineage + 消息快照 + 列表 baseline）；prompt cache 落盘与跨重启 baseline；`/prune` 式"原始记录 vs 模型可见投影"；epoch 持久化。

---

## 五、接口与文件变更汇总

| 文件 | 变更 | 里程碑 | 兼容性 |
|---|---|---|---|
| `kernel/loop.ts` | `RunOptions.ephemeralContext`、`promptCacheLineage`；`compactFn` 第 5 参数 `CompactRequestContext`；`toolContext` 标记 deprecated | M1/M3 | 全部可选，旧调用方不改也能跑 |
| `core/chat/agent-model-plan.ts` | `createSendHistoryBuilder` 拼 EphemeralTail（固定顺序，meter 仍最后） | M1 | 纯函数扩展 |
| `core/chat/agent-model-attempt.ts` | lineage 取值；`cachePlanForAttempt` 拆分纯构造 helper；`components`/lineage 传 epoch；压缩路径置 hint | M1/M3/M4 | 内部重构 |
| `core/chat/agent-context.ts` | 移除内置 `injectToolContext` 依赖；压缩透传 request 并置 hint；预算计入 ephemeral tokens | M1/M3 | `toolContext` 仍支持插件调用方 |
| `core/chat/agent-model-budget.ts` | 压缩阈值计入 ephemeral tokens；`compactFn` 传 request ctx 并返回是否压缩给调用方置 hint | M1/M3 | 内部 |
| `core/chat/agent.ts` | `refreshToolCatalog` 只在 capabilityRevision/授权集合变化时刷新；传 request ctx；压缩 hint | M2/M3 | 内部 |
| `core/chat/persona-context.ts` | 新增 `personaContextParts`；`personaContextMessages` 兼容保留 | M1 | 新增导出 |
| `core/chat/persona-activation.ts` | 抽出 `isConditionalPersona` | M1 | 新增导出 |
| `core/chat/index.ts` / `server/http/chat-service.ts` | `getUserContext` 增加可选 partition 参数 | M1 | 第二参数可选 |
| `core/chat/answer-cache.ts` | `promptKey` 纳入 ephemeral 非时钟内容 | M1 | L1 默认关闭 |
| `core/chat/cache/policy.ts` / `cache/prefix.ts` / `cache/types.ts` | `routingKeyFor` 改 lineage；`BuildCachePlanInput.lineage`；epoch 按 lineage 键控 + components 归因；`CacheRequestPlan.lineage` | M1/M4 | 升级后首次请求冷启动一次 |
| `core/chat/anthropic-cache.ts` | 倒数第二条消息回看断点 + 可缓存块识别 | M1 | 仅 explicit 模式 |
| `core/chat/compact.ts` | 前缀复用摘要 + detached 回退 + `CompactOptions.reusePrefix` | M3 | 不传 reusePrefix 保持旧行为 |
| `core/chat/agent-tool-preflight.ts` | gateway call 解包、权限检查分支、日志/事件用目标名 | M2 | 内部/行为变更见测试 |
| `kernel/tool-discovery.ts` | CatalogState（enabled/released/capabilities 显式化）；`manage_tools.call`；refresh 幂等；`catalogToolEnabled` 导出 | M2 | 语义变更见文档/评估 |
| `server/routes/index.ts` | contextMessages 只留稳定头；`ephemeralContext`（clock + activated persona）；不再传 `toolContext`；compactFn 透传 request ctx | M1/M3 | 行为变更 |
| `server/runtime-context.ts` | 时钟改 user/分钟粒度/ephemeral | M1 | 行为变更 |
| `server/run/executor-*.ts` | 子 Run 设置独立 `promptCacheLineage` | M1 | 新增可选字段 |
| `scripts/v3-live.ts` / `provider-diagnostics.spec.ts` 等 | 适配时钟位置变化 | M1 | 测试更新 |
| `docs/*`、本文件 | 契约、装配顺序、工具目录语义、台账 | M4 | 文档 |

---

## 六、测试计划

**新增测试文件：**

- `core/chat/tests/prefix-stability.spec.ts`：M0 红灯用例 + 双 Run 逐字节前缀断言、时钟不在 head/history、objective 变化不改变稳定头、L1 key 包含 activated persona、ephemeral 不进 checkpoint、路由 key 跨 fingerprint 稳定。
- `core/chat/tests/ephemeral-tail.spec.ts`（可并入上）：`createSendHistoryBuilder` 顺序（history → ephemeral → meter）、history 不被修改、token 估算含尾。
- `core/chat/tests/compact-prefix-reuse.spec.ts`：见 4.7。
- `core/chat/tests/tool-gateway.spec.ts`：见 4.6.4。
- `core/chat/tests/anthropic-cache.spec.ts`（若尚无）：见 4.5。

**更新测试：**

- `server/tests/provider-diagnostics.spec.ts`（runtime-clock 断言从 system 头部改为尾部 ephemeral）
- `core/chat/tests/persona-runtime.spec.ts`（enable 后不补注入 history，改为尾部激活规则）
- `core/chat/tests/answer-cache.spec.ts`（ephemeral 内容参与 promptKey）
- `kernel/tests/tool-discovery.spec.ts`（catalog 语义重写 + 新增 call/enabled 用例）
- `server/tests/run-harness-profile.spec.ts`（如 stub 类型需扩展第二参数）
- `scripts/selftest.ts`（如涉 compact 旧断言）

**质量门禁（全部在 `D:\DEEPSEEK\maharness\web-agent` 执行）：**

```powershell
npm run typecheck
npm test
npm run check:quality        # lint + typecheck + boundaries + complexity + framework + contracts + coverage
npm run test:security        # M2 必须
npm run audit:persona ; npm run probe:surface   # persona 拆分后预算/表面审计
npm run smoke:cache          # 手动/持密钥环境，记录双 Run 命中对照
```

若内核文件/行数变化触及 `framework-baseline.json` / 复杂度基线，按 ADR 0014 口径登记（优先把新逻辑放 `core/chat/`，kernel 只留最小接口改动）。

---

## 七、实施顺序与验收门禁

| 里程碑 | 交付 | 出口标准 |
|---|---|---|
| **M0 复现** | 失败契约测试（跨 Run 前缀、tools payload） | 红灯可稳定复现现状缺陷 |
| **M1 前缀止血** | EphemeralTail + 时钟迁尾 + persona 拆分 + lineage key + Anthropic 断点 + 相关测试/文档更新 | `prefix-stability` / `persona-runtime` / `answer-cache` / `anthropic-cache` / `provider-diagnostics` 通过；`npm run check:quality` 绿 |
| **M2 工具面冻结** | catalog state 重构 + `manage_tools.call` 解包 + 冻结刷新 + 测试 | tools payload 不变断言通过；gateway 权限/审批/账本专测通过；`npm run test:security` 绿；evals 回归 |
| **M3 压缩复用前缀** | prefix-reuse 压缩 + 回退 + plan/settleUsage 接入 + hint 全路径 | `compact-prefix-reuse` 与既有 `compact.spec` 全绿；压缩 trace 能看到 cacheRead 入账 |
| **M4 观测/收尾** | components changeReason、统计首请求命中、live smoke 双 Run 场景、文档契约 | 文档更新完；统计页可看到归因；台账更新；全量 `npm test` + `check:quality` 绿 |

每一步独立可回滚提交；每步完成后在本文件追加"实施台账"记录提交、验证命令与实测结果（有偏差按证据修订方案）。

---

## 八、风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 时钟从 system 头部移到 user 尾部，模型对时间/指令层级的感知变化 | 个别任务表现波动 | 保留"环境状态（运行时事实）"措辞、日期+分钟+时区；人工对话与 evals 回归；必要时单开关回退（不新增配置项，走 revert） |
| 尾部 user 提醒紧跟在 tool 结果之后，个别协议/网关严格校验消息顺序 | 请求被拒 | 三协议适配器单测覆盖；失败时把 ephemeral 合并进同一尾部 user 块（实现时兜底）；400 降级路径已有 |
| `manage_tools.call` 解包绕过审批/账本/只读 | 安全回归 | 解包强制走原 preflight + executor + approval + journal；加未授权/未启用/readonly/审批专测；`npm run test:security` 门禁 |
| 模型不习惯 call 网关（仍直接调未加载工具） | 工具使用率下降 | 改 tool description 与报错提示；`manage_tools.search details` 带 usage；eval 回归；小目录模式不受影响；网关行为可用开关回退旧 catalog |
| 压缩复用前缀被供应商/网关拒绝（tools+tool_choice none 组合） | 压缩失败 | 失败自动回退 detached 摘要；复用既有 400 降级与降级记忆；trace 记录回退原因 |
| routing key 公式变更 | 升级后首次请求路由冷启动 | 发布说明注明；只影响一次请求，不损正确性 |
| 复杂度/框架基线超限 | CI 失败 | 新逻辑放 core/chat 并拆分文件；kernel 最小改动；按 ADR 0014 登记基线 |
| 其他测试/调用方依赖旧装配顺序 | 回归 | 已在"更新测试"清单列出；`provider-diagnostics`、`persona-runtime`、`run-harness-profile`、`answer-cache` 重点核对 |

---

## 九、参考

- 仓库内基线：`plan/cache-optimization-2026-12-19.md`、`web-agent/docs/缓存体系设计.md`、`web-agent/docs/ARCHITECTURE.md`、`web-agent/docs/CAPABILITY-BUDGET.md`、`web-agent/docs/RUNTIME-V2.md`
- OpenBitFun 对照文档：
  - `https://raw.githubusercontent.com/openBitFun/OpenBitFun/main/docs/architecture/cache-friendly-message-structure.md`
  - `https://raw.githubusercontent.com/openBitFun/OpenBitFun/main/docs/architecture/model-request-cache-reuse.md`
  - `https://raw.githubusercontent.com/openBitFun/OpenBitFun/main/src/crates/assembly/core/src/agentic/session/compression/prune.rs`
- 关键实现：`web-agent/server/routes/index.ts`、`web-agent/server/runtime-context.ts`、`web-agent/core/chat/{agent,agent-context,agent-model-attempt,agent-model-budget,agent-model-plan,agent-tool-preflight,compact,persona-context,persona-activation,anthropic-cache,meter}.ts`、`web-agent/core/chat/cache/{policy,prefix,types}.ts`、`web-agent/kernel/{loop,tool-discovery}.ts`、`web-agent/server/run/{delegate,executor-flow}.ts`

---

## 实施台账

- [x] **M0 复现**：失败契约测试（跨 Run 前缀 / tools payload）
  - 已新增 `core/chat/tests/ephemeral-tail.spec.ts`、`core/chat/tests/prefix-stability.spec.ts`、`server/tests/prefix-stability.spec.ts`、`kernel/tests/tool-catalog-freeze.spec.ts`；红灯确认（缺 `RunOptions.ephemeralContext` / `catalogToolEnabled` / `personaContextParts`）。
- [x] **M1 前缀止血**：EphemeralTail + 时钟迁尾 + persona 拆分 + lineage key + Anthropic 断点
  - 已落地：`kernel/loop.ts`（EphemeralContextInput / ephemeralContext / promptCacheLineage）、`agent-model-plan.ts`（history→ephemeral→meter）、`agent-model-budget.ts`/`agent-context.ts`（预算计入 ephemeral）、`runtime-context.ts`（role=user、分钟粒度、retention=ephemeral、无秒/ISO）、`persona-context.ts`（stable/activated 拆分，条件人设 retention=ephemeral）、`core/chat/index.ts`+`chat-service.ts`+`routes/index.ts`（头部去时钟/条件人设，ephemeralContext 注入激活人设+时钟，移除内置 toolContext）、`answer-cache.ts`（promptKey 纳入非时钟 ephemeral）、`cache/policy.ts`（routingKeyFor 只依赖 provider/model/lineage）、`cache/prefix.ts`（observe 按 lineage 归并）、`agent-model-attempt.ts`（lineage 透传）、`executor-flow.ts`（子 Run 独立 lineage）、`anthropic-cache.ts`（倒数第二条回看锚点 + 跳过 thinking/空白块）、`scripts/v3-live.ts`。
  - 验证：新增/更新契约测试 5 例全绿；`node scripts/run-tests.mjs` 全量 1908 项，除 M2 预期红灯（`tool-catalog-freeze.spec.ts`）外 1905 通过。
- [x] **M2 工具面冻结**：CatalogState + `manage_tools.call` + 冻结刷新
  - 已落地：`kernel/tool-discovery.ts`（显式 `CatalogState {enabled,released,selectedCapabilities,conflicts,runtime,small}`；大目录 payload `Object.freeze`，enable/release 只改 enabled/released；restored enabled 不进 payload；新增 `catalogToolEnabled`/`enabledToolNames`；`manage_tools` 增 `call` 动作与参数形状校验；`refreshToolCatalog` 授权/initial 未变 no-op，小目录含 on-demand 工具时不再错误直通全量）；`core/chat/agent-tool-preflight.ts`（resolveTool 解包 `manage_tools.call`，目标须在 issuedAuthorizedTools 且 catalogToolEnabled；保留原 tc/resultId，journal/事件/账本/回填用目标名；权限校验跳过 payload 活跃名单检查改查授权+enabled；参数错误附加 call 契约提示；checkpoint 用 `enabledToolNames`）；`core/chat/agent.ts`（每轮仅 capabilityRevision 或 catalog 签名变化才刷新；同轮 ephemeral 结果按 turn|activeTools|history.length 记忆化）；`core/chat/agent-model-failure.ts`（失败断点 enabledTools 改用 `enabledToolNames`，修复恢复丢启用集合）；`core/chat/agent-runtime.ts` 导出；`agent-context.ts`/`agent.ts` callableTools 用 enabled 集合；内置提示词/sdk/plugin-authoring skill/v3-live 措辞改为 enable 后经 `manage_tools.call` 调用。
  - 测试更新：新增 `kernel/tests/tool-catalog-freeze.spec.ts`、`core/chat/tests/tool-gateway.spec.ts`；重写 `kernel/tests/tool-discovery.spec.ts`、`core/chat/tests/persona-runtime.spec.ts`；旧契约夹具适配 `core/chat/tests/history-edit.spec.ts`、`server/tests/parallel-subagent-cancellation.spec.ts`、`server/tests/provider-diagnostics.spec.ts`（enableForMock 兼容网关调用）、`server/tests/run-composition.spec.ts`、`server/tests/run-service.spec.ts`（大目录夹具改为 env.tools 带 large_schema，验证恢复后经 gateway 调用且只写一次）。
  - 验证：`npm run typecheck` 绿；`node scripts/run-tests.mjs` 全量 1913 项（pass 1911 / fail 0 / skip 2）；`npm run test:security` 415/415 通过；`npm run eval:ci` 28/28 通过。
- [x] **M3 压缩复用前缀**：prefix-reuse 压缩 + 回退 + 真实缓存计价
  - 已落地：`kernel/loop.ts` 新增非导出 `CompactRequestContext`（`core/chat/compact.ts` 经 `RunOptions` 推导类型）与 `compactFn` 第 5 可选参数；`agent-model-plan.ts` 新增 `compactRequestFor`；`agent-context.ts`（返回 compacted 标记）、`agent-model-budget.ts`（入参加 systemPrompt/toolDefs 并返回是否压缩）、`agent-model-attempt.ts`（AttemptContext 加 systemPrompt、overflow 压缩透传 request）三处透传；`server/routes/index.ts` 透传 `kernel`/`reusePrefix`；`core/chat/compact.ts` 新增前缀复用摘要（`messages=[...history.slice(0,cut), compaction-instruction]`、同 tools、`toolChoice:'none'`、同 reasoningEffort、observe:false cachePlan、`usageSettlerFor` 真实缓存价结算经 onUsage 入账），非 abort 失败/输出不合规自动回退 detached `summarizeSegment`，再失败截断；无 `reusePrefix` 保持旧行为。抽 `core/chat/cache/attempt-plan.ts` 共享 `buildAttemptCachePlan`/`usageSettlerFor` 并迁移 `CacheEpochTracker`；压缩发生点置 `cacheChangeHint='compaction'` 随下一次 attempt 传给 observe。
  - 测试：新增 `core/chat/tests/compact-prefix-reuse.spec.ts` 4 项（前缀一致/指令/工具/缓存价、失败回退、旧 detached、budget 透传 request）。
  - 验证：`npm run typecheck` 绿；`node scripts/run-tests.mjs` 全量 1917 项（pass 1915 / fail 0 / skip 2）；`npm run test:security` 415/415 通过；`npm run eval:ci` 28/28 通过。
- [x] **M4 观测与收尾**：changeReason 归因 / 统计首请求命中 / 文档契约 / live smoke 双 Run
  - 观测代码：`core/chat/cache/prefix.ts` 新增 `PrefixComponents`/`computePrefixComponents`/`attributePrefixChange`；`cache/attempt-plan.ts` 在 observe 时计算组件（压缩 observe:false 不传），指纹变化无显式 hint 时按 system→tools→context 首个变化归因，其余为 `prefix-change`；`server/routes/stats-cache.ts` 扩展步骤 traceId/sessionId/ts/turn，`byRun` 增 `firstCacheRead`/`firstInputTokens`，`insights.firstRequest` 统计同会话续跑 Run 首请求命中率，`CHANGE_REASON_LABELS` 补 system/tools/context/compaction；`ui/src/cache-types.ts` 与 `ui/src/components/stats/CacheInsights.tsx` 增可选“跨 Run 首请求”洞察卡。
  - 测试与 smoke：新增 `core/chat/tests/prefix-change-reason.spec.ts`；`server/tests/stats-cache-insights.spec.ts` 增按运行首请求与跨 Run 首请求命中率用例；`scripts/cache-live-smoke.ts` 扩为双 Run 场景（Run1 收到 / Run2 好的，输出 `run2First`）；无供应商凭据，未执行真实 live smoke，脚本契约由单测覆盖。
  - 文档：`docs/缓存体系设计.md` 5.1 升级为“前缀稳定契约 v4（2026-12-20，当前）”（三层模型、组装顺序、8 条守则、lineage/epoch、压缩前缀复用、offline 观测/统计），原 5.1 顺延 5.2；`docs/RUNTIME-V2.md`、`docs/CAPABILITY-BUDGET.md`、`docs/ARCHITECTURE.md`、`docs/FRAMEWORK-CHARTER.md` 同步目录冻结/恢复、三层上下文、压缩复用与 lineage/epoch 口径；live smoke 与 P2-4 统计说明同步更新。
  - 复杂度收敛（不改行为，保基线只降不升）：`kernel/loop.ts` 的 `CompactRequestContext` 改非导出并从 `kernel/types.ts`/`kernel/index.ts` 移除再导出（`kernel/types.ts` 保持 1024 行）；工具目录管理器拆到 `kernel/tool-discovery-manager.ts`（`tool-discovery.ts` 保留原导出面，`manage_tools` 搜索再拆小函数）；工具解析/权限拆到 `core/chat/agent-tool-resolve.ts`；压缩摘要调用拆到 `core/chat/compact-summary.ts`（经 `agent-runtime` 适配入口，`coreSdkImporters` 保持 37）；`agent-context.ts` 抽 `maybeCompactBeforeLlm`、`agent-model-attempt.ts` 抽 `prepareAttemptRequest`、`agent.ts` 抽 `agent-run-helpers.ts`（目录同步/工具面组装/ephemeral 记忆化/运行统计）、`server/routes/index.ts` 抽规则合并与上下文组装 helper。`complexity-baseline.json` 按实测 141→139（`kernel/tool-discovery.ts`、`server/model-tool-check.ts` 达标移出）；`framework-baseline.json` 按 ADR 0012 第 5 条显式登记 `kernel.files` 72→73、`kernel.lines` 14144→14340，记入 `plan/adr/0014-kernel-cache-ledger.md` 2026-12-20 修订与 `docs/FRAMEWORK-CHARTER.md` 预算表。
  - 验证（2026-12-20）：`npm run check:quality` 全绿（lint 0 errors、typecheck、boundaries、complexity、framework、contracts、coverage 全部通过）；定向缓存/工具/压缩测试 42 项全通过；`node scripts/run-tests.mjs` 全量 1919 项（pass 1917 / fail 0 / skip 2）；`npm run test:security` 415/415；`npm run eval:ci` 28/28；`npm run ui:typecheck` 通过；UI `cache-insights.spec.tsx` 4/4。日志：`D:\Temp\maharness-quality-m4b.txt`、`D:\Temp\maharness-test-m4.txt`、`D:\Temp\maharness-security-m4.txt`、`D:\Temp\maharness-eval-m4.txt`。全部改动尚未提交 git。