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

能力目录的减法坚持**合并而不是删除能力**：`discover_capabilities` 的索引并入 `manage_tools` 的 `search`，`enable_capabilities` 并入 `enable`（`names` 里直接写能力 id 即可）；`read_document_content` 从"常驻观察工具"降为按需；`discover_tools` / `enable_tools` / `release_tools` 三件合并为 `manage_tools` 的 `search` / `enable` / `release`，并新增 `call` 网关动作，默认面因此从 12 降到 10。`release` 保留——它是模型自己回收可用标记的手段，属于 Freehand 那套"记忆交给模型"的一部分。**大目录工具面冻结**：enable/release 只改 CatalogState 的 enabled/released，不增删/重排 payload；已启用工具经 `manage_tools({action:'call',name,arguments})` 调用，preflight 解包后仍走完整权限/审批/副作用账本。

## 默认模型面（8 个原语）

`powershell_execute`、`list_dir`、`read_file`、`glob`、`grep`、`write_file`、`edit_file`、`delete_file`。

外加 2 个固定项：`recall_tool_result`（必需）+ `manage_tools`（目录管理）。

> 为什么首轮不是 8 个？8 是**原语**上限，不是总工具数。要压到 8 个总数，只能删 `recall_tool_result` 或把 `delete_file` / `glob` 退回 shell 字符串，前者让长输出无法取回，后者拆掉文件安全边界，均与"适合模型无脑使用"冲突。10 是保留这两条边界后的最小集合。

默认面写在 `kernel/tool-discovery.ts` 的 `DEFAULT_SURFACE`，由 `kernel/tests/tool-discovery.spec.ts` 锁定：改动清单会让测试失败，必须先改本文档并说明理由。没有配置开关——**有意为之**，避免"多一个配置项"变成新的隐性复杂度。

模型是否能看到这份工具面，还受真实能力探测约束：`confirmed` 开启、`not_confirmed` 关闭、`manual` 手工配置优先、HTTP/传输失败不改判定；判定 `tools=false` 时 OpenAI 与 Anthropic 请求都不携带工具 schema。未探测的未知模型仍按目录推断值运行。

## Agent 模式（minimal / standard / full）

2026-12-15 起，`harnessProfile` 升级为三档 Agent 模式；`freehand` 保留为 `minimal` 的兼容别名，`guided` 映射到 `standard`：

| 维度 | minimal（极简） | standard（默认） | full（完全访问） |
| --- | --- | --- | --- |
| 最大轮数 | 200 | 30 | 200 |
| 工具目录 | 不注入目录，只给 shell | `manage_tools` 按需 | `manage_tools` 按需 |
| 已挂载工具 | `powershell_execute` | 8 原语 + 目录 + `recall_tool_result` | 同 standard |
| 插件 persona | 不注入，改用最小运行时说明 | 默认首轮 6 条（池 18） | 同 standard |
| 工作区规则 / 任务插件 / 历史归档 | 关 | 开 | 开 |
| meter / history_edit | meter 开；history_edit 懒加载 | 默认关 | 同 minimal |
| 审批与边界 | 审批、沙箱、断点全保留 | 同 minimal | 关闭 harness 审批、只读、沙箱、敏感路径/插件开发/子代理只读限制；保留 OS/租户/远端鉴权 |

`full` 只能显式选择，必须随请求带 `confirmFullAccess` 与 `acceptFullAccessRisk`，并记录 `fullAccessAudit`；计划模式冲突需 `overrideReadOnly`。它关闭的是 harness 层边界，不是 OS 账号权限或租户隔离。

`eval:loop` 用 `--mode minimal|standard|full`（或 `EVAL_AGENT_MODE`）复现对应模型面，报告新增模式、轮数、审批次数与首轮 token；`--profile freehand|guided` 保留一版兼容。`npm run probe:surface -- --profile freehand` 仍可复现极简面的首轮工具与 persona 开销。

## 稳定性边界

- `agent.maxRepeatedToolCalls` 默认 3，0 关闭。只拦「同工具 + 同参数 + 同结果」的连续调用；结果变化或调用变化立即重置，不压缩正常轮询，也不是任务级 token/时间预算。
- `npm run eval:stability` 固定 8 题 × 3 轮，目标文件由 `EVAL_TARGETS` 提供；报告同时输出每题通过率与调用/耗时标准差（σ）。单轮全绿不再当作稳定性结论。

## 新增工具的门槛

新增常驻工具（进 `DEFAULT_TOOLS`）必须同时满足：

1. 不能由 `powershell_execute` + 文件原语组合替代，且给出具体反例；
2. 有独立的安全边界（审批、路径限制、SSRF 防护），放进 shell 会丢失；
3. 单条 schema ≤ 300 tokens，且加完后默认面仍 ≤ 12 个工具；
4. 提交 ADR（`plan/adr/`），说明"为什么不是一个通用原语"。

不满足的，走**按需加载**：在插件里 `discovery.capabilities` 声明能力，模型通过 `manage_tools` 的 `search` / `enable` 标记可用，再用 `call` 调用——能力不减，只是不常驻、不进冻结 payload。小目录（无 `manage_tools`）保持全量直接可用；含 on-demand 工具时仍走目录管理而非全量直通。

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
