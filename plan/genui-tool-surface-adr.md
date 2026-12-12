# ADR：`present_view` 是否常驻（P2 发现率复核后）

- Status: rejected（2026-12-12 常驻 A/B 未达标，保留 P0 发现式）
- Date: 2026-12-10（2026-12-12 补 A/B 结果）
- Scope: `core/present`、`core/chat`、`kernel/tool-discovery`
- Evidence: 30 条旧基线 `web-agent/evals/reports/genui-discovery/2026-12-09T14-40-25-993Z.json`；247 token 两轮 `2026-12-10-247-token-30case-longcat.json`、`2026-12-10-247-token-30case-longcat-r2.json`；压缩后冒烟 `2026-12-09T16-38-38-556Z.json`；审阅类复跑 `2026-12-09T16-33-36-512Z.json`
- 进展备忘：[genui-p2.1-status-2026-12-10.md](genui-p2.1-status-2026-12-10.md)

## 背景

P0 决定 `present_view` 走发现式：0 个常驻工具，base prompt 只加一句环境事实，模型通过 `manage_tools search → enable` 取用。P2 的复核门槛是 30 个真实任务发现率 ≥ 40%。

2026-12-09 完成 30 条 live 任务（`catpaw/longcat-2.5`，provider `magpie-99t6`，当时为 473 token 旧 schema）：

- **8/30 发现，26.7%**，低于 40% 门槛；其中 2 条是超时前已调用、未完成回答，严格按 completed 为 **6/30（20%）**。
- 分类：工作台 3/5、审阅 0/5、检索 2/5、运行 1/5、对比 1/5、澄清 1/5。
- 命中：`wb-01`、`wb-02`、`wb-03`、`se-01`、`se-03`、`run-02`、`cmp-02`、`cl-04`。
- 注意：上述 30 条是 **473 token 旧 schema** 的结果，不能直接外推到 247 token 版。

2026-12-10 用 247 token 版复跑两轮（同一模型 `catpaw/longcat-2.5`、provider `magpie-99t6`、120s 超时、`--approve-read-only`）：

| 轮次 | 原始命中 | 严格 completed | completed | 报告 |
|---|---:|---:|---:|---|
| r1 | 5/30（16.7%） | 4/30（13.3%） | 27/30 | `2026-12-10-247-token-30case-longcat.json` |
| r2 | 6/30（20.0%） | 5/30（16.7%） | 24/30 | `2026-12-10-247-token-30case-longcat-r2.json` |
| 合并 | **11/60（18.3%）** | **9/60（15.0%）** | 51/60 | — |

- 合并原始命中的 Wilson 95% 区间为 **10.6–29.9%**，严格命中为 **8.1–26.1%**；上界仍低于 40%。
- 分类（严格，两轮合并）：工作台 5/10、检索 1/10、对比 1/10、澄清 2/10、运行 0/10、审阅 0/10。
- 路径诊断：r1 **20/30**、r2 **19/30** 完全没有调用任何工具，直接长文本回答；真正调用 `present_view` 的只有 5/30、6/30。主要瓶颈不是 schema 太大看不见，而是模型判断“不需要视图/不需要工具”。
- 审阅类两轮仍是 **0/10**：r1 3/5、r2 4/5 去扫文件系统，2 条 120s 超时；继续加 base prompt 没有收益，留给 P3“文件工具结果自带视图”。
- 结论：**压缩 schema 没有提升发现率**。单轮 5/30 与 6/30 波动很大，既不能把 8/30 外推到 247 版，也不能把差异归因于压缩；可以确定的是两轮都远低于 40%，且大量样本根本不调用工具。

## 复核中发现的偏差

1. **基础提示缺句**：P0 计划的「结构化结果可用 `present_view`……」这一句此前没有进入 `makeBasePrompt()`，导致模型不知道按需工具存在。已补为约 45 token 的触发句（含比较/进度/时间线/文件/来源/表单）；这比 P0 的 40 token 环境事实目标略高，缩到 32 token 会减少触发词，需重跑发现率。
2. **30 条任务缺少上下文**：原 prompt 里的「这次 run / 这个 PR」在空白会话中没有指代，模型会去仓库盲找 `git`/`glob`，既慢又不是在测视图选择。已给每条 case 增加 `context`，runner 合并为「背景资料 + 任务」。
3. **审阅类是明显缺口**：30 条基线里 5 条全部 0 发现；多轮 5 条复跑在 0/5 到 1/5 之间；247 token 两轮仍是 **0/10**。`rv-01` 曾成功渲染 `review`，证明 recipe 链路可用；失败样本主要是模型不信任背景摘要、转去扫真实仓库，而不是 `review` 不存在。强化“不要检索”或“文件树/diff 用 review recipe”的提示实验均未提升，已回退。该缺口更适合在 P3 由 `read_file`/`diff` 工具结果直接携带视图解决。

## 选项

### A. 保持发现式（P0 现决策）

- 成本：0 schema；base prompt +45 token（已计入）。
- 现状：旧 473 token 为 26.7%；247 token 两轮合并 **18.3%（严格 15.0%）**，均不达 40%。
- 风险：继续调 prompt/关键词可能把指标做高，但会变成「照提示找工具」，不再是自然发现。

### B. 常驻 `present_view`

- 成本：原 schema 约 **473 token/请求**（`name + description + parameters` 序列化估算），已压到 **247 token**（见 C）。
- 收益：模型每轮直接看到工具，预期提高发现率；但本轮 2/3 样本根本不调用任何工具，单靠常驻未必解决，必须做常驻前后 A/B。
- 代价：违反当前 0 常驻结论；首轮工具面 +1；需要重做 token 基线。

### C. 常驻精简版（已具备条件）

- **已实现**：`core/present/tool.ts` 的模型面 schema 已压到 **247 token**（`name + description + parameters` 序列化，2026-12-09 实测；`core/present/tests/present.spec.ts` 新增 ≤250 断言）。
- 做法：保留 `action`（render/catalog）和 8 个 recipe enum；`sources` 只留一行“key→tool_call_id 或 {name}”描述，`data/spec/actions` 参数结构简化；服务端 `resolveSources`、`validateViewPayload` 校验不变。
- 代价：模型面字段说明变短，复杂 `$state`/动作的调用错误率需要真实任务复测；仍需接受首轮工具面 +1。
- 冒烟：压缩后 `wb-01` live 复跑 **1/1 命中、completed、52.0s**，路径为 `manage_tools search → enable → present_view catalog → render dashboard`；但审阅类仍需走 P3，不应把这次冒烟当成整体达标。
- 结论：如果选择常驻，应使用这个 247 token 版本，而不是回退到 473 token 的旧 schema；但**压缩本身没有提升发现率**，不能把“已压缩”当作常驻理由。

## 2026-12-12 常驻 A/B 结果

已实现 `present_view.resident` 开关（默认 `false`；也支持 `PRESENT_VIEW_RESIDENT=1`），用同一模型 `catpaw/longcat-2.5`、provider `magpie-99t6`、120s 超时、`--approve-read-only` 跑 30 条：

| 组 | 原始发现 | 严格 completed | 无效视图 | P95 |
|---|---:|---:|---:|---:|
| resident=false（247 token r1+r2 合并，60 条） | 11/60（18.3%） | 9/60（15.0%） | — | 120,046ms |
| resident=true（30 条） | **8/30（26.7%）** | **6/30（20.0%）** | **1/8（12.5%）** | 120,049ms |

- 严格门槛 ≥12/30：**未通过**（6/30）。
- 无效视图 ≤10%：**未通过**（`cl-04-decision-form` 调用了工具但未产出可回放视图，1/8=12.5%）。
- P95 恶化 ≤20%：通过（+0.0025%，两者都被 120s 超时封顶，参考价值有限）。
- 结论：常驻只把原始发现从 18.3% 抬到 26.7%，严格完成仍只有 20%；审阅类仍 0/5。**拒绝 C-lite，默认保持 resident=false，不再加 prompt 硬拉**，转 P3“文件工具结果自带 review 视图”。报告：`web-agent/evals/reports/genui-discovery/2026-12-12-resident-on-30case.json`。

### 三个语义的落定

1. **失败/中断 run 的视图**：不写入 `messages.view_json`；本轮 SSE 可见，刷新后从 run 事件历史回放（`contracts.spec.ts` 已覆盖“中断 Run 的工具视图可从事件历史回放”）。避免把未完成结论固化成消息级视图。
2. **`form` 无 `actionId`**：保持“渲染但禁用提交”，不报错。它仍可作为只读表单预览；有 actionId 才允许交互。
3. **20 组件白名单单一来源**：`contracts/ui.ts` 新增 `VIEW_COMPONENT_NAMES`，`core/present/validate.ts` 与 `ui/src/genui/catalog.ts` 都从生成物读取，删除两份手写字符串表。

## 建议

当前不改 P0：保留发现式。247 token 两轮没有提升发现率，且 r1/r2 分别有 20/30、19/30 完全不调用任何工具，说明瓶颈首先是“模型判断不需要工具”，不是 schema 太大。继续加 base prompt 只会让指标更像照提示找工具；审阅类应留给 P3 的“文件工具结果自带视图”。如果产品目标优先于 0 常驻，C 仍是唯一候选（247 token），但必须补“常驻前后 A/B、无效视图比例、调用错误率”三项验收；B 的 473 token 旧版不再考虑。

## 决策

Rejected（2026-12-12）。P0 的 0 常驻不变；`present_view.resident` 只保留为实验开关，默认关闭。后续按 P3 把 `read_file` / `diff` 等文件工具结果直接带 `review` 视图，不再通过常驻或提示词硬拉发现率。
