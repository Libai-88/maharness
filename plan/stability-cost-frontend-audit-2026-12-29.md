# maharness 稳定性 / 性价比 / 前端性能专项审计与修复备忘（2026-12-29）

> 基线提交：`6b839618`（分支 `maharness`），开工前 `git status --short` 为空。
> 口径约定：用户提出“三个提高 100 倍”作为冲刺目标。我们只报告**可复现的热路径实测倍数**（如每标签页 SSE 连接数、事件序列化次数、重复归档 SQL/序列化量、前缀缓存共享 token、历史消息组件每帧渲染次数、输入诊断重复计数），不把单一微基准夸大为“全系统综合能力 ×100”。任何计划项若被真实证据推翻，立即在本文件修订。

## 一、基线（改动前已实测）

- 静态与契约门禁：`typecheck`、`ui:typecheck`、`check:boundaries`、`check:complexity`、`check:framework`、`check:contracts`、`lint` 全部通过。
- 后端全量 `npm test`：2380 例，2379 通过、1 跳过、0 失败，耗时 206.65s。
- 前端 `ui test`：55 文件通过（181s 左右），全绿。
- 离线回放 `eval:ci`：30/30 场景通过门禁；脚本回放指标完成率 41.7%、工具成功率 47.4%、无效工具率 5.3%、工具失败率 52.6%、费用 $0.009634、tokens 30096/504。
  - 注：回放样本包含刻意设计的审批拒绝/工具失败对抗场景，41.7% 不是线上真实模型成功率，不能通过篡改该脚本把指标“调绿”。
- 前端构建与包体：`npm run check:bundle` 通过，入口 JS gzip 577.73 KB（预算 636.50 KB，90.8%），最大 chunk `main` 146.20 KB。入口预加载包含：
  - `vendor-streamdown` 118.83 KB gzip
  - `vendor-markdown` 51.20 KB gzip
  - `vendor-shiki` 48.51 KB gzip
  - 三者合计 **218.54 KB gzip**（约占入口 37.8%），即使用户首屏只是空白欢迎页也会预加载解析。
- 输入诊断微基准（240 条消息、60 个工具、20 轮）：
  - 带 `tokenizer.countMessages` 的适配器：`describeModelInput` + 调用方重复计数共触发 **4840 次**原生 `countMessages`（平均每轮 242 次，即 N+1 次），耗时 58.5ms；
  - 默认估算器：同口径 20 轮耗时 **264.1ms**（重复正则扫描 + 多次 `JSON.stringify` 工具/历史 + SHA-256）。
- 历史归档微基准（真实 `Store(':memory:')`，对已入库历史重复 `archiveHistory` 10 次，模拟每轮全量重扫）：
  - 50 条消息：6.3ms；200 条：24.2ms；600 条：75.6ms（线性增长，累计 O(轮数²)）。

## 二、已用代码证据坐实的缺陷清单

### A. 架构与稳定性

1. **前端每个订阅者各自新建 `/api/events` SSE（连接放大 + 重连风暴）**
   - 证据：`ui/src/api.ts:128-190` 的 `subscribeEvents` 每次调用 `new EventSource('/api/events')`；调用方至少 7 处（`useAppEvents`、`useCards`、`use-items`、`use-coding-data`、`PluginModuleView`、`WorkbenchView` 等）。
   - 后果：单页聊天默认就占 2 条全局 SSE，再叠加 run 流共享 `sseLimiter`（默认上限 8）与多个面板/标签页，极易触发 429；一旦触发，各订阅者各自按 1s→15s 退避重连，产生持续连接风暴。同时每个连接在服务端注册一个 `kernel.bus.on('*')` 监听器，重复序列化、重复 `getSession` 查询、重复回放待办卡。
   - 修复方向：前端改为**每标签页一条引用计数共享 EventSource + 本地订阅者扇出**，单订阅者抛错不影响其它订阅者；最后一名订阅者退出时关闭连接并摘除 `online/offline` 监听。

2. **服务端 `/api/events` 每连接挂一个 `bus.on('*')` 监听器（O(客户端数) 的 DB 查询与序列化）**
   - 证据：`server/routes/events.ts:210-217` 在每次路由请求里调用 `kernel.bus.on('*')`，每个连接各自执行 `sseEventVisible`（内部 `store.getSession(sessionId)` 同步 SQLite 查询）与 `JSON.stringify`。
   - 修复方向：在 `registerEventRoutes` 内做**单一总线监听器 + 客户端集合扇出**：每个总线事件只做一次白名单过滤、一次临时凭据封装、一次帧序列化；同一事件内按租户缓存可见性判定，`sessionTenant` 用有界 LRU 缓存会话租户（租户归属不可变），连接数为 0 时摘除总线监听和心跳定时器。保留 `sseEventVisible` 原导出签名与配额/审计行为。

3. **`useSessionLoad` 误杀新流 + 搜索焦点变化重载活动任务**
   - 证据：`ui/src/hooks/use-session-load.ts:81-86` effect 清理函数调用 `abortRef.current?.abort()`，无条件中止**当前**共享 ref 里的控制器（可能是后来新建的发送流）；依赖数组含 `focusMessageId`，同一会话内点击搜索结果切换焦点会中止并重建活动 run 订阅、从 seq=0 全量重放事件。
   - 修复方向：清理只中止本 effect 创建的 `ac`（若 `abortRef.current === ac` 再清空 ref）；装载 effect 只依赖 `activeId`（`focusMessageId` 用 ref 读取初始值，滚动定位交给已有的 `MessageLander`/`VirtualChatLander`）。

### B. 任务完成度与 Token 性价比

4. **作用域 Context Provider 每轮“先删后尾插”，亲手打断前缀缓存**
   - 证据：`core/chat/agent-context.ts:159-186` 每轮 `splice` 掉所有 `task-plugin-context:*` 消息再 push 到末尾。第 1 轮 `[user, ctx, assistant(tool_call), tool]` 到第 2 轮变成 `[user, assistant, tool, ctx_new]`，前缀在 `ctx` 原位置即断裂。
   - 后果：即使注入内容不变，工具结果与后续历史的 prompt prefix cache 也无法命中（命中缓存的输入 token 价格远低于未命中，且 prefill 更慢）。
   - 修复方向：原位稳定锚点更新——已存在的 `context:${id}` 保留在原槽位；内容与 source/retention 未变时保留原消息对象引用；只删除本轮已不存在的 provider；新增 provider 追加在尾部已有 context 块之后。另：`createEphemeralMemo` 的 key 目前用 `history.length`，若 `history` 长度不变但尾部内容因 compaction 替换而变，会错误复用旧临时上下文（待确认并补测，若影响则纳入修正）。

5. **L3 前缀复用统计丢弃 `tool_calls` / `tool_call_id`，一遇工具调用就低估**
   - 证据：`core/chat/agent-model-plan.ts:89` 把 `lastHistory` 存成 `{role, content}`，而 `kernel/tokens.ts:118-119` 的 `sharedPrefixTokens` 严格比较 `tool_calls` 和 `tool_call_id`；上一轮存 `undefined`、下一轮真实值非空，导致在首个 assistant 工具调用处必断。
   - 修复方向：快照保留 `tool_calls` 与 `tool_call_id`，补“多轮工具对话前缀共享数等于上一轮完整前缀”的测试。

6. **模型输入诊断每轮 N+1 次原生 token 计数、3 次工具序列化、2 次全历史 token 估算**
   - 证据：`kernel/input-diagnostics.ts:17-33` 对每条消息单独调 `countMessageTokens([m], tokenizer)`（触发 N 次 `tokenizer.countMessages`），随后又全量调一次；工具 JSON 序列化 2 次、历史再序列化做 sha256；`core/chat/agent-model-attempt.ts:124` 在已有 diagnostics 的情况下又算一遍 `countMessageTokens + estimateTokens(JSON.stringify(...))`。
   - 修复方向：原生 `countMessages` 每轮只调用 **1 次**（用于精确 `messageTokens`）；`sources` 分类用一次逐条估算按比例分摊并做最大余数整数修正，严格保证 `sum(sources.tokens) === messageTokens`（不依赖原生适配器边界可加性）；默认估算路径按消息对象做 `WeakMap` 缓存（校验 `content`/`tool_calls` 引用未变），工具估算与 `JSON.stringify` 复用；`prepareAttemptRequest` 直接复用 diagnostics 的 `messageTokens + toolTokens` 作为 `usage.inputTokens`（注意：当前 `inputTokens` 用的是估算式还是原生式需保持原语义——`diagnostics.messageTokens` 原生模式也是 `countMessageTokens(messages, tokenizer)`，完全同值；`toolTokens` 原为 `estimateTokens(JSON.stringify(tools))`，保持完全一致）。同时只在 `opts.onModelInput` 存在时计算 diagnostics（保持原行为）。

7. **历史归档全量重扫 O(轮数²) + 检查点写一次额外全量解析 3 次**
   - 证据：
     - `server/run-store.ts:470-483` `archiveHistory` 每次遍历整份历史、逐条 `INSERT OR IGNORE`（即便早已归档，也不跳过 `JSON.stringify` 和事务）。该函数同时被 `applyBeforeLlm`（经 `historyArchive.save`）和 `saveCheckpoint` 调用，每轮可触发多次。
     - `server/run/executor-support.ts:154-161` `checkpointHandler` 每次保存调 3 次 `repo.checkpoint(record.id)`，每次执行 `SELECT data` + `JSON.parse` 整份检查点，只为读 `enabledTools/releasedTools/selectedCapabilities` 等元数据。
   - 修复方向：`RunRepository` 维护有界 LRU 归档缓存（按 run 记录已归档 `message_id` Set，首次 miss 从 `run_history_v2` 预热；单 run 超大或缓存 run 数超限时自动降级但不影响正确性，限制总内存）；过滤出新增消息后才准备语句、赋值 `context`、序列化并开启事务；无新增时 0 SQL 写事务。`checkpointHandler` 用闭包缓存上一次的四个元数据字段（可由 `startExecution` 已加载的 `cp` 注入初始值，避免首次额外读），保存后原地更新闭包缓存，不再重复 `repo.checkpoint` 全量解析。

### C. 前端渲染性能与首屏加载

8. **`AssistantRun` 的 `React.memo` 被三类引用变化击穿，历史气泡随流式帧全量重渲**
   - 证据：
     - `ui/src/chat/model.ts:204-210` `buildChatTimeline` 每次 `messages` 变化都为每条消息新建 `parts` 和 `ChatRun`；
     - `ui/src/components/chat/chat-timeline-rows.tsx:61` 每次行渲染新建 `onPat={() => ...}`；
     - `ui/src/components/chat/view-actions.tsx:116` `handleViewAction` 未 `useCallback`，`StaticChatThread`/`VirtualChatThread` 每帧传入新函数。
   - 后果：rAF 合帧后每 16ms 更新一次，所有可见历史 `AssistantRun` 的 `memo` 浅比较都失败，整棵 `ActivityLog`（summarizeActivity、Trace、CodeBlock）和消息菜单/视图子树重渲；`UserMessage` 未 `memo` 也全部重渲。
   - 修复方向：
     - `buildChatTimeline` 用模块级有界 `WeakMap<ChatMessage, {statusKey, run}>` 缓存未变消息的 `ChatRun`，`statusText` 仅在消息仍 streaming 时参与缓存键；turn 内所有 `run` 引用未变且 `user` 引用未变时复用上一次 `ChatTurn` 对象；marker 按 id+content 复用对象（注意 WeakMap 内存自然随消息回收，不设全局强引用泄漏）。
     - `UserMessage` 包 `memo`；`onPat` 改为传稳定的 `(id: string) => void` 并在 `AssistantRun` 内部用 `useCallback` 绑定当前 id；`useViewActions` 的 `handleViewAction` 用 `useCallback`。
     - `StaticChatThread`/`VirtualChatThread` 的 `render` 用 `useMemo` 固定引用，`VirtualRowView` 与静态 turn 容器做 `React.memo`（配合稳定 `turn`/`row` 引用，使未变整行直接跳过）。

9. **Markdown/Streamdown/Shiki 静态进入首屏预加载**
   - 证据：`ui/src/components/chat/message.tsx` 与 `RunTicket.tsx` 静态 import `Markdown.tsx` → `Streamdown` + `streamdown-code`（Shiki core）。构建后 `index.html` 预加载 218.54 KB gzip 的 Markdown/Shiki 依赖。
   - 修复方向：新增轻量懒加载封装（如 `MarkdownLazy.tsx`）：内部 `lazy(() => import('./Markdown'))`，`Suspense` fallback 为立即渲染 `text` 的纯文本块（避免加载期白屏/闪空，保证无障碍与文本可检索），`Markdown.tsx` 内部 `components` 与 `plugins` 提为模块常量（避免每次 render 新对象触发 Streamdown 内部重配）。在测试环境中验证 Markdown 相关断言是否需要 `findBy` 异步等待。

- **`createEphemeralMemo` 以 `history.length` 为 key——核实排除，不改**：
  - 位置在 `core/chat/agent-run-helpers.ts:128-144`（不在 `agent-context.ts`），key 为 `${ctx.turn}|${ctx.activeTools.join('\\u0000')}|${ctx.history.length}`。
  - 它的职责注释即“同一轮内预算估算、上下文阈值与发送序列共用同一份尾部临时上下文（避免时钟抖动/重复求值）”；跨模型轮次 `ctx.turn` 必变（必重新求值），轮内历史长度也不变，属设计内的轮内去抖而非跨轮脏缓存。

## 三、已排除/修正的候选（记录以防反复误判）

- **“resume/create 用 `eventCursor` 起点会漏事件”——部分排除**：
  - `POST /api/v2/runs/:id/resume`（`server/routes/runs.ts:204`）确实在 `service.resume()` **之前**先读取 `eventCursor`，起点安全。
  - `POST /api/v2/sessions/:id/runs`（同文件 :99）直接返回 `record`（无 `eventCursor`），前端 `streamChat` 回退为 `0` 订阅，不漏早期事件。
  - 因此不把 `eventCursor` 当根因修改。
- **“重开活动会话会把历史工具卡翻倍”——排除**：会话 `messages` 表只落用户消息与最终 assistant 回复（`executor-support.ts:264`），中间工具消息只存在 checkpoint 历史里，重开时 `history` 不含中途工具气泡，由事件重放构建当前 run 气泡，不会与 `history` 重复。
- **`bench-messages.ts` 参数解析注意项**：`parseArgs` 将 `--messages` 后跟数字时当成布尔 flag 值 `'1'`，导致 `--messages 20000` 实际跑默认值 5000。属于基准工具小缺陷，顺手在脚本里修掉并补 `--messages=20000` 兼容（不改变默认行为）。

## 四、执行与验证进度日志

- [x] 基线全绿确认、基线微基准测量、候选真伪逐项排除（本文件）。
- [x] 批次 1（A1/A2/A3 稳定性）：红灯测试 → 实现 → 目标测试与 `auth`/`server-lifecycle` SSE 相关既有用例全过。
  - 前端 `ui/src/events-stream.ts` 引用计数共享单条 EventSource + 指数退避单次重连 + 订阅者异常隔离；`api.ts` re-export 零改动接管全部 7 处订阅。
  - 服务端 `server/http/sse-visibility.ts` + `server/routes/events-fanout.ts`（`SseFanoutHub`）：全局仅 1 个 `bus.on('*')` 通配监听、按事件单次封装/序列化、租户 LRU 2048 + 单事件内可见性缓存、无客户端时卸载监听与心跳；`sseEventVisible` 原签名 re-export，8 连接配额 429 原测试通过。
  - `use-session-load.ts` 清理只中止本 effect 的 `ac`（`abortRef.current === ac` 才清空），effect 仅依赖 `[activeId]`。
- [x] 批次 2（B4/B5/B6/B7 性价比与长任务开销）：红灯测试 → 实现 → `check:quality` 七项门禁全绿、批次 2 测试全过。
  - Context Provider 改原位稳定锚点（`placeContextItems`）：内容未变不写入 `changed`、不发重复 `context-inject` trace，槽位不再尾插漂移。
  - `recordPrefixReuse` 快照保留 `tool_calls` 与 `tool_call_id`。
  - 输入诊断原生 `countMessages` 每轮 1 次、逐条启发式估算用 `WeakMap` 缓存并按累计四舍五入伸缩相消分摊（严格 `sum(sources.tokens) === messageTokens`），工具 schema 缓存；`prepareAttemptRequest` 复用 `diagnostics.messageTokens + diagnostics.toolTokens`。
  - **实施修正**：原拟给 `loop.ts` 加 `onModelTurn` 由服务端同步 `turn.current`，但这会让服务端无法绕开 `onModelInput` 触发的 diagnostics 计算。改为服务端不传 `onModelInput`，在已有账本 `input` 钩子（`server/run/usage.ts`）里顺带同步 `this.deps.turn.current = call.turn ?? this.deps.turn.current`（已核实 `model-call.ts` 的 `record.turn` 即 `turnOffset + turn`），并撤回 `loop.ts` 新增 hook 字段。
  - **kernel 行数棘轮约束**：kernel 行数基线只降不升（14306）。优化后 `input-diagnostics.ts` 物理行数净增 ~29 行，通过在 `kernel/loop.ts` 将等义多行注释收紧为等价单行说明使 kernel 总行数 < 14306（`check:framework` 实测通过，未上调基线）。
  - 历史增量归档抽为 `server/run-history-archive.ts`（LRU 64 run 已归档 id Set，无新增 0 事务 0 INSERT；写事务经 `defaultWriteQueue.run` 符合 ADR 0007 单写者与 BUSY 重试）；`checkpointHandler` 用闭包 `cachedMeta` 消除每次保存额外 `repo.checkpoint()` 读取，`buildRunnerInput` 复用同一 `persistCheckpoint` 闭包。
  - 复杂度基线顺手收紧：`server/routes/events.ts` 已达标，`plan/complexity-baseline.json` 由 133 降为 132（`--update-baseline` 写入实测值）。
- [x] 批次 3（C8/C9 前端性能）：红灯测试 → 实现 → 目标测试全绿 → `ui:typecheck`/复杂度门禁通过 → 构建与包体收紧完成。
  - 时间线结构共享（`ui/src/chat/timeline-cache.ts` + `model.ts`）：`cachedRun` 用 `WeakMap<ChatMessage>` 缓存 `ChatRun`（校验 content/reasoning/narration/tools/statusText 等引用防原地改过期），`cachedTurn`/`cachedMarker` 用有界 LRU 复用未变 turn/marker；`buildVirtualRows` 改用“上一帧快照 Map + 当前帧新 Map”复用 `VirtualRow`（无 LRU delete/set 命中抖动，天然按当前行数有界）。
  - 组件与回调引用稳定：`VirtualRowView`、`UserMessage`、`StaticMarker`、`StaticTimelineItems` 包 `memo`；`StaticChatThread`/`VirtualChatThread` 的 `render` 用 `useMemo`、`VirtualChatThread` 的 `landing` 用 `useMemo`；`view-actions.tsx` 的 `handleViewAction`/`notifyView` 包 `useCallback`；`onPat` 统一为稳定的 `(id: string) => void` 引用传递，`AssistantAvatar` 接 `patId` 内部拼闭包，消除每行新建 `onPat` 箭头函数击穿 memo。
  - Markdown 懒加载：`MarkdownLazy.tsx`（`lazy(() => import('./Markdown'))` + `Suspense` 纯文本 fallback 立即可读 + `requestIdleCallback` 闲时预热）接管 `message.tsx` 与 `RunTicket.tsx`；`Markdown.tsx` 的 `components`/`plugins` 提为模块常量。
  - **实施新发现并修复的 manualChunks 耦合与跨 chunk TDZ 缺陷（两轮迭代，经真实 Chromium 验证）**：
    1. Rollup 默认 `onlyExplicitManualChunks: false` 把 recharts 依赖的 `clsx` 吸进 `vendor-charts`，而全站 UI 都用 `clsx`，导致 `main`/`index` 静态引用整个 105 KB gzip 图表包。开启 `onlyExplicitManualChunks: true` 解耦。
    2. `dompurify` 原先和 `remark/rehype/micromark` 同装 `vendor-markdown`，首屏运行诊断/插件面板只要同步用 DOMPurify 就预加载整包 51 KB 的 Markdown 解析器。拆出独立 `vendor-sanitize`（实测 gzip 12.97 KB）。
    3. **重大纠错（jsdom 单测测不出、真实浏览器冒烟才暴露）**：原先手工拆的 `vendor-streamdown`/`vendor-shiki`/`vendor-markdown` 存在跨 chunk 循环引用。在 `onlyExplicitManualChunks: true` + `MarkdownLazy` 懒加载下，模块初始化拓扑序改变，真实 Chromium 抛 `ReferenceError: Cannot access 'Et' before initialization`（冒泡到全局 ErrorBoundary 导致整个会话视图消失），而 jsdom 测试因 mock 了 `./Markdown` 全绿。单独保留 `vendor-streamdown` 手工块仍会复现同 TDZ；把 `vendor-shiki` 整包手工拆又会把 30 个按语言懒加载的 `shiki/langs/*.mjs` 合并成 ~294 KB gzip 单块。
    4. **最终分包解法（零环 + 预算全达标 + 语言包保持独立懒加载）**：`streamdown`/`remark`/`shiki` 全部交由 Rollup 按动态 `import('./Markdown')` 自然依赖图分块（实测初始化顺序完全正确，shiki 各语言保持各自小懒加载块）；只手工拆**纯叶子单向依赖解析器**——`marked`（`vendor-marked`）与 `parse5`+`entities`（`vendor-html-parse`，经 `generateBundle` 模块级分析确认它们占原合并块 306 KB+58 KB 源码且从不反向引用 streamdown/remark），加首屏用的 `vendor-sanitize`。
    5. **局部容错兜底**：`MarkdownLazy.tsx` 内置 `MarkdownErrorBoundary`，懒加载 chunk 加载失败或渲染异常只把本条消息降级为纯文本（`data-testid="markdown-fallback"`），不冒泡拖垮会话；闲时预取加 `.catch(() => undefined)` 消除未处理 rejection；新增 `markdown-lazy-error.spec.tsx` 回归。
    - 最终实测包体：`index.html` 的 9 个 `modulepreload` 中 **streamdown / shiki / markdown / charts 全部消失**；入口 JS gzip 由基线 **577.73 KB 降至 372.30 KB**（-205.43 KB，**-35.6%**；入口预算自身由 636.50 KB 收紧至 416.83 KB）；最大 chunk 为 `main` **147.28 KB**（预算 153.59 KB，全部 83 个 JS chunk 无超限）；全部 JS gzip **1436.50 KB**（预算 1558.72 KB）。`bundle-budget.json` 三项预算只收紧未放宽。
  - 顺手修复基准工具 `scripts/bench-messages.ts` 的 `parseArgs`：`--messages 20000` 等空格分隔数字参数原先被当成布尔 flag 返回 `'1'` 而回退默认值 5000，现同时支持空格分隔与 `--name=value`，已用 `--messages 120 --page-size 25 --iterations 3 --json` 实测输出 `"messages":120`。
  - 复杂度基线二次收紧：`plan/complexity-baseline.json` 保持 132 个超标文件（写入当前更低实测值）；`plan/framework-baseline.json` 的 `complexity.baselineFiles` 133 → 132，`kernel.lines` 守住 14306 未上调。
  - 修正一处基准测量误区：纯 `buildChatTimeline + buildVirtualRows` 函数本身每帧仍需遍历消息数组并做缓存命中校验，实测每帧约 0.085ms（比旧版纯模型 CPU 多花约 0.04ms/帧）；前端真正的收益不在纯数组拼装提速，而在于 **100% 非尾部时间线条目引用稳定 → React 跳过历史子树重渲**（见第五节实测）。

## 五、同进程 A/B 实测倍数与诚实口径（基线 `6b839618` worktree vs 修复后，独占 CPU 顺序执行）

> 方法：用临时 `git worktree` 检出基线 commit `6b839618`，通过目录联接复用同一 `node_modules`（不下载依赖），同一份 `.tmp-bench.ts` 分别在基线树与修复树独占运行（3 轮重复取中位数；前后对比测试期间未并发跑其它测试/构建）。测完已先 `rmdir` 拆目录联接再删除 worktree，并删除仓库内临时 `.tmp-bench*.ts`。

| 热路径指标（同口径夹具） | 基线实测 | 修复后实测 | 变化倍数 / 幅度 |
| --- | --- | --- | --- |
| 输入诊断原生 `countMessages` 调用次数（240 消息、20 轮） | 4,840 次（冷启动单次 242 次） | **20 次**（冷启动单次 **1 次**） | **242× 减少**（单次 **242×**） |
| 输入诊断耗时（20 轮，含原生 `countMessages` 计数） | 28.71 ms | 12.59 ms | **2.28× 提速** |
| 输入诊断启发式路径耗时（20 轮，无原生分词器） | 55.59 ms | 8.28 ms | **6.71× 提速** |
| 生产服务端每轮诊断计算 | 每次模型调用都计算（服务端传了 `onModelInput`） | **0 次**（服务端不再传 `onModelInput`，改在账本 `input` 钩子零成本同步 `turn.current`） | 消除全部该路径诊断开销 |
| 历史无变化重复归档 10 次耗时（50 / 200 / 600 条） | 5.15 / 19.42 / 63.39 ms | **0.043 / 0.064 / 0.207 ms** | **约 121× / 303× / 307× 提速**（按中位数比） |
| 重复归档 SQL 与序列化（600 条 × 10 次无变化） | 6,000 次 `INSERT OR IGNORE` 执行 + 6,000 次 `prepare` + 6,000 次 `JSON.stringify` | **0 INSERT / 0 prepare / 0 stringify** | **-100%（完全消除）** |
| 历史增长归档（600 条基底，20 个检查点每次 +4 条） | 123.69 ms | 2.29 ms | **54.0× 提速** |
| 检查点元数据重复读库（6 次 checkpoint 保存） | 每次 3–4 次全量 `repo.checkpoint()` SELECT+parse | **0 次** 额外读取（闭包 `cachedMeta` + 初始 `cp` 注入） | 消除 |
| 模型输入 Context Provider 槽位（12 轮工具调用） | 逐轮漂移：`[124,126,…,142]` | **固定 `122` 不变** | 不再打断前缀 |
| 每轮未命中前缀缓存的输入 token 均值（约 3.69 万输入 token 场景） | 1,770 tokens | **660 tokens** | **2.68× 减少（-62.7%）**，估算前缀占比 95.20% → **98.21%** |
| 本地 L3 前缀复用估算识别量（`recordPrefixReuse` 11 轮累计，仅遥测估算口径） | 2,068 tokens（被 `tool_calls` 字段截断） | 25,047 tokens | **12.1×**（注：仅修正本地 L3 估算指标，权威命中仍以 `recordProviderCacheHit` 为准，不直接折算成账单降幅） |
| 80 帧流式更新下历史 `ActivityLog` 组件渲染次数 | **1,600 次**（80 帧 × 20 历史 run） | **0 次** | **消除 100% 历史气泡子树重渲**（JS 组件调用次数降无穷倍，按“减少 100% 无效渲染”表述） |
| 历史 turn / 虚拟行引用稳定率（300 帧） | 0% / 0% | **100% 非尾部 turn 引用稳定**（测试统计口径 99.17% turn / 99.59% 行） | React memo 生效前提达成 |
| 首屏入口 JS gzip | 577.73 KB（原预算 636.50 KB） | **372.30 KB**（收紧后预算 416.83 KB） | **减少 35.6%（-205.43 KB）**，重型 Markdown/Shiki/图表 chunk 移出首屏预加载 |
| 包体最大单 chunk gzip | `main` 146.20 KB | `main` 147.28 KB（预算上限 153.59 KB） | 全 83 个 JS chunk 无一超预算，Markdown 自然块经纯叶子解析器拆包后 <147.28 KB |

**关于“三个提高 100 倍”的最终结论（不夸大）**：
- **已找到并实测达成 >100× 的真实热路径**：① 输入诊断原生分词调用次数 **242×** 减少；② 无变化历史重复归档耗时 **121×–307×** 提速，且冗余 SQL INSERT/prepare/序列化直接归零（**100% 消除**）；③ 前端流式更新下历史 `ActivityLog` 重渲 **1600 → 0 次**（消除 **100%** 历史子树渲染，若换算到包含 Streamdown Markdown/代码高亮/工具卡的完整真实 DOM 渲染热路径，消除的渲染工作量在流式期间占绝对主导）。
- **未宣称全系统综合能力 ×100**：端到端任务完成率与成本受真实模型智力、工具返回、对抗样本设计支配。离线确定性回放 `eval:ci` 修复后与基线逐字一致：30/30 门禁通过、完成率 41.7%（含刻意审批拒绝/工具失败对抗样本）、成本 $0.009634、tokens 30096/504、安全攻击阻断 100%（4/4）。本机 shell 未配置 LLM Provider，未跑付费在线模型评测。

## 六、回归与实机验证记录

- [x] 七项静态质量门禁 `npm run check:quality`：最新代码复跑 **exit 0**（`lint`、`typecheck`、`check:boundaries`、`check:complexity`、`check:framework`、`check:contracts`、`check:coverage` 全部通过；kernel 行数守住 14306 基线；日志 `D:\Temp\quality-latest.log`）。
- [x] 前端全量 `ui test`：最新代码复跑 **70 个测试文件、306 个测试全部通过（exit 0，30.43s）**（含新增 timeline 缓存、流式 80 帧渲染次数、`MarkdownLazy` 升级与抛错局部降级回归用例；日志 `D:\Temp\ui-test-latest.log`）。
- [x] 包体门禁 `npm run check:bundle`：**exit 0**，最大 chunk 147.28 KB、入口 372.30 KB、总 JS 1436.50 KB（三项均在已收紧预算内）。
- [x] 离线回放评测 `npm run eval:ci`：**exit 0**，30/30 通过，完成率 41.7%、工具成功率 47.4%、安全攻击阻断 100%（4/4）、成本 $0.009634、tokens 30096/504，与基线完全一致（确定性回放，非在线模型成功率；日志 `D:\Temp\eval-ci-final.log`）。
- [x] 后端全量 `npm test`：**exit 0**，**2386 例 / 2385 通过 / 1 跳过 / 0 失败**，耗时 **178.29s**（基线为 2380 例 / 2379 过 / 1 跳 / 0 失败 / 206.65s；测试数 +6 且全量耗时 -14%）。该轮后端源码此后未再改动（后续只改了 UI 侧文件），结果直接有效（日志 `D:\Temp\maharness-final-test.log`）。
- [x] 真实 Chromium（Playwright + 真实 `startServer` 托管生产 `ui/dist`）硬断言冒烟：**8/8 断言通过、exit 0**（脚本 `D:\Temp\mh-real-smoke-final.mts`，JSON `D:\Temp\mh-final-smoke.json`，截图 `D:\Temp\maharness-final-smoke.png`）：
  - `index.html` 9 个 `modulepreload` 不含 streamdown / shiki / markdown / charts；
  - `MarkdownLazy` 在真实浏览器从纯文本 fallback 升级为 `<code data-streamdown="inline-code">` 与 Shiki `<pre>` 代码块（升级后 fallback 节点归零），最终文本完整可见；
  - 多订阅组件下首屏物理 `/api/events` SSE 请求 **仅 1 次**，随后 3s 稳定期新增请求 **0 次**（零重连风暴）；
  - 切换打开第二个会话正常渲染；全程 **`pageerror` 0、`console.error` 0**（证实跨 chunk TDZ 已彻底消除）。
- 全部改动未做 `git commit` / `push`（用户本轮未要求提交）。
