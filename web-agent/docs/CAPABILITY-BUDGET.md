# 能力预算（CAPABILITY-BUDGET）

> 目的：把「脚手架」定位变成可检查的约束，而不是靠自觉。
> 立规依据：`plan/agent-os-reset-v1.md`；对标 Microsoft Research Freehand（一个 shell + 约 200 词运行时说明）。

## 硬指标

| 指标 | 上限 | 现状（2026-12-09 实测） | 检查方式 |
| --- | --- | --- | --- |
| 模型首轮可见的工具数 | **≤ 12** | 10：8 个原语 + 1 个目录管理入口 + `recall_tool_result` | `npm run probe:surface` |
| persona 总池（预算按总池守） | **≤ 4,200** | 4,034（18 条，约 2,396 tokens） | 同上 |
| 默认首轮实际注入 persona | **≤ 600 tokens** | 6 条 / 804 字符 / 494 tokens | `npm run audit:persona` / 同上 |

工具预算口径：`kernel/tool-discovery.ts` 的 `toolCatalogBudget()`，默认上下文 60K 时约 4,096 tokens；实测首轮占 2,118 tokens（收口前是 3,278 tokens / 21 个工具，−35.4%）。

能力目录的减法坚持**合并而不是删除能力**：`discover_capabilities` 的索引并入 `manage_tools` 的 `search`，`enable_capabilities` 并入 `enable`（`names` 里直接写能力 id 即可）；`read_document_content` 从"常驻观察工具"降为按需；`discover_tools` / `enable_tools` / `release_tools` 三件合并为 `manage_tools` 的 `search` / `enable` / `release`，默认面因此从 12 降到 10。`release` 保留——它是模型自己回收上下文的手段，属于 Freehand 那套"记忆交给模型"的一部分。

## 默认模型面（8 个原语）

`powershell_execute`、`list_dir`、`read_file`、`glob`、`grep`、`write_file`、`edit_file`、`delete_file`。

外加 2 个固定项：`recall_tool_result`（必需）+ `manage_tools`（目录管理）。

> 为什么首轮不是 8 个？8 是**原语**上限，不是总工具数。要压到 8 个总数，只能删 `recall_tool_result` 或把 `delete_file` / `glob` 退回 shell 字符串，前者让长输出无法取回，后者拆掉文件安全边界，均与"适合模型无脑使用"冲突。10 是保留这两条边界后的最小集合。

默认面写在 `kernel/tool-discovery.ts` 的 `DEFAULT_SURFACE`，由 `kernel/tests/tool-discovery.spec.ts` 锁定：改动清单会让测试失败，必须先改本文档并说明理由。没有配置开关——**有意为之**，避免"多一个配置项"变成新的隐性复杂度。

模型是否能看到这份工具面，还受真实能力探测约束：`confirmed` 开启、`not_confirmed` 关闭、`manual` 手工配置优先、HTTP/传输失败不改判定；判定 `tools=false` 时 OpenAI 与 Anthropic 请求都不携带工具 schema。未探测的未知模型仍按目录推断值运行。

## freehand 实验档（不改变默认）

`core/chat/profile.ts` 新增第二个模型面 `freehand`，只在显式传 `harnessProfile: 'freehand'` 时生效，默认仍是 `guided`：

| 维度 | guided（默认） | freehand（实验） |
| --- | --- | --- |
| 最大轮数 | 30 | 200 |
| 工具目录 | `manage_tools` 按需 | 不注入目录，直接暴露已挂载工具 |
| 已挂载工具 | 8 原语 + `recall_tool_result` + `manage_tools` | 首轮只有 shell；结果被截断后才在下一轮挂 `recall_tool_result`；从第 2 条消息起加 `history_edit` |
| 插件 persona | 默认首轮 6 条（池 18） | 0 条，改用约 150 字运行时说明 |
| meter / history_edit | 默认关 | meter 开；history_edit 懒加载 |

单条 PowerShell 命令的超时默认 **120s / 上限 3600s**；显式配置 `powershell.maxTimeoutSec` 后可放宽到 **86400s**，它是单次工具调用边界，不是任务 deadline。长任务推荐用 `Start-Process` 重定向日志后轮询。审批、沙箱、插件、断点、恢复语义都不因 profile 改变。

`eval:loop` 用 `--profile freehand` 复现该模型面；`npm run probe:surface -- --profile freehand` 实测首轮 **1 个工具、schema 313 tokens、persona 0 条**。`recall_tool_result` 改为按需挂载：只有工具结果超过 8000 字符被截断、返回 `resultRef` 后，下一轮才注入，不占首轮 schema；guided 仍固定挂载，首轮 10 个工具 / 2,175 tokens。2026-12-06 8 题 A/B（2 个本地模型 × 1 轮，修复后复跑）中，guided 16/16、freehand 16/16；freehand 输入 tokens 少 7.4%，但耗时多 41.6%、输出 tokens 多 32.5%。初跑的两个失败已定位为“正文 JSON 工具调用”和“已批准命令失败被当成结果未知终止 run”，均已修复。首轮总 tokens 仍高于 800 的实验目标，说明剩余开销不只在工具 schema；详见 `plan/freehand-gap-2026-12.md`。

生产面已接一个显式入口：`POST /api/v2/sessions/:id/runs` 的 `harnessProfile` 可为 `guided`（缺省）或 `freehand`。freehand 任务落库时带 `maxTurns=200`、工具白名单 `powershell_execute`；`prepare` 使用最小运行时提示，跳过 persona、工作区规则、任务插件与历史归档，但仍保留审批、沙箱、断点和多 Provider。设置 → 高级 →「实验模式」已提供本机开关：只影响之后新建的任务，返工任务沿用原 run 的档位；开关状态存在浏览器 localStorage，不写入服务端配置。

## 稳定性边界

- `agent.maxRepeatedToolCalls` 默认 3，0 关闭。只拦「同工具 + 同参数 + 同结果」的连续调用；结果变化或调用变化立即重置，不压缩正常轮询，也不是任务级 token/时间预算。
- `npm run eval:stability` 固定 8 题 × 3 轮，目标文件由 `EVAL_TARGETS` 提供；报告同时输出每题通过率与调用/耗时标准差（σ）。单轮全绿不再当作稳定性结论。

## 新增工具的门槛

新增常驻工具（进 `DEFAULT_TOOLS`）必须同时满足：

1. 不能由 `powershell_execute` + 文件原语组合替代，且给出具体反例；
2. 有独立的安全边界（审批、路径限制、SSRF 防护），放进 shell 会丢失；
3. 单条 schema ≤ 300 tokens，且加完后默认面仍 ≤ 12 个工具；
4. 提交 ADR（`plan/adr/`），说明"为什么不是一个通用原语"。

不满足的，走**按需加载**：在插件里 `discovery.capabilities` 声明能力，模型通过 `manage_tools` 的 `search` / `enable` 取用——能力不减，只是不常驻。

## persona 预算

2026-12-07 做了两刀：

1. **文本收口**：18 条 / 4,034 字符（约 2,396 tokens），较收口前 19 条 / 5,604 字符 / 3,299 tokens 降 **28.0% 字符、27.4% token**；预算上限从 6,000 收紧到 **4,200**。把 `academic-light` 与 `ars-routing` 合并为 `academic-routing`，并把 `self-extend-rules` 的插件契约细节交给 `plugin-authoring` 技能。
2. **按需注入**：`PersonaDef.activation` 支持 `tools` / `toolPrefixes` / `keywords`。`getUserContext` 按 run objective 与首轮真实工具目录过滤；未声明条件的人设保持始终注入，旧调用方不传上下文时也保持全量，避免 UI 和旧测试误删规则。

默认首轮实际注入 **6 条 / 804 字符 / 494 tokens**；`academic-routing`、`self-extend-rules`、`evolve-rules`、`personal-items-rules`、`subagent-rules`、`search-rules`、`parallel-rules`、`todo-rules`、`blackboard-rules`、`workbench-rules` 在任务未命中关键词且对应工具未进入工具面时不注入。真实需要时（如目标含「论文」「插件」「搜索」「子代理」，或首轮工具包含 `web_search` / `run_subagent` / `todo_add` / `item_*`）恢复对应规则。`document-rules`、`mcp-rules`、`vision-rules` 仍按原有工具/关键词条件激活。所有条件集中登记在 `core/chat/persona-activation.ts`，避免继续膨胀各插件文件；第三方插件仍可用 `PersonaDef.activation` 内联声明。总池仍是 18 条 / 4,034 字符，预算按总池守 4,200；默认注入另守 **600 tokens**，由 `audit:persona` 与 `probe:surface` 双重门禁。

它比工具面更难动：规则里包含 skill 路由、文件边界、审批语义，删错会直接改变行为。因此**没有配置开关，也不允许凭感觉删**——调整前必须先跑 `npm run audit:persona`、`npm run eval:ci` 与 `replay-v2-baseline.json` 对比，得分下降超过 2 分即回滚。没有 eval 数据就不改默认值，这是本文档的硬规定。

剩余候选：`skills-rules` 348 仍常驻，因为它决定“何时读技能”，跨任务通用；`document-rules` / `mcp-rules` / `vision-rules` 已改条件注入，后续只需观察误命中与漏注入。

## 评审清单（每次碰工具面时过一遍）

- [ ] 默认面工具数是否仍 ≤ 12？
- [ ] 默认注入 persona 是否仍 ≤ 600 tokens？
- [ ] 新增工具是否只声明 `discovery`，没有进 `DEFAULT_TOOLS`？
- [ ] `npm run typecheck` / `npm test` / `npm run check:quality` 是否全绿？
- [ ] `npm run skill:eval` 是否仍全通过？
