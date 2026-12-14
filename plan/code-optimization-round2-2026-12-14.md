# maharness 代码精简与一致性优化（第二轮）

状态：批次一至批次四已执行；第三轮 P1-P4 已完成并通过质量门禁。
范围：Windows 本机、`maharness` 分支；优先修真实行为缺口，再做结构性精简。

## P1 修复工具面与角色接管的真实缺口

### P1-1 只读角色的 persona 激活使用了未过滤工具面

- 位置：`server/routes/index.ts:169-180`
- 现象：`prepare` 先用 `resolveRunSurface()` 得到 `initialTools`，但在构建 `userContext` 时仍把 `activeTools: initialTools` 传给 `getUserContext()`；真正交给执行器的工具是第 212 行的 `roleSurface.tools`（已按 `tools: 'readonly'` 过滤）。
- 后果：只读角色可能按“写入/委派工具可用”激活 persona，注入与实际工具面不符的规则，模型随后调用被过滤掉的工具。
- 修复：用 `roleSurface.tools` 与 `initialTools` 的交集作为 persona 激活工具面，并补一条 readonly 角色测试。

### P1-2 子代理委派黑名单漏掉 `handoff_to`

- 位置：`kernel/tool-contract.ts:22`（`DELEGATION_TOOL_NAMES` 只有 `run_subagent` / `run_parallel` / `run_review`）；`core/chat/index.ts:134` 注册 `handoff_to`。
- 现象：`run_subagent` / `run_parallel` 使用 `tools: 'all'` 时，`allTools` 只过滤上述三个委派工具，`handoff_to` 仍会进入子代理工具面。
- 后果：子代理可能触发会话级 handoff，越过“子代理只执行子任务”的边界，改变主会话下一轮角色。
- 修复：把 `handoff_to` 加入委派黑名单，并补工具面断言。

### P1-3 只读白名单漏掉 `web_crawl`

- 位置：`kernel/tool-contract.ts:5-21`；`core/search/index.ts:813` 声明 `web_crawl` 为 `sideEffect: 'read'`；`core/chat/persona-activation.ts:57` 的 `search-rules` 期待 `web_search` / `web_fetch` / `web_crawl`。
- 现象：只读角色、子代理、reviewer 会得到 `web_search` / `web_fetch`，但拿不到 `web_crawl`；搜索 persona 仍可能被激活并指导模型调用它。
- 修复：把 `web_crawl` 加入共享只读名单，或从 `search-rules` 激活条件中删除它；两者选一，不能继续漂移。

## P2 降低重复与单文件复杂度

### P2-1 首轮工具选择逻辑重复

- 位置：`kernel/tool-discovery.ts:49-60` 的 `firstTurnToolNames()` 与下方 `createToolCatalog()`。
- 现象：`small` 预算判断、`REQUIRED_TOOLS`、`OBSERVATION_TOOLS`、`manage_tools` 注入条件各写了一份；新增工具或调整预算时两处必须同步。
- 修复：抽出返回 `{ small, active }` 的共享内部选择器，两个入口共用；保留“纯函数结果 = 完整目录结果”的回归测试。

### P2-2 `App.tsx` 仍是千行单组件

- 位置：`ui/src/App.tsx`，最大函数约 1010 行、20+ 个 `useState`、10+ 个 `useEffect`。
- 现象：启动数据、SSE/运行流、审批、会话切换、主题/品牌等状态全部挤在 `App()` 内，任何 UI 修改都容易触发无关回归。
- 修复方向：先抽三个 hook（启动数据、运行流/SSE、会话动作），再抽视图组合层；不改变现有 API 和交互，按“每次抽一个 hook、全量 e2e”推进。

### P2-3 `SettingsProviders` 复杂度仍然过高

- 位置：`ui/src/components/SettingsProviders.tsx`，最大函数约 539 行、复杂度 31。
- 现象：Provider 列表、编辑表单、模型拉取、连通性测试、诊断、删除确认共用一个组件状态。
- 修复方向：拆 `ProviderForm`、`ProviderCard`、`ProviderDiagnostics` 与 `useProviderActions`；保留现有 `e2e/settings-layout.spec.ts` 断言。

## P3 低风险清理

### P3-1 配置 API 面收口

- `agent.maxTurns` 在 `server/routes/config.ts` 可写、运行时也读取，但 `GET /api/config` 不返回、`RuntimeConfig` 不声明；界面无法查看。
- `cache.semanticAnswers` 才是对话 L1 缓存的真实开关，但设置页只展示 `cache.semanticAnswers` 文案，没有可操作入口。
- 先决定：完整暴露（GET + 类型 + 设置页）或明确保持“仅文件高级配置”；不要让可写键只存在于 PATCH 分支。

### P3-2 删除测试专用兼容导出

- `kernel/sandbox.ts` 的 `sensitiveTarget()`、`isApprovalRequiredWritePath()` 目前生产代码无消费者，只被 `kernel/tests/sandbox.spec.ts` 使用；`classifyPath()` 已覆盖同一判定。
- `kernel/budget.ts` 的 `reasoningBudgetFor()` 恒返回 `base`，生产无消费者，测试只验证恒等。
- 删除后测试直接断言 `classifyPath()` / 删除恒等用例，减少 kernel 导出面与约 15 行维护代码。

### P3-3 收敛上下文窗口默认值

- `60000` 在 `agent.ts`、`agent-context.ts`、`meter.ts`、`server/routes`、`stats.ts` 等约十处重复；`agent.ts` 内 `opts.contextWindow ?? config.get(...)` 重复六次。
- 抽出 `DEFAULT_CONTEXT_TOKENS` 与 `contextWindowOf(opts)`，避免配置默认值改动时漏改。
- 同时清理 `check:complexity` 已提示可移除的 4 个达标基线项，并收紧过期指标。

### P3-4 `core/tools-fs/index.ts` 后续拆分（暂缓）

- 最大函数约 639 行、复杂度 25，7 个文件工具的注册与 handler 集中在一处。
- 风险高、测试面大，建议放在 P2 结构拆分之后，单独开一轮按工具拆文件，不和本轮行为修复混提。

## 实施方案（待确认）

### 批次一：P1 工具面修复（小步、先行为后结构）

1. **P1-1 只读角色激活工具面**
   - 在 `server/routes/index.ts` 增加纯函数 `activationTools(initialTools, effectiveTools): string[]`：取首轮工具名与 `roleSurface.tools` 名称的交集。
   - `userContext` 改用该结果；`toolContext` 仍用运行时实际工具，不改。
   - 新增 `server/tests/role-surface.spec.ts`：覆盖 `tools:'readonly'` 时写工具不进入 persona 激活面、只读工具保留。
   - 验证：新测试 + `node --test --import tsx server/tests/executor-flow.spec.ts`。

2. **P1-2 委派黑名单补 `handoff_to`**
   - `kernel/tool-contract.ts` 的 `DELEGATION_TOOL_NAMES` 增加 `handoff_to`。
   - `kernel/tests/tool-contract.spec.ts` 断言 `handoff_to` 不在子代理/并行 `tools:'all'` 后的工具面。
   - 验证：`node --test --import tsx kernel/tests/tool-contract.spec.ts core/subagent/tests/review-parse.spec.ts core/parallel/tests/parallel.spec.ts`。

3. **P1-3 只读白名单补 `web_crawl`**
   - 采用“加入白名单”方案：`READ_ONLY_TOOL_NAMES` 增加 `web_crawl`；它与 `web_fetch` 同属只读取证，已有 SSRF 边界。
   - 若安全评审认为爬取成本不应进入只读面，则改为从 `search-rules` 激活条件移除，并同步 README。
   - 验证：`kernel/tests/tool-contract.spec.ts` + `npm run audit:persona`，确认 persona 数量与默认预算不变。

### 批次二：P2-1 工具选择去重

- 在 `kernel/tool-discovery.ts` 抽出内部 `selectInitial(authorized, tokenBudget, restored, released)`，返回 `{ small, active }`。
- `firstTurnToolNames()` 与 `createToolCatalog()` 共用它；目录构建仍保留冲突检查、manager schema、能力索引。
- 不改变现有行为：`probe:surface` 必须仍是 88 个授权工具、首轮 10 个、2,193 tokens。
- 验证：`kernel/tests/tool-catalog.spec.ts`、`kernel/tests/tool-discovery.spec.ts`、`npm run probe:surface`。

### 批次三：P3 低风险清理（可独立提交）

1. **P3-2 删除测试专用兼容层**
   - 删除 `sensitiveTarget()`、`isApprovalRequiredWritePath()`；`kernel/tests/sandbox.spec.ts` 改为直接断言 `classifyPath(...).hit/.write`。
   - 删除 `reasoningBudgetFor()`；`kernel/tests/budget.spec.ts` 删除恒等断言。
   - 验证：`kernel/tests/sandbox.spec.ts`、`kernel/tests/budget.spec.ts`、`npm run typecheck`。

2. **P3-3 上下文窗口默认值收敛**
   - 在 `kernel/config.ts` 导出 `DEFAULT_CONTEXT_TOKENS = 60_000`。
   - `agent.ts` 增加私有 `contextWindow(opts)` 方法，替换六处 `opts.contextWindow ?? config.get(...)`；`agent-context.ts`、`meter.ts`、`server/routes/config.ts`、`stats.ts` 改用常量。
   - UI 侧保留自己的 60000 兜底（不跨层 import kernel）。
   - 验证：`npm run typecheck`、`node --test --import tsx core/chat/tests/*.spec.ts`。

3. **P3-1 配置面收口**
   - 推荐：`GET /api/config` 增加 `agent.maxTurns`，`RuntimeConfig.agent` 增加 `maxTurns`，设置页“上下文管理”增加最大轮数输入（1–200）。
   - `cache.semanticAnswers` 暂不新开 UI 开关，但把设置页文案改成“文件高级配置，默认关闭”，避免暗示可在此页操作。
   - 验证：`server/tests/config-provider.spec.ts`、`ui:typecheck`、设置页 e2e。

4. **基线清理**
   - 删除复杂度基线里 4 个已达标项；运行 `node scripts/check-complexity.mjs --update-baseline` 收紧过期指标。
   - 验证：`npm run check:complexity`、`npm run check:framework`。

### 批次四：P2 结构拆分（每步单独提交，先测试后重构）

1. **P2-3 `SettingsProviders`**
   - 先抽 `ProviderFormDialog`（表单、保存、测试、拉模型）和 `ProviderCard`（列表行、诊断、删除确认）。
   - 父组件只保留列表数据、刷新和当前编辑对象；`useProviderActions` 只承载跨卡片动作。
   - 验收：`ui:typecheck`、`ui:e2e settings-layout`，Provider 增删改查/测试/诊断行为不变。

2. **P2-2 `App.tsx`**
   - 第一批只抽 `useAppCatalog()`（providers/models/plugins/diagnostics）与 `useTraceStats()`，目标先把 `App()` 从约 1010 行降到 800 行以内。
   - 第二批再抽 `useRunLiveState()`（SSE、currentRun、liveState、squad），不动消息渲染结构。
   - 每批跑 `ui:typecheck` + 相关 e2e；若出现状态时序回归，立即回退本批。

3. **P3-4 `tools-fs`**
   - 单独开轮：先补 7 个工具的边界测试，再按 read/write/search 拆 handler 文件；不与 P1/P2 混提。

### 总体验证与提交

- 每批完成后：`npm run typecheck`、对应单测；批次二后加 `probe:surface`。
- 全部完成后：`npm test`、`npm run check:quality`、`npm run ui:typecheck`。
- 提交建议：
  1. `fix(agent): align readonly handoff tool surface`
  2. `refactor(tools): share first-turn surface selection`
  3. `chore(config): close config surface and remove test-only exports`
  4. `refactor(ui): split provider settings`
  5. `refactor(ui): extract app data hooks`
- 每个提交只含一个批次；P1 批次先推远程，再继续结构拆分。

## 执行记录（2026-12-14）

批次一至批次四已按顺序落地，提交如下：

1. `2388e09 docs(plan): record round 2 code optimization plan`
2. `fbfccb4 fix(agent): align readonly handoff tool surface`
3. `ff05c18 refactor(tools): share first-turn surface selection`
4. `19d6785 chore(config): close runtime config surface and prune dead compatibility exports`
5. `acb7e4b refactor(ui): split provider settings and app coordination`

### 实际结果与偏差

- P1 只读角色工具面：新增 `server/routes/role-surface.ts`，persona 激活面改为首轮工具与角色实际工具的交集；`handoff_to` 进入委派黑名单，`web_crawl` 进入只读白名单。
- P2-1：`selectInitial()` 成为 `firstTurnToolNames()` 与 `createToolCatalog()` 的唯一选择逻辑；`probe:surface` 保持 88 个授权工具、首轮 10 个、2,193 tokens。
- P3：删除三个仅测试使用的兼容导出；`DEFAULT_CONTEXT_TOKENS` 单源到 `kernel/tokens.ts`；`GET /api/config` 暴露 `agent.maxTurns`；复杂度基线从 166 收紧到 162。
- P4.1：`SettingsProviders.tsx` 从 571 行降到约百行，Provider 表单、卡片、保存/测试/健康检查拆到 `ui/src/components/providers/`。
- P4.2：没有按原方案抽 `useRunLiveState()`，而是按实际耦合拆成 `useAppCatalog`、`useAppEvents`、`useTraceStats`、`useAppNavigation`、`useBrandTheme`、`usePluginNav`、`useBackgroundNotice`、`useSessionViewReset`。`App()` 最大函数从 1,010 行降到 786 行，达到 800 行以内的目标；`App.tsx` 文件 843 行。

### 验证

- `npm test`：1,751 个测试，1,749 通过，0 失败，2 跳过。
- `npm run ui:typecheck`、`npm run lint`、`npm run check:quality`：全部通过。
- 定向设置 E2E：8 个用例全部通过（导航、主题、首次配置、备用线路、Provider 卡片/表单、上下文容量、最大轮数）。
- `check:framework` 提示可收紧 `kernel.lines` 13,335 与复杂度基线 162；本记录提交时同步收紧 `plan/framework-baseline.json`。

### 遗留债务

- ~~完整 `settings-layout.spec.ts` 仍有 4 个与本次改动无关的旧 E2E 漂移：诊断面板在 1440/390 找不到 `run-diagnostics`，插件净化面板的“查看面板”按钮因轮询重渲染反复 detached；断言仍引用已在 `058c363` 删除的“请在任务结束后核对”文案。~~（第三轮 P4 已修复，见下）
- E2E 使用后端托管的 `ui/dist`，修改 UI 源码后必须先 `npm run ui:build`，否则会跑旧构建。

## 第三轮（2026-12-14 续）：按顺序精简四批

状态：P1-P4 已按顺序执行；每批独立提交，最后统一验证并推送。

### P1 拆出 `App.tsx` 流式处理器

- 新增 `ui/src/chat/stream-handlers.ts`，导出 `createStreamHandlers(context, assistantId)`，承接原先约 160 行 SSE 事件处理。
- `App.tsx` 只保留 `useCallback` 组装 context；`refreshSessions` 由 context 注入，避免 handler 直接依赖 `sessionApi`，便于单测。
- 行为保持：工具开始时正文转旁白、重试边界包含未冲刷缓冲、停止保留半句、完成落全文/用量/成本、handoff 通知与刷新。
- 新增 `ui/src/chat/tests/stream-handlers.spec.ts`，5 个用例覆盖上述边界。
- 指标：`App.tsx` 843 → 692 行；最大函数 786 → 652 行；未新增复杂度超标项。
- 提交：`4bd2dc9 refactor(ui): extract chat stream handlers`。

### P2 拆 `ExperienceReviewPanel`

- 新增 `ui/src/components/experience-review/`：`ReviewEstimateCard`、`ReviewResultCard`、`CalibrationCard`、`shared`。
- 容器只保留加载、轮询、估算、启动、校准、采纳等动作；结果区继续使用 `data-testid="experience-review"` 与 `experience-review-result`。
- 为控制新文件函数长度，把估算摘要/动作、结果事实/维度/建议/取证、校准表单/维度行/审计再拆为局部小组件。
- 指标：`ExperienceReviewPanel.tsx` 610 → 226 行，最大函数 526 行/复杂度 38 → 207 行/复杂度 9。
- 验证：`ui:typecheck`、`ui:build`、`experience-review.spec.ts` 5/5 通过。
- 提交：`92cc657 refactor(ui): split experience review panel`。

### P3 拆 `core/tools-fs/index.ts`

- 入口从 922 行降到 48 行，只保留插件声明、persona 与工具注册循环。
- 新增模块：`shared`（缓存/版本/原子写等共享 helper）、`tool-spec`（`ToolSpec` + `bindTool`）、`ripgrep`（rg 探测/执行/解析）、`read-handlers`、`read-tools`、`write-handlers`、`write-tools`、`write-policy`、`sdk`。
- 7 个工具的元数据顺序与权限声明不变；`runRipgrep` 仍从入口 re-export，`cancellation.spec.ts` 无需改 import。
- 新增 `sdk.ts` 统一内核依赖面，避免拆分把 `coreSdkImporters` 从 34 推高；框架审计保持 34。
- 指标：`core/tools-fs/index.ts` 从复杂度基线移除；基线超标文件 162 → 161。
- 验证：tools-fs 全部 33 个用例通过；`probe:surface` 保持 88 个授权工具、首轮 10 个、2,193 tokens。
- 提交：`2df95a0 refactor(tools): split fs plugin into handlers and specs`。

### P4 修 4 个陈旧 E2E

- 根因不是 `run-diagnostics` 标识缺失，而是测试对 `/api/v2/runs/:id/file-turns` 统一回落 `[]`；`RunFileChanges` 读取 `data.turns.length` 时抛错，整块诊断面板被 React 卸载，插件“查看面板”按钮也随之反复 detached。
- 测试夹具为该端点补 `{ turns: [] }`；同时把 `RunFileChanges` 的判断改为 `data?.turns?.length`，接口异常时降级为空而不是白屏。
- 验证：`settings-layout.spec.ts` 31/31 通过（含诊断 1440/390、插件面板 1440/390）。
- 提交：`d0e438c test(ui): repair stale run diagnostics fixtures`。

### 总体验证

- `npm test`：1,751 个测试，1,749 通过，0 失败，2 跳过。
- `npm run check:quality`：lint、typecheck、boundaries、complexity、framework、contracts、coverage 全部通过。
- `npm run probe:surface`：88 个授权工具、首轮 10 个、2,193 tokens，无预算漂移。
- 复杂度基线：162 → 161；框架基线同步收紧为 161。
- 未引入新依赖；未使用 Linux/WSL/CI，全部在 Windows 本机完成。


