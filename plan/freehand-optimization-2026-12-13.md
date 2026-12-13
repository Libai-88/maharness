# Freehand 功能优化审查（2026-12-13）

> 性质：只读审计 + 按优先级实施。对照 Microsoft FreeHand 官方 v0.1.5 与当前 `maharness` 分支。
> 约束：只面向 Windows 本机，PowerShell 路线，不引入 bash/WSL/Linux CI。
> 状态（2026-12-13）：P1-1、P1-2、P2、P3、P4 已落代码并通过测试与质量门禁；本轮 P1 大小写修复、P2-A/B/C、P3-A/B 已完成，详见「6. 本轮补强」。

## 0. 官方进展（截至 2026-12-13）

- **v0.1.5（2026-12-09）**：增加上下文压缩的 last-resort fallback；默认关闭自动压缩，只在上下文快放不下或服务报 overflow 时摘要一次；终端界面剥离模型回复、推理、命令和输出中的终端控制序列；`~/.freehand` 收紧为 0700；修复持久 MCP server 崩溃后不自动拉起、大小写重命名 undo 丢文件、`index.lock` 卡死 undo 等问题。
- **v0.1.4（2026-12-08）**：新增 ACP v1（编辑器接入）；浏览器 token 从 cookie 移到自有存储 + Authorization 头；图片预览、数学公式与 undo/rewind 增强。
- **平台**：官方 README 仍写 **Native Windows: coming soon**，当前只支持 macOS、Linux、WSL2；没有原生 Windows 时间表。
- **结论**：不要等官方 Windows 版。Maharness 的 Windows PowerShell 实现是差异化能力，应继续把 Windows 路径、审批、进程树回收做扎实。

持续监控入口：

- https://github.com/microsoft/FreeHand/releases
- https://github.com/microsoft/FreeHand/blob/main/CHANGELOG.md
- https://github.com/microsoft/FreeHand/blob/main/src/freehand/prompt.md
- https://github.com/microsoft/FreeHand/blob/main/src/freehand/runtime/agent.py

## 1. 当前基线（实测/代码）

| 项 | 当前值 |
| --- | --- |
| `probe:surface --profile freehand` | 2 个工具：`powershell_execute`、`recall_tool_result`；schema 424 tokens |
| `freehand` profile | `maxTurns: 200`、`historyEdit: lazy`（第 6 条消息才挂）、`meter: true` |
| 跨 run 历史 | `server/run/create.ts` 的 `buildHistory` 只带 user 与**最终 assistant 文本**；上一轮的 tool_calls/tool 结果全部丢弃 |
| `history_edit` | 只改运行时数组；没有 DB/transcript 写入，run 结束后编辑丢失 |
| 压缩 | `server/routes/index.ts` 始终注入 `compactFn`，在 `contextBudget` 处自动摘要 |
| 单命令超时 | 默认 120s，默认上限 3600s；配置 `powershell.maxTimeoutSec` 可到 86400s（官方 1–86400s） |
| 终端控制字符 | `core` 无 ANSI/CSI/OSC 清洗；仅 vendor 测试里有样例 |

## 2. 优先级清单

### P1-1 跨 run 的 Freehand transcript 连续性（最高优先）

**问题**

官方 Freehand 每个 session 有 `transcript.json`，每轮写回；模型编辑后下一轮继续用。Maharness 每个新 run 都从 DB 重建历史，而且只取 user + 最终 assistant 文本，导致：

- 上一轮的工具结果、工具调用、命令证据在下一轮全部消失；
- `history_edit` 的 forget/summarize/pin 只影响当前 run，下一轮原样回来；
- Freehand 的“模型自己管上下文”在多次对话中事实上不成立。

**方案**

- 复用 **`run_checkpoints_v2`** 作为 Freehand transcript 存储，不新增表、不改 schema：
  - 生产 run 的 checkpoint 实际由 `RunRepository.saveCheckpoint(runId, ...)` 写入，`Store.loadCheckpoint(sessionId)` 对应的 `agent_checkpoints` 在生产路径几乎只用于旧接口/测试，不能作为主来源。
  - 创建新 run 时，先取该 session **最近一个主 run**（`!parentId`）；仅当它是 `freehand` 且已 terminal 时，用 `store.runs.checkpoint(prevRunId).history` 作为种子。
  - 过滤 system/runtime 消息，保留 `user`、`assistant`（含 tool_calls）、`tool`；最多 200 条，首条若是孤立 tool 则丢掉；随后交给 `sanitizeToolHistory` 做协议兜底，避免 provider 校验失败。
  - 再追加当前用户消息与资料引用；`persistCreate` 会覆盖成新 run 的 checkpoint。
- 若 checkpoint 不存在、`turn < 0` 或上一条主 run 不是 freehand，回落到现有 `buildHistory`，不阻塞创建；guided 完全不受影响。

**验收**

- 同一 session 连续两次 freehand run：第二次模型输入能看到第一次的工具结果和最终答复；
- 第一次 run 中 `history_edit forget` 掉的内容，第二次 run 不再出现；
- guided run 仍只带 user/最终 assistant 文本；
- 工具调用与 tool 结果严格成对。

**测试**

- `server/tests/run-service.spec.ts`：同一 session 连续两次 freehand run，第二次创建时的 checkpoint 必须带上上一轮 user/assistant(tool_calls)/tool/assistant；
- `server/tests/run-profile.spec.ts`：种子过滤 system、拒绝 guided/未结束/子任务、200 条截断；
- `core/chat/tests/history-edit.spec.ts`：replace/drop/restore 不破坏 tool 协议。

### P1-2 `history_edit` v2：从“清空”升级为“可编辑”

**问题**

当前只有 `list/pin/forget/summarize`，`forget` 只写固定占位符，不能替换成模型自己的摘要；`assistant` 带 tool_calls 一律不可编辑。官方允许模型直接改 transcript 文本。

**方案**

- 增加 `replace`：把指定消息内容替换为模型提供的新文本；保留 role、tool_call_id、tool_calls 协议壳。
- 增加 `drop`：删除可安全删除的消息；带 tool_calls 的 assistant 与其 tool 结果必须成组处理，不能留下孤儿 tool。
- 增加 `restore`：从 run 的原始归档/checkpoint 取回被 forget 的内容，避免不可逆。
- 保持 `pin`、`forget`、`summarize` 兼容；`system`、最后一条 user、required 消息仍不可改。
- 工具描述与 `freehandSystemPrompt` 补一句“上下文可编辑”，并在 `freehand` 档从首轮或第 2 条消息起挂载，不再等到第 6 条。

**验收**

- 模型能用自己的摘要替换旧工具结果，下一轮仍生效（依赖 P1-1）；
- 删除带 tool_calls 的消息时，要么整组删除，要么拒绝并说明原因；
- 任何操作都不会破坏 OpenAI/Anthropic 工具协议。

### P2-1 压缩语义对齐官方 v0.1.5

**问题**

当前 `compactFn` 一直存在，达到 `contextBudget` 就摘要；官方默认关闭自动压缩，只在“快放不下/服务 overflow”时做一次 last-resort fallback。

**方案**

- `HARNESS_PROFILES` 增加 `contextPolicy: 'threshold' | 'model'`；freehand 用 `model`。
- `model` 模式不主动在普通轮次调用 `compactFn`；仅在估算上下文超过窗口、或 provider 返回 `context_length_exceeded` 时调用一次 fallback，然后重试当前请求。
- fallback 失败时保留原始错误并提示“上下文已满”，不要静默丢消息。
- 记录 trace：`compaction.mode=fallback`、`reason=overflow|window`、tokens before/after。

**验收**

- freehand 在 0.8×窗口时不会提前摘要；到窗口边缘才 fallback 一次；
- guided 行为不变；
- 溢出错误只重试一次，不循环。

### P2-2 终端控制序列清洗（官方 v0.1.5 安全修复）

**问题**

`core` 没有 ANSI/CSI/OSC 清洗。PowerShell 输出、网页内容、模型回复里的 `ESC[2J`、OSC 52 等会进入 trace/UI/剪贴板；官方已把这类字符视为安全问题。

**方案**

- 在 PowerShell 工具输出落库/进模型前增加 `stripTerminalControls()`：移除 C0（保留 `\n\t`）、CSI、OSC、DCS；保留普通 Unicode。
- 在 SSE 文本与 RunInspector 代码块渲染前再兜底一次；不要依赖前端 Markdown 渲染器“碰巧不执行”。
- 对 `\r` 做归一化，避免进度条把日志覆盖成一行。
- 单测覆盖 `\x1b[2J`、`\x1b]52;...\x07`、`\r` 覆盖、正常中文/emoji 不误伤。

**验收**

- 工具输出、trace、UI 均不出现 ESC/OSC；
- 正常日志、颜色语义（如果有）不被破坏；
- 剪贴板不再带控制序列。

### P2-3 首轮模型面收敛到“1 个工具”

**问题**

`probe:surface` 显示 freehand 首轮是 2 个工具（`powershell_execute` + `recall_tool_result`），schema 424 tokens；官方是 1 个 bash、约 0.35K 前缀。`recall_tool_result` 是 Maharness 的长结果分页能力，不能直接删。

**方案**

- 方案 A（推荐先评估）：`recall_tool_result` 改为按需挂载；当 PowerShell 结果被截断并返回 `resultRef` 时，下一轮自动注入 recall 工具，模型可立即分页读取。
- 方案 B：保留 recall，但把 schema 描述压到 1 行，首轮只多约 60–80 tokens。
- 不在没有替代的情况下硬删 recall；否则长结果无法回读。

**实装（2026-12-13）**：采用方案 A。`HarnessProfile` 增加 `resultTool: 'always' | 'lazy'`，guided 为 `always`，freehand 为 `lazy`；`assembleTools` 对 lazy 档只创建不注入，`runToolTurn` 回传 `stored`，工具结果被截断后下一轮才把 recall 推进 `availableTools`/`toolDefs`。同时给 `useCatalog` 加了刷新守卫：freehand 不走目录，避免下一轮被目录刷新覆盖工具面。`probe:surface --profile freehand` 从 2 个工具 / 424 tokens 降到 **1 个工具 / 295 tokens**。

**验收**

- 首轮只看到 shell（方案 A）或 schema 显著下降（方案 B）；
- 发生截断后，模型能拿到 `resultRef` 并在下一轮调用 recall；
- 不破坏 `resultStore` 的会话隔离。

### P3-1 长命令与后台任务

- 当前 `timeoutSec` 上限 3600s；官方 86400s，并允许 `nohup` 式后台任务。
- Windows 不建议直接放开 24h；先增加“后台任务”语义：`Start-Process` + 日志文件 + 任务 ID，模型用 shell 轮询日志。
- 若只放宽超时，必须保留进程树回收、审批和 run deadline 约束，避免孤儿进程。

**实装（2026-12-13）**：默认仍 120s、默认上限 3600s；新增 `powershell.maxTimeoutSec` 配置，显式设置后封顶 86400s（与官方一致）。进程树回收、审批、沙箱 cwd 不变。后台任务不新增工具，freehand 运行时提示改为 `Start-Process` + 日志重定向 + 进程 ID 轮询，避免首轮工具面从 1 个膨胀回 2 个。

### P3-2 MCP 崩溃自动拉起

- 官方 v0.1.5 已修：持久 MCP server 崩溃后下一次调用自动重启。
- Maharness 当前 `cleanupServer` 置 `error`，需要用户 `mcp_reconnect`；`tool-adapter` 不会自动重连。
- 方案：熔断器 half-open 时先重建连接并 initialize；失败再返回原错误；记录 `mcp.restart` trace，避免无限重启。

**实装（2026-12-13）**：`wrapMcpTool` 增加可选 reconnect 回调；工具调用抛传输错误时，`McpRuntime.reconnectServer` 复位熔断、`refresh(reconnect=true)` 重建/重初始化连接并刷新工具列表，然后同一工具只重试一次。成功写 `mcp.restart` trace；重连失败保留重连错误并计入熔断。业务 `isError` 仍视为连接健康，不触发重连。

### P4 Per-turn 文件 undo/rewind（已完成，Windows 本机方案）

- 对齐官方 per-turn undo，但不做无脑覆盖：每轮首次写工具前拍 `start` 快照，checkpoint 落盘前拍 `end` 索引；回滚前校验当前文件哈希，检测到用户改动整次拒绝。
- 排除 `>1MB`、`.git`、`node_modules`、`.venv`、`dist`、`.env`、`kernel/`、`core/chat/` 等敏感/受保护路径；符号链接与越界路径不进入快照。
- 回滚只改工作区文件，不重置对话、checkpoint 或运行状态；子任务随父任务回滚，运行中的任务不允许回滚。
- ACP v1 编辑器接入：官方 v0.1.4 已有；Maharness 是 Web 产品，优先级低于桌面稳定性。
- 原生 Windows 官方版：官方仍 `coming soon`，无 ETA；继续维护自己的 PowerShell 路径，不跟随。

## 3. 推荐执行顺序

1. **P1-1** 跨 run transcript 连续性（先修“编辑会丢”的根因）
2. **P1-2** `history_edit` v2（在持久化之上再增强编辑能力）
3. **P2-1** 压缩 fallback 语义（避免模型上下文被提前改写）
4. **P2-2** 终端控制序列清洗（安全底线）
5. **P2-3** 首轮 1 工具面（先量 eval，再决定 A/B）
6. **P3-1 / P3-2** 长任务与 MCP 自动拉起
7. **P4** per-turn 文件 undo/rewind（已按 Windows 本机方案完成）

## 4. 官方监控清单

每次官方 release 只检查这 5 个问题：

1. `CHANGELOG.md` 是否有新的 context/compaction 语义变化；
2. `prompt.md` 是否仍保持 ~200 词、是否新增 transcript 指令；
3. `runtime/agent.py` 的 `max_turns`、`bash_timeout_s`、`tool_output_max_chars` 默认值；
4. 是否出现 **Native Windows** 支持或 WSL 专用修复；
5. security 段是否新增 token、cookie、终端控制字符、文件 undo 相关修复。

当前结论：官方 v0.1.5 的 5 项变化里，Maharness 需要跟的是 **compaction fallback、终端清洗、MCP 自动拉起**；token/cookie 已用 localStorage + Authorization，不需要跟；原生 Windows 仍无，继续走自己的 PowerShell 路线。

## 5. 执行记录（2026-12-13）

### P1-1 跨 run transcript 连续性（已完成）

- 新增 `freehandTranscriptSeed(previousRun, checkpoint)`：只接受「最近一个主 run、freehand、terminal、turn>=0」的 checkpoint；过滤 system，保留 user/assistant/tool，最多 200 条，首条孤立 tool 丢弃。
- `buildHistory` 在 `record.harnessProfile === 'freehand'` 时优先用该种子；否则维持原来的 user + 最终 assistant 文本。
- **路径纠错**：最初方案写 `Store.loadCheckpoint(sessionId)` / `agent_checkpoints`，追踪生产路径后确认真正每轮写入的是 `RunRepository.saveCheckpoint` → `run_checkpoints_v2`；已改为 `store.runs.list(...).find(!parentId)` + `store.runs.checkpoint(prevRunId)`。该纠错已回填 P1-1 方案段。
- 测试：`server/tests/run-service.spec.ts` 新增连续两轮 freehand 集成用例；`server/tests/run-profile.spec.ts` 新增种子过滤/截断用例。

### P1-2 `history_edit` v2（已完成）

- 新增 `replace`（保留 role/tool_calls/tool_call_id）、`drop`（assistant tool_calls 与同组 tool 结果整组删除）、`restore`（恢复 replace/forget/summarize 前的正文）。
- `assistant` 带 tool_calls 时只允许 `replace` 正文，不允许 `forget/summarize`；system、最后一条 user、required 仍受保护。
- 工具描述升级到 2.0.0；freehand 的 `historyEditAt` 从默认 6 条提前到 2 条（首轮仍不挂，避免首轮多一个工具），`freehandSystemPrompt` 补一句上下文可编辑。
- 顺手修正 `syncHistory`：`drop` 让数组变短时同步下移游标，避免后续新增消息永远同步不出去。
- 测试：`core/chat/tests/history-edit.spec.ts` 覆盖 replace/restore、drop 整组、保护消息、缺少 content；`core/chat/tests/profile.spec.ts` 更新挂载阈值。

### 验证

- `npm run typecheck` 通过。
- `npx tsx --test core/chat/tests/history-edit.spec.ts core/chat/tests/profile.spec.ts server/tests/run-profile.spec.ts server/tests/run-service.spec.ts`：47 项通过。
- `npm run check:quality` 通过（lint/typecheck/boundaries/complexity/framework/contracts/coverage）。

### P2-1 压缩 fallback 语义（已完成）

- `HarnessProfile` 增加 `contextPolicy: 'threshold' | 'model'`：guided 保持按预算阈值摘要，freehand 只在上下文接近硬窗口或 provider 报 overflow 时做一次 last-resort fallback。
- `agent-context.ts` 对 model 策略跳过 `applyBeforeLlm` 的提前摘要；`agent.ts` 的 preflight 只按 `history + tools > window` 判断，provider catch 识别 `context_length_exceeded` 等 overflow 后压缩一次、重建 `sendHistory` 并重试同一 provider；`overflowCompacted` 防止循环。
- `agent-runtime.ts` 新增并导出 `isContextOverflowError`，覆盖 OpenAI/Anthropic/中文网关的稳定错误片段。
- 测试：`core/chat/tests/retry-policy.spec.ts` 新增 overflow 集成用例，断言压缩只调用 1 次、provider 调用 2 次、出现“上下文已满”事件并最终成功。

### P2-2 终端控制序列清洗（已完成）

- 新增 `core/terminal-controls.ts` 的 `stripTerminalControls()`：移除 OSC（含 OSC 52）、DCS、CSI（含 C1）、charset、双字符 ESC、C0（保留 `\n\t`）、DEL、C1；`\r\n?` 归一化为 `\n`。
- 接入三处：PowerShell 输出拼接后、SSE 写帧前、RunInspector 渲染 `run.error`/验收 JSON/工具结果/模型输入前；浏览器侧另有 `ui/src/lib/terminal-controls.ts` 兜底旧 trace。server 侧经 `server/host/adapters/terminal.ts` 使用 core，保持宿主边界。
- 测试：`core/tests/terminal-controls.spec.ts` 6 项覆盖 CSI clear-screen、OSC 52、DCS、charset、`\r`、中文/emoji/tab/换行。

### P2-3 首轮模型面 1 工具（已完成）

- 采用方案 A：`resultTool: 'lazy'` 只在结果被截断后挂载 `recall_tool_result`；`runToolTurn` 回传 `stored`，`agent.ts` 在下一轮把它推进 `availableTools`/`toolDefs`。
- 修正 freehand 的目录刷新：只有 `useCatalog` 时才调用 `refreshToolCatalog`，否则自由工具面会被目录工具覆盖。
- `probe:surface --profile freehand`：1 个工具（`powershell_execute`）/ 295 tokens / persona 0；guided 不变（10 个 / 2,157 tokens）。
- 测试：`core/chat/tests/retry-policy.spec.ts` 新增 lazy recall 集成用例，断言首轮只有 shell、截断后的下一轮出现 `recall_tool_result`，且 tool 消息带 `resultRef`。

### P2 验证（2026-12-13）

- `npm run typecheck` 通过。
- P2 scoped 测试 48 项通过（profile / retry-policy / history-edit / terminal-controls）；SSE 边界与 SDK 边界测试通过。
- 全量 `npm test`：**1,690 项，1,688 通过 / 2 跳过 / 0 失败**。
- `npm run check:quality` 通过（lint/typecheck/boundaries/complexity/framework/contracts/coverage）。
- `probe:surface --profile freehand`：首轮 1 个工具 / 295 tokens；guided 10 个 / 2,157 tokens。

### P3-1 长命令与后台任务（已完成，Windows 方案）

- `timeout.ts` 保留默认 120s / 默认上限 3600s，新增 `HARD_TIMEOUT_SEC=86400` 与 `normalizeTimeoutFor()`；只有配置 `powershell.maxTimeoutSec` 时才按配置放宽，封顶 24h。
- `powershell_execute` 的 `timeoutSec` 描述同步说明配置入口；未新增后台工具，freehand 运行时提示 `Start-Process` + 日志重定向 + 进程 ID 轮询，保持首轮 1 工具。
- 单测：`core/powershell/tests/timeout.spec.ts` 覆盖默认 3600、配置 7200、配置超 86400 封顶。

### P3-2 MCP 崩溃自动拉起（已完成）

- `tool-adapter.ts`：工具 handler 捕获传输错误后调用可选 reconnect，只重试一次；业务 `isError` 不重连。
- `runtime.ts`：`reconnectServer` 复位熔断、`refresh(reconnect=true)` 重建/initialize、刷新工具列表；失败走 `cleanupServer` 并保留错误。
- 成功写 `mcp.restart` trace；测试 `core/mcp/tests/health.spec.ts` 覆盖旧连接崩溃 → reconnect → 新连接成功。

### P3 验证（2026-12-13）

- `npm run typecheck` 通过。
- P3 scoped 测试 21 项通过（powershell timeout / MCP health / MCP server / profile）。
- 全量 `npm test`：**1,692 项，1,690 通过 / 2 跳过 / 0 失败**。
- `npm run check:quality` 通过（lint/typecheck/boundaries/complexity/framework/contracts/coverage）。
- `probe:surface --profile freehand`：首轮 1 个工具 / 313 tokens（timeout 描述变长 18 tokens）；guided 10 个 / 2,175 tokens（+18）。

### P4 Per-turn 文件 undo/rewind（已完成）

- 快照索引 `server/store/snapshot-index.ts`：优先 `git ls-files --cached --others --exclude-standard`，非 Git 工作区递归遍历；跳过 `.git/node_modules/.venv/dist/build/target/.next/...`、denied read、protected write、符号链接、超 1MB 文件；读取时校验 size/mtime，避免读到半写文件。
- 快照存储 `server/store/workspace-snapshots.ts`：目录 `data/workspace-snapshots/<runId>/turn-XXXX/{start,start.json,end.json}`；默认单文件 1MB、单 run 20,000 文件、256MB；start 优先硬链接上一轮同哈希文件，失败回退复制；预算超限只禁用该 run，不影响任务执行。
- 回滚计划 `server/store/workspace-snapshot-plan.ts`：回滚到第 N 轮之前 = 恢复第 N 轮 start，撤销 N 轮及之后的 agent 文件改动；当前文件哈希必须等于最近 end，任何 `manual-change`、`manual-drift`、`missing-snapshot`、`path-unsafe` 都整次拒绝，不产生半套写入。
- 执行钩子：`kernel/loop.ts` 增加 `onBeforeMutation` / `onSnapshotEnd`；`tool-executor` 只在写类工具 handler 前触发快照，快照失败被吞掉；`agent.ts` 的 4 处 checkpoint 改 `await`；`executor-flow.ts` 在 `tool_pending` 之外先结束轮次快照。
- API/UI：`GET /api/v2/runs/:id/file-turns`、`POST /api/v2/runs/:id/file-rewind`（`dryRun` 默认 true）；`RunFileChanges` 展示每轮变化并在冲突时禁用确认；`RunFileRewindDialog` 二次确认恢复/删除数量。
- **纠错回填**：初版回滚范围把 baseline 轮也包含进去，导致重复撤销；已改为 `baseline.turn - 1`。初版 `writeJson` 在 Windows 对已存在 `run.json/rewind.json` rename 会 EEXIST，已改为先 `rmSync` 再 rename。初版 `priorStart` 返回 `start` 子目录造成 `start/start`，已改为返回轮次目录。
- **复杂度纠错**：首次 quality 失败不是功能错误，而是 `workspace-snapshots.ts` 599 行、plan/route/UI 函数超阈值；已拆为 `workspace-snapshot-model/types/plan`、`run-files` 路由、`run-file-api`、`useRunFileRewind`、`RunFileRewindDialog`，并修复 biome 格式错误。

### P4 验证（2026-12-13）

- `server/tests/workspace-snapshots.spec.ts`：8 项通过（修改/创建/删除回滚、用户改动拒绝、连续回滚、排除大文件与 node_modules、敏感/保护/符号链接排除、过期清理、跨轮 drift、未完成轮拒绝）。
- `core/chat/tests/tool-broker.spec.ts`：5 项通过（含写工具前快照钩子、钩子异常不阻断工具）。
- `server/tests/run-files.spec.ts`：5 项通过（子任务/只读/运行中/非法轮次/dry-run/冲突不写事件）。
- 全量 `npm test`：**1,706 项，1,704 通过 / 2 跳过 / 0 失败**。
- `npm run check:quality` 通过（lint/typecheck/boundaries/complexity/framework/contracts/coverage）。
- 已知边界：首版是文件级安全回滚，不做行级三方合并；超过 1MB、excluded、protected 路径不在快照内；回滚不重置对话/checkpoint；子 run 不独立回滚。

## 6. 本轮补强（2026-12-13 第二轮）

### P1 Windows 大小写重命名回滚（已完成）

- 问题：`Foo.txt → foo.txt` 后回滚，旧计划同时生成 `restore Foo.txt` 和 `delete foo.txt`；Windows 大小写不敏感磁盘上 delete 会删掉刚恢复的文件，真实复现为两个路径都不存在。
- 修复：`workspace-snapshot-plan.ts` 在 `win32` 下用大小写不敏感路径键合并变化；restore 使用 start 快照的原始大小写，delete 吃掉同键 restore；`workspace-snapshots.ts` 的 restore 目标不再使用 `resolveInSandbox` 返回的磁盘小写 casing。
- 测试：`workspace-snapshots.spec.ts` 新增 Windows 专属 `Foo.txt` 回归，回滚后只留 `Foo.txt`、内容不变。
- 提交：`9d2cb9d fix(files): preserve case-only renames during workspace rewind`。

### P2-A 行级三方回滚（已完成）

- 原方案希望按行只回退 agent 改动；实现时确认 `end.json` 只有哈希，必须先保存 end 内容。`endTurn` 现在把本轮变化文件写入 `data/workspace-snapshots/<runId>/blobs/<sha256>`，按内容哈希去重；未变化文件从最近 start 镜像回退读取。
- **实现路线纠错**：没有引入 `diff` 依赖，也没有手写 Myers diff；直接复用本机 Git 的 `git merge-file`（`ours=current, base=end, theirs=start`）。Git 已是快照索引的可选依赖，缺失/超时/二进制/重叠冲突时统一返回安全冲突，不会静默覆盖。
- 计划阶段先做一次合并探测：非重叠改动标记 `mode: 'merge'`，`apply` 重新计划并再次合并；重叠冲突返回 `merge-conflict`，缺 end 内容返回 `merge-unavailable`，整次拒绝。
- 测试：新增“用户改一行、agent 改另一行”合并成功用例；原“用户改同一行”用例改为断言 `merge-conflict`。

### P2-B 临时快照失败不再永久禁用（已完成）

- `RunMeta` 增加 `lastError` / `lastErrorAt`；`disabled` 只保留给预算类永久失败。
- `beginTurn` / `endTurn` 的异常改为记录 `lastError`，清理未完成的 turn 目录，下一轮继续重试；成功快照后清除错误。
- 测试：用“run 目录被同名文件占住”模拟临时失败，`beginTurn` 不 reject、不写 disabled；移除障碍后同一 run 可正常建快照。

### P2-C Git 索引超时与降级（已完成）

- `snapshot-index.ts` 的 `git ls-files` 增加 10s 超时、`GIT_OPTIONAL_LOCKS=0`；非 Git 工作区（无 `.git`）直接走目录遍历，不启动 Git 子进程。
- 超时/异常继续回退目录遍历，行为与之前一致，但不会让 `index.lock` 卡住整轮快照。

### P3-A 快照轮次保留（已完成）

- 增加 `files.undo.maxTurns`（默认 200）；新轮次开始时清理最旧且完整的 turn，保留当前 `rewind.json` 基线；UI 显示“最多保留最近 N 轮，更早轮次不可回滚”。
- 测试：`maxTurns: 3` 连续四轮后只保留 turn 1/2/3，turn 0 目录已删除。

### P3-B API/UI 收口（已完成）

- `GET /api/v2/runs/:id/file-turns` 的 `enabled` 现在按 `files.undo.enabled` + run profile 真实配置返回；guided 未启用时不再误报 true。
- `RunFileChanges` 增加加载中、读取失败、重试状态；回滚后刷新；保留冲突提示与行合并说明。
- 抽出 `StagedChange` 到模型层，执行期类型不再和 UI/计划层重复。
- UI 未新增独立组件测试（仓库当前没有 UI 组件测试基建）；路由与快照行为由 server 测试覆盖。

### 本轮验证

- `server/tests/workspace-snapshots.spec.ts` + `server/tests/run-files.spec.ts`：18 项通过。
- 全量 `npm test`：**1,711 项，1,709 通过 / 2 跳过 / 0 失败**。
- `npm run ui:typecheck` 通过；`npm run check:quality` 通过（lint/typecheck/boundaries/complexity/framework/contracts/coverage）。
- 已知边界：行级合并依赖本机 Git；无 Git、二进制、超大（>4MB 合并缓冲）或同区域冲突时退回整次冲突；不做跨平台 inode 去重。

## 本轮硬化（P1-1 到 P3-1，2026-12-13）

### P1-1 回滚执行期防覆盖（已完成）

- `RewindChange` 的普通 replace/delete 也记录 `currentHash`；`collectChanges` 不再只给 merge 记录当前哈希。
- 新增 `changeStillCurrent(change, current)`：计划时路径不存在则要求当前仍不存在；否则要求当前 SHA-256 与计划一致。
- `stageChange` 在暂存前统一复验；merge 分支复用同一份 `current` Buffer，避免二次读取和检查分叉。
- `commitChange` 在真正 restore/delete 前再次读取并复验，缩小“校验后、写入前”的用户改动窗口；失败按 `manual-drift` 整次拒绝并回滚已提交项。
- 测试：新增纯函数漂移拒绝用例；原有 restore/delete、merge、冲突与大小写回归全部通过。

### P1-2 禁用开关闭环到写接口（已完成）

- 抽出 `fileUndoConfigured`，`GET /file-turns` 与 `POST /file-rewind` 使用同一判定。
- `POST /file-rewind` 在解析轮次和调用 plan/apply 前检查开关；关闭时返回 `409 FILE_UNDO_DISABLED`，不会读取旧快照或写事件。
- 测试：关闭开关时 GET 返回 `enabled: false`；POST 被拒绝且 `plan/apply` 均未调用。

### P1-3 blob 生命周期与预算（已完成）

- 新增 `files.undo.maxBlobBytes`（默认 64MB）；预算只限制新增 merge blob，超限后文件级回滚仍可用，不删除已有快照。
- `storeChangedBlobs` 按剩余预算逐文件写入；`writeBlob` 返回实际新增字节数，重复哈希不计费。
- `gcBlobs` 在新轮次开始、旧轮删除后运行：扫描所有保留的 start/end 清单，删除未被引用的 blob 和崩溃遗留临时文件。
- `blobBytes` 统计当前 run 的 blob 占用，供预算和后续维护复用。
- 测试：保留清理会删除旧轮孤儿 blob；预算耗尽后新 blob 不再写入，快照仍 `enabled`。

### P2-1 保留清理定期化（已完成）

- 服务启动时清理一次后，增加 6 小时 `setInterval(...).unref()` 周期清理，不阻止进程退出。
- 新轮次开始时清理“比当前轮早至少两轮”的 incomplete turn，避免崩溃残留永久占位。
- **测试纠错**：轮次保留的 `excess` 改为只统计完整轮，避免旧实现把待清理的 incomplete turn 计入配额而多删一个完整轮；新增“只统计完整轮”回归。
- 轮次保留逻辑抽到 `workspace-snapshot-prune.ts`，主类回到复杂度基线下。

### P2-2 快照错误与合并结果可观测（已完成）

- `SnapshotTurnList` 透出 `lastError` / `lastErrorAt`；UI 在文件改动区显示“上次快照失败，下一轮自动重试”，不误报为永久禁用。
- `RewindResult` 增加 `merged` 计数，`files_rewound` 事件与 POST 响应同步返回；UI toast 显示合并恢复数量。
- 回滚对话框区分“恢复 / 合并恢复 / 删除”，并显示其中多少个文件会按行保留用户改动；冲突原因映射为中文说明。
- 测试：合并用例断言 `merged: 1`；路由断言响应和事件都带 `merged`；列表可读取临时错误。

### P3-1 blob 完整性与合并性能（已完成）

- `readBlob` 读取后校验 SHA-256；哈希不匹配按缺失处理，避免损坏内容进入三方合并。
- `writeBlob` 发现损坏的已有 blob 时删除并重写，具备自修复能力。
- **合并性能实测**（Windows 本机 Git，非 CI）：1000 行文件连续 5 次三方合并共 576ms（约 115ms/次）；5000 行文件 5 次共 549ms（约 110ms/次），均成功。耗时主要来自每次 `git merge-file` 进程启动，不是行数；当前仍按文件串行调用，不引入进程内 diff 或跨轮缓存，避免 dry-run/apply 复用过期结果。
- 测试：写入 blob、篡改后 `readBlob` 返回 undefined、再次 `writeBlob` 自修复并通过校验。

### 本轮验证

- scoped：`server/tests/workspace-snapshots.spec.ts` + `server/tests/run-files.spec.ts` 共 26 项通过。
- 全量 `npm test`：**1,719 项，1,717 通过 / 2 跳过 / 0 失败**。
- `npm run typecheck`、`npm run ui:typecheck`、`npm run check:complexity` 通过；`check:complexity` 519 个文件、166 个基线超标文件，无新增超标。
- `npm run check:quality` 通过（lint/typecheck/boundaries/complexity/framework/contracts/coverage）；lint 仍报告仓库既有警告，无新增超基线。

## P3-2 受控并发合并（已实装）

### 实现

- 新增 `files.undo.mergeConcurrency`，默认 **4**，`SnapshotLayout` 钳制在 `1..8`；服务端路由从 `kernel.config` 读取并传入快照管理器。
- `workspace-snapshot-merge.ts` 新增进程内 `MergeLimiter`（排队、活动数、成功/失败均释放槽位），`mergeSnapshotText` 改为异步 `spawn`，保留 4MB 文本上限、5s 超时、`windowsHide`、stderr drain、超时/超量 kill 和临时目录清理。
- `buildRewindPlan`、`tryMerge`、`collectChanges` 异步化；`collectChanges` 拆出 `buildChangeSlots`，合并候选通过 limiter 并发探测，结果按原索引组装，保证计划顺序确定。
- `applySync` 先异步预检，再并发 staging（`Promise.allSettled`），最后串行 commit；任一 staging 失败会清理已暂存临时文件并整次拒绝，不进入 commit。commit 前哈希复验和失败回滚语义不变。
- `pruneOlderThan` 的实现移入 `workspace-snapshot-prune.ts`，主类只保留委托，避免文件行数超限。
- `MergeLimiter` 由每个 `WorkspaceSnapshots` 实例持有；当前 server 只有一个实例，等价于进程内共享。若未来一个进程创建多个 manager，需要再改成模块级单例。

### 实际基准（真实 manager 路径，非模拟）

环境：Windows 本机，Node v22.23.2，16 逻辑 CPU；`plan` 和 `apply` 均走真实快照代码。`apply` 内部会再次 plan，因此 total 含两次计划。

| 样本 | 并发 | plan | apply | total |
| --- | --- | --- | --- | --- |
| 20 文件 × 1000 行 | 1 | 2422ms | 4699ms | 7121ms |
| 20 文件 × 1000 行 | 4 | 650ms | 1401ms | 2052ms |
| 20 文件 × 1000 行 | 8 | 515ms | 1149ms | 1663ms |
| 50 文件 × 500 行 | 1 | 5358ms | 13050ms | 18408ms |
| 50 文件 × 500 行 | 4 | 1531ms | 3044ms | 4575ms |
| 50 文件 × 500 行 | 8 | 1027ms | 2127ms | 3154ms |

- 20×1000：并发 4 相对串行约 **3.5×**，并发 8 约 **4.3×**。
- 50×500：并发 4 相对串行约 **4.0×**，并发 8 约 **5.8×**。
- 所有样本 `merged` 与预期一致，冲突判定不受并发影响；8 档仍优于 4 档，但收益递减，默认 4 更稳妥。

### 验证

- scoped：`workspace-snapshot-merge.spec.ts` + `workspace-snapshots.spec.ts` + `run-files.spec.ts` 共 **32 项通过**。
- 新增覆盖：limiter 并发上限/队列排空、rejection 后释放槽位、异步合并非重叠改动、多文件并发合并、配置钳制、stage 中途失败清理临时文件。
- 全量 `npm test`：**1,725 项，1,723 通过 / 2 跳过 / 0 失败**。
- `npm run check:quality` 通过；`check:complexity` 519 个文件、166 个基线超标文件，无新增超标。
- `npm run ui:typecheck` 通过。

## P1-P3 计划复用与快速失败（已实装）

### 实现

- **P1 apply 内合并结果复用**：`buildRewindPlan` 增加可选 `MergeSink`；`tryMerge` 成功后把 merged bytes 交给 sink。`WorkspaceSnapshots.applySync` 在计划阶段写入 `MergeBufferCache`，staging 的 `stageMerge` 命中后直接写临时文件，不再重复读取 base/desired 或启动第二次 Git merge。缓存按 `RewindChange` 对象引用索引，只在本次 apply 生命周期内有效，默认总预算 32MB，超预算按最早插入项淘汰，不缓存超大单文件结果。
- **P2 dry-run 计划跨请求复用**：新增 `RewindPlanCache`，键为 `runId\0turn\0workspace`，默认 TTL 60 秒、最多 4 条、merge 字节总预算 64MB；只缓存 `complete` 且无冲突的计划。`plan()` 复用同一份工作区索引生成计划与指纹；`applySync` 先重新索引并计算指纹，匹配时直接消费缓存计划与 merged bytes，不匹配则丢弃并重新计划。缓存一次性消费，`beginTurn`、`disposeRun`、`pruneOlderThan` 都会清理对应缓存。
- **P3 staging 失败快速停止**：新增 `workspace-snapshot-stage.ts` 的有界 worker 调度，worker 数等于 `MergeLimiter.concurrency`；任一 staging 失败后不再启动新任务，已排队任务在拿到槽位后直接跳过，已完成的临时文件统一清理。成功路径仍按计划索引顺序返回 `StagedChange[]`，commit 仍串行。
- **配置防护**：`SnapshotLayout` 的 `maxMergeConcurrency` 统一走 `clampMergeConcurrency`，`0` 变 `1`、`99` 变 `8`、`NaN` 回退 `4`；`MergeLimiter` 构造时也做非有限数兜底，避免 `NaN` 让队列永久不启动。P4 进程级 limiter 单例本轮未实施：当前 server 只有一个 `WorkspaceSnapshots` 实例，先保留实例级 limiter。

### 实际基准（真实 manager 路径，非模拟）

环境：Windows 本机，Node v22.23.2，16 逻辑 CPU；`plan` 和 `apply` 均走真实快照代码。`apply-only` 为直接 apply（内部仍会 plan），`dry-run + apply` 为先调一次 `plan()` 再 apply，后者现在能复用 dry-run 的计划与合并结果。

| 样本 | 并发 | apply-only | dry-run + apply | P3-2 基线（dry-run + apply） | 相对基线 |
| --- | --- | --- | --- | --- | --- |
| 20 文件 × 1000 行 | 4 | 733ms | 714ms | 2052ms | 约 -65% |
| 20 文件 × 1000 行 | 8 | 530ms | 548ms | 1663ms | 约 -67% |
| 50 文件 × 500 行 | 4 | 1679ms | 1767ms | 4575ms | 约 -61% |
| 50 文件 × 500 行 | 8 | 1200ms | 1224ms | 3154ms | 约 -61% |

- 所有样本 `merged` 数量与预期一致，合并后内容校验通过；`apply-only` 与 `dry-run + apply` 已处于同一量级，差异属于测量噪声。
- 收益主要来自消除 apply 内第二次计划/合并，以及 staging 不再重复跑 Git merge；并发仍由 `files.undo.mergeConcurrency` 控制。

### 验证

- 全量 `npm test`：**1,733 项，1,731 通过 / 2 跳过 / 0 失败**。
- 新增覆盖：`MergeBufferCache` 字节上限与最早项淘汰；`RewindPlanCache` 一次性消费、指纹不匹配拒绝、TTL 过期、冲突计划不缓存、超大合并结果不缓存；`snapshotFingerprint` 对内容 hash、truncated、skipped 变化敏感；apply staging 命中 plan merge 缓存；dry-run 后 apply 直接消费匹配缓存、不重复调用 `planSync`；dry-run 后工作区新增文件导致指纹变化时 apply 重新计划；staging 失败后只调度有限 worker，不会启动全部 20 个文件；`maxMergeConcurrency=NaN` 回退到 4。
- `npm run check:quality` 通过（lint/typecheck/boundaries/complexity/framework/contracts/coverage）；`check:complexity` 521 个文件、166 个基线超标文件，无新增超标。
- `git diff --check` 通过。

### 已知边界

- 计划缓存是进程内缓存，不跨进程、不跨服务重启；TTL、条目数和字节上限目前是固定常量，尚未做成配置项。
- 指纹基于工作区索引（路径、大小、内容哈希、truncated、skipped），不包含 mtime；内容未变但 mtime 变化不会导致缓存失效，这是预期行为。
- staging 快速失败只保证不再调度新文件；已经进入 `git merge-file` 的在途任务会自然结束或在下一次检查时跳过，不强制 kill Git 子进程。
- dry-run 后快照目录被 prune/删除、但工作区指纹仍匹配的边界场景，当前依赖 staging 读取快照失败后整次拒绝；尚未单独补该场景测试。

## 下一轮 P1-P4（2026-12-13，已实装）

### P1 多轮 manifest 索引复用

- `RangeItem` 现在在 `rangeManifests()` 中一次性保存 `startFiles` / `endFiles`，`collectTouched()`、`collectDrift()` 不再反复 `manifestFiles()`。
- 新增 `startLookup(range)`，按 `pathKey + hash` 建一次表；`baseContent()` 在 blob 缺失时从该表取最早匹配的 start 镜像，不再对每个 merge 候选遍历所有轮次和文件。
- 保持原语义：仍优先读 blob；fallback 仍取 range 内最早出现的 start 文件；Windows 大小写路径仍按同一键匹配。
- 新增测试：两个轮次、删除 blob 后用户追加一行的合回滚，验证 fallback 仍能生成 `mode: 'merge'` 并得到预期内容。

### P2 快照 GC 扫描降温

- `pruneSnapshotTurns()` 现在返回实际删除的轮次数；`beginTurnSync()` 只在确实删轮、或每 20 轮时执行完整 `gcBlobs()`，其余轮次只执行 `cleanBlobTemps()` 的轻量临时文件清理。
- 新增 `SnapshotLayout.cleanBlobTemps()`，只 `readdir` blob 目录并删除非 64 位 hash 的临时文件，不解析 manifest。
- 保留完整 GC 的兜底：轮次删除、周期清理仍会回收孤儿 blob；`endTurn` 的 blob 预算统计不变。
- 新增测试：没有删除轮次时 `gcBlobs` 不被调用，但临时 blob 文件会被清理，已引用 blob 保留。

### P3 file-turns 复用变更数量

- `SnapshotManifest` 增加可选 `changedFiles`；`endTurn` 在 `storeChangedBlobs()` 已计算 diff 的基础上写入变更数。
- 新增 `workspace-snapshot-list.ts`，`listSnapshotTurns()` 优先读取 `end.changedFiles`，旧快照没有该字段时回退到原 `diffIndexes(...).length`。
- 主类 `WorkspaceSnapshots` 的 `listSync` 移出，主文件从 400 行降到 385 行，为后续维护留出复杂度余量。
- 新增测试：新 manifest 写入 `changedFiles: 1`；删除该字段模拟旧快照后，列表仍能回退得到 1。

### P4 快照失败快路径与汇总精简

- 新增 `readyIndex()`：禁用 run 或缺少 `start.json` 时直接返回 `undefined`，`plan()` / `applySync()` 不再先全量索引工作区；随后走 `planSync()` 的失败分支。
- 新增 `rewindSummary()`：一次遍历 `plan.changes` 统计 restore/delete/merge，替换 apply 内三次 filter。
- 抽出 `linkOrCopyStartFile()`，保持硬链接优先、失败回退复制的语义，同时把 `beginTurnSync` 压回函数行数阈值内。
- 新增测试：缺失 run 的 `plan()` 返回 `missing-snapshot`，`apply()` 抛 `SnapshotConflictError`；禁用 run 也走失败路径。
- 未实施进程级 `MergeLimiter` 单例：当前生产只有一个 `WorkspaceSnapshots` 实例，暂不增加全局状态。

### 验证

- 全量 `npm test`：**1,737 项，1,735 通过 / 2 跳过 / 0 失败**。
- `npm run check:quality` 通过（lint/typecheck/boundaries/complexity/framework/contracts/coverage）；lint 仍只有仓库既有警告。
- `npm run ui:typecheck` 通过。
- `check:complexity`：522 个文件、166 个基线超标文件，无新增超标。
- `git diff --check` 通过。

### 已知边界

- 完整 GC 的周期为 20 轮；没有删轮且未到周期时，孤儿 hash blob 最晚会保留到下一次周期/轮次删除，临时文件仍每轮清理。
- `changedFiles` 是 end 清单的可选缓存字段，旧快照继续走回退 diff；不改变 schemaVersion。
- `readyIndex` 的预检只覆盖禁用和缺少 `start.json`；`start.json` 存在但内容损坏时仍会先索引再在计划阶段失败。
- P4 的进程级 limiter 仍未做；多 manager 场景需要单独设计共享队列。


