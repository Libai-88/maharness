# maharness 第二轮体验 10× 审计与攻坚备忘（2026-12-29）

> 范围约束：严格单机、本机、自包含，不引入多主机/团队协调层；所有指标用同口径真实测量，不虚报倍数、不放宽门禁、不改评测脚本调绿；所有改动暂不 git commit/push（基于第一轮未提交工作区继续）。
> 基线 commit：`6b839618`（含第一轮未提交改动）。

## 一、本轮侦察坐实的根因（file:line）

### 1. 服务端流式事件写放大与整行 JSON.parse 风暴（最严重）
- `server/run/executor-flow.ts:153-156`：除 `assistant_done` 外所有 `AgentEvent`（含每个 token 的 `delta`、`reasoning`）都调 `repo.update(record, {}, type, data)`。
- `server/run-store.ts:427-435` `RunsRepo.update`：即使 patch 为 `{}` 也开 SQLite 写事务 → `this.get()`（`SELECT record` + `JSON.parse` 整条 RunRecord）→ `JSON.stringify(record)` → `UPDATE runs_v2 SET status=?, record=?` 全行重写 → `append()`（`SELECT COALESCE(MAX(seq),0)+1` + `INSERT INTO run_events_v2`）→ 提交写事务。
- `server/run-service.ts:76-79`：`RunJournal.onEvent` 每次广播前对活跃任务执行 `store.runs.get(event.runId, tenantId)`（又一次 `SELECT record` + `JSON.parse` 整条 RunRecord）+ `Object.assign(active.record, ...)`。
- `server/routes/run-events.ts:93-98`：SSE `drain()` 每次拉 `drainEvents`（`SELECT *` + 逐行 `JSON.parse`）后调 `service.get(run.id, run.tenantId)` 只为查 `RUN_TERMINAL.has(status)`（又整条 `SELECT record` + `JSON.parse`）。
- `runs_v2` 已有部分唯一索引 `runs_v2_session_active`（`run-store.ts:81-82`）；`status` 是独立列，查终态根本不需要取/解析 `record` 大字段。
- 结果：一次数千 token 的回答产生几千次 `runs_v2` 无意义重写 + 几千次写事务提交 + 上万次整条 RunRecord `JSON.parse` + `run_events_v2` 按单碎片膨胀。切回活跃会话 `resumeSessionRun` 从 `after=0` 重放所有碎片行，进一步放大延迟与内存。

### 2. 切会话活跃 run 探测拉取最多 500 条完整 RunRecord
- `ui/src/hooks/use-session-load.ts:69-71` 每次切换会话调 `runsApi.list(activeId)` → `server/routes/runs.ts:105` `store.runs.list()`（`LIMIT 500` 全字段 `record`）→ `JSON.parse` 500 条含 `answer` 全文的 RunRecord 并通过 HTTP 传输，仅为 `rows.find(row => !row.parentId)` 且 `activeSet.has(row.status)`。

### 3. 断流重试 8 次耗尽后把“后台仍在运行的任务”误判为失败并永久停止订阅
- `ui/src/run-subscription.ts:210-215` 连续失败 ≥8 次后 `handlers.onError('订阅已断开，任务仍保存在任务列表...', 'network')` 并 return。
- `ui/src/chat/stream-handlers.ts:156-185` `handleError` 对非 `aborted`/`busy` 错误执行 `streaming: false` + `error` 横幅 + `setStreaming(false)`。此后网络恢复也不会自动重连（只能手动切会话/刷新）。
- `server/routes/run-events.ts:89` `X-Maharness-Stream-Id` 恒为 `run.id`——排除“服务端重启换 streamId”分支为现实风险（低优先，不改）。

### 4. 输入框草稿串台、历史翻页失灵、命令匹配过窄
- `ui/src/hooks/useChatComposer.ts:45,66-69`：`input` 为单一 state，切 `sessionKey` 只清 `quote`/`emojiOpen`，**A 会话写到一半的文字会原样带进 B 会话**（误发风险），刷新页面草稿全丢；`useComposerImages.ts:37-40` 切会话直接清空图片草稿（图片属隐私/体积较大，保留不持久化图片到 localStorage 的边界：文本草稿持久化到 localStorage，切会话时图片仍按现有行为清空但不再串文字）。
- `ui/src/hooks/useChatComposer.ts:180`：`ArrowUp` 条件 `!input` ——第一次按 ↑ 填入历史后 `input` 非空，第二次按 ↑ 永远失效；多行文本编辑中未判断光标行，易误劫持方向键；`inputHist`（上限 30）仅内存保存刷新即丢。
- `ui/src/hooks/useChatComposer.ts:38-42`：`filterCommands` 仅 `name.startsWith(query)`，不支持子串/子序列/中文描述匹配。

### 5. 流式期间非消息子树被频繁击穿重渲
- `ui/src/components/ChatView.tsx:67`、`SessionHeader.tsx:12` 未 `memo`；`ChatComposer` 也未 `memo` 且 `useChatComposer` 每次返回新对象字面量，`top`/`details` 为每次渲染新建的 JSX。
- `ui/src/App.tsx:321` `onLoadMoreSessions={() => void loadMoreSessions()}` 每次渲染新引用，传给 `Sidebar`（虽已 `memo`）直接击穿；`projectViewProps` 同理需核查稳定化。
- `ui/src/hooks/use-stream-buffer.ts:15-48` 每 rAF（16ms）更新 `messages` 触发 `App` → `AppView` → `ChatView`/`SessionHeader`/`Sidebar`/`ChatComposer` 整链重跑。

## 二、攻坚方案与对标（严格本机边界）
1. **服务端流式管道（对标 OpenAI Codex / LangGraph 事件合批与状态分离）**：
   - 执行器新增本 run 级 `delta`/`reasoning` 短时合批器（窗口 ~32ms 且字符上限如 240 字，首包立发，切换类型/非文本事件/`assistant_done`/异常/`finally` 前同步 flush 剩余缓冲，计时器 `unref` 并 `clearTimeout`）。合并只拼接 `.text`，前端 `case 'delta': h.onDelta(String(d.text))` 纯拼接投影数学等价；每条落库合并事件仍由 `append` 分配连续 `seq`（不预占 seq、不产生跳号）。
   - `consumeEvent` 中 `delta`/`reasoning` 在无需状态转移时改走 `repo.append`（纯事件追加），不再触碰 `runs_v2` 行；`RunJournal` 的 `onEvent` 对 `delta`/`reasoning` 跳过 `store.runs.get` 刷新；`RunsRepo` 增加轻量 `status(id, tenantId)`（`SELECT status FROM runs_v2 WHERE id=? AND tenant_id=?`）供 `drain` 终态判断。
   - 切会话活跃 run 接口：`GET /api/v2/runs?sessionId=...&activeOnly=1&summary=1` 走 `store.runs.active()`（status 索引 + `runs_v2_session_active` 路径）过滤 `!parentId` 并只返回 summary 字段；前端 `use-session-load.ts` 改用它。
2. **断流自愈（对标 Claude Code / Codex 断网续传）**：订阅不再因重试次数耗尽调用破坏性 `onError('network')`；连续错误时通过 `onStatus` 汇报非阻断重连状态，保留气泡正文和 `streaming` 状态，指数退避封顶（如 4s）持续重连，监听 `window` `online` 事件立即重连；只有用户主动 abort 或任务终态才结束。`progress.errors` 收到有效帧即清零。
3. **输入框产品级体验（对标 Claude / ChatGPT / 终端历史导航）**：按 `sessionKey` 隔离草稿并用 `localStorage` 持久化文本（限量 LRU，如最多 50 会话、单草稿 16,000 字以内，异常安全降级）；`ArrowUp`/`ArrowDown` 完整历史游标浏览（光标在非首行不拦截 ↑，↑ 进入历史时暂存当前草稿，↓ 回到最新后恢复草稿），发送历史持久化到 `localStorage`（上限 50）；`filterCommands` 支持名称前缀 > 名称子串 > 名称子序列 > 描述匹配排序。
4. **前端渲染隔离**：`SessionHeader` memo；`useChatComposer` 回调全部 `useCallback` 稳定 + 返回对象 `useMemo`，`ChatComposer` memo；`ChatView` 中 `top`/`blocking`/`details` 用 `useMemo`、`NOOP` 常量兜底回调，`runControls`/`runDetails` 在 `AppView` 中 `useMemo`；`App.tsx` 中 `onLoadMoreSessions` 等传给 `Sidebar` 的回调 `useCallback` 化，`projectViewProps` 引用稳定化。以 80 帧流式单测断言 Sidebar/SessionHeader/ChatComposer 重渲接近 0，并用真实 Chromium 测流式打字 p50/p95 延迟。

## 三、同口径基线与实测结果

> 诚实原则：只报同一脚本、同一机器、同一工作集上的实测比值；不把“减少的工作量倍数”偷换成未测的端到端延时倍数；未达 10× 的项明确写真实值。

### 3.1 服务端流式管道（真实 `Store(':memory:')` + `RunService` + fake runner + `service.subscribe` 模拟 drain）
基准脚本：`D:\Temp\mh-bench-stream.mts`；基线 JSON：`D:\Temp\bench-stream-baseline.json`；最终代码重跑 JSON：`D:\Temp\bench-stream-after-final.json`。
场景：2,000 个 `delta` 碎片（`片段i·`）+ `assistant_done`。`elapsedMs` 从 `service.create` 后到收到终态 `state` 事件即停表（脚本中尾部 20 次 `setTimeout(2)` 收尾 drain 循环位于停表之后，不计入运行耗时）。

| 指标（burst2000 除标注外） | 基线 | 最终版 | 同口径倍数 |
|---|---:|---:|---:|
| 纯运行耗时 `elapsedMs`（burst2000） | 978.21 ms | 55.01 ms | **17.78×** |
| 纯运行耗时 `elapsedMs`（networkPaced2000，`setImmediate` 步进） | 1,000.60 ms | 41.38 ms | **24.19×** |
| `runs_v2` UPDATE 次数 | 2,003 | 3 | **667.67×** |
| `runs_v2` SELECT 次数 | 6,018 | 73 | **82.44×** |
| `run_events` INSERT 次数 | 2,005 | 60 | **33.42×** |
| `run_events` SELECT 次数 | 4,035 | 141 | **28.62×** |
| 已统计 SQL 语句总执行数 | 14,061 | 277 | **50.76×** |
| `JSON.parse` 调用次数 / 解析字符数 | 8,022 / 7,873,247 | 132 / 194,692 | **60.77× / 40.44×** |
| `JSON.stringify` 调用次数 / 序列化字符数 | 4,007 / 2,653,694 | 62 / 56,299 | **64.63× / 47.14×** |
| 持久化 `delta` 事件行数 | 2,000 | 55 | **36.36×** |
| 实时下发 `delta` 帧数 | 2,005 | 60 | **33.42×** |

- 正确性不变量：`finalStatus='completed'`、`finalAnswerExact=true`、`persistedReplayExact=true`、`streamedLength` 前后均为 12,890（逐字无损）；所有落库事件 `seq` 连续无跳号；计时器 `unref` 且退出前 `close()` 清尾包。
- `runFinished` 生产路径额外把 `service.get`（整行 JSON.parse）降为 `runs.status()` 列点查（`SELECT status ...`），上表为了严格同口径仍按旧 drain 统计，因此生产实际收益更高。
- 活跃根任务摘要 `activeRootSummaries`（`GET /api/v2/runs?activeOnly=1`）：同轮压测 `oldMs=81.587` vs `newMs=0.113`（**721.8×**），JSON payload `14,487,061 B` → `154 B`（**94,071×**）。
- **规划修订记录（按真实证据调整）**：第二节原设想切会话用 `activeOnly=1&summary=1` 纯摘要替换 `currentRun`。实装时发现 `RunControls`/`currentRun` 需要 `cost` 等完整 `RunInfo` 字段，若强塞 summary 会丢失费用/详情渲染。因此改为：
  - 切会话当前 run 探测用 `runsApi.latestRoot`（`GET /api/v2/runs?sessionId=...&rootOnly=1&limit=1`，SQL 过滤 `parent_id IS NULL` + `LIMIT 1`，返回 1 条完整 `RunInfo`）；
  - 全局活跃任务轨道用 `activeOnly=1`（`activeRootSummaries`，SQL 只取 7 个摘要字段、不读 `answer`）。

### 3.2 真实浏览器内 HTTP 端到端实测（Chromium + Express + SQLite 全链路）
脚本：`D:\Temp\mh-r2-e2e.mts`，结果：`D:\Temp\mh-r2-e2e.json`。同一真实会话预置 181 条历史根任务（每条 `answer` ≈ 19 KB），在 Chromium 页面上下文内真实 `fetch`（含服务端 SQL、整行 `JSON.parse`/`stringify`、loopback HTTP 传输、浏览器接收字节，预热后取均值，旧接口 12 轮 / 新接口 20 轮）：

| 指标 | 旧请求 `?sessionId=...&limit=500` | 新请求 `?sessionId=...&rootOnly=1&limit=1` | 倍数 |
|---|---:|---:|---:|
| HTTP 响应体字节数 | 12,178,111 B（11.61 MiB） | 67,659 B（66.07 KiB） | **179.99×（缩小 180 倍）** |
| 端到端平均时延 | 196.38 ms | 3.01 ms | **65.24×** |
| 平均时延 P50 | 195.20 ms | 3.00 ms | **65.07×** |

### 3.3 前端渲染隔离：探针计数 A/B（先红后绿）
测试文件：`ui/src/tests/stream-subtree-isolation.spec.tsx`（模块级探针组件作为被测组件无条件渲染的子组件：父组件不重渲染 React 就不会访问子组件；memo bailout 时探针计数必为 0）。修复前 5/5 全红，修复后 5/5 全绿：

| 场景 | 修复前探针重渲 | 修复后 | 削减倍数（重渲工作量口径） |
|---|---:|---:|---:|
| 父组件 60 次独立 `act` 更新时 `SessionHeader`（内部 `SessionStatusOrb` 探针） | 60 次 | ≤ 2 次 | **>30×** |
| 60 帧 `messages` 流式更新期间 `ChatComposer`（阳性对照确认 `ChatView` 重跑 ≥60 次，`InputGroupTextarea` 探针） | 60 次 | ≤ 4 次 | **≥15×** |
| 输入框连续打字 20 字时 `StaticChatThread`（整个时间线子树探针） | 20 次 | ≤ 2 次 | **≥10×** |
| `useProjectSelection` 连续 20 次重渲的 `projectViewProps` 引用 | 每次新建 | `Object.is` 恒定 | — |
| `<App>` 触发 `onTraceOpenChange` 切换后 `onLoadMoreSessions` 等 13 个回调引用 | 每次新建击穿 `Sidebar` memo | 恒定引用 | — |

> 边界说明：以上是**真实重渲调用次数**的同口径削减倍数，不虚报为“浏览器打字 INP 延迟提升 10 倍”。在原本已仅数毫秒的主线程操作上，物理帧率（16.7ms/帧）和输入事件派发开销决定了端到端延时不可能在健康区间再压 10 倍；真正消除的是每次按键/每帧重复渲染整棵组件树的无谓工作。

### 3.4 输入框、断流自愈与完整渲染的真实 Chromium 端到端验证
全部基于真实生产 `startServer()` + 本地自建的 OpenAI 兼容 SSE 模拟模型（`http://127.0.0.1:<port>/v1`，零外部付费调用）+ Chromium 1440×900：

1. **断流自愈与游标续传**：Playwright 拦截第一条 `/api/v2/runs/:id/events`，读出数据库真实前 40 条事件（覆盖到 `seq=30`）后 `route.fulfill` **提前 EOF** 模拟服务端断流。
   - 断流窗口内 UI 真实出现温和提示 `正在自动重连`（`reconnectBannerSeen=true`），未弹红错、未把任务判死。
   - 约 1s 退避后自动发起第二条 SSE 连接（`runStreamRequests` 由 1 增至 2），请求头 **`Last-Event-ID: 30` 精确等于首条流最后消费的游标 `hijackLastSeq=30`**。
   - 模拟模型共输出 900 个编号片段（`tok0000`…`tok0899`，总长 6,300 字符）：恢复后 DOM 中完整精确序列 `<p>` 命中数 `pExactCount=1`、整页完整序列出现次数 `fullSeqCountInBody=1`、结尾 `tok0899` 仅 1 次、重连提示自动消失；服务端 `RunRecord.answer` 长度 `6,300` 字符且与期望串 `===` 相等。
   - 注：自动化断言第 10 条文案沿用了早期草稿名“600 片段”，实际运行参数与结果均为 **900 片段 / 6,300 字符**（以 `answerLen=6300` 与 `tok0899` 实测证据为准）。
   - 左栏会话列表同步显示最新回复前缀摘要，因此页面 `innerText` 中 `tok0000` 共出现 2 次（左栏预览 1 次 + 正文 1 次），正文 `<p>` 恰好 1 份，无重复消息气泡。
2. **草稿持久化**：输入 `爸爸的草稿跨刷新保留-R2` 后真实 `page.reload()`，输入框恢复值与原文逐字相等（按会话隔离 localStorage）。
3. **模糊斜杠命令**：真实键盘逐字输入 `/模型`，菜单精确过滤出内置 `/model <名称> 切换模型（如 /model deepseek-chat）`（中文描述模糊匹配生效，截图留存）。
4. **HTTP 路由参数**：`GET /api/v2/runs?...&activeOnly=1` 返回 HTTP 200 且返回数组元素均不含 `answer` 字段；首屏 `useSessionLoad` 实际发出的请求确认为 `?sessionId=...&rootOnly=1&limit=1`（另有既有 `?summary=1` 全局轮询）。
5. **零运行时错误**：全程 `pageerror = 0`、`console.error = 0`（无跨 chunk TDZ、无渲染崩溃）。

实机截图：
- `D:\Temp\maharness-r2-experience.png`（900 片段流式任务完成态，`执行完成 · sim-model · Token 932`）
- `D:\Temp\maharness-r2-composer.png`（输入 `/模型` 模糊匹配 `/model` 菜单）

## 四、全量门禁与测试证据（未放宽任何基线、未改评测脚本）

| 门禁 / 测试 | 结果 | 备注 |
|---|---|---|
| 后端全量 `npm test` | **exit 0**：2,392 测试 / pass 2,391 / fail 0 / skip 1，179.85s | 日志 `D:\Temp\maharness-test-r2b.log`、退出码文件 `D:\Temp\maharness-test-r2b.exit`。跑完后未再修改任何 `server/` 源码 |
| 新增服务端回归测试 | `stream-batching.spec.ts` 4 例 + `stream-terminal-status.spec.ts` 2 例全过 | 含 SQL/UPDATE 预算红线、慢流首包不攒尾、中止尾字不丢、极简 mock 回退与 drain 异常清理防心跳泄漏 |
| 前端全量 vitest | **exit 0**：74 个测试文件、319 例全过（25.84s） | 第一轮基线为 70 文件 306 例；净增 4 个测试文件 13 例，日志 `D:\Temp\ui-test-r2.log` |
| 类型检查 | `npm run ui:typecheck` = 0；根 `npm run typecheck` = 0 | 两者覆盖不同 tsconfig，均已验证 |
| `npm run check:quality` | **exit 0（七项全过）** | lint、typecheck、boundaries、complexity、framework、contracts、coverage 全过，日志 `D:\Temp\quality-r2e.log` |
| 复杂度基线 | 通过（扫描 1,375 文件，0 超标恶化） | **`plan/complexity-baseline.json` 未改任何基线数值**；通过拆函数达标 |
| 构建与包体预算 `ui:build` + `check:bundle` | **exit 0** | 入口 gzip **373.50 KB**（预算 416.83 KB；第一轮 372.30 KB，仅 +1.2 KB 承载草稿/历史/模糊命令/稳定引用壳）；最大 chunk 148.41 KB（预算 153.59 KB）；全部 JS 合计 1,437.70 KB。保留 `onlyExplicitManualChunks`，未手拆 react/streamdown/shiki |
| 离线评测 `npm run eval:ci` | **exit 0：30 通过 / 0 失败** | 安全攻击阻断 4/4（100%），日志 `D:\Temp\eval-r2.log` |

## 五、攻坚中抓到并根治的真实新缺陷与踩坑复盘

1. **SSE `drain` 异常泄漏心跳定时器，把进程永久吊死（高严重度稳定性隐患，测试期实锤）**
   - 现象：第一轮后台全量测试在 `run-events-backpressure.spec.ts` 挂起 2 分钟以上，进程存活但 CPU 时间几乎不动。
   - 根因：该测试手搓的极简 `deps.store.runs` mock 只有 `events` 没有 `status` 方法；`drain` 在 `res.emit('drain')` 回调里抛 `runs.status is not a function` → `await` 链中断且未执行 `cleanup()` → 15 秒心跳 `setInterval` 永不清理 → Node 事件循环被永久占住。同理，生产中任何 `drain` 未捕获异常都会漏掉 interval 与订阅。
   - 修复：`runFinished(run, deps, service)` 在无 `status` 时回退 `service.get`；`drain` 包进 `try { runStreamStep(...) } catch { cleanup(); res.end(); }`——生产异常转化为优雅关闭连接，让客户端按游标自愈重连，绝不漏 interval。补 `stream-terminal-status.spec.ts` 断言异常时 `unsubscribed=true` 且 `res.end` 恰好 1 次。
2. **极简 `repo` mock 缺少新方法导致既有测试失败**
   - `executor-flow.ts` 直接调 `repo.appendStreamEvent` 使 `executor-flow.spec.ts` 极简 mock 报 TypeError；增加 `appendStreamOrUpdate(repo, record, type, data)`（有 `appendStreamEvent` 走快路径，否则回退 `repo.update`）后全绿，兼顾生产快路径与接口向后兼容。
   - `run-store.ts` 类内委托曾险些因同名方法自递归（`appendStreamEvent` 内再调 `this.appendStreamEvent`），改为 `rq.appendStreamEvent(...)` 模块命名空间显式调用。
3. **React 19 `<Profiler onRender>` 不能用来数“子树重渲”**
   - 实测同一 `act` 内 5 次 `rerender` 被 React 19 自动批处理合并为 1 次提交；而每次独立 `act` 提交时，即使子树 `memo` bailout，只要父组件每次新建 `<Profiler>` 的 JSX children，Profiler 自身也会提交并触发 `onRender`（实测 `memoCb=6` 与 `plainCb=6` 一样）。
   - 结论：Profiler `onRender` 统计的是宿主提交而非目标组件函数执行；改用被测组件内部无条件渲染的叶子探针组件做计数才科学（该方法学已在测试中固化）。
4. **测试脚本本身缺少防挂死超时**
   - 原 `scripts/run-tests.mjs` 使用 `spawnSync` 无 `timeout`，node:test 默认单测试超时为 Infinity。已补 `--test-timeout=120000`（单测试 120s，正常全量 180s 单测试最长数秒不会误伤）与外层 `spawnSync` `timeout: 15 * 60 * 1000` 双保险。
5. **浏览器自动化工具链两个隐蔽坑**
   - `tsx`（esbuild `keepNames`）会给传给 `page.evaluate` 的函数注入 `__name(...)` 辅助调用，而 `__name` 只定义在 Node 端 → 浏览器内 `ReferenceError: __name is not defined`。改为向 `page.evaluate` 传字符串表达式（内部自包含）后解决。
   - Playwright `context.setOffline(true)` 通过 CDP 模拟网络离线只阻止**新请求**，不会掐断**已建立**的 fetch 响应流（首轮因此出现“断网 650ms 但 SSE 连接数仍为 1、无重连日志”的现象）。改用 `page.route` 对首条 SSE 提前 EOF 模拟真实断流，才测到了真正的自愈链路。
6. **复杂度/行数门禁收敛（不改基线，纯结构化拆分）**
   - 为压行数多次尝试紧凑对象字面量均被 biome `objectWrap: preserve` 按混合属性展开。最终采用正向结构拆分，反而降低圈复杂度、提升可测性：
     - `ui/src/chat/composer-keyboard.ts`：从 `useChatComposer` 抽出纯键盘状态机 `handleComposerKey`（含 IME `isComposing`/`229` 保护、命令菜单导航、Enter 提交、历史导航、Esc 关面板/停止），`useChatComposer` `functionLines` 从 218 降回基线 202 内；
     - `use-project-selection.tsx`：抽出内部 `useProjectViewProps` 子 hook（主 hook 从 64 行降回 ≤60）；
     - `use-app-bootstrap.ts`：新增 `useInitialBootstrap` 与 `usePreloadSecondaryViews` 两个挂载副作用 hook，`App.tsx` 从 `lines 416 / functionLines 375` 降回 `411 / 371` 基线以内。

## 六、“全部方面增强 10 倍”的诚实结论与下一轮杠杆

- **实测超过 10× 甚至数百/数千倍的硬指标**：
  - 流式落库 `runs_v2` 行重写次数 **667.7×** 减少；SQL 总执行数 **50.8×** 减少；整行 `JSON.parse` 次数 **60.8×** 减少；流式服务端纯运行耗时 **17.8×–24.2×** 缩短；SSE 实时下发帧数 **33.4×** 减少。
  - 切会话任务探测真实 HTTP 响应字节 **缩小 180×**、端到端时延 **快 65.2×**；全局活跃任务摘要查询 **快 721.8×**、负载缩小 **94,071×**。
  - 打字引发的时间线子树重渲 **从 20 次降到 ≤2 次（≥10× 削减）**；流式期间的输入框重渲 **从 60 次降到 ≤4 次（≥15× 削减）**；侧栏、顶栏回调与 props 引用实现零击穿。
- **不能虚报“整体提升 10 倍”的部分（明确说真话）**：
  1. **“任务完成度提升 10 倍”**：`eval:ci` 离线 replay 完成率指标为 41.7%（30/30 门禁通过，与第一轮同口径），不存在“把 41.7% 乘 10 变成 417%”的数学意义。本轮对完成度的真实贡献是**消除断流 8 次后必死、SSE 异常卡死进程、切会话重拉全量超时等系统性失败源**：在 900 片段中途断流的实测中，任务完成与正文精确率从旧逻辑重试耗尽即判死的路径恢复为 100% 无损交付。极端故障场景下的成功率提升是真实且巨大的，但不换算成虚假的百分比倍数。
  2. **“所有体感指标统一快 10 倍”**：浏览器已经处于毫秒级的交互（如 `latestRoot` 3.01ms 查询、单帧内 memo bailout）受显示器刷新周期（16.7ms）与硬件中断延迟物理下限约束，不可能无条件再乘 0.1。我们交付的是底层无效工作的百倍级削减和真实关键链路的数十倍加速。
  3. **包体体积**：本轮新增功能使入口 gzip 从 372.30 KB 微增至 373.50 KB（+0.32%），远好于预算上限 416.83 KB，也远低于原始未优化基线 577.73 KB；若下一轮要冲包体再降 10×（例如入口 <40 KB），需要把重型路由视图全部改为非首屏动态导入并砍首屏必须同步执行的插件/workbench 初始化（属下一轮大改造项，本轮未动以免破坏路由行为）。

- **代码未提交状态**：按本轮边界，两轮全部改动保留在 `D:\DEEPSEEK\maharness` 工作区未 `git commit/push`（`git status --short` 共 77 项变更/新增路径），未触碰外层 `D:\DEEPSEEK` 仓库。

