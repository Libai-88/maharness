# 能力预算（CAPABILITY-BUDGET）

> 目的：把「脚手架」定位变成可检查的约束，而不是靠自觉。
> 立规依据：`plan/agent-os-reset-v1.md`；对标 Microsoft Research Freehand（一个 shell + 约 200 词运行时说明）。

## 两条硬指标

| 指标 | 上限 | 现状（2026-12-03 实测） | 检查方式 |
| --- | --- | --- | --- |
| 模型首轮可见的工具数 | **≤ 16**（阶段 1.1 目标 ≤ 12） | 15：8 个原语 + 5 个目录工具 + `recall_tool_result` + `read_document_content` | `npm run probe:surface` |
| 注入 prompt 的 persona 字符数 | **≤ 6,000** | 5,604（19 条，约 1,900 tokens） | 同上 |

工具预算口径：`kernel/tool-discovery.ts` 的 `toolCatalogBudget()`，默认上下文 60K 时约 4,096 tokens；实测默认面占 2,509 tokens（改动前为 3,278 tokens / 21 个工具）。

阶段 1.1 的减法是**合并而不是删除能力**：5 个目录工具（`discover_tools` / `enable_tools` / `release_tools` / `discover_capabilities` / `enable_capabilities`）应收敛为 2 个（发现 + 加载），`read_document_content` 从"常驻观察工具"降为按需。

## 默认模型面（8 个原语）

`powershell_execute`、`list_dir`、`read_file`、`glob`、`grep`、`write_file`、`edit_file`、`delete_file`。

外加 6 个固定项：`recall_tool_result`（必需）+ `discover_tools` / `enable_tools` / `release_tools` / `discover_capabilities` / `enable_capabilities`（目录管理）。

默认面写在 `kernel/tool-discovery.ts` 的 `DEFAULT_SURFACE`，由 `kernel/tests/tool-discovery.spec.ts` 锁定：改动清单会让测试失败，必须先改本文档并说明理由。没有配置开关——**有意为之**，避免"多一个配置项"变成新的隐性复杂度。

## 新增工具的门槛

新增常驻工具（进 `DEFAULT_TOOLS`）必须同时满足：

1. 不能由 `powershell_execute` + 文件原语组合替代，且给出具体反例；
2. 有独立的安全边界（审批、路径限制、SSRF 防护），放进 shell 会丢失；
3. 单条 schema ≤ 300 tokens，且加完后默认面仍 ≤ 12 个工具；
4. 提交 ADR（`plan/adr/`），说明"为什么不是一个通用原语"。

不满足的，走**按需加载**：在插件里 `discovery.capabilities` 声明能力，模型通过 `discover_tools` / `enable_tools` 取用——能力不减，只是不常驻。

## persona 预算

当前每次请求注入 19 条插件 persona，共 5,604 字符（约 1,900 tokens），与工具面（2,509 tokens）同一量级。

它比工具面更难动：规则里包含 skill 路由、文件边界、审批语义，删错会直接改变行为。因此**没有配置开关，也不允许凭感觉删**——调整前必须先跑 `npm run eval:ci` 与 `replay-v2-baseline.json` 对比，得分下降超过 2 分即回滚。没有 eval 数据就不改默认值，这是本文档的硬规定。

优先候选（按字符数）：`ars-routing` 1,621、`self-extend-rules` 874、`document-rules` 583、`mcp-rules` 358。它们的共同点是：只在对应模块被挂载时才有意义，未来应改成"能力被加载时才注入"。

## 评审清单（每次碰工具面时过一遍）

- [ ] 默认面工具数是否仍 ≤ 16（阶段 1.1 后 ≤ 12）？
- [ ] 新增工具是否只声明 `discovery`，没有进 `DEFAULT_TOOLS`？
- [ ] `npm run typecheck` / `npm test` / `npm run check:quality` 是否全绿？
- [ ] `npm run skill:eval` 是否仍全通过？
