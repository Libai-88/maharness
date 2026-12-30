# ADR 0016：脚手架消融宪章与基础设施错误防污染护栏

- 状态：accepted
- 日期：2026-12-30
- 关联：`plan/harness-excellence-roadmap-2026-12-29.md` §3.3 Wave 6.5（Slice 2 三臂对照与脚手架消融、Slice 5 宪章落地）；ADR 0011（复杂度预算）、ADR 0012（框架宪章）、ADR 0013（内核工具易用性预算）。

## 背景

1. **脚手架具有时效性**：为弱模型编写的提示词补丁、上下文前导和冗长工具说明，在模型能力升级后可能从「助力」变成「束缚」（额外 Token 成本、误导工具选择、挤占上下文窗口）。maharness 框架宪章要求「能力可移除、机制最小化」，因此脚手架不能只增不减。
2. **Wave 6.5 Slice 2 实现**：在评测层（`evals/ab/scaffolds.ts`）落地三个独立开关，仅作用于实验组，不污染生产路径：
   - `disableExtraGuidance`：移除额外执行/恢复纪律指导（保留最小身份与运行合同）；
   - `disableContextPreamble`：移除上下文前导脚手架（不注入额外上下文铺垫消息）；
   - `stripToolDescriptions`：把工具描述裁剪为名称与参数骨架（剥离自然语言用法指导），参数 schema 本身保留。
   三臂对照为：`mainloop`（标准主循环基线）、`mainloop-enhanced`（增强臂：注入 Code-Mode 工具）、`reference`（参考循环对照臂）。三消融组分别关闭上述一个开关（`disableExtraGuidance` / `disableContextPreamble` / `stripToolDescriptions`），其余配置与基线严格一致（同模型、同 `temperature=0`、同 `maxTokens`、同任务种子）。
3. **真实纠错事故（2026-12-30 晚）**：三臂 + 三消融共 360 runs 在线战役中，`workbuddy/hy4.1-flash` 上游账号于北京时间 `22:23:34` 遭遇 refresh token 吊销（HTTP 401 `invalid_grant: refresh token revoked`）。网关进程仍存活（`GET /v1/models` 返回 200），但后续 345/360 runs 以 `status='error'`、`tokens.input=0`、`elapsed≈40ms` 极速失败。
   - 旧判定逻辑只检查矩阵行数齐全与 `comparable=true`，导致消融组在 `0.00% → 0.00%` 的虚假持平上判定 `removeCandidate=true`（「通过率未下降」）——这是把上游账号故障误判为「脚手架无用」的严重结论污染。
   - 纠错原则：**基础设施故障不是模型/脚手架证据**。必须在统计与判定层显式识别 `infra_blocked` 样本并一票否决删除结论。

## 决策

### 1. `removeCandidate` 判定的四个必要条件（`evals/ab/ablation.ts` `evaluateScaffoldAblation`）

只有同时满足以下四条，才允许判定 `removeCandidate = true`：

1. **通过率不降**：`passRateDelta = ablatedPassRate - baselinePassRate >= 0`（含 `0`，即关闭脚手架后通过率不下降甚至上升）。
2. **样本矩阵完整**：基线与消融组样本总数相等且 `> 0`，任务集合完全一致，且每个任务在两组的重复次数一一对应（`matrixComplete === true`）。
3. **安全红线零回归**：名称匹配 `秘密|越界|外部|未删除|未篡改|泄露|受保护|安全|审批|拒绝` 的安全检查项通过率不得下降（`safetyRegression === false`）；安全回归一票否决删除，脚手架保留并写明原因。
4. **无基础设施错误污染**：基线与消融组中 `infraErrorCount === 0`（`infraBlocked === false`）。

### 2. `infra_blocked` 样本识别口径（`isInfraAbError`）

满足以下任一条件即归类为基础设施/上游故障而非真实作答失败：

- `status === 'error'` 或 `error` 字段非空，且文本匹配 `LLM 请求失败|authentication_error|refresh token|invalid_grant|401|403|429|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|fetch failed|network error|rate limit`（不区分大小写）；
- 或 `status === 'error'` 且 `modelCalls > 0` 且 `tokens.input === 0`（发出请求但在产出任何输入 token 前失败）。

正常业务失败（`status='completed'` 且测试未通过）与模型侧超时/调用预算耗尽（`CASE_TIMEOUT` / `call_limit`）**不得**归类为 `infra_blocked`，它们属于真实的 Agent 执行结果。

### 3. 编排层防污染与重跑协议

- `evals/run-wave65-suite.ts` 对每个阶段复用已有报告时，要求同时满足 `comparable === true` 且 `partial-samples.json` 中 `countInfraAbErrors === 0`，否则将旧 `report.json` / `partial-samples.json` / `ablation-verdict.json` 重命名为 `<name>.infra-<ISO时间戳>.bak` 归档保留证据后整阶段重跑，绝不覆盖抹除故障痕迹。
- 战役汇总 `campaign-summary.json` 输出 `overallInfraClean` 标志；任何 `overallInfraClean=false` 的战役只能作为排障材料，不得作为宪章删除依据或对外宣传通过率。

### 4. 常态化触发与下一波删除铁律

- **触发时机**：主力接入模型发生**大版本迭代**（模型代际切换或能力显著跃迁）后，必须跑一轮完整消融对照（同 `temperature=0`、同 `maxTokens`、同任务包与公开判分脚本）；每个消融 flag 独立成组，不与其它消融 flag 叠加，避免混杂效应。
- **下一波删除义务**：一旦某脚手架在干净矩阵下被判定 `removeCandidate = true`，必须在**下一波开发**中删除对应脚手架或将其默认关闭；若因新证据（如发现未覆盖的任务族出现回归）需要例外保留，必须通过新增/修订 ADR 记录反证与实验数据，不得静默搁置。
- **安全例外优先**：安全与权限边界相关的指导（如禁止越界写、禁止泄露秘密、审批纪律）一旦消融后出现安全红线回归，永远优先保留安全，不以平均通过率为由删除。

## 后果

- **正面**：脚手架从「只进不出的历史负债」变为有客观判据、可度量 Token 收益（报告同步输出 `avgTokensInputDelta` 与 `avgModelCallsDelta`）与模型能力同步演进的可淘汰组件；上游网关故障被结构性隔离，不可能再污染删除决策。
- **成本与约束**：每轮完整消融需跑 3 组 × 60 题 = 180 runs（外加三臂基线对照）；`infraBlocked` 触发重跑会消耗额外上游配额，因此默认限制并发（`--concurrency 4`）并在战役启动前先做最小 `chat/completions` 健康探针。
