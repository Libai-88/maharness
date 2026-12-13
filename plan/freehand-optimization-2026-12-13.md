# Freehand 功能优化审查（2026-12-13）

> 性质：只读审计 + 按优先级实施。对照 Microsoft FreeHand 官方 v0.1.5 与当前 `maharness` 分支。
> 约束：只面向 Windows 本机，PowerShell 路线，不引入 bash/WSL/Linux CI。
> 状态（2026-12-13）：P1-1、P1-2 已落代码并通过 scoped 测试；详细记录见文末「5. 执行记录」。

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
| 单命令超时 | 默认 120s，最大 3600s（官方 1–86400s） |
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

**验收**

- 首轮只看到 shell（方案 A）或 schema 显著下降（方案 B）；
- 发生截断后，模型能拿到 `resultRef` 并在下一轮调用 recall；
- 不破坏 `resultStore` 的会话隔离。

### P3-1 长命令与后台任务

- 当前 `timeoutSec` 上限 3600s；官方 86400s，并允许 `nohup` 式后台任务。
- Windows 不建议直接放开 24h；先增加“后台任务”语义：`Start-Process` + 日志文件 + 任务 ID，模型用 shell 轮询日志。
- 若只放宽超时，必须保留进程树回收、审批和 run deadline 约束，避免孤儿进程。

### P3-2 MCP 崩溃自动拉起

- 官方 v0.1.5 已修：持久 MCP server 崩溃后下一次调用自动重启。
- Maharness 当前 `cleanupServer` 置 `error`，需要用户 `mcp_reconnect`；`tool-adapter` 不会自动重连。
- 方案：熔断器 half-open 时先重建连接并 initialize；失败再返回原错误；记录 `mcp.restart` trace，避免无限重启。

### P4 可选，不先做

- **Per-turn 文件 undo/rewind**：官方强项；Maharness 只有 run checkpoint，没有文件快照与用户确认回滚。工程量大，先不做。
- **ACP v1 编辑器接入**：官方 v0.1.4 已有；Maharness 是 Web 产品，优先级低于桌面稳定性。
- **原生 Windows 官方版**：官方仍 `coming soon`，无 ETA；继续维护自己的 PowerShell 路径，不跟随。

## 3. 推荐执行顺序

1. **P1-1** 跨 run transcript 连续性（先修“编辑会丢”的根因）
2. **P1-2** `history_edit` v2（在持久化之上再增强编辑能力）
3. **P2-1** 压缩 fallback 语义（避免模型上下文被提前改写）
4. **P2-2** 终端控制序列清洗（安全底线）
5. **P2-3** 首轮 1 工具面（先量 eval，再决定 A/B）
6. **P3-1 / P3-2** 长任务与 MCP 自动拉起
7. P4 按产品节奏另开任务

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
