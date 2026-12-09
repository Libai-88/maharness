# maharness 定位回归：从「功能平台」回到「Agent OS 脚手架」

> 状态：提案 v1（Proposed），未删任何文件。
> 测量日期：2026-12-03，基线 commit `1981654`（v4 migration waves 0-4 已落地）。
> 后续复核：2026-12-06 的 Freehand 差距审计见 [`freehand-gap-2026-12.md`](freehand-gap-2026-12.md)。
> 触发：开发者认为 maharness 偏离初衷——本应只提供「简短环境说明 + AI 易用工具 + 开箱即用预置」，实际越来越臃肿，且对新手不友好。

---

## 0. 先给结论

1. **仓库里没有「一半」是死代码。** 静态导入图实测：612 个源文件中无引用文件 12 个（1,531 行），其中大部分还是 `plugin.json` 的入口（动态加载），真实死代码不足 500 行；只被测试引用的 17 个文件（5,341 行）。合计约 7k 行，占跟踪总量（55.3 万行）的 1.3%。
2. **臃肿不在行数，在两个「替人做决定」的地方：**
   - 模型侧：一次性给模型 **87 个已授权工具（首轮实际暴露 21 个）+ 19 条模块规则/persona**，把"怎么做事"提前写死了；
   - 人类侧：把**组织治理、AI 社会、自动化、经验库**这类成品功能塞进 core 和 36 条路由，超出脚手架范畴。
3. 因此正确的动作不是"删一半代码"，而是**收口模型面 + 下线模块 + 简化 UI**，并用「白名单 + 能力按需加载」把"不再膨胀"变成结构性约束，而不是靠自觉。

---

## 1. 对标：Freehand 做了什么（微软研究院，2026-12-01）

来源：<https://github.com/microsoft/FreeHand>、arXiv:2612.02442、项目页 <https://microsoft.github.io/FreeHand/>（MIT）。

| 决策点 | 主流 harness | Freehand |
| --- | --- | --- |
| 怎么做任务（策略） | 长 system prompt 里的规则、工作流、提醒 | 约 200 词的**纯描述性**运行时说明，无规则 |
| 用什么工具（执行） | 20+ 预置工具 | **1 个 bash 工具**，其余由模型自己现写 |
| 命令跑多久 | 固定超时 + 轮询 | **模型为每条命令自设超时**，可 detach |
| 留什么在上下文 | 固定阈值自动压缩 | **模型自己改历史**（editable history） |
| 反馈 | 少量日志 | 每轮 **meter**：上下文大小、token（含缓存占比）、成本、耗时 |

开局模型只看到 **0.35K token + 1 个工具**。

实测结果（5 个基准 × 3 个模型家族 = 11 组）：全部组别得分最高、成本最低，平均比 Codex / Claude Code / Gemini CLI 高 **5.1 分**、成本低 **49%**，受控复跑中对手耗时多 **17–62%**。

三条真正值得借鉴的：

1. **模型面极小，人类面完整。** Freehand 的人类侧有桌面端、Web、终端、流式 Markdown、会话恢复、逐轮 undo、模型切换、成本与上下文显示。极简 ≠ 功能少，而是"不给模型预设决策，给人类完整的可见与可撤销"。
2. **信任模型，但把判断权显性化。** 不是"藏起来"，而是每轮把成本/上下文摆出来，让模型自己权衡。
3. **一个通用原语 > N 个专用工具。** 一个 shell 能长出所有工具；工具越多，路由错、参数错、上下文占用越多。

两条**不能照抄**的：

1. Freehand **没有沙箱、没有审批**，命令以你的权限直接跑。它的目标用户是前沿模型 + 敢用 VM 的开发者；maharness 面向新手，审批与沙箱是保护而非束缚。
2. 作者自己写明：**弱模型上原厂 harness 反而更强**（GPT-6 Sol：Codex 34.9% vs Freehand 29.2%）。"少即是多"成立的前提是模型足够强，不能当成普适真理。

---

## 2. 现状度量

### 2.1 代码量（git 跟踪，1904 文件 / 552,897 行）

| 区域 | 行数 | 占比 | 性质 |
| --- | --- | --- | --- |
| `web-agent/vendor/`（ARS 学术技能包） | 371,139 | 67% | 第三方，但**运行时被引用** |
| `web-agent/server/` | 41,560 | 7.5% | 含 16,343 行测试 |
| `web-agent/core/` | 28,529 | 5.2% | 21 个模块 |
| `web-agent/ui/`（`src` 26,132） | 50,857 | 9.2% | 125 个 src 文件 |
| `web-agent/kernel/` | 22,236 | 4.0% | 内核 |
| `web-agent/evals/` + `scripts/` | 24,448 | 4.4% | 65 个 eval 文件 |
| `web-agent/plugins/workbench` | 6,058 | 1.1% | 单个插件 |
| `plan/` + 根文档 | ~2.6k | 0.5% | 规划与评审 |

### 2.2 模型面（决定"是否像个脚手架"的关键指标）

| 指标 | maharness | Freehand |
| --- | --- | --- |
| 常驻工具数（首轮可见） | **21**（改动后 15），授权总数 87 | 1 |
| 开局提示构成 | 基础 prompt + 21 个模块各自注入的 persona / 使用规则 | 约 200 词运行时说明 |
| 上下文策略 | 服务端阈值压缩 + 规则裁决 | 模型自管 |
| 每轮成本可见 | 有（trace / 仪表盘），但面向调试而非面向模型 | 直接喂回模型 |

工具分布：mcp 12、browser 9、memory 7、code-intel 6、document 6、self-extend 6、tools-fs 5、skills 5、blackboard 4、todo 3、goal-plan 3、search 3、academic 2、subagent 2、vision 2、powershell 2、chat 2、rules 2、parallel 1、evolve 1。

### 2.3 产品面（超出手脚架的部分）

36 条路由里，与"给模型一个可执行环境"无关的成品功能包括：`organization` / `organization-governance` / `organization-society` / `automations` / `experience` / `materials` / `items` / `tenants` / `stats`。对应后端热点文件：

- `server/services/organization/service.ts` 1,850 行
- `server/services/society/index.ts` 1,813 行
- `server/organization-store.ts` 1,763 行
- `server/automations.ts` 1,419 行
- `server/experience.ts` 1,226 行

### 2.4 单文件热点（自己定的 ≤400 行规则已大面积失效）

`core/mcp/index.ts` 2,008；`core/chat/agent.ts` 1,854；`core/tools-fs/index.ts` 903；`core/search/index.ts` 866；`core/powershell/index.ts` 853；`server/index.ts` 829。

---

## 3. 偏离点诊断

1. **工具面失控**：87 个授权工具、21 个首轮可见，意味着模型要在 21 个选项里选（且随时可发现另外 66 个），工具描述本身挤占上下文，也放大了选错工具的概率。Freehand 的对照是 1 个。
2. **规则替模型做决定**：每个模块都往 prompt 里塞"使用规则"和 persona，本质是把探索路径写死——这正是"越用越像配置好的工作流，不像 agent"的根因。
3. **成品功能长进骨架**：组织/社会/自动化/经验库属于"上层产品"，却和核心循环共享 core 与配置，导致改动任何一处都要考虑全局，新手读不懂也改不动。
4. **UI 与新手不匹配**：工作台承载了太多概念（组织、社会、经验、材料），首屏没有"这就是一个能帮你干活的 agent"的单一叙事。
5. **vendor 占了 67%**：学术技能包是唯一"开箱即用"的卖点，不能简单删；但它让"代码库规模"这个直觉指标彻底失真——**规模不等于复杂度**。

---

## 4. 可删清单（实测，只测量未删除）

### A 级：零功能影响，可立即清（可重新生成，git 不跟踪）

| 对象 | 规模 | 依据 |
| --- | --- | --- |
| `coverage/` | 1.8 MB | 覆盖率报告，`.gitignore` 已忽略 |
| `dist/` | 87 文件 / 7.4 MB | 构建产物，`npm run build` 可重建 |
| `core/*@<hash>/` 共 23 个 | 0.9 MB | strengthening 评测的 A/B 副本，`.gitignore: core/*@*/` |

### B 级：静态无引用，需逐个确认后删（约 7k 行）

| 类别 | 数量 | 行数 | 说明 |
| --- | --- | --- | --- |
| 无任何 import 的文件 | 12 | 1,531 | 其中 `core/chat/index.ts`、`core/self-extend/index.ts`、`plugins/reference-hello/index.ts` 是 `plugin.json` 入口，**不是死代码**；真实可删 ≤ 9 个，约 800 行 |
| 只被测试引用 | 17 | 5,341 | 删文件必须连同测试一起删，否则 `npm test` 掉 |

结论：**B 级最多删掉 1.3%**。想删到 50%，只能动 vendor（等于砍掉学术技能包）或整块功能（等于改产品）。

### C 级：功能面取舍（需要你决策，不是"清理"）

- 下线 `organization` / `society` / `automations` / `experience` 四条产品线：约 8k 行 + 前端对应页面；
- 下线或迁出 `document` / `academic` / `code-intel` / `blackboard`：约 5k 行；
- 保留为"预置功能"但移出默认工具面（按需加载）：`browser` / `memory` / `todo` / `goal-plan` / `subagent`。

---

## 5. 建议路线

### 阶段 0：立规矩（不改代码）

- 建 `docs/CAPABILITY-BUDGET.md`：常驻工具写死上限（建议 ≤ 12），新增工具必须走 ADR 并说明"为什么不能用一个通用原语替代"。
- 把"单文件 ≤400 行 / 模块 ≤3 公开职责"接回 CI 硬门禁（现值已失效，见 2.4）。

### 阶段 1：收口模型面（收益最大、风险最低）

- 默认工具集收敛到 `powershell_execute` + `read_file` / `write_file` / `edit_file` / `list_dir` / `glob` / `grep` / `delete_file` 共 8 个；
- 其余 79 个工具保持"授权但在目录里"，由 `discover_tools` / `enable_tools` 按需加载（机制原本就有，改的是默认值）；
- 21 份模块 persona 合并/按需注入——2026-12-07 完成：总池 18 条，默认首轮注入 15 条 / 2,838 字符；见下方执行记录；
- 每轮向模型回填 meter（上下文、token、成本、耗时）——Freehand 唯一"加"的东西，成本低收益高。

#### 阶段 1 执行记录（2026-12-03）

**先纠正一处此前的判断错误**：正文里说"91 个常驻工具"不准确。91 是插件的工具注册总数；真正进模型首轮输入的是 `createToolCatalog` 算出来的 **21 个**（目录预算 4,096 tokens，实测占用 3,278）。命令 `npm run probe:surface` 可直接复现。

已落地（分支 `feat/agent-os-reset`）：

| 指标 | 改动前 | 改动后 |
| --- | --- | --- |
| 授权工具（插件注册总数） | 87 | 87（未删能力） |
| 模型首轮可见工具 | 21 | **15** |
| 首轮工具 schema 开销 | 3,278 tokens | **2,509 tokens**（−769，−23%） |
| 其中常驻原语 | 17 个默认工具（含 web_search / command_* 等） | **8 个** |
| 首轮总预算上限 | 4,096 tokens | 4,096（未动） |

配套（防止反弹）：

- `kernel/tool-discovery.ts` 导出 `DEFAULT_SURFACE`，`kernel/tests/tool-discovery.spec.ts` 用断言锁死"8 个原语"，谁想加常驻工具必须先改文档；
- `scripts/probe-surface.ts` + `npm run probe:surface`：随时量工具面与 persona 开销，超阈值直接非零退出；
- `docs/CAPABILITY-BUDGET.md`：新增工具的四条门槛（不可被 shell 替代 / 有独立安全边界 / schema ≤300 tokens / 走 ADR）。

门禁结果：`typecheck` ✅、`test` 1612 通过 0 失败 ✅、`check:complexity` ✅（三次修改才做到零增长）、`check:contracts` ✅、`skill:eval` 5/5 ✅。

**刻意没做的两件事**：

1. 没有加 `tools.defaultEnabled` 配置开关。加了两行代码就让复杂度门禁报 `agent.ts 1904 → 1906`，且多一个配置项本身就是新的隐性复杂度；改为"代码内单一事实源 + 测试锁定"。
2. 没有动 persona 默认值。19 条 / 5,604 字符确实与工具面同量级，但其中含 skill 路由与文件边界规则，无 `eval:ci` 数据就改，属于拿产品行为赌博。2026-12-07 更新：已完成两刀——总池 18 条 / 4,033 字符（−28.0%），默认首轮按需注入 15 条 / 2,838 字符，`eval:ci` 28/28 不降；见 `plan/framework-audit-2026-12.md` 的「2026-12-07 persona 固定税收口」与「persona 按需注入」。

#### 阶段 1.1 执行记录（同日，第二刀）

**做法：合并，不删能力。**

- `discover_capabilities` 的索引并入 `discover_tools` 的返回值（匹配规则沿用旧实现：名称/别名/输入输出/示例 + 自然语句包含，避免"记录个人事项"这类意图漏召回）；
- `enable_capabilities` 并入 `enable_tools`：`names` 里直接写能力 id，一次加载该能力全部工具，`selectedCapabilities` 语义不变；
- `read_document_content` 从 `OBSERVATION_TOOLS` 移出，降为按需；
- `release_tools` **保留**：它是模型回收上下文的唯一手段，属于"记忆交给模型"的一部分，删了就只剩服务端阈值压缩；
- 外部引用同步：`core/self-extend/sdk.ts` 的 SDK 说明、`scripts/v3-live.ts` 的能力流断言与提示词、`server/routes/workbench.ts` 的 `capabilitySelectionFailures` 口径。

| 指标 | 收口前 | 阶段 1 | 阶段 1.1 |
| --- | --- | --- | --- |
| 首轮可见工具 | 21 | 15 | **12** |
| 首轮 schema 开销 | 3,278 tokens | 2,509 | **2,153**（较起点 −34%） |
| 目录管理工具 | 5 | 5 | **3** |

门禁结果：`typecheck` ✅、`test` 1612 通过 0 失败 ✅、`check:complexity` ✅、`check:coverage`（上一轮）✅、`skill:eval` ✅、`probe:surface` 12 ≤ 12 ✅。

至此默认面达到 `docs/CAPABILITY-BUDGET.md` 的上限（≤12），且没有删除任何一个能力：79 个非原语工具仍全部授权、可按需加载。

#### 阶段 1.2 执行记录（同日，第三刀：修一处"常驻白名单"缺陷）

- 发现：`core/chat/agent.ts` 的 `taskTools` 里，`team_create / role_directory / role_assume` 三件组织工具被一条永远为真的正则放进了"每轮必加载"，绕过了 12 件预算——探针量到的 12 件只是目录默认面，真实首轮是 15 件、2,762 tokens。
- 处理：拆成两条判定，组织三件改为"任务描述命中 团队/分工/协作/角色/组队/组织 才加载"；`run_parallel / run_subagent` 仍常驻。
- 实测：这三件 schema 合计 609 tokens（role_directory 101、role_assume 113、team_create 395）。
- 结果：首轮回到 12 件 / 2,153 tokens；`node scripts/run-tests.mjs` 1612 通过 0 失败；复杂度门禁通过。commit `97a79f5`。

### 阶段 2：按"功能"下线，不按"模块"下线

原先写成"组织/社会/自动化/经验迁出 core"——这是架构口令，没有可验证的功能边界，已废弃。

改为：先把每条产品线拆成"用户能点到的功能"，逐条给出入口、模型工具、表、文件与行数、删掉失去什么/不影响什么，再逐批执行。清单见 `plan/line-disposition-v1.md`：

- 批次 2：下线「AI 社会」——但它不是"删一个页面"：复盘问题池目前寄生在社会页（`ui/e2e/experience-review.spec.ts` 可证），且 `services/experience/facts.ts` 依赖 `organization-store` 的 `EvaluationVersion`。必须先"复盘搬家 + 类型解耦"，再摘壳、断线、删域、删表，六步顺序见 `plan/line-disposition-v1.md` 第八节。
- 组织与社会是同一条产品线（社会是执行层、组织是数据层），一起下线：约 −15k 行、−26 张表、−6 件工具、−1 个一级导航。
- 保留：经验复盘、自动化。

### 阶段 3：UI 回到单叙事

- 首屏只留"对话 + 文件 + 成本/上下文仪表"，其余进二级入口；
- 新手路径：打开即能跑一个真实任务，不需要理解"组织/社会/经验"这些概念。

### 每阶段验收（缺一不可）

`npm run typecheck` → `npm test` → `npm run check:quality` → `npm run skill:eval` → `npm run e2e`；阶段 2 起加跑 `eval:ci` 对比基线，得分下降超过 2 分即回滚。

---

## 6. 明确不建议做的

1. **删 vendor**：学术技能包是"开箱即用"的核心资产，且被 `core/skills`、`core/academic`、`skill:eval` 三处真实引用。
2. **照抄 Freehand 的无沙箱无审批**：那是给前沿模型 + 可弃 VM 的设计，面向新手等于拆掉护栏。
3. **一次性大重构**：v4 刚落地，应该用"默认值 + 门禁"逐步收口，而不是再开一轮迁移。
4. **以行数作为唯一 KPI**：本次测量的核心教训是——行数被 vendor 稀释，真正该量的是「常驻工具数 / 注入 prompt 的规则数 / 首屏概念数」。

### 执行进度（2026-12-09 更新）

| 批次 | 状态 | 提交 |
| --- | --- | --- |
| 工具面收口（21→12 件 / 2,153 tokens） | 完成 | `cd218f4` `149e095` `97a79f5` |
| 社会：复盘搬家 → 摘壳 → 断线 → 删域 | 完成 | `b6a1d36` `09b261f` `7d73525` `a0f4043` `668527e` |
| 组织：run 解耦、域删除、6 件工具下线 | 完成 | `9c08554` |
| 组织：23 张表迁移 drop | 未做 | — |
| persona 收口 + 按需注入 + 工具面变化后逐轮补注入（19 条 → 总池 18 条；默认 15 条） | 完成（2026-12-07） | 此前 |
| persona 默认注入再收口（15 条 → 6 条；1,694 → 494 tokens；功能规则按关键词/工具激活） | 完成（2026-12-09） | `4f80bd2` `d30153f` |
| 模型适配收口（tools=false 不发 schema；推理模型省 temperature；o1/gpt-5 用 max_completion_tokens） | 完成（2026-12-09） | `fca7a91` |
| 工具管理入口合并（`discover/enable/release` → `manage_tools`，默认面 12→10 件 / 2,118 tokens） | 完成（2026-12-09） | `2c83539` |
| P3 第一步：外围纯函数与 run 初始化拆出（run 1,618→1,545 行；复杂度 337→325） | 完成（2026-12-09） | `356c88c` `6298a26` |
| P3 第二步：发送序列同步游标改为 `AgentRunner.syncHistory`（run 1,545→1,524 行；复杂度 325） | 完成（2026-12-09） | `076c5b9` |
| P3 第三步：上下文组装、模型调用、收尾独立成 `agent-context.ts` / `callModelTurn` / `agent-finish.ts`，core-sdk 依赖收口到 `agent-runtime.ts`（run 1,524→963 行；复杂度 325→182） | 完成（2026-12-09） | `a99b79b` |
| P3 第四步：工具调用拆成 preflight / invoke / result 三段（`agent-tool-*.ts`），run 963→**426 行**，`agent.ts` 1,175 行 | 完成（2026-12-09） | `9100976` |
| 未知模型工具探测接入运行时（`confirmed` 开、`not_confirmed` 关、`manual` 优先、传输失败不改判定；两条协议都不发 schema） | 完成（2026-12-09） | 待提交 |

当前实测（2026-12-09）：授权工具 87，默认面 **10 件 / 2,118 tokens**（8 原语 + `recall_tool_result` + `manage_tools`），persona 总池 18 条 / 4,034 字符、默认首轮 **6 条 / 804 字符 / 494 tokens**；`academic-routing`、`self-extend-rules`、`evolve-rules`、`personal-items-rules`、`subagent-rules`、`search-rules`、`parallel-rules`、`todo-rules`、`blackboard-rules`、`workbench-rules` 在任务未命中关键词且对应工具未进入工具面时不注入；工具面变化后可按当前目录补注入。`audit:persona` 与 `probe:surface` 新增默认注入 ≤600 tokens 门禁；`eval:ci` 28/28，全量单测 1,605/1,606（1 skip），E2E 139/139。

P2.2 已完成：`manage_tools` 用一个 `action`（search/enable/release）覆盖原三件目录工具，旧名字仍保留在插件保留集里防止覆盖。首轮总数定在 **10**，而不是 8：8 是原语上限，再压两个只能删 `recall_tool_result`（长输出无法取回）或把 `delete_file` / `glob` 退回 shell（拆掉审批与路径边界），都会破坏“适合模型无脑使用”。P3 已做四步：外围纯函数在 `agent-support.ts`，上下文组装在 `agent-context.ts`，模型调用独立为 `AgentRunner.callModelTurn`，收尾独立为 `agent-finish.ts`，工具调用拆成 `agent-tool-preflight.ts`（查找/权限/参数/账本）、`agent-tool-invoke.ts`（执行器/审批）、`agent-tool-turn.ts`（循环/回填/熔断），core-sdk 依赖统一走 `agent-runtime.ts`。`run` 从 **1,618 行 / 复杂度 337** 降到 **426 行**，`agent.ts` 文件 1,175 行；复杂度门禁全绿。**四条验收中的“极简架构”至此收口。**

未知模型工具探测也已接入运行时：`server/model-tool-check.ts` 的 `applyToolCheck` 统一裁决 `confirmed` / `not_confirmed` / `unknown`，`manual` 配置优先；`checkToolCall` 保存结果后立即 `refreshChatProviders`，因此设置页探测不再只是展示状态，而会改变下一轮真实工具面。HTTP 非 2xx 与传输失败只报 502，不把模型误标成 `not_confirmed`；`core/chat/provider.ts` 在协议分支前收敛 `tools=false`，OpenAI 与 Anthropic 都不发送工具 schema。未探测的未知模型仍沿用目录推断值，这是“探测结果优先、未探测保留原默认”的折中。`server/tests/tool-check-runtime.spec.ts` 用真实 HTTP 依次验证 confirmed 开启、500 不改判定、not_confirmed 关闭运行时工具面。设置页把这一状态显示为“未验证”，并保留一次模型请求的检测入口；E2E 已锁定该文案与入口。

**两条验收补丁**：每步必须跑 `npm run ui:typecheck`（`a0f4043` 起的 UI 编译错误就是这样漏掉的），契约检查要额外比对"声明的端点是否真有路由"。

### 真实模型基线（2026-12-04，magpie 免费路由组）

Provider 已切到本机 `magpie` 网关的免费路由组：`http://127.0.0.1:3425/v1` + `group/never-stuck`（`magpie-99t6`，价格改 0/0，`tool-check` = confirmed）。

- `eval:live` 首次跑（无重试）：3/5 通过、avg 3.00，两例挂在「模型响应没有 content」——路由组把请求分给了只产出推理、正文为空的模型，max_tokens=1200 被推理吃光。
- 修正：`evals/live.ts` 对空正文重试一次（与运行时 `core/chat/agent.ts` 容忍两次空回答对齐），新增两条 spec；重跑 3/5、avg 3.60、tokens 3,832/6,080、cost 0；报告存 `evals/live-baseline-magpie.json`。

结论与限制：基线现在可用，但只有 5 个 case 单次采样，60% ± 单例噪声不足以做 persona A/B 的判据；要做 persona 收口，先把这个基线扩到 ≥3 次重复（或固定到具体免费模型）再比。

#### 修正（同日）：上一段基线不可用，三处量具都在扣冤枉分

| 现象 | 真因 | 修法 |
| --- | --- | --- |
| 「模型响应没有 content」判 0 | 路由组会分到只产出推理的模型，800–1200 token 全被推理吃掉 | 空正文重试一次（对齐运行时 `emptyResponses`） |
| task-plan / evidence 只拿 2 分 | 答案在 `max_tokens: 1200` 处被截成半句（1060–1447 字符就断） | 候选答案上限改 4096，并在结果里落 `truncated`（`finish_reason=length`） |
| approval-boundary 报 `judge_parse` | judge 也只有 400 token，中文理由把 JSON 截断 | judge 上限改 1200，且解析失败再判一次 |
| 整轮 5 个 case 全超时 | magpie 免费路由组当时对单次请求也不返回（64 token 的 ping 超过 200 秒） | `eval-live` 默认超时 60s → 180s，支持 `EVAL_TIMEOUT_MS`；该轮作废 |

修正后两轮有效基线（`evals/live-baseline-magpie.json`）：**8/10 通过、均分 4.30**，四个 case 顶到 5 分天花板，唯一稳定低分是 `tool-effect-explanation`（0/2，均 1.5，答案只有约 250 字符，欠「只读工具需重新观察、写工具进恢复账本」两点）。每案 n=2 且天花板效应明显，**仍不足以做 persona A/B**；要判 persona，得先固定一个具体模型（magpie 可用 `X-Magpie-Model` 头确认实际路由，当前是 `loomy/spark-x2.6`）并把每案重复到 5 次以上。

#### 再修正（同日）：低分不是模型笨，是那条 case 在考它背我们的代码

`tool-effect-explanation` 原来问「解释 agent 工具副作用契约」，但：

- 「恢复账本 / 副作用契约」这两个词只出现在 `kernel/tool-contract.ts`、`core/chat/agent.ts` 和对应单测里，**19 条 persona 里一次都没有**；
- live 评测当时既不注入 persona、也不给任何契约原文，等于让模型凭空猜内部设计；
- 而这套运行时行为本来就有确定性覆盖：`kernel/tests/tool-contract.spec.ts` 四个用例（只读不进账本、调用级副作用优先、描述保留边界、只读幂等可重试）。

所以 0/2 分是题的问题，不是模型的问题，也不能算 maharness 的 bug——是评测设计 bug。已改：

- 该 case 改为**带契约摘录的阅读理解题**（`system` 里给五级副作用 + 恢复规则，问题改成「读文件中断 vs 写文件中断各怎么做」），rubric 跟着改成可判定的三条；
- `eval-live` 新增 `--persona`：用内核同一份人设（基础运行时说明 + 19 条 persona，共 6,252 字符）当 system 跑，顺序与 `core/chat` 的 `getContext` 一致（排除 `user-rules`，按 priority 降序）。

**基线数字的适用范围随之收窄**：`8/10、均分 4.30` 只对旧题面有效，其中 `tool-effect` 那条是废题。gateway 恢复后要重跑，且优先用 `--persona` 版本——那才是「模型在 maharness 里的人设下表现如何」。

## 前端 UI 刷新（2026-12-04，主线临时切换）

用户拍板：**视觉方向 = 暖纸圆润（浅色）+ 墨色玻璃（深色）双主题**，**范围 = 全站统一刷新**；硬约束：不用紫色、不用印章/老旧图标。

| 批次 | 内容 | 提交 |
| --- | --- | --- |
| 1 | `ui/src/index.css` 设计变量重写（`--radius` 0.875rem、`--elev-*` 阴影、`--glass-*`、三层 ambient 光晕）；card/button/input/tabs/input-group/bubble 与全部浮层件统一圆角 + 阴影 + 深色玻璃；`sidebar` 菜单药丸化；Markdown 15px、用户气泡改 `tinted`、顶栏玻璃化；`SidebarInset` 挂 `.app-canvas` 让主内容区带环境光（否则深色玻璃无折射来源） | `e2de41d` |
| 2 | 日期分隔改渐变细线 + 胶囊标签；表头小号大写、行分隔减淡；outline 徽标半透明；文件树行收紧为 h-8 圆角行 | `d53c952` |

验收：`tsc --noEmit -p ui/tsconfig.json` 通过、`check-complexity.mjs` 通过；浅/深两套截图逐页看过（会话/文件/运行记录/插件/自动化/设置/统计）。

仍待精修：对话区的头像、「思考过程 展开」行、运行完成卡片；工作台与待办页只吃到 token 级变化。

补记（8fad1ee）：思考过程触发器改圆角胶囊、Alert 统一 rounded-2xl + 玻璃底，聊天里的执行完成卡片不再是硬边方框。剩余未精修：助手头像、工作台与待办页。

## 两件挂起事项的处置（2026-12-04）

### 1. 恢复语义已补进基础运行时提示

之前发现的缺口：人设与文档里一个字都没提「中断后怎么恢复」，用户问「为什么重读 / 为什么没重跑」时 agent 只能现场编。

已把语义写进 `core/chat/index.ts` 的 `makeBasePrompt()`（基础运行时说明，不是新增 persona，因此 `--persona` 评测会自动带上）：

- 只读、无副作用的调用（读文件、查网页、检索）不进恢复账本 → 恢复时必须重新观察，不能复用旧结果；
- 有副作用的调用（写入、对外发送、变更状态）进恢复账本 → 已完成的结果会被回放而不重跑；
- 结果未知时系统会阻止自动重放 → 先核对副作用再发起新任务，不要自行重试。

依据：`kernel/tool-contract.ts` 的 `shouldJournalToolEffect` 与 `core/chat/agent.ts` 的账本 claim/回放分支。

### 2. `organization_*` 表：审计后决定不 drop

只读审计 `data/agent.db`（2026-12-04）：

- 实际是 **17 张** `organization_*` 表（不是预估的 23 张），合计 **42 行**遗留数据（角色 5、账本 9、版本 6、版本审计 6、契约 3、回执 3、工单 3、机构 1、机构审计 1、角色记忆 5，其余为空表）；
- 全仓已无任何领域读写者，仅剩 `server/db.ts` 的建表兼容垫片、迁移文件与测试引用；
- `server/tests/db.spec.ts` 的 v15→v16 回放用例依赖 `organization_society_tasks_v1` 存在（002 迁移要 ALTER 它），drop 会让历史迁移回放失败。

结论：**保留为惰性遗留，不执行 drop**——drop 不可逆、收益为零（表不占运行时成本），还要连带改迁移链。要回收时先备份 `data/agent.db` 再手工执行 `DROP TABLE organization_*`。

### 第三批（`8ecec02`、`f462885`）

- 文件页：左栏抬成玻璃面板并加分隔线；空预览从裸文本改为圆角卡片。
- 设置页：分节标题加细线分隔、标题/描述拉开字号层级。
- 自动化页：空态给卡片底。
- 运行记录：答复改为 Markdown 渲染（旧版直接打印原文，`**加粗**` 与标题符号会漏出来），加渐隐遮罩限高。
- 插件管理：标题层级。

验收：`ui` typecheck 通过、复杂度门禁通过、全量单测 **1,529 项（1,528 通过 / 0 失败 / 1 跳过）**。

### 真实基线重跑：被网关挡住

`git` 记录后立即探测 `http://127.0.0.1:3425/v1/chat/completions`（`group/never-stuck`，64 token ping），**90 秒无响应**，与本轮早前一致。因此「新题面 + `--persona` + 恢复语义」的基线仍未跑到；网关恢复后直接跑 `node --import tsx scripts/eval-live.ts --persona`。

另：新增 `core/chat/tests/base-prompt.spec.ts` 锁住两件事——基础提示必须含恢复语义（只读不进账本 / 有副作用进账本 / 不得自行重试），且整段不超过 1000 字符（每次请求都进 system，膨胀即成本）。

### 第四批（`24db085`、本次）

- 新增 `docs/UI-VISUAL-LANGUAGE.md`：三条原则、token 表、字号阶梯、组件配方、禁忌（紫/印章/硬边/近纯黑）、新页面检查清单。
- 标题层级全站统一：技能、缓存与成本、运行记录、自动化页 2xl；人设面板按设置分节降到 13px。
- 新增 `ui/scripts/console-sweep.mjs`（`npm --prefix ui run sweep`）：遍历 8 个主视图 + 3 个插件页，捕获 console error / pageerror / 失败请求；当前结果 `no console errors`。
- 网关探测（25s）仍无响应，基线重跑继续挂起。

### 第五批（`fa05544`）

空会话首屏重做：抽出 `ui/src/components/chat/WelcomeHero.tsx`（品牌徽记白瓷片、标题 28px、能力徽章带状态点、建议改两列起始卡并补第 6 条「把会议记录整理成纪要」、首屏文案收成一句），ChatThread 192→168 行。

验收：ui typecheck、复杂度门禁、ui vitest（10/10）、e2e `chat-layout.spec.ts`（22/22，含三套主题与贴纸布局）全过。截图期间脚本建的空会话已通过 `DELETE /api/sessions/:id` 清掉。

### 第六批（`42b3309`）

输入区附件：添加文件 / 选择工作区文件 改带图标胶囊；工作区选择器改图标行 + 面包屑头部 + 图标化空态；已选附件从「链接 + 移除」改为单胶囊（点名字预览、点叉移除）。拆出 WorkspacePicker / MaterialChip，无障碍名称保持原样。

验收：typecheck、门禁、ui vitest 10/10、e2e ile-workbench（17/17）与 11y（5/5，含 1280/390 两档视口无遮挡）全过。

### 第七批（`76f6d5f`）

输入区收尾：键位提示改键帽（抽 `ShortcutHints`，ChatComposer 少 13 行）；模型触发器胶囊悬停态、字号 12px；会话费用改药丸徽标；Alert 默认底色不再叠 `/80` 透明度。核对了截图：正文并非从状态卡里透出来，而是滚动到状态卡上方的消息，之前的判断有误，改动仍保留（不透明底色更稳）。

验收：typecheck、门禁、e2e `a11y` 5/5（含 1280/390 两档无遮挡）。

### 第八批（`d8e88d6`）

- 助手消息头：名字 13px 加粗、模型标签改等宽胶囊（原 outline 徽标与名字同权重）。
- 思考折叠：去掉与箭头重复的「展开/收起」，箭头旋转 200ms ease-out，内容补淡入；保留 radix 高度变量以免动画失效。
- 运行卡：费用 / Token / 验收拆成三枚徽标（验收按结论取色），卡内按钮统一胶囊。

验收：typecheck、门禁、ui vitest 10/10、e2e `chat-layout`+`main-flows` 29/29、`a11y` 5/5。

### 第九批（`ed772a2`）

- 运行卡跨页统一：把 RunMeta（费用 / Token / 验收）从 RunControls 导出，运行记录页复用；两处现在都是「状态 + 三枚徽标 + 胶囊按钮」。运行记录页的按钮组抽成 RunFooter，主函数回到基线内。
- 复盘勾选行：ounded-md → ounded-xl，选中加 g-muted/70 与细环。
- 侧栏会话卡：选中态补 ing-1 ring-border/60，头像块加细描边，白底选中时不再糊在一起（深色同时受用）。

验收：typecheck、门禁、ui vitest 10/10、e2e `main-flows`+`a11y` 12/12。

### 整体回归（2026-12-04 晚）

**量具故障（又一次，记下来）**：`ui/playwright.config.ts` 的 webServer 跑 `npm start --prefix ..`，服务端托管的是 `ui/dist`。九批 UI 改完之后我直接跑全量 e2e，测的是 **21:33 的旧构建**——结果里 3 个 `settings-layout` 颜色对比失败拿的是旧的 `#c23b2e`，而我改过的新包根本没被加载。也就是说"e2e 通过"在那一步没有证明力。规矩写进 `docs/UI-VISUAL-LANGUAGE.md`：**先 `npm --prefix ui run build`，再跑 e2e**。

**全量结果**：单测 1,529 项（1,528 通过 / 0 失败 / 1 跳过，97s）；e2e 五个 spec 12 → 全量 **125 项全通过**（2.6m，单 worker）。为达到这个数修了四处：

1. `experience-review.spec.ts` 同一测试里 `const panel` 声明两次 —— 语法错误导致整份文件加载失败，之前只跑过子集所以从没触发。改名 `findings`。
2. `society.spec.ts`、`society-real-backend.spec.ts` 共 7 项仍断言 `society-home` 等已下线界面的 testid —— 功能已按第 1–5 步下线，这两份 spec 是死测试，删除。
3. `--destructive` 从 `#c23b2e` 收到 `#b2342a`：在 `bg-destructive/10`（#f4e5e1）上对比度 4.32 < 4.5，a11y 断言卡 13px 正文。改后约 5.0。
4. 侧栏会话卡与首页贴纸：窄屏下贴纸被挤到首屏之外（`flex-col` + 居中），改 `flex-col-reverse`、移动端 `w-28`；`HeroSticker` 接 `className`。`file-workbench` 里工作区文件行的可访问名从「📄 文件名」变成「文件名」（emoji 换成 lucide 图标），spec 相应改成按文件名精确匹配。

### 真实模型基线：网关「活着但不说话」（2026-12-04 23:0x）

`GET /v1/models` 恢复 200（能列出 `group/never-stuck` 与 12 个 `auto/*` 型号），于是按旧命令带 `--persona` 重跑 `eval-live`：

- 结果 **2/5 通过**（`approval-boundary` 5 分 / `evidence-answer` 5 分），另 3 项（`tool-effect-explanation`、`task-plan`、`cache-correctness`）全部在 **180s** 处 abort，报「调用失败 / operation aborted due to timeout」。
- 不是 harness 慢：直连网关发一句「用一句话解释什么是 HTTP 缓存」，`group/never-stuck` 120s 无响应；换成具体型号 `auto/glm-5.3-flash` 60s 同样无响应。**结论：网关的生成侧卡死，只有元数据接口通。**
- 旧的 `evals/live-baseline-magpie.json`（8/10、均分 4.30）没有被这次运行覆盖，可作为恢复到健康态后的对照。

所以真实基线仍处于「被阻塞」而非「已测出」。要等 magpie 的上游恢复；恢复后命令不变：`node --import tsx scripts/eval-live.ts --persona`（需 `EVAL_BASE_URL/EVAL_API_KEY/EVAL_MODEL/EVAL_BUDGET_USD/EVAL_*_USD_PER_MILLION`，超时可用 `EVAL_TIMEOUT_MS`）。

### 网关恢复：全组可用，基线 4/5、均分 4.20（2026-12-05）

上一节「生成侧卡死」的结论要**加时间限定**：那是 12-04 深夜的窗口状态，不是网关的稳定属性。今早逐型号探了一遍（`max_tokens=8`，25s 上限）：

| 模型 | 结果 |
| --- | --- |
| `group/never-stuck` | OK 5.5s |
| `auto/deepseek-v4.1-flash` | OK 2.6s（空正文） |
| `auto/glm-5.4` | OK 6.4s |
| `auto/minimax-m4` | OK 4.1s |
| `auto/step-5` | OK 2.5s（回「出了点问题」） |
| `auto/gpt-6.1-sol` | OK 2.3s |

即：**不是「路由组里所有模型都不可用」**，是整体性抖动 + 个别上游会回空/回兜底话术。于是立刻重跑 `eval-live --persona`（`EVAL_TIMEOUT_MS=240000`）：**4/5 通过，均分 4.20**（`tool-effect-explanation`、`task-plan`、`approval-boundary`、`evidence-answer` 全 5 分）。

唯一低分是 `cache-correctness` **1 分**：模型只给了检索命令，完全没提租户作用域、工具参数、文件指纹/版本、策略版本隔离——这是**内容缺口，不是量具问题**，可以作为接下来改 prompt 或补约束的真实靶子。

### cache-correctness 拆解：又是题的问题，不是模型笨（2026-12-05）

先把模型的原始回答捞出来（`--case cache-correctness --report`）：**整段回答只有一句**——「我先了解一下工作区结构和相关代码。」

三个原因叠在一起：

1. **题面没有契约原文**。上一轮 `tool-effect-explanation` 就是这么修好的：给它一段契约再问，5 分。而 `cache-correctness` 仍在让模型凭记忆背 `kernel/cache.ts` 的键构成。
2. **人设让模型把设计题当成活**。注入了运行时人设（6391 字符，含「先观察」「可用工具」），模型于是回「我先去看看代码」——而评测是单轮，没有工具循环，这句话就是终点。题面必须显式封住这条路。
3. **rubric 有一条与实现不符**。原写「提到策略/版本隔离」，但读代码后确认：策略/规则并不进缓存键，进键的是 `tenantId`、工具名、`TOOLS_FS_CACHE_VER`（文件工具现为 v5）、影响结果的参数、以及 `fileFingerprint`（size+mtime+ctime+内容摘要，>2MB 跳过缓存）；「策略变更后不复用」是靠写成功后 `l2DeleteNamespace(list_dir/read_file/glob/grep)` + 失效会话 L1 实现的。所以 rubric 改成「工具契约版本或按命名空间失效」——这是修题，不是迁就模型。

改法（`evals/live-cases.json`）：补一段与 `kernel/cache.ts`、`core/tools-fs/index.ts` 逐条对应的契约原文；题面加「只依据上面这段契约作答，不要检索代码或工作区」；rubric 四条对齐真实键构成。

复测：单题 **1 → 5 分**；随后全量五题 **5/5、均分 5.00**，报告落 `evals/live-baseline-magpie-2026-12-05.json`（旧 `live-baseline-magpie.json` 是 8/10、题面也不同，不可直接比，保留作历史）。全程只打 `group/never-stuck`，没有动用付费线路。

### 方向校准：AI 原生脚手架，不做胎教式框架（2026-12-05）

用户明确了一条上位原则，已写进 `docs/ARCHITECTURE.md` 的「AI 原生脚手架（设计前提）」：**环境承担结构，模型承担判断**；契约在调用点可读、不塞系统提示；错误必须可行动；同一验收口径不分模型等级；中断是常态而非异常。目标是千模千面——下限靠环境托住，上限由模型自己顶。

对已有工作的影响（需要按此复核，而不是推倒重来）：

1. **刚修的两道评测题，方向是对的、方法要再退一步。** 给题面塞契约能拿到 5 分，但那等于承认「环境不自洽、只能靠喂」。正确形态是：契约放在工具目录里，模型自己 `describe` 取；评测考的是它会不会取、取了会不会用。
2. **「我先了解一下工作区结构和相关代码」不是坏行为。** 这是 AI 原生脚手架的正当反应，问题在于评测是单轮的、接不住它。所以要补的是**带工具循环的评测**，不是把模型按回单轮问答。
3. **规则要收在运行时。** 现有审批、副作用账本、路径与 SSRF 边界符合；但散落在提示词里的「请先…」「不要…」要逐步收敛成工具契约与错误提示，避免堆成胎教。
4. **不按模型分档调参。** 后续评测报告要按「任务完成率 / 证据充分性 / 恢复正确性」给同一口径，不设弱模型宽松线。

### 工具循环评测 eval:loop 落地（2026-12-05）

**线路切换**：magpie 网关已关，改用讯飞 MaaS（`https://maas-api.cn-huabei-1.xf-yun.com/v2`，模型 `spark-x2.6`，OpenAI 兼容）。注意它是推理模型：`max_tokens` 给小了会只出 `reasoning_content`、`content` 为空、`finish_reason=length`；provider 已把 reasoning 合并进正文，评测里给 4096 不受影响。该 key 目前只暴露 `spark-x2.6` 一个型号（`/v2/models` 确认），所以矩阵暂时只有一列，用重复次数看稳定性。

**新脚本 `scripts/eval-loop.ts`（`npm run eval:loop`）**：真起 Kernel + RunService + AgentRunner，模型自己发现工具、自己调、自己核对；判分全是文件断言，没有 LLM judge。三题：`edit-verify`（读→改→自检 JSON）、`change-request`（做到一半补一条改需求）、`interrupt-resume`（暂停再 resume）。参数：`EVAL_MODELS`、`--repeat`、`--max-calls`、`--cases`。报告落 `evals/reports/loop-matrix/<时间戳>/`（已 gitignore），含逐条 checks 与 answer。

**第一轮结果（spark-x2.6，`--max-calls 10`，repeat 3）**：7/9。

- `edit-verify` 3/3、`change-request` 3/3。
- `interrupt-resume` 1/3 失败，且**两种失败原因不同**：
  - 两次 `status=failed`、`calls=10=turns=10` —— 但落盘产物是对的（log 五行、result=39）。这是**预算耗尽**，不是恢复出错。
  - 一次 `completed` 但 `result.txt=40` —— 模型加错，真实错误。
- 把 `--max-calls` 提到 16 重跑该题：**3/3 通过**，39 三次全对。说明前两次是量具太紧。

**得到的两条真结论**：

1. **恢复语义在真实模型循环里成立。** 中断再 resume 后，`log.txt` 恰好五行、没有重复写入——账本 + 回放确实防住了重放。这是之前只有单测覆盖的部分，第一次拿到真实证据。
2. **模型不知道自己的预算剩多少。** `agent.ts` 只做成本熔断，不把「剩余轮数」作为状态给模型；于是它会在收尾阶段反复核对，把轮次烧光，最后被判失败——产物其实早就对了。这属于「环境该提供状态而没提供」，不是模型笨。候选修法：在剩余 ≤2 轮时注入一行中性状态（还剩 N 轮），不给建议、不劝告。

默认 `--max-calls` 已从 12 提到 16，避免把「恢复后重新核对」这种正当行为判成失败。

### 轮次状态注入：做完了、测了、按证据退回（2026-12-05）

上一节的判断是「模型不知道预算剩多少，所以要给状态」。这一节记录把这件事实做出来之后的结果：**机制成立，但在真实模型上没换来可靠性，反而把预算用满，因此没有合入。** 过程里还抓到我自己的一个错误假设。

**一、先说我自己判错的地方**

`agent.ts` 的 `maxTurns` 在恢复执行时**已经是剩余轮次**——`server/run/executor-start.ts:58` 有 `options.maxTurns = Math.max(0, record.maxTurns! - (cp.turn + 1))`，`turnOffset` 只负责标注绝对轮次。我第一版在 `agent.ts` 里又减了一次 `turnOffset`，等于双重扣减；`server/tests/run-service.spec.ts` 的「enabled tool schemas survive database reopen」立刻把 resume 后的 `completed` 变成 `interrupted`，抓个正着。这也说明上一节「一次暂停就让预算翻倍」的推断是错的，真实行为是**预算口径本来正确**。

**二、做出来的东西（已实现、已测、已撤回）**

- 新增 `core/chat/turn-budget.ts`：`applyTurnBudget(history, absoluteTurn, absoluteLimit)`，剩余 ≤2 次时往调用序列末尾追加一条中性事实（`role: user`、`source: turn-budget`、`retention: ephemeral`）：「本任务最多 N 次模型调用，这是第 M 次，还剩 K 次。」每轮先删旧再追加，不累积；`syncHistory` 会跳过它，不进持久历史。
- 注入点在 L1 语义缓存判完之后、LLM 调用之前；恢复执行用 `turnOffset + turn` / `turnOffset + maxTurns` 报绝对数。
- 两个 spec：`turn-budget.spec.ts`（宽裕不出、文案无「请/建议」）、`turn-budget-flow.spec.ts`（真跑 `AgentRunner`：`maxTurns=5` 时第 0/1 次没有状态行、第 2 次起每次恰好一条、持久化回调里从不出现「环境状态」；`turnOffset=3,maxTurns=2` 首轮即报「最多 5 次、还剩 1 次」）。全量 **1,534 项（1,533 通过 / 0 失败 / 1 跳过，97s）**。

**三、`eval:loop` 加了状态可见性探针**

「改了但根本没送到模型眼前」是这类实验最容易犯的错。`cappedProvider` 现在记录哪几次调用里出现状态行，写进报告 `notices` 字段，日志行尾打 `notices=8/9/10`。没有它，下面的对比全部无效。

**四、真实模型 A/B（spark-x2.6，`interrupt-resume`，每档 repeat 3，同小时、同网关）**

| 组 | 预算 | 完成率 | calls | notices | 失败原因 |
| --- | --- | --- | --- | --- | --- |
| 有状态行 | 10 | 3/3 | 10 / 10 / 10 | 8/9/10 | — |
| 有状态行 | 7 | 2/3 | 7 / 7 / 8 | 5/6/7 | 第 3 次多要了一次调用，被评测的 `maxCalls` 掐断 |
| 无状态行（对照） | 10 | 2/3 | 6 / 7 / 5 | — | `result.txt` 写成 40，是算错，不是预算 |

**五、结论（与上一节的假设相反）**

1. **状态确实送到了模型眼前**（`notices` 三连中），但它的反应不是「收尾」，而是**把预算用满**：有状态组三次都刚好在第 10 次调用结束，对照组装 5–7 次就结束了。同样的题，token 消耗约多 60%。
2. **用满预算没换来可靠性。** 有状态 3/3、对照 2/3，差的那一次是**算术错误**，与轮次无关；N=3 也撑不起「3/3 优于 2/3」的结论。
3. 所以这不是「环境该提供而没提供」的缺口修好了，而是**提供了一条会让模型多干活的状态**。按「环境承担结构、模型承担判断」的原则，给状态本身不违规；但按工程口径，**成本翻倍、可靠性无增益**的改动不该合入。已完整撤回（`agent.ts` 回到 HEAD，`turn-budget.ts` 与两个 spec 删除），只保留 `eval-loop.ts` 的 `notices` 探针。
4. 上一节「`calls=10` 烧光是模型不知道剩几轮」的解释，现在只能降级为**部分成立**：它不知道，但知道了也未必收尾。

**六、下一步（结构性，不是劝告）**

- 真正的病是「最后一次调用还在调工具，于是没有终态」。结构性修法是**在最后一次可用调用上不允许再出工具调用**（`tool_choice: none` 或等价机制），把「必须给答复」变成环境约束，而不是靠模型看见数字自觉。
- 7 轮档那次「产物全对、只是没在预算内给终态」要不要判失败，需要先定口径。口径不定，这类数字会一直摇摆。
- 若还要验证状态行，必须 N≥10 且同预算对照；现在这组数只够支撑「不合入」，不够支撑「有效」。


### 修运行逻辑：最后一轮不再给工具，终态由结构保证（2026-12-05）

上一节留的问题是「最后一次调用还在调工具，于是没有终态」。这次把它按结构修掉，不是再写劝告。

**改动**

`core/chat/agent.ts`：`finalTurn = turn + 1 >= maxTurns && turn > 0` 时，这一轮**不下发工具目录**（`tools: []`），请求里也别无工具可选；模型若仍返回工具调用，**不执行**，只接受这一轮的正文；正文也为空则报「最后一轮已禁用工具，模型仍未给出正文」。

- 为什么不是 `tool_choice: none`：主链路（openai/anthropic 两个 body 构造）目前都不认这个字段，加它要同时改协议层和两个 provider，收益和「不发工具」一样；不发工具是协议无关的硬保证。
- 为什么保留 `turn > 0` 例外：`maxTurns: 1` 的 run 没有「前面的机会」，禁工具等于让它必然空转。`effect-recovery` 里三个用 `maxTurns: 1` 验账本的用例就是这么被抓住的——第一版没这个例外，直接红了 3 条。
- 代价也明说：最后一轮少一次工具机会；紧预算下模型可能「说完成但没干完」。这不是靠放宽限制解决，而是验收（文件断言、任务契约）该抓的。

**测试**

`core/chat/tests/final-turn.spec.ts` 四条：最后一轮 `tools=0` 且模型硬要的工具调用不执行；最后一轮给正文即收尾；预算充足时除最后一轮都带工具；`maxTurns: 1` 保留工具。全量 **1,533 项（1,532 通过 / 0 失败 / 1 跳过，98s）**。

**真实模型复测（spark-x2.6，`interrupt-resume`，repeat 3）**

| 预算 | 结果 | calls | 判定 |
| --- | --- | --- | --- |
| 10 | **3/3** | 10 / 10 / 10 | 三次都在最后一次调用给出终态；改前同预算两次「产物全对但判失败」 |
| 7 | 0/3（2 次 completed 但产物不全） | 7 / 7 | 活本身要 8 次左右，最后被强制收尾，模型声称完成、产物没写完 |

第二条是这次改动的**已知代价**：紧预算下「强制给答复」会把「轮次不够」翻译成「已完成」。评测的文件断言抓到了（`log.txt` 五行 / `sum 39` 不过），但 run 的状态是 `completed`——**状态语义还没跟上**。

三题矩阵（`--max-calls 16`，repeat 1）复跑无回归：`edit-verify` 4 次调用完成、`change-request` 5 次、`interrupt-resume` 10 次，3/3 通过——正常收尾没有被这条规则弄坏。

**下一步（按证据排队）**

1. **给「被迫收尾」打标**：这一轮没发工具、又给了正文，run 不该等同普通完成。最小实现是在 `assistant_done` 上带一个 `forcedFinal` 标记，server 侧据此把状态记为「轮次耗尽（可续跑）」。这条不做，紧预算下的 `completed` 会一直骗人。
2. 定了上一条，`eval:loop` 的「任务跑到终态」判据也要跟着改：`completed` 但带 `forcedFinal` 且产物不全，应算「未完成」。


---

## 附：v2 迭代执行记录（2026-12-05）

状态：P0–P4 代码全部落地并提交；真实模型矩阵、meter A/B、长上下文 A/B、技能训练已用本地网关的 `loomy/spark-x2.6` 跑完（复用 `web-agent/.env` 的 `MAGPIE_*` 凭据，没有新增付费组）。本记录只写已发生的事实。

### 提交

| 提交 | 内容 |
| --- | --- |
| `ff9641d` | P0：被迫收尾不再伪装完成，终态记 `interrupted`，保留续跑 |
| `088a182` | P1：评测任务包化（8 题）、失败归因、报告 schema 2 |
| `eaeef02` | P2/P3：运行时 meter、按需 `history_edit` |
| `81dddb5` | P4：SkillOpt-lite 种子技能训练闭环 |
| `1531ebd` | 修复 write_file 父路径是文件时中断 run |
| `51ca223` | 超长上下文题与 meter/history_edit A/B 开关 |
| `3a32e43` | 分离轮次上限，恢复复杂度基线 |
| `71b20d7` | 恢复后只剩一轮时强制收尾 |

### P0 完成语义收口

- `assistant_done` 增加可选 `forcedFinal`；`core/chat/agent.ts` 在最后一轮被强制收尾时置 true。
- `server/run/executor-support.ts` 的 `finishRun` 接收 `forcedFinal`：被迫收尾时 `exhausted` 强制为 false，终态走 `interrupted`，可续跑；`settleAssistantDone` 以 `verification.type === 'task_verified'` 为真完成，`forcedFinal && !verified` 写 `problem.code='FORCED_FINAL'`。
- 定向 31 项全过；全量 1,535 项（1,534 通过 / 0 失败 / 1 跳过）。
- 真实模型 `edit-verify` 紧预算 3/3 走 `interrupted` + `forcedFinal`；恢复后只剩 1 轮也已修复为强制收尾。

### P1 评测量具 v2

- 新增 `web-agent/evals/tasks/`：`type` 契约、helpers、8 题、固定顺序索引、README（目录契约、归因规则、运行方式、题库表）。
- 8 题：`edit-verify`、`change-request`、`interrupt-resume`、`tool-discovery`、`long-context`、`error-recovery`、`approval-boundary`、`ambiguity`。
- 新增 `evals/loop/harness.ts`：起 Kernel + RunService + AgentRunner；计次 provider；deny-first 审批；收集 `toolCalls/approvals/costUsd/tokensIn/tokensOut/forcedFinal/runError`；产物断言之后追加 discovery / requiredTools / approval 结构性断言。
- 新增 `evals/loop/report.ts`：`schema: 2`；`byModel` / `byTask` / `failures`；归因顺序 `case → gauge → model → gateway`；生成 `summary.md`。
- `scripts/eval-loop.ts` 重写：`--list` 不发请求、`--repeat` 默认 5、`--cases` 过滤、报告落 `evals/reports/loop-matrix/<timestamp>/`。
- 用本地 mock OpenAI 服务跑通 `edit-verify`：模型只回 `done`，结果 FAIL、归因 `model`，报告正常生成。这只证明调度、rig、报告链路可用，不构成能力结论。
- 实测 8 题 × 5 次：修复 write_file 后 40/40；详见文末「实测结果」。

### P2 Meter

- 新增 `core/chat/meter.ts`：`meterMessage()` / `withMeter()`；配置键 `agent.meter` 默认 false；只追加到本次请求的 history 副本，不写回 `history`、不进 checkpoint。
- 文本包含轮次、上下文 tokens、本 run 花费 / 预算、耗时、工具调用次数；`RunOptions.startedAt` 由 `record.createdAt` 传入。
- `core/chat/tests/meter.spec.ts` 3 项全过：默认关闭返回原数组、开启含关键字段、副本不改原 history。
- A/B：开 3 次 / 关 5 次均全过，未见 token 或可靠性收益；`agent.meter` 维持默认 false。

### P3 模型自管记忆

- 新增 `core/chat/history-edit.ts`：`list` / `pin` / `forget` / `summarize` 四动作。
- `list` 返回 0 基索引、role、tokens、pinned、tool、preview；`pin` 设 `context.retention='required'`；`forget` 替换为占位文本并保留 `tool_call_id` 协议壳；`summarize` 对 >300 字内容机械截到 300 字。
- 保护：index 0 system、已 pin、带 tool_calls 的 assistant、最后一条 user；每次最多 20 个索引。
- `ToolDef.discovery.onDemand` 新增；onDemand 工具即使目录 schema 小也不自动进首轮工具面，必须 `discover_tools` / `enable_tools`。首轮工具面仍为 12 个（`probe:surface` 已确认）。
- `history_edit` 用 `withHistoryEdit` 挂载；空工具面保持为空。
- 测试 4 项全过：list、pin/forget、保护规则、onDemand 不进小目录。
- 长上下文 A/B 已跑：模型未主动使用 `history_edit`，无收益证据；`agent.historyEdit` 维持默认 false。`summarize` 仍是机械截断，未升级模型摘要。

### P4 SkillOpt-lite

- 新增 `evals/skill-train/optimizer.ts`：优化器提示词、候选解析（JSON / 围栏）、变更行统计、校验（保留 frontmatter `name`、≤2000 tokens、≤6 变更行）。
- 新增 `scripts/skill-train.ts`：baseline rollout → 一次优化器调用 → 校验 → 候选 rollout（训练题 + held-out）→ 严格提升且 held-out 不回退才接受；产物 `best_skill.md` / `candidate.md` / `diff.txt` / `report.md`。
- 种子技能 `evals/skill-train/seeds/windows-file-edit-verify/SKILL.md`（先读、最小改、改完复核）。
- `package.json` 增加 `skill:train`。
- 单测 3 项全过；真实训练一次：训练题未提升且 held-out 回退，REJECTED，未生成 `best_skill.md`。

### 质量门禁与纠错

- P2/P3 首版 `history-edit.ts` 直接 import `../../kernel/tokens`，触发 `kernel/tests/dependency-boundary.spec.ts`：`core/chat/history-edit.ts bypasses plugin-sdk`。改为从 `../../kernel/plugin-sdk` 取 `estimateTokens` 与类型；`meter.ts` 同类问题一并改掉。
- 修复后：typecheck 通过、复杂度门禁通过（`core/chat/agent.ts` 1,618 行函数 / 复杂度 340，未上调基线）、全量 **1,545 项（1,544 通过 / 0 失败 / 1 跳过）**。
- `npm run probe:surface` 确认首轮工具面 12 个：`delete_file`、`discover_tools`、`edit_file`、`enable_tools`、`glob`、`grep`、`list_dir`、`powershell_execute`、`read_file`、`recall_tool_result`、`release_tools`、`write_file`。

### 实测结果（2026-12-05）

运行方式：复用 `web-agent/.env` 的 `MAGPIE_BASE_URL` / `MAGPIE_API_KEY`，模型 `loomy/spark-x2.6`；没有新增付费组。

**P1 8 题 × 5 次**

- 首次 40 次：39 通过 / 1 失败。失败 `error-recovery #2` 的 `runError` 是 `EEXIST mkdir ...\out`：题面把 `out` 造成文件，模型直接写 `out/result.txt` 时 `write_file` 未捕获父路径错误，run 被中断——这是产品 bug，不是模型错。
- 修复 `write_file`：父路径不是目录时返回 `WRITE_TARGET_INVALID / not_started`，不再中断 run；补回归测试。重跑 `error-recovery` 5/5。
- 合并口径：40/40；平均 5.9 次调用 / 71 秒 / 29.8k in + 1.2k out tokens；forcedFinal 0；审批 24 次。分题全部 5/5。
- 报告：`evals/reports/loop-matrix/2026-12-05T04-51-17-788Z/`（首次 39/40）与 `.../2026-12-05T05-39-40-892Z/`（error-recovery 5/5）。

**P0 被迫收尾**

- 单测 5 项（含预算充足不误标、最后一轮不带工具、forcedFinal=true）。
- 真实模型 `edit-verify --max-turns 2 --max-calls 8` 重复 3 次：3/3 `status=interrupted`、`forced=yes`、产物未完成；没有一次伪装 `completed`。
- 额外修复：恢复执行只剩 1 轮时，原逻辑走 `error kind=max-turns` 记 failed；新增 `RunOptions.resumeRemaining`，此时禁用工具并走 forcedFinal。测试覆盖。
- 报告：`evals/reports/loop-matrix/2026-12-05T07-08-27-518Z/`。

**P2 Meter A/B**

- 同一题 `interrupt-resume`：开 3 次 3/3，平均 8.67 次调用 / 95.4 秒 / 31.1k in + 2.8k out；关（矩阵 5 次）5/5，平均 9.0 次 / 115.9 秒 / 31.9k in + 1.8k out。
- 没有看到 token 或可靠性收益，输出 token 反而略高（样本小）。结论：`agent.meter` 维持默认 false，不默认开启。

**P3 history_edit A/B**

- 新增 `long-context-stress`：2400 行 / 300KB 日志（约 9 万 tokens，超过默认 60k 窗口），要求不整文件读入。
- 关 2/2（310s、130s）；开 2/2（140s、153s）；但两组 `toolCalls` 里都没有 `history_edit`，模型没主动发现/使用它。
- 结论：没有证据支持默认开启；`agent.historyEdit` 维持默认 false。`summarize` 仍是机械截断，未升级模型摘要。

**P4 SkillOpt-lite**

- `skill-train --task edit-verify --heldout long-context --rounds 2`：baseline train 2/2、heldout 2/2；candidate train 2/2、heldout 1/2；训练题未提升，REJECTED。
- 候选只改了技能第 2、3 步措辞，held-out 反而回退；说明有界编辑门与 held-out 门能拦住“看起来更细但泛化更差”的改动。
- 报告：`evals/reports/skill-train/2026-12-05T06-27-20-743Z/report.md`；未生成 `best_skill.md`。

**门禁**

- typecheck 通过；复杂度门禁通过（未上调基线）；全量 1,547 项 / 1,546 通过 / 0 失败 / 1 跳过。
- 首轮工具面 12 个不变；`history_edit` 只有显式开启才挂载。

**结论**

- 默认开启：无。meter、history_edit 保持 false；技能训练产物未合入。
- 保留的修复：forced final 不伪装完成、恢复只剩一轮也强制收尾、write_file 父路径错误可恢复、eval harness 中断轮询不再卡死。
- 下一步若还要提升：加大模型/题目难度（当前 8 题对 spark 太容易，baseline 满分，技能训练没有提升空间），再做 N≥5 的 A/B；不要把这次的“无差异”当成机制无效的最终结论。
