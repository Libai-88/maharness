# Freehand × maharness 实现差距复核（2026-12-06）

状态：审计稿（Proposed）  
范围：`web-agent/core/chat`、`kernel/tool-discovery.ts`、`core/powershell`、`core/skills`、`evals/loop`、`ui`  
对标：Microsoft Research Freehand（MIT，2026-12-01）

> 2026-12-13 后续审查：官方已到 **v0.1.5**（2026-12-09），新增 last-resort compaction、终端控制序列清洗、MCP 崩溃自动拉起等；新的 P1/P2/P3 清单见 `plan/freehand-optimization-2026-12-13.md`。本文保留为 2026-12-06 的差距基线。
>
> 2026-12-12 实测口径：`guided` 首轮 **10 个工具 / 2,157 tokens**，授权 88，persona 18 条 / 4,034 字符（`npm run probe:surface`）。本文中的 **12 个 / 2,153 tokens** 是 2026-12-06 的历史基线，保留用于解释差距来源。

> 2026-12-07 更新：guided 默认面 persona 已收口为 18 条 / 4,033 字符（−28.0%），`eval:ci` 28/28 不变。本文以下出现的 19 条 / 5,604 字符均为收口前基线，保留用于解释差距来源。

---

## 0. 结论

Freehand 的领先不是“功能更多”，而是**模型面的决策更少被框架预设**：约 200 词运行时说明、1 个 `bash`、模型自设命令超时、模型自管上下文、每轮回填 meter、`max_turns` 默认 1000。

maharness 已经做过一轮 Freehand 式收口，不是“典型的重提示词框架”：

- 首轮工具面从 21 降到 **10**（12-06 为 12），schema 从 3,278 降到 **2,157 tokens**（12-06 为 2,153）；
- `DEFAULT_SURFACE` 是 **8 个原语 + 4 个目录/回读固定项**，其余 75 个工具按需发现；
- 基础运行时提示只有 **360 字符**；
- meter、`history_edit`、forcedFinal、断点恢复、事务性热加载、审批与沙箱均已存在。

所以真正的差距不是“maharness 没有 Freehand 的机制”，而是五处**程度与所有权**的差距：

1. **persona 层仍然过重**：19 条 / 5,604 字符，是基础提示的约 15.6 倍；Freehand 的运行时说明约 200 词。
2. **首轮仍是 10 个工具，不是 1 个 shell**：2,157 tokens 的 schema 对前沿模型仍是可观的固定开销。
3. **长任务被固定上限卡住**：PowerShell 默认 15s、最大 60s；通用工具默认 30s；`agent.maxTurns` 默认 30。Freehand 是 120s 默认、单命令可到 86,400s、`max_turns` 1000。
4. **上下文所有权不完整**：`history_edit` 只有 list/pin/forget/summarize，最多 20 条，不能改 system、带 tool_calls 的 assistant、最后一条 user；Freehand 直接编辑 `transcript.json`。
5. **外部有效性证据不足**：maharness 是 9 道自建题、18/18 单轮、5/6 重复；Freehand 是 5 个公开基准、11 组模型设置。自建题全过不等于长任务、陌生环境也能过。

**建议不是把 maharness 改成 Freehand，而是增加一个显式的 `freehand` profile**：模型面按 Freehand 收，安全边界、插件、审批、断点、多 Provider 全部保留。默认仍是 `guided`，由用户按模型能力显式选择，不做意图正则，也不按“弱模型”偷偷放宽验收。

---

## 1. 已经追平或本来就更强的部分

| 维度 | maharness 现状 | 判断 |
| --- | --- | --- |
| 首轮工具预算 | 10 个 / 2,157 tokens；授权 88 个，其余按需 | 已结构性收口，接近 Freehand 的“小模型面”方向 |
| 基础提示 | `makeBasePrompt()` 360 字符，只写运行时事实与恢复语义 | 与 Freehand “纯描述性”接近 |
| 工具目录 | `discover_tools` / `enable_tools` / `release_tools` / `recall_tool_result` | 比 Freehand 更完整：模型可发现、加载、释放、回读 |
| 长结果 | 超过 8,000 字符转结果存储，`recall_tool_result` 重读 | 与 Freehand 的 `log/outputs/` 思路一致 |
| 运行恢复 | checkpoint、副作用账本、forcedFinal、中断续跑 | 强于 Freehand 的“无沙箱、无审批” |
| 安全边界 | 路径沙箱、审批、SSRF、密钥保护、写保护 | **明确优于 Freehand，不应为了追平而拆掉** |
| 扩展性 | 插件 manifest、热加载、事务回滚、MCP、子代理 | 强于 Freehand 的单机单循环 |
| 多 Provider | 多 Provider、failover、本地网关 | 强于 Freehand 的有限 Provider 组合 |

因此，“追平”应限定为**模型面自由度**，不是把运行时治理也简化掉。

---

## 2. 仍未追平的具体差距

### 2.1 模型面总开销

Freehand 公开口径：任务开始前约 **0.35K tokens + 1 个工具**。

maharness 实测（`npm run probe:surface`，2026-12-06）：

- 授权工具：88
- 首轮激活：10
- 首轮 schema：2,157 tokens
- persona：18 条 / 4,034 字符
- 基础提示：360 字符

同题对照（8 题 × 2 个本地模型，2026-12-06）更能说明首轮固定开销：

- `guided`：deepseek-flash 首轮 3,126–3,280；never-stuck 2,972–3,103 或 21,738–21,901（后者含 19.3–20.5K 的上游缓存前缀）。
- `freehand`（最终复跑）：deepseek-flash 首轮 1,743–1,794；never-stuck 20,665–20,722，其中 19.3–19.8K 是同一层上游缓存，扣掉后约 0.8–1.4K。

可归因到 harness 的对照应看 deepseek-flash：首轮从约 **3.2K 降到 1.77K**，降幅约 **45%**；但仍高于 800 目标。此前把 21.9K 当成“maharness 固定开销”是错的——其中混入了 provider 缓存前缀，不能据此说“至少 8 倍”。

### 2.2 persona 是最大的一块

`5,604 / 360 ≈ 15.6`。基础提示已经很短，真正把模型面撑大的是插件 persona。

`docs/CAPABILITY-BUDGET.md` 自己列出的优先候选：

- `ars-routing`：1,621 字符
- `self-extend-rules`：874 字符
- `document-rules`：583 字符
- `mcp-rules`：358 字符

这些规则只在对应能力被挂载时才有意义，但当前是**加载即注入**，不是**能力启用才注入**。这与 Freehand 的“工具在调用点自解释”相反，也是“规则替模型做决定”的最后一大块。

### 2.3 单 shell 自由度

maharness 首轮是 8 个原语：

`powershell_execute`、`list_dir`、`read_file`、`glob`、`grep`、`write_file`、`edit_file`、`delete_file`

这比 Freehand 的 1 个 `bash` 更安全、更可审计，但也意味着：

- 模型要先判断“用文件工具还是 shell”；
- 文件工具与 shell 的行为、错误码、路径语义不完全一致；
- 默认面 schema 约 2,157 tokens，而 Freehand 1 个工具约百级 tokens；
- 对前沿模型，`bash`/PowerShell 一条命令就能完成读、写、改、跑测试，文件原语反而是重复能力。

**结论**：默认面保留 8 原语是对的；但需要一个“前沿模型单 shell”档位，不能只有一种模型面。

### 2.4 命令超时

Freehand：

- `bash_timeout_s` 默认 120s；
- 每次调用可传 `timeout_s`，范围 1–86,400s；
- 可 `nohup ... &` detach，日志落文件。

maharness：

- `powershell_execute` 的 `timeoutSec` 默认 15s，硬上限 60s；
- 通用工具 `agent.toolTimeoutMs` 默认 30s；
- 后台命令另有 `command_start` / `output` / `wait` / `cancel`，但 `wait` 最多 10s，且模型必须知道这套工具。

这不是“模型不会做”，是**环境不允许它做长任务**。构建、测试、训练、批量转换都会被 60s 上限切成碎片。

### 2.5 轮数上限

Freehand `max_turns` 默认 **1000**。

maharness：

- `core/chat/agent.ts:152` 默认 **30**；
- `eval:loop` 默认 `maxCalls=16`；
- 目标模式配置样例可到 48，但仍远低于 1000。

maharness 的 30 轮上限对办公任务够用，对“读仓库 → 改多处 → 跑测试 → 修复 → 再验证”的长任务不够。更关键的是：这个上限是**总轮数**，不是“连续重复调用”的熔断；它会在模型还在推进时直接截断，和用户反对的“太多限制”是同一类问题。

### 2.6 上下文所有权

Freehand：

- `transcript.json` 是模型可编辑的一等对象；
- 模型可以删除、缩短、重组任何内容；
- 可以在 transcript 里插入图片；
- 框架只在 API 接受后把编辑标为 last good，失败则回退并显示错误。

maharness：

- `history_edit` 只有 `list` / `pin` / `forget` / `summarize`；
- 每次最多 20 条；
- 不能编辑 system、带 `tool_calls` 的 assistant、最后一条 user；
- `summarize` 只是机械截到 300 字符，不是模型摘要；
- 默认关闭，且实测模型没有主动发现/使用它。

所以 maharness 有“记忆工具”，但没有 Freehand 那种“模型拥有上下文”的所有权。自动压缩仍是服务端在阈值处替模型做决定。

### 2.7 评测外部有效性

Freehand：

- Terminal-Bench 4
- Terminal-Bench Science
- Agents' Last Exam
- OSWorld 2.1
- AutomationBench
- 5 个基准 × 3 个模型家族 = 11 组设置

maharness：

- 9 道自建题（edit-verify、change-request、interrupt-resume、tool-discovery、long-context、long-context-stress、error-recovery、approval-boundary、ambiguity）
- 单轮 18/18
- 恢复类重复 3 轮 5/6

自建题覆盖了恢复、审批、工具发现、长上下文，这是优点；但它们都是“为 maharness 写的题”，且对本地模型已经出现天花板（8 题 × 5 次 40/40）。没有外部基准，就无法回答“换一个陌生任务集，这套模型面还成立吗”。

### 2.8 人类面与代码结构

Freehand 的人类面：终端、Web、桌面端、流式 Markdown、会话恢复、逐轮 undo、模型切换、成本/上下文显示、HTML 导出。

maharness：Web 工作台、运行轨迹、审批、文件、产物、自动化；没有终端/桌面端，逐轮 undo 也没有 Freehand 那样直接。

代码结构上，`core/chat/agent.ts` 仍是 1,596 行单函数、复杂度 339；Freehand 的循环是一个小的 Python 模块。这个差距不直接体现在 benchmark 分数上，但它决定了“加一个 profile”会不会继续把主循环撑大。

---

## 3. 关键判断：该追什么，不该追什么

### 应该追

1. **一个显式的 `freehand` profile**：单 shell + 极短提示 + 无 persona 注入 + `maxTurns` 放宽 + 模型自设超时 + `history_edit` 默认开启。
2. **能力作用域的 persona**：persona 随能力启用而注入，而不是所有插件一加载就全量注入。默认 `guided` 可以先保持现状，`freehand` 先做到 0 条 persona。
3. **模型自设超时**：不是取消审批，而是在审批通过后允许 1–3,600s（必要时 86,400s）的命令；保留进程树 kill 和取消。
4. **外部基准适配**：至少接一个 Terminal-Bench 子集；否则“追平”无法证明。
5. **上下文所有权 v2**：给 `history_edit` 增加 replace/delete/insert/rewrite，并做协议校验与回退；不是无约束地改。

### 不应该追

1. **不要去掉沙箱/审批**。Freehand 明确说“没有 sandbox，命令以你的权限跑”，它面向的是可弃 VM 和前沿模型；maharness 的审批、路径沙箱、SSRF、密钥保护是优势。
2. **不要把所有任务都改成单 shell**。Office、PDF、材料预览、审批边界需要专用工具；单 shell 只适合编码/研究/终端类任务。
3. **不要给弱模型放宽验收**。Freehand 自己承认弱模型上原厂 harness 更强；正确做法是显式选 profile，不是降低验收。
4. **不要为了“像 Freehand”而删插件系统**。插件化、热加载、多 Provider 是 maharness 的差异化能力。
5. **不要直接把 bash prompt 搬到 Windows**。Windows 是 PowerShell；单 shell profile 应描述 `powershell_execute` 的真实语义，不能假装是 bash。

---

## 4. 追平方案：双 profile，不是单点改造

### 4.1 Profile 契约

建议在 `RunOptions` / `AgentRunner` 增加一个**构造参数**，而不是在 19 个模块里散落开关：

```ts
type HarnessProfile = {
  id: 'guided' | 'freehand';
  systemPrompt: 'guided' | 'minimal';
  surface: 'guided' | 'shell-only';
  persona: 'all' | 'none' | 'capability-scoped';
  maxTurns: number;
  toolTimeout: 'fixed' | 'model';
  context: 'auto-compact' | 'model-owned';
  meter: boolean;
};
```

默认 `guided` 完全保持现状；`freehand` 作为显式档案。

### 4.2 `freehand` profile 的具体值

| 项 | `guided`（现状） | `freehand`（建议） |
| --- | --- | --- |
| system prompt | 360 字符基础提示 + 19 条 persona | 360 字符基础提示 + 0 条插件 persona；只保留 1 条安全边界说明 |
| 首轮工具 | 10 个 | `powershell_execute` + `recall_tool_result`（Windows）；POSIX 用 `bash` |
| 工具 schema | 2,157 tokens | 目标 ≤ 400 tokens |
| maxTurns | 30 | 200（可配到 1000） |
| 命令超时 | 15s 默认 / 60s 上限 | 120s 默认；模型可设 1–3,600s，批准后可到 86,400s |
| 上下文 | 服务端阈值自动压缩 | `history_edit` 默认开启；模型可编辑；自动压缩只作为溢出兜底 |
| meter | 默认关闭 | 默认开启（每轮一行，只给事实，不给建议） |
| 技能索引 | 默认注入 top-K | 关闭；需要时由模型用 `list_skills` 取 |
| 审批/沙箱 | 强制 | **不变，仍强制** |
| 重复调用熔断 | 无专门计数 | 连续同一工具+同一参数+同一结果最多 3 次 |

关键点：**profile 只改模型面的决策，不改安全边界**。`freehand` 不是“无护栏模式”，而是“护栏仍在，但模型自己决定怎么干活”。

### 4.3 为什么不默认开

Freehand 的 README 明确写了：弱模型上原厂 harness 反而更强（GPT-6 Sol：Codex 34.9% vs Freehand 29.2%）。maharness 的本地模型 `deepseek-v4.1-flash` 在 guided 下 9/9，没有证据表明 freehand 会更好。

因此：

- 默认 `guided` 不变；
- `freehand` 由 Provider/模型配置显式选择，例如 `harnessProfile: "freehand"`；
- 不做“模型名包含 flash 就降级”的启发式，符合框架宪章的“不按意图正则/模型等级偷偷改路”。

---

## 5. 分阶段落地

### P0：先做可比较的实验（1–2 天）

1. **抽出 `HarnessProfile` 契约**，默认 `guided` 行为不变；只加构造参数与测试，不改默认值。
2. **`freehand` profile 的 eval 开关**：`eval:loop --profile freehand`，复用同一 9 题；先不接生产 UI。
3. **放宽命令超时**：`powershell_execute.timeoutSec` 上限从 60 提到 3,600（批准后），默认 120；补取消/进程树测试。
4. **放宽 `maxTurns`**：freehand profile 默认 200；保留 `maxTurns` 总上限，另加重复调用熔断 3。
5. **跑 A/B**：`guided` vs `freehand`，2 个本地模型 × 9 题 × 1 轮，记录首轮 tokens、schema tokens、调用数、耗时、通过率。

P0 的决策规则：

- `freehand` 首轮 tokens ≤ 800，工具数 ≤ 2；
- 通过率不低于 `guided` 的 80%（9 题中最多掉 1 题）；
- 若通过率明显下降，保留 `guided` 默认，只把超时/轮数改进合入。

**P0 进展（2026-12-06）**：契约、eval 开关、命令超时已落代码，默认仍 `guided`。

- `core/chat/profile.ts`：`guided` = 30 轮 / 按需目录 / meter、history_edit 关；`freehand` = 200 轮 / 直接暴露工具 / meter 开、history_edit 懒加载（会话 ≥6 条才挂）。
- `RunOptions.harnessProfile` 已接入 `AgentRunner`；显式 `maxTurns` 与配置仍优先，profile 只补缺省值。
- `powershell_execute.timeoutSec` 已改为默认 120s、上限 3,600s；底层 `runPowershell` 的取消/进程树测试未改，新增 `normalizeTimeoutSec` 单测。
- `eval:loop --profile freehand` 已可用；freehand 只挂 `powershell`，不挂 skills/tools-fs/任务插件，prompt 用约 150 字运行时说明。
- `probe:surface --profile freehand`：首轮 **2 个工具**（`powershell_execute` + `recall_tool_result`），schema **424 tokens**，persona **0 条**；guided 仍是 10 个工具 / 2,157 tokens / 18 条 persona。
- 首轮实测（`edit-verify`，本地双模型 × 1 轮）：2/2 通过，5 次调用，89.4s / 27.0s；首个请求 `tokensIn=1,557`（never-stuck）与 `1,747`（deepseek-flash），比 history_edit 常驻版再降 160–174，但仍高于 ≤800 目标。报告目录：`evals/reports/loop-matrix/2026-12-06T11-13-24-312Z/`。
- 8 题 A/B 初跑（排除 `tool-discovery`，2 个本地模型 × 1 轮）：`guided` 16/16，平均 5.8 calls，总耗时 419.1s，`tokensIn=1,083,446`、`tokensOut=16,397`；`freehand` 15/16，平均 5.4 calls，总耗时 704.2s，`tokensIn=861,791`（-20.5%）、`tokensOut=33,502`（+104%）。报告：`ab-guided-2026-12-06/`、`ab-freehand-2026-12-06/`。
- 第 1 个失败是 `magpie-never-stuck · change-request`：模型把工具调用写成正文 JSON，未走原生 `tool_call`，1 次调用即结束。根因是 freehand prompt 漏了“原生 tool_call”这一句；补上后单题复跑 2/2 通过。报告：`ab-freehand-fix-2026-12-06/`。
- 第 2 个失败在修复后复跑中出现：`long-context-stress` 的 PowerShell 命令因语法错误退出 1，`powershell_execute` 把“已批准的非只读命令失败”标成 `outcome=unknown`，agent 按“结果未知”直接终止 run。已改为：解析错误 `not_started`，其余已执行命令 `applied`，把错误回给模型自查而不是终止任务；定向复跑 `change-request + long-context-stress` 2/2 通过。报告：`ab-freehand-fix2-2026-12-06/`。
- 修复后最终 16/16 通过，平均 5.0 calls，总耗时 593.4s，`tokensIn=1,003,436`（比 guided -7.4%）、`tokensOut=21,729`（+32.5%）。deepseek-flash 单模型：8/8，输入 198,802（比 guided -35.1%），耗时 223.1s（+66%）。报告：`ab-freehand-final-2026-12-06/`。
- 结论：freehand 通过率达到 guided 的 100%，满足 P0 的 80% 下限；输入 token 在 deepseek-flash 上明显下降，但整体耗时 +41.6%、输出 token +32.5%。这不是“全面胜出”，是“通过率不掉、模型面更小，但更慢更啰嗦”。耗时受本地 group 模型波动影响，不能当作严格性能结论。
- 仍未达标：工具面已到 2 个，但首轮总 tokens 仍高；deepseek-flash 1,743–1,794，未到 ≤800。剩余固定开销主要在 shell schema 之外的 system/服务端上下文与运行时 meter，需要下一轮拆账，不能把 424 tokens 的 schema 当成全部。
- 尚未完成：9 题同口径 A/B（`tool-discovery` 依赖任务插件，freehand 不挂）、重复调用熔断、`history_edit` v2、外部基准；当前不能据 8 题结果宣布追平。

### P0.2：生产接线（已完成，2026-12-06）

- `RunRecord.harnessProfile` 与 `POST /api/v2/sessions/:id/runs` 的 `harnessProfile` 已接；缺省仍是 `guided`。
- freehand 落库带 `maxTurns=200` 和工具白名单 `powershell_execute`；`prepare` 使用最小运行时提示，跳过 persona、工作区规则、任务插件与历史归档，但保留审批、沙箱、断点和多 Provider。
- `server/tests/run-harness-profile.spec.ts` 验证 API 落库与非法档位拒绝；`server/tests/run-profile.spec.ts` 锁定单 shell 解析。
- 设置页已暴露 freehand（`ExperienceSettings.tsx` 的“Freehand 实验模式”开关，保存在本机浏览器）；生产调用也可走 API。`history_edit` 的 lazy 阈值按 run 起始历史计算，长会话恢复时才可能挂载。

### P1：上下文所有权与能力 persona（3–5 天）

1. `history_edit` v2：`replace` / `delete` / `insert` / `rewrite`，带 tool-call 配对校验、last-good 回退、审计副本。
2. `persona` 增加 `requiresCapability` 元数据；`guided` 仍全量，`freehand` 先 0 条；后续按能力启用逐步收口默认。
3. `freehand` 的 meter 默认开启；`guided` 维持 false（已有 A/B 无收益证据）。
4. 长上下文 A/B：同一 300KB 日志题，比较自动压缩 vs `history_edit`。

### P2：外部基准与人类面（1–2 周）

1. 接 Terminal-Bench 4 的最小适配层，先跑 10 题子集；报告必须带任务指纹、Provider 覆盖、失败归因。
2. 增加逐轮 undo（工作区快照）与运行导出；终端/桌面端不急于追。
3. 若外部基准显示 freehand profile 在前沿模型上稳定更好，再考虑把它做成设置页的显式选项。

---

## 6. 验收指标

| 指标 | 目标 | 说明 |
| --- | --- | --- |
| freehand 首轮可见工具 | ≤ 2 | shell + recall |
| freehand 首轮 schema | ≤ 400 tokens | 当前 424，略高于目标 |
| freehand 首轮总 tokens | ≤ 800 | 当前最低 1,557；deepseek 1,723–1,774，仍高于目标 |
| persona 注入 | 0 条（freehand） | 当前 0 条（guided 仍 19 条 / 5,604 字符） |
| 单命令超时 | 模型可设到 3,600s | 当前已到 3,600s |
| maxTurns | 200（可到 1000） | 当前 200 |
| 重复调用熔断 | 连续 3 次同工具+同参数+同结果 | 新增，0 关闭 |
| 安全回归 | 0 | 审批、沙箱、SSRF、密钥保护不变 |
| 外部基准 | 至少 1 个子集有基线 | 当前只有自建 8 题 A/B |

注意：`freehand` 的 0.35K 是 Freehand 的公开口径，maharness 不应追求“数字一样”，而应追求**同模型、同任务下不因固定开销显著吃亏**。

---

## 7. 风险与边界

1. **长超时 + shell = 风险放大**。必须保留审批、cwd 锚定、进程树 kill、输出上限；不能因为 profile 叫 freehand 就绕过。
2. **history rewrite 会破坏 tool_call 配对**。只允许在协议边界内改；API 拒绝时回退 last-good，不能把坏 transcript 写回。
3. **maxTurns 200 会增加成本**。用重复调用熔断和可选 `maxCost` 兜底；不默认给普通办公任务开 1000。
4. **外部基准可能过拟合**。Terminal-Bench 只作为外部有效性证据，不拿它调 prompt 调到过拟合；保留 held-out。
5. **Windows 与 POSIX 不同**。`freehand` 的工具名与提示必须按平台生成；不要在 Windows 上假装 bash。

---

## 8. 建议的第一个 commit

> 原始拆分建议保留作决策记录；实际 P0 已把契约、freehand surface/timeout 一起落地，结果见 5.P0 进展。

先做“不改变默认行为”的契约层：

```text
feat(chat): introduce harness profile contract
```

内容：

- `HarnessProfile` 类型与默认 `guided`；
- `AgentRunner` 接受 profile，但不改变现有默认路径；
- 测试锁定：默认 profile 的首轮工具面仍是 10 个、schema 2,157 tokens；
- `eval:loop --profile` 参数，先只支持 `guided`。

第二个 commit 再做 `freehand` 的实际 surface/persona/timeout，避免一次改动同时动契约和行为。

---

## 9. 证据与复现

- 首轮工具面：`cd web-agent && npm run probe:surface`，freehand 加 `--profile freehand`
  - guided：`activeTools=12`、`activeSchemaTokens=2153`、`personaCount=19`、`personaChars=5604`
  - freehand：`activeTools=2`、`activeSchemaTokens=424`、`personaCount=0`
- 8 题 A/B：`evals/reports/ab-guided-2026-12-06/`、`evals/reports/ab-freehand-2026-12-06/`、最终 `evals/reports/ab-freehand-final-2026-12-06/`
- 两个失败修复验证：`evals/reports/ab-freehand-fix-2026-12-06/`（原生 tool_call）、`evals/reports/ab-freehand-fix2-2026-12-06/`（命令失败不终止）
- Freehand 运行时说明：`https://raw.githubusercontent.com/microsoft/FreeHand/main/src/freehand/prompt.md`
- Freehand 运行时参数：`https://raw.githubusercontent.com/microsoft/FreeHand/main/src/freehand/runtime/agent.py`
- Freehand README（0.35K、1 tool、benchmark、弱模型反转）：`https://github.com/microsoft/FreeHand`
- 论文：`https://arxiv.org/abs/2612.02442`

---

## 10. 一句话总结

**maharness 已经追平了 Freehand 的“工具收口”，还没有追平它的“模型所有权”。** 下一步不该再删功能，而该加一个显式的 `freehand` profile：把 persona、工具 schema、超时、轮数、上下文编辑权交给模型，把沙箱、审批、插件、恢复留给运行时。这样既能追上模型面的自由度，又不会把 maharness 变成另一个无护栏的 Freehand。
