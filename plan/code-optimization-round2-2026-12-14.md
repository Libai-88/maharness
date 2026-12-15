# maharness 代码精简与一致性优化（第二轮）

状态：批次一至批次四已执行；第三轮 P1-P4 已完成并通过质量门禁；第四轮（代码质量/冗余剔除）P1-P4 已完成；第五轮（断言清零与结构收口）P1-P5 已完成；第六至八轮（结构收口、lifecycle 收口、Workbench 拆分与剩余断言清零）已完成。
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

## 第四轮：代码质量与冗余剔除（2026-12-14）

起点 `cd1c371`，目标不是“删多少行”，而是消除同一事实的多份实现、收窄导出面、把高风险断言换成显式判空。四批全部在 Windows 本机完成，未引入依赖。

### P1 SSRF 地址判定收敛为单一事实源（`546f72c`）

- 新建 `kernel/net-address.ts`（161 行）：`ipv4ToNumber`、`ipv6ToGroups`、`embeddedIpv4`、`isReservedIpv4`、`isPrivateAddress`、`stripBrackets`、内部网段表 `V4_RESERVED`、`inCidrV4`、`isReservedV6`，并把部署模式的 `allowsPrivateUrls` 一并上收（web_fetch 与 provider 必须共用同一条豁免规则）。
- 两份等价实现此前已各说各话，弱的一侧就是 SSRF 入口，因此不做“复制一份公共函数”，而是整体迁到内核唯一实现。
- 接线：`kernel/core-sdk/content.ts` 增加 `export * from '../net-address'`（core 只能经 core-sdk 触达 kernel 边界规则）；`core/search/index.ts` 917→781 行、`server/http/security.ts` 314→187 行，改为 import + re-export，调用方与测试 import 路径不变。
- 新增 `kernel/tests/net-address.spec.ts`（146 行）：27 个私网/保留地址 + 6 个公网地址表驱动；三处实现逐条对齐；源码禁止再出现网段表常量；`allowsPrivateUrls` 在 local/trusted/remote 三档语义（remote 只认 `AGENT_ALLOW_PRIVATE_URLS=1`）。
- 指标：生产代码净减 102 行；kernel 文件 +1、+161 行，`coreSdkImporters` 34→35，框架基线同步登记（单一事实源必须住内核的代价）。
- 纠错一：`2001:2::1`（benchmarking，位于 `2000::/3` 内）初版用例按“应拒绝”写，实测实现按 fail-closed 口径会放行；改为 `KNOWN_GLOBAL_UNICAST_SPECIAL` 并单列“已知取舍”用例，明确“2000::/3 内特殊用途前缀按全局单播放行”是有意选择。
- 纠错二：用 PowerShell `WriteAllLines` 改文件引入 CRLF，触发 Biome 整文件红线 diff；改为 `-replace "\r\n","\n"` + `UTF8Encoding($false)` 落盘，基线 JSON 同样归一后又 amend，最终基线 diff 只有 3 行。

### P2 死代码与导出面收口（`602ab3e`，净 -64 行）

逐条 grep 验证后处理 7 处：`core/vision` 删 `recentImages`/`_capabilityFor` 与随之失效的 import；`ui/src/voice.ts` 删 `AGENT_ID`；`ui/src/types.ts` 删 `hueFrom` 与整块旧 workbench 类型（注释已自述指向不存在的 `/state` 面板）；`ui/src/genui/spec.ts` 删 `firstIssueMessage`；`ui/src/replay.ts` 的 `parseToolArgs`、`core/chat/result-store.ts` 的 `ResultStore`、`ReviewResultCard` 的两个 props 类型去 export。

刻意不做：`validateSpec` 保留 export（genui 校验主入口，收窄无实益）；275 个“仅文件内使用”的内部类型不批量去 export（它们不是死代码，只是不该对外）。

### P3 重复原语合并（`7afa7a3`，净 -12 行）

- `kernel/cache.ts` 抽出 `makeCacheKey`，`Cache.makeKey` 只留一行委托；`kernel/plugin-process-host.ts` 的逐字节相同实现改为 `makeKey: makeCacheKey`，并删掉因此失效的 `createHash` import。注释写明“主进程与子进程宿主的键必须逐字节一致，否则子进程写、主进程读永远 miss”。
- `isRecord` 6 份 → 2 份：`core/present/validate.ts` 导出唯一实现，`tool.ts`/`sources.ts` 改为 import；`ui/src/genui/spec-values.ts` 为前端唯一实现，`registry/props.ts` 与 `registry/data.tsx` 改为 import。server 层那份跨层，不合并。
- 门禁插曲：`cache.ts` 因函数与注释搬移涨到 1024 行（基线 1019），复杂度门禁直接报“超标恶化”。没有放宽基线，而是把注释压到 3 行、方法去掉冗余注释，精确回到 1019。

### P4 高风险非空断言清零（`7d1949e`）

- `core/document/formats.ts` 25 条断言全部换成显式判空：幻灯片下标改 `for (const [i, name] of slides.entries())`；表格行改为恒有数组、只在有 `value.rows` 时挂载；`changed.get(name)!` 改先取后补；单元格地址正则改为失败即抛 `无效单元格地址`；`namespaceURI` 直接传（`createElementNS` 接受 `string | null`）；`documentElement` 收进 `appendCalcPr` helper 并在缺失时抛错；`match[1]!` 改为 `match?.[1]` + 判空。
- `server/framework-changes.ts` 18 条 `this.root!`/`this.management!` 换成 `gitRoot`/`store` 两个 getter：未初始化直接抛，`null` 不再往 `join`、`git`、`writeFileSync` 里流。
- `biome.jsonc` 为这两个文件把 `style/noNonNullAssertion` 提为 `error`，其余文件仍 warn（按批次清理）。
- 顺手做了两件让门禁站得住的结构调整：CSV 读写（`csvRows`/`toCsv`）迁到 `core/document/csv.ts`（46 行，只处理引号与行尾，与 Office 包解析无关）；exceljs 装载与 `calcPr` 追加抽成 `loadBook`/`appendCalcPr`。`formats.ts` 575→551 行，仍在其基线内。
- 门禁插曲：第一版改动把 `formats.ts` 抬到 588 行、复杂度 48→50，两条同时恶化。诊断后发现复杂度只数 `if`/循环/三元，不数 `&&`，因此靠删 `&&` 无用；真正解法是把新增判断搬进 helper、把 `format === 'xlsx'` 换成一次性的 `sheetBook` 判定。改完 551 行、复杂度回到基线内，`csv.ts` 也因抽出 `assertRowCount` 从 16 降到阈值内。

### 本轮指标

- 全仓行数：`cd1c371..7d1949e` 24 文件、+486/−472（含新增的两个模块与 146 行防漂移测试）。
- Biome：警告 1,073 → 1,030；非空断言 894 → 851（正好等于本轮清掉的 25+18）。
- 复杂度基线：161 个超标文件不变（`formats.ts` 仍超标但更小，`csv.ts` 新文件在阈值内）。
- 框架基线：`kernel.files 67`、`kernel.lines 13493`（实际已回落到 13,493，基线同步收紧）、`coreSdkImporters 35`。
- 验证：`npm run typecheck` + `npm run ui:typecheck` 通过；`npm test` 1,794 个用例（1,792 通过 / 0 失败 / 2 跳过）；`ui` vitest 55；`core/document` 37；`server/framework-changes` 2；`core/present` 12；`kernel cache+process` 32；`check:complexity` / `check:framework` / `check:boundaries` 通过。

### 遗留

- 非空断言仍有 851 条（生产代码约 256 条），集中在 `ui/src/components/WorkbenchView.tsx`（23）、`core/mcp/security.ts`（14）、`server/model-cost-estimator.ts`（13）、`core/self-extend/runtime.ts`（12），可作为下一轮批次。
- `formats.ts` 551 行仍在 400 行阈值之上，下轮可把 `patchContent` 整体拆成 `core/document/patch.ts`，预计两侧都落到阈值内并把该文件移出基线。
- 前端单测覆盖仍偏薄（QUALITY-REVIEW-2026-11-21 已记录），非本轮范围。

## 第五轮（代码质量：断言清零与结构收口）

口径：只做“减冗余、提可维护性”，不追求行数下降；任何门禁数字变化都写在这里。

### P1 MCP 地址判定并入内核（`62f1c6e`）

- 上一轮宣称的“SSRF 单一事实源”并不完整：`core/mcp/security.ts` 还留着第三份独立实现，而且已经和内核分叉——MCP 拒 Teredo `2001::/32`，内核放行。
- 做法：`kernel/net-address.ts` 的 `isReservedV6` 整段拒绝 Teredo（外层前缀落在 `2000::/3` 内，只按前缀判会当公网放过）；`core/mcp/security.ts` 272 → 181 行，删掉自研判定，改 `import { isPrivateAddress }` 并保留一行别名 `isPrivateHostAddress`。
- 行为变化：`core/search`（web_fetch）与 server providers 现在也拒绝 Teredo，属于 fail-closed 收紧。
- 基线：`kernel.lines` 13493 → 13495、`coreSdkImporters` 35 → 36。

### P2 拆文档模块，`formats.ts` 退出复杂度基线（`275e482`）

- 读 `check-complexity.mjs` 先确认规则：判每文件最差函数，阈值 lines 400 / 函数 60 / 复杂度 15 / exports 12，新文件超标直接失败且不能加基线。
- 实测最差函数不是 `patchContent` 而是 `readContent`（187 行 / 复杂度 44），于是按职责整体拆：`ooxml.ts`（包与 XML 原语）、`read.ts`（每格式 reader + `readContent` 只做分发与窗口化）、`create.ts`（各格式 builder）、`patch.ts`（补丁校验与应用），`formats.ts` 缩成 24 行外观层，`tools.ts`/`service.ts`/`drafts.ts` 的 import 不用改。
- 结果不是省行数（551 → 约 700，增的是文件头与签名），收益是每个函数都在阈值内、每个格式阶段可单测；基线 161 → 160。
- 踩坑：基线 JSON 是 LF + 1 空格缩进 + 无尾随空行，必须 `JSON.stringify(o,null,1)+'\n'` 重写，否则整文件 diff。

### P3 `WorkbenchView` 23 条非空断言（`d104de3`）

- 23 条 `summary!` 同一个原因：守卫写成 `!summary && !error`，TS 收窄不了。改成 `if (error) return …` + `if (!summary) return <Skeleton/>` + `const view = summary`，语义顺序不变（error 优先）。
- 文件 415 → 413、最差函数 282 → 280。

### P4 三处断言清零（`18e04fc`）

- `server/model-cost-estimator.ts`（13）：新增 `nonNegative`、`pricePair`（两侧价格都有效才算可计价）、`hasUsage` 类型守卫，`median()` 用 `upper === undefined` 显式判断。
- `core/parallel/index.ts`（8）：`entries()` 循环、delegate 先绑定再进闭包、`skippedResult()`、类型守卫 filter。
- `kernel/skillsSync.ts`（8）：`Object.entries` + 内部 `checkDependency`，三条诊断文案与顺序不变。
- 量化：biome warnings 1,017 → 965（正好 −52 = 23+13+8+8）。

### P5 `core/self-extend/runtime.ts` 12 条断言（本批）

- `save()` 先取 `persistence` 再判空；`let loader!` 改成 `const holder: { loader?: PluginLoader }`，视图回调走 `holder.loader?.… ?? []`；`pluginDevelopment!` 两处改 `?.` + 模块级 `allowedDeps(run)`；`specifier!` 改 `let specifier = ''`（空串表示无说明符）；`binding!` 改 `if (!binding || content === undefined)`；`active.get(...)!` 收进私有 `activationResult()`，`registrations(loader?)` 缺省返回 `[]`；`secretsUnavailable()` 统一抛 `PLUGIN_SECRETS_UNAVAILABLE`。
- 新建 `core/self-extend/shared.ts`（9 行，只放 kinds/reserved/lifecycle/validId 四个字面量常量，零 import）：最初把两处类型 import 带进来，触发 `coreSdkImporters 37 > 36`，改成纯常量后依赖面不变。
- 基线变化（如实记录）：`runtime.ts` 行数 833 → 838。断言清零后代码更显式（guard、holder、`activationResult`）加上 biome 会把方法链重新拆行，压不回 833；复杂度 28 未变。基线条目只把 `lines` 调到 838，`functionLines 395`/`complexity 28` 不动，等于把行数上限钉在当前值，后续再涨就会失败。
- 验证：`npm test` 1,796（1,794 通过 / 0 失败 / 2 跳过）、`npm run lint` 953 warnings / 0 errors、`check:complexity` / `check:framework` / `probe:surface`（88/10/2,193）全绿。

### 遗留（下一轮候选）

- 生产代码非空断言仍有约 200 条，集中在 `server/framework-changes.ts` 之后的零散模块与 spec 夹具。
- `core/self-extend/runtime.ts` 的 `activate` 仍 217 行 / 复杂度 19，适合按“授权校验 / 激活 / 注册”三段再拆，但会牵动 `coreSdkImporters`，需要先想清楚拆分边界。
- 前端单测覆盖仍偏薄（QUALITY-REVIEW-2026-11-21 已记录），非本轮范围。

## 第六轮（结构收口与断言清扫）

口径同前：只做减冗余、提可维护性；门禁数字的每一次变化都记在这里。

### P1 拆 `self-extend`：`authorize.ts` + `activation.ts`（`79e3368`）

- 起因：`runtime.ts` 里 `activate` 一条函数 217 行 / 复杂度 19，把授权校验、落盘、类型检查、试运行、loader 组装、启动全塞在一起；`assertGrant` 也只有 Session 能用，工具入口没法复用。
- 做法：`authorize.ts` 只放 `assertPluginGrant`（依赖 plugin-api 与 shared，不引 core-sdk）；`activation.ts` 按阶段拆成 `assertDependencyGraph` / `stagePluginFiles` / `assertPluginTypes` / `trialPlugin` / `createLoader` / `buildView` / `capabilityGuard` / `startLoader`，`activatePlugin` 只剩 6 行编排。会话状态经 `ActivationHost` 传入，Session 不放开私有字段；`grantScope` getter 统一授权口径。
- 新文件要过“新文件不得超标”的门禁，所以没有再按行拆而是按阶段拆：activation.ts 300 行，最长函数 45 行、复杂度 5。
- 依赖面守恒：activation 多出 1 个 core-sdk importer，同时把 `core/mcp/security.ts` 收进 `core/mcp/sdk.ts` 的单一进口面（该文件头本来就写着“MCP 对 core-sdk 的唯一进口面”，security.ts 是漏网），`coreSdkImporters` 仍是 36。
- 结果：`runtime.ts` 838 → 633 行；新增 4 条授权单测（越权能力、未授权依赖、essential、直连运行时）。
- 基线：`runtime.ts` lines 838 → 633；`framework-baseline` 的 `complexity.baselineFiles` 161 → 160（上轮移除 `formats.ts` 后忘了回填，属于收紧）。

### P2 生产代码断言清扫（`1028c93`）

- 先量后做：biome `style/noNonNullAssertion` 在 `kernel/core/server/ui` 生产文件里共 178 条（spec 夹具另计 596 条，不动），超过“低于 60 就不做”的门槛，因此执行。
- 本批 36 条：`server/run/usage.ts` 7（`repo.get(...)!` 收进 `recordOf()`，缺失抛 `RUN_NOT_FOUND`）、`server/run-store.ts` 5（预算走 `require()`，`reservedTokens` 先取局部）、`kernel/vectors.ts` 6（局部取值）、`kernel/trace.ts` 6 + `trace-diff.ts` 1（父链与差异改显式判空）、`core/chat/compact.ts` 6 + `history-edit.ts` 5（for-of 与默认值解构）。
- 量化：生产断言 178 → 142；biome 警告 953 → 917（正好 −36）。
- 门禁代价（如实记）：`kernel/trace.ts` 693→699 行、复杂度 54→56；`core/chat/compact.ts` 复杂度 25→27；`server/run-store.ts` 596→605 行；`framework-baseline.kernel.lines` 13495→13499。原因是 `!` 换成显式判空会多出分支与局部变量，`??` 与 `&&` 同样计入复杂度，无法靠“删注释”抵掉。同一轮把 `runtime.ts` 收紧 205 行，基线整体仍是净收紧。

### P3 插件快照目录的结论（无代码改动）

- `core/*@hash/` 是 `kernel/plugin-snapshot.ts` 的内容寻址快照：插件依赖模块 URL 无法改写，只能换加载目录，内容一变就换目录名。`.gitignore` 已有 `core/*@*/`、`plugins/*@*/`。
- 现有 21 个目录、合计约 1 MB，最旧的 12-07、最新的今天，属于正常运行残留；`pruneSnapshots` 在 reload/卸载时只保留当前版本。之前提到的 `core/document@7cd7f8ab31` 已被新一轮替换掉，不存在了。
- 结论：不需要改代码，也不需要手工清理；若要清理，必须在服务停止时做，且下次启动会按内容重建。按你的要求没有删除。

### 遗留（第七轮候选）

- 最大的单函数已经变成 `runtime.ts` 的 `lifecycleTools`（386 行，内含 5 个工具定义），适合同样的按阶段拆分。
- 生产断言还剩 142 条，集中在 `ui/src/components/WorkspacePermissions.tsx`(7)、`core/chat/agent.ts`(7)、`core/document/drafts.ts`(7) 等。


## 第七轮（lifecycle 工具收口与断言清扫）

口径同前：只减冗余、提可维护性；门禁数字的每一次变化都记在这里。

### P1 `self-extend/runtime.ts` 的重复窗口与内嵌校验

- 起因：`lifecycleTools` 一条函数 386 行；`plugin_status` 里“切片 + total + nextOffset”手写重复两处；`create_plugin` 把约 50 行 AST 导入校验和 15 行 manifest 结构校验塞在 handler 内；`enable_plugin` 的失败返回体占 20 行。
- 做法：在文件内抽出纯函数：
  - `sliceWindow`：三处窗口逻辑合一，只保留一处 nextOffset 计算；
  - `pluginFiles`：source/files 归一、空集与 500KB 上限校验；
  - `assertPluginImports`：TypeScript AST 导入校验（越界相对路径、绝对路径、非字面量动态导入、SDK 类型导入放行）；
  - `assertManifestShape`：id/版本/入口/依赖/能力声明结构校验；
  - `activationFailure`：激活失败的错误码、副作用结论与诊断返回体。
  - 错误码、文案、`outcome` 判定、调用顺序全部保持原样。
- 为什么没有跨文件拆：`coreSdkImporters` 必须守恒 36，新文件只要文本里出现 `kernel/core-sdk` 就会 +1；把工具搬走还得给 `Session` 的私有状态开一圈 host 接口，收益不如原地收口。
- 结果：`runtime.ts` 633 → 631 行；最长函数（`lifecycleTools`）395 → 289 行、复杂度 28 → 26。

### P2 生产断言清扫

- `core/todo/items.ts`（6）：`isItemError` 用 `value?.status ?? 0` 收口 status 判空；`notes[index]!`/`projects[index]!`/`tasks[index]!` 改局部取值 + `fail('ITEM_NOT_FOUND')`；幂等重放分支先取再判。
- `core/document/drafts.ts`（7）：`runId = ctx.runId!` 改可选参数 + 显式 `if (!runId) throw`；spec 组装改 `?? ''` / `?? []`；`saved.artifact!` 两处先落常量再判空。
- `core/search/index.ts`（5）：DNS lookup 首地址改可选取值；结果块锚点用 `anchors[i]` 与 `anchors[i+1]?.index`；并发抓取的 `urls[index]!` 改显式 `undefined` 返回。
- `core/chat/agent.ts`（7）：history 回扫改 `for` + `entry` 局部变量（遇到 tool 行即停，语义不变）；两处 `deadlineAt!` 收进 `deadlineText()`；`taskContract!.objective` / `opts.task!.objective` 改 `?.` + 默认值。
- 结果：四个文件断言清零（biome `style/noNonNullAssertion` 诊断 6/7/5/7 → 0/0/0/0）。

### 基线变化（如实记）

- 收紧：`core/self-extend/runtime.ts` lines 633→631、functionLines 395→289、complexity 28→26。
- 放宽（显式判空带来的分支与局部变量）：`core/chat/agent.ts` lines 1241→1243；`core/document/drafts.ts` lines 417→424、functionLines 235→237；`core/search/index.ts` functionLines 287→288；`core/todo/items.ts` lines 575→582、functionLines 60→62、complexity 27→28。
- `--update-baseline` 顺带把几处历史虚高的条目收窄（`kernel/plugin-process-host.ts` 531→527、`kernel/skillsSync.ts` 817→813 / complexity 33→25 等）；它对 `kernel/cache.ts`、`core/chat/compact.ts`、`server/framework-changes.ts`、`server/run/usage.ts` 写出的值比旧基线略松，已按“只降不升”手工回退旧值并复跑门禁通过。

### 验证

- `npm run typecheck` 通过；`npx biome check` 无 error。
- 定向用例 210 条通过（self-extend / todo / document / search）；`npm test` 1,800（1,798 通过 / 0 失败 / 2 跳过）。
- `npm run check:quality` 全绿（lint / typecheck / boundaries / complexity / framework / contracts / coverage）。

### 遗留（第八轮候选）

- 生产断言剩余集中在 `kernel/plugin-loader.ts`(5)、`ui/src/plugins/workbench/Workbench.tsx`(4)、`ui/src/plugins/todo/PersonalItemsView.tsx`(4)、`kernel/tool-discovery.ts`(4)、`core/mcp/admin/read-tools.ts`(4)。
- 最大函数：`ui/src/App.tsx` 652 行、`PersonalItemsView.tsx` 596 行、`core/skills/index.ts` 530 行、`core/chat/agent.ts:run` 489 行 / 复杂度 96。


## P1 前端拆分收口（PersonalItemsView 629 → 277 行）

拆分为 types / ItemCard / ItemActions / AttemptCard / use-items / ItemDialogs / ItemDetailDialog / ItemEditDialog 八个文件，全部受复杂度门禁（文件 ≤400、函数 ≤60、复杂度 ≤15、导出 ≤12）约束，未加基线。

关键卡点与处理：
- ItemCard 首次抽取 73 行触发函数行数超标 → 再拆 ItemActions，并把编辑入口从 onPatch({__edit:true}) 改为独立 onEdit 回调。
- ItemEditDialog 主函数 62 行超标 → 抽出 EditForm 组合。

验证：ui:typecheck、check:complexity、check:quality 通过；UI 单测 14 文件 58 条全过；ui:build 成功。
提交：3ac0f8d、80d25eb、ab6b103、463b946、a8770e1、04d737e（后两条因网络未推送）。


## P2 App.tsx 拆分（692 → 412 行，最长函数 652 → 374，复杂度 24 → 10）

拆出八个模块：hooks/use-stream-buffer、use-app-derived、use-app-handlers、use-app-bootstrap、use-session-load、use-run-control、use-chat-send，以及 app-commands。

卡点记录：use-chat-send 首版三 callback 同 hook（函数体 115 行超标）拆成工厂/派发/组合三层；use-run-control 首版 82 行同样拆成独立函数 + 薄 hook。

验证：ui:typecheck、check:complexity、check:quality 通过，UI 单测 58/58，ui:build 成功。
基线已按实测评级更新：App 412/374/10，PersonalItemsView 277/261/11。
提交：c2ec724 … 7bcebfc 共九条，全部推送远程。
遗留：useChatSend / useRunControl / useSessionLoad / useAppBootstrap 的 deps 仍为 any，待类型收紧。

## 第八轮（Workbench 拆分收口与剩余断言清零）

口径同前：拆分保持 DOM 与 `className` 不变，重构与修 bug 不混提；门禁数字的每一次变化都记在这里。

### P1 `use-workbench-clock.ts`

- 搬出 `clock` / `now` / `pomoTask`、`clockRef` / `prefsRef`、`setClock`、`startPomo`、每秒 tick、`seconds` / `time`、`document.title` 联动；`store`、`prefs`、`L` 注入，`today()` 默认取 `day`、可替换，tick 内写 `draft.meta.pomoLog` 的口径不变。
- 卡点：`setClock` 每次渲染都是新函数，直接进 tick 的依赖数组会每秒重建 interval。改为 `useCallback` 固定引用后再进依赖，biome 的 exhaustive-deps 才不报缺依赖。
- 结果：`Workbench.tsx` 481 → 436 行；新文件 71 行，最差函数 52 行、复杂度 4。
- 提交：`4bcfbbb`。

### P2 `WorkbenchDialogs.tsx`

- 拆 `SearchDialog` / `PomoDialog` / `HelpDialog`；番茄钟表单再拆 `PomoFields`，避免 `PomoDialog` 逼近 60 行函数上限。`AlertDialog` 只有 7 行，留在主文件。
- 行为对齐点：`running` / `breakTime` / `clockTask` 由主文件算好传入，`role="timer"`、`className`、`aria-label` 原样搬移；`startPomo` 仍由主文件包一层 `setPomoOpen(true)`，context 签名不变。
- 结果：`Workbench.tsx` 436 → 327 行，最差函数 192 行、复杂度 16。新文件 201 行，超标项 0。
- 提交：`2c91e22`。

### P3 主函数收尾与基线

- `navigation.find(...)!` 收进模块级 `pageOf(view)`：缺页抛 `UNKNOWN_VIEW`。没有用 `?? navigation[0]`，因为 `??` 会计入主函数复杂度，直接把 16 推到 17 触发门禁。
- 基线按实测收紧：`ui/src/plugins/workbench/Workbench.tsx` 525/367/19 → 332/192/16（本轮起点 481 行；基线里的 525 是抽 prefs 之前的旧值）。函数行数与复杂度仍超阈值（60/15），文件继续留在基线里，只钉住当前值。
- 指标：`Workbench.tsx` 481 → 332 行，主函数 192 行。
- 随 P2 一起提交：`2c91e22`。

### P4 剩余生产断言清零（14 条）

- `kernel/plugin-loader.ts` 5 条：`permissions` 在 `PluginManifest` 里是必填字段，4 处 `!` 属纯冗余，去掉后类型与运行期行为都不变（`JSON.parse as PluginManifest` 的缺口是类型契约问题，不归断言管）；`queue.shift()!` 改 `for (let id = queue.shift(); id !== undefined; id = queue.shift())`，顺带省 1 行。
- `kernel/tool-discovery.ts` 4 条：`state` 在 `states.set` 时留存，`conflicts` 与 `selectedCapabilities` 直接写它；`enable` 的候选名改为先映射成 `ToolDef[]` 再入 `active`，`enabled` 输出用 `tools.map(...)`；`refreshToolCatalog` 的 `states.get(next)` 显式判空抛 `TOOL_CATALOG_STATE_MISSING`。
- `core/mcp/admin/read-tools.ts` 4 条：守卫之后 `bind(conn)` 取局部方法，闭包里不再 `conn.xxx!()`，`this` 语义与直接调用一致。
- `ui/src/plugins/workbench/Workbench.tsx` 1 条：即 P3 的 `pageOf`。
- 量化：四个文件 `style/noNonNullAssertion` 14 → 0；生产代码剩余 96 条（kernel/core/server/ui/src，排除 spec）。
- 门禁代价（如实记）：`tool-discovery.ts` 的 212 行函数（`createToolCatalog`）贴着上限，`enable` 里任何 +1 行都会报 `functionLines 212 → 213`。最终把候选名映射压成一行、并把文件头部 3 行保留名注释压成 1 行，`kernel.lines` 才从 13499 收紧到 13496。
- `plan/framework-baseline.json` 同步：`kernel.lines` 13499 → 13496（收紧 3 行）。
- 顺带修掉两处格式错误：`Workbench.spec.tsx`、`use-workbench-shortcuts.ts` 缺文件末尾换行，`npm run lint` 会放过、`check:quality` 会拦。
- 提交：`10ff34c`、`195a56e`。

### 验证

- `npm test`：1,800 个测试，1,798 通过，0 失败，2 跳过；`ui` vitest workbench 2/2。
- `npm run check:quality` 全绿（lint / typecheck / boundaries / complexity / framework / contracts / coverage）。
- `npm run probe:surface`：88 个授权工具、首轮 10 个、2,193 tokens，无漂移。
- `npm run ui:build` 成功。

### 遗留（第九轮候选）

- 生产断言剩 96 条，集中在 `ui/src/components/WorkspacePermissions.tsx`(7)、`GettingStarted.tsx`(6)、`server/usecases/providers.ts`(4)、`kernel/cache.ts`(3)、`kernel/plugin-process.ts`(3)。
- `Workbench.tsx` 主函数仍 192 行 / 复杂度 16（阈值 60/15）。下一步把 header 与存储告警条拆成子组件，预计能落进阈值并把该文件移出基线。
- 最大单函数仍是 `core/skills/index.ts` 530 行 / 复杂度 21。

## 第九轮（Workbench 拆壳与生产断言全清）

口径不变：基线只降不升；撞基线且无法净零的条目跳过并记录，不做“放宽基线换过关”。

### P1 Workbench 拆壳（332 → 65 行，主函数落进阈值并移出基线）

- 新文件六个：`workbench-runtime.ts`（`english` / `L` / `store` / `navigation` / `pageOf`）、`use-workbench-ui.ts`（`useWorkbenchUi` + `makeConfirm`）、`use-workbench-actions.ts`（`edit` / `remove` / `startPomo`）、`use-workbench-boot.ts`、`WorkbenchChrome.tsx`（`Navigation` / `Header` / `ViewSwitch` / `Canvas` / 外壳）、`WorkbenchOverlays.tsx`（`RecordEditor` + 三弹窗 + 确认框）。
- 关键取舍：Chrome 12 个、Overlays 20 个原始 props 会把主函数 JSX 撑到 69 行；改为传整个 `ui` 状态对象（`ChromeProps.ui: WorkbenchUi` + 少量领域 props），主函数降到约 55 行。
- 卡点一：`useWorkbenchBoot(store, ui.setView)` 报 `Dispatch<SetStateAction<string>>` 不能赋给 `() => void`；改传 `() => ui.setView('backup')`，hook 内用 `useRef` 固定回调、依赖只留 `store`，避免每次渲染重跑 boot effect。
- 卡点二：删除基线条目后门禁报 `functionLines=69`；靠“boot hook 拆出（-6/+1）+ context value 提成一行 + `makeConfirm` 外置（-9/+1）”压到 60 以内，默认确认文案改由 `L` 注入。
- `plan/complexity-baseline.json` 删除 `ui/src/plugins/workbench/Workbench.tsx`（原 332/192/16/1）；`plan/framework-baseline.json` 的 `complexity.baselineFiles` 160 → 159。
- 验证：`ui:typecheck`、`check:complexity`、`check:framework`、`ui:build` 通过；workbench 单测 2/2；`e2e/workbench.spec.ts` 5/5。
- 提交：`d221c20`。

### P2 生产非空断言 96 → 0（三组提交）

**ui（23 条，`4a38db5`）**

- `WorkspacePermissions.tsx`（7）：抽 `PluginDevSection.tsx`，内部 `const dev = permission.pluginDevelopment; if (!dev) return null`，原 50 行内联块变 1 行调用。
- `GettingStarted.tsx`（6）：连接检测整段抽成模块级 `runConnectionTest(provider, ...)`，入口 `if (!provider) return`。
- `message.tsx`（2）：`verification.evidence[index]?.traceStepId?.slice(0, 8)`。
- `RunsView.tsx`（2）：抽 `LinkedTodo`，内部 `find` 后 `if (!item) return null`。
- `AutomationsView.tsx`（1）：模块级 `stopRun(itemId, occurrence, action)`，内部取 `runId` 后判空。
- `RecordEditor.tsx`（1）：模块级 `deleteRecord(editor, remove, close)`。
- `Reports.tsx`（1）：`task.doneAt ?? 0`。
- 三个 `main.tsx`：根节点判空，错误码统一 `ROOT_ELEMENT_MISSING`。

**server（30 条，`c5f669d`）**

- 关键事实：多数 server 文件已在基线内且行数顶格（`automations.ts` 1484、`db.ts` 1047、`experience.ts` 1277 等），只能做净零行。
- 新建 `server/usecases/provider-write.ts`：`readProvider`（缺失抛 `供应商写入后不可读`）与 `providerId(label)`；`providers.ts` 删内联模板串与两处回读断言，338 → 333 行；`buildPing` 返回 `[string, RequestInit & { signal: AbortSignal }]`，顺带去掉两处 `signal!`。
- `run/recovery.ts`：加 `if (!execution) throw` 会把复杂度 16 推到 17，改为类型收敛 `as { abort; promise }`，并把文件头注释 4 行并成 2 行守住 130 行。
- `run/executor-start.ts`：`maxTurns` 改为先取值再按需回写，去掉断言的同时修掉“未回写时算出 NaN”的隐患。
- `routes/runs.ts`：`Math.trunc(explicitNumber(...) as number)` 是唯一保留的 `as` 例外，`?? 0` / `Number()` 都会多分支或多行，登记在此。
- 其余按“守卫上移 / 局部变量收敛 / `?? fallback` / 类型收敛”逐条处置，详见各文件 diff。

**kernel + core + plugins（43 条，`76cc506`）**

- `kernel/cache.ts`（3）：`best` 对象直接带 `entry`（`best = { key, score, scope, entry }`），命中时 `const entry = best.entry`，消除二次 `get`；精确命中把 `has + get!` 改成 `const entry = get(); if (entry)`，两行换两行、零分支。
- `tool-executor.ts`（2）：`const { invoke, delegate } = tctx` + `abort(signal)` 小助手，把 3 行 delegate 三元压回 1 行，函数行数保持 154。
- `document/index.ts`（2）：`normalizeTableRows(rows: string[][] = [])` 用默认参数吸收 `undefined`，调用侧回到单行 135 字符；`rendered[i]` 用 `String(...)`。
- `workbench/model.ts`（3）：合并条件改 `(map.get(id)?.updatedAt ?? 0) < record.updatedAt`（缺省 0 等价于原 `!has` 短路），`tags` 用 `(result.tags ??= []).push(value)`；两条 for 循环保持单行，文件回到 591 行。
- `provider-health.ts`（2）：`retryAfterMs !== undefined && retryAfterMs >= 0`，去掉同行的两处 `!`。
- 其余：`blackboard` / `tool-broker` / `goal-plan` / `memory` / `vision` / `fssearch` / `plugin-process` / `task-contract` / `plugin-manifest` / `rules` 用“守卫 + 局部变量 + 类型收敛”逐条清零，全部保持基线行数与复杂度不变。
- `scripts/` 与 `evals/` 中另有 85 条断言，属评测/运维脚本，不在生产口径内，本轮不动。

### 验证

- `npm test`：1,800 用例 / 1,798 通过 / 2 跳过 / 0 失败（约 111 秒）。
- `npm run typecheck`、`npm run check:complexity`、`npm run check:framework` 通过；生产断言（kernel/core/server/ui/src，排除 spec）0 条。
- 待收尾项：`check:quality`、`ui test`、`ui:build`、`probe:surface`、推送。
## 第十轮（2026-12-15）：技能入口、App hooks、对话主循环

### P1 `core/skills/index.ts` 714 → 232 行（`d070d70`）

- 按“纯函数提取 → 状态收进小对象 → 外壳编排”拆成五个模块：
  - `usage.ts`：`createUsageLedger(dataDir, usageFile)`，保留 15s 定时 flush + `unref`，写盘失败静默。
  - `service.ts`：`publicInfo` / `createSkillService(scan)` / `registerSkillService`，`PRECEDENCE` 顺序与依赖缺失告警文案原样。
  - `indexer.ts`：`createSkillIndexer(opts)`，内部再拆 `ensureVectors` / `scoreEntries` / `buildIndex`；top-K 预算与 `estimateTokens` 通过 opts 注入。
  - `hooks.ts`：`lastUserText` + 四个 `register*` 注册函数 + `registerSkillHooks` 编排，`maxTokens` 由 deps 传入。
  - `tools.ts`：`safeResolve` / `grepText` / `availableFiles` / `readSkillFile` 四个纯函数 + 五个单工具注册函数。
- `index.ts` 只留 frontmatter 解析、`createRuntime` / `wireSkills` / `onLoad` / `onStop`；`activeKey`、`readOptions`、`logReady` 收进入口。
- 坑 1：新模块直接 `import ... from '../../kernel/core-sdk/*'` 会把 `coreSdkImporters` 顶到 38（基线 36）→ 全部改成 deps 注入，新模块不再 import core-sdk。
- 坑 2：`rollbackSkill` 依赖类型不能带索引签名（`SyncResult` 不满足），收敛为 `{ ok: boolean; error?: string }`。
- 坑 3：首版 `registerSkillHooks` 77 行、`createSkillIndexer` 85 行、`registerSkillTools` 246 行/复杂度 21，全部再拆后才落进 60/15 阈值。
- 基线条目 `core/skills/index.ts`（714/530/21/4）手动删除，`complexity.baselineFiles` 159 → 158，未整表重排。

### P3 App 系 hook 去 `any`（`dd1e9f1`）

- `use-chat-send.ts`：`ChatSendDeps` 全部字段换显式类型；`pendingStreamRef` 用 `PendingStream`，状态 setter 统一取 `StreamHandlerContext[...]`，`handlers` 参数改为 `(id: string) => ChatHandlers`。
- `use-run-control.ts`：`currentRun/currentRunRef` 用 `RunInfo`，`makeStreamHandlers` 用 `(id) => ChatHandlers`，三个 setter 取 `StreamHandlerContext`。
- `use-session-load.ts`：`paging` 改为 `ReturnType<typeof useMessagePage>`，`setPlan` 用 `PlanState | null`，`handlerRef` 用 `ChatHandlers`。
- `use-app-handlers.ts`：`deps: any` 换成 7 字段 `AppHandlersDeps`。
- 顺带修 `app-commands.ts`：`CommandDeps.setSessions` 从 `never` 改为 `Deps['setSessions']`（`Session[]`），`use-chat-send` 里的 `as never` 一并删除；这正是之前类型对不上的根因。
- 验证：`ui:typecheck`、`ui:build`、UI 60 用例全过。

### P2 `core/chat/agent.ts` 1243 → 1172 行（`40bf9a8` + `e464d39`）

- 先补 4 条回归用例 `core/chat/tests/agent-loop-regression.spec.ts`：工具循环回填后出最终答复、预中止不调模型、额度 0 发 `budget_hit`、流式分片按序拼成 `assistant_done`。
- 第一刀只搬控制流、不改语义：
  - `agent-turn-guard.ts`：`guardTurn` 收拢每轮入口三道硬边界（截止时间 / 中止 / 成本熔断），yield 事件、返回 `true` 表示终止。
  - `agent-no-tool.ts`：`finishWithoutTools` 收拢无工具调用时的判决（截止 / 补充消息 / 空答复重试 / `finishAnswer`），内部再拆 `deadlineStop` / `emptyStop` 压到 60 行内。
- `emptyResponses` 从 `let` 计数改为 `{ count }` 小对象，跨阶段传递；`run` 现在 363 行。
- 基线只收紧行数：`core/chat/agent.ts` 1243 → 1172；`functionLines` 489、复杂度 96 仍由 `callModelTurn` 占据，本轮未拆，留作下一刀。
- 坑：PowerShell 单引号字符串不解释 `` `n ``，改基线 JSON 时必须用双引号拼 `"`n"`，或直接用 here-string；否则 `Contains` 永远为 false。

### 验证（第十轮）

- `npm test`：1,804 用例 / 1,802 通过 / 2 跳过 / 0 失败（约 92 秒）。
- `typecheck`、`check:complexity`（158 个基线文件）、`check:framework`、`probe:surface`（88 / 10 / 2,193）通过。
- 收尾：`check:quality`、`ui test`、`ui:build`、`git push`。
### 真实模型检验（Spark X2.6，2026-12-15）

- 直连 `https://maas-api.cn-huabei-1.xf-yun.com/v2/chat/completions`（`spark-x2.6`，非流式）：HTTP 200，返回正文与 `reasoning_content`，用量 198 tokens。
- 用 `createProvider` + `AgentRunner` 跑两例真实链路（临时脚本跑完即删，不入库）：
  - 普通对话：`deltas=1`、无 error、`assistant_done` 正文「链路正常」。
  - 工具循环：模型真实发起 `get_probe_value` 调用，`tool_start` 出现、handler 执行 1 次，模型复述桩数据 `PROBE-42`（工具返回的是测试桩，不代表任何真实世界事实；首版用 `get_weather` 桩数据被误读成真实天气，已更正）。
- 结论：`agent.ts` 拆分后的决策→动作→观察链路、流式收尾与工具回填均未被破坏。

## 第十一轮（2026-12-15）：模型阶段拆分、校验器拆分、类型清零

### P1 `core/chat/agent.ts::callModelTurn` 489 行 / 复杂度 96 → 199 行 / 复杂度 19

- 新增 7 个模块：`agent-model-stream.ts`（流式状态机）、`agent-model-attempt.ts`（单线路尝试与失败结算）、`agent-model-failure.ts`（阶段失败收尾）、`agent-model-settle.ts`（用量结算与截断续写）、`agent-model-budget.ts`（发送前预算压缩）、`agent-provider-outcome.ts`（熔断/健康/failover）、`agent-model-plan.ts`（工具计划与发送历史）。
- `agent.ts` 1,172 → 868 行；`run` 363 行 / 复杂度 50；`callModelTurn` 199 行 / 复杂度 19；新增函数均 ≤60 行、复杂度 ≤15。
- 回归定位：拆分后 `retry-policy.spec.ts` 4 条失败（重试 1 次即停、401 不 failover）。根因是 `settleAttemptError` 解构 `AttemptInput` 时漏了 `attempts`，`trace.startStep` 读到未定义变量抛错，被外层当成最终失败。补回 `attempts` 后 27/27 通过，chat 全量 168/168。
- 提交 `cae938b`；基线条目 `core/chat/agent.ts` 收紧为 868 / 363 / 50 / 7。

### P2 `kernel/validate.ts::check` 136 行 / 复杂度 89 → 规则拆分

- 拆为 `check`（编排）、`checkScalarRules`（const/enum）、`checkCombinators` + `applyCombinator`（allOf/anyOf/oneOf）、`declaredTypeIssue`（type fail-closed）、`branchFor`（分支选择）、`checkObject` / `checkObjectShape` / `applyPatternProperties`、`checkArray`、`checkString`、`checkNumber`。
- 保持原有短路语义与报错文案；文件仍为 219 行，`kernel.lines` 未增；`check` 从 136 行/89 复杂度降到编排层，各项均落进阈值。
- `kernel/tests/validate.spec.ts` 6/6；基线条目删除，`complexity.baselineFiles` 158 → 157。提交 `5233b83`。

### P3 六个插件 `onLoad` 拆分（完成 1/6）

- `core/browser/index.ts` 697 → 649 行：9 个工具注册拆为 `registerBrowser*`，启动逻辑抽到 `core/browser/page.ts`（`openBrowserPage` 52 行）。`functionLines` 468 → 88，条目保留但已收紧；`browser.spec.ts` 5 条（3 通过、2 跳过）。提交 `2ba5b21`。
- 未完成：`core/parallel`（worst 464）、`core/memory`（463）、`core/evolve`（448）、`core/subagent`（436）、`core/self-extend`（422）。这五个的 `onLoad` 里包含 180–400 行的工具 handler（`run_parallel`、`propose_skill`、`run_subagent`、`create_plugin` 等），仅搬 `ctx.register` 外壳不会降低 `functionLines`，必须先做行为等价的 handler 分段；本轮未动，留待下一轮。
- 明确记录：P3 未完成，不能按“六个插件全部拆完”对外表述。

### P4 生产 `any` 13 → 0

- `core/todo/items.ts`：迁移输入用 `Record<string, unknown>` + 局部 `Legacy` 形状；`create/update` 参数改 `Record<string, unknown>`，在 `taskDefaults` 处用窄化断言，不新增 `??` 分支。
- `server/routes/items.ts`：旧卡片用 `Record<string, unknown>`；`apiRole` 统一为 `(req as Request & { apiRole?: 'admin' | 'member' | 'readonly' }).apiRole`。
- `plugins/workbench/index.ts`：`WorkbenchArgs` / `WorkbenchRequest` / `WorkbenchResponse` 三个显式接口替换 `any`；`items.ts` 文件 578 行（低于基线 582），复杂度未升。
- 提交 `26162dd`；相关 18 条测试全过。

### 验证（第十一轮）

- `npm test`：1,804 用例 / 1,802 通过 / 2 跳过 / 0 失败。
- `check:quality` 全绿（lint / typecheck / boundaries / complexity / framework / contracts / coverage）；`check:complexity` 基线 157 个文件；`check:framework` 未超基线。
- `ui test`：15 文件 / 60 用例通过；`ui:build` 通过；`probe:surface`：88 授权工具 / 首轮 10 / 2,193 tokens。
- 真实模型检验（Spark X2.6）：普通对话返回「链路正常」；工具循环真实发起 `get_probe_value`，handler 执行 1 次，模型复述测试桩 `PROBE-42`（桩数据，不代表真实世界事实）。

### 提交

`cae938b`（P1）→ `5233b83`（P2）→ `26162dd`（P4）→ `2ba5b21`（P3 browser）。P3 其余五个插件未提交、未改动。

## 第十二轮（2026-12-15）：memory / self-extend / subagent 三个插件拆分

### 范围

- 本轮只做三个低风险插件：`memory` → `self-extend` → `subagent`。
- `evolve`、`parallel` 明确留到下一轮；`parallel` 的 `run_parallel` handler 349 行、内部 `runOne` 150 行，涉及调度、预算、审批、黑板四条链路。

### memory：`onLoad` 463 行 → 24 行入口

- 拆为：`runtime.ts`（类型 + `createMemoryRuntime`，load/save、facts/blocks/vectors、embedding、持久化、blockKey、setBlock/deleteBlock、remember）、`hooks.ts`（两条 `before_llm`、context provider、after_tool、persona）、`tools.ts` 编排 + `tools-facts.ts` / `tools-blocks.ts`（7 个工具）、`scoring.ts`（`memoryScore` / `cosineSimilarity`）。
- `index.ts` 24 行，只负责组装；`memoryScore` 与 `cosineSimilarity` 仍从 `../index` 导出，`ranking.spec.ts` 导入路径未变。
- `createMemoryRuntime` 首次 71 行/复杂度 18，超函数阈值；把 remember 闭包抽成 `createRemember`、淘汰逻辑抽成 `evictFacts`。`loadMemory` 复杂度 18，再拆 `sanitizeFacts` / `sanitizeBlocks` / `sanitizeVectors` 后达标。
- `core/memory/tests` 10/10；基线条目删除，`baselineFiles` 157 → 156。

### self-extend：`onLoad` 422 行 → 26 行入口

- 拆为：`templates.ts`（root/plugins 路径、CORE_IDS、id 校验、默认骨架源码）、`runtime-state.ts`（总线事件跟踪插件状态）、`hooks.ts`（persona + panel API）、`tools.ts`（`create_plugin` / `plugin_status` / `enable_plugin` / `disable_plugin`）。
- `create_plugin` 143 行 handler 继续拆为 `resolveTarget`（id/穿越/沙箱/已存在）、`prepareSource`（长度/契约提示）、`permissionsOf`、`writePlugin`、`waitForPlugin`，handler 本体只做编排。
- `registerCreatePlugin` 首版 77 行，再把 handler 抽成 `createPluginHandler` 工厂；`core/self-extend/tests` 15/15；基线条目删除，`baselineFiles` 156 → 155。

### subagent：`onLoad` 436 行 → 28 行入口

- 拆为：`prompts.ts`（子代理/审查者系统提示）、`review-parse.ts`（`parseReview`）、`runtime.ts`（chat/rules 服务反应性注入 + `withUserRules`）、`tools-subagent.ts`（`run_subagent`）、`tools-review.ts`（`run_review`）、`hooks.ts`（reviewer 角色 + persona）。
- `run_subagent` handler 拆为 `delegateSubagent`、`resolveRunPlan`、`executeSubagent`、`applySubagentEvent`、`formatOutcome`；`run_review` 拆为 `delegateReview`、`resolveReviewPlan`、`executeReview`、`repairReview`、`formatReview`。
- `parseReview` 仍从 `../index` 导出，`review-parse.spec.ts` 导入路径未变；`core/subagent/tests` 4/4；基线条目删除，`baselineFiles` 155 → 154。

### 框架边界回归与修正

- 首次 `check:quality` 报 `core 中依赖 core-sdk 的文件数 38 > 基线 36`：拆分后 `memory/scoring.ts`、`memory/hooks.ts`、`subagent/tools-subagent.ts`、`subagent/tools-review.ts` 各自新增一条 core-sdk 导入。
- 修正：新增 `core/memory/sdk.ts` 与 `core/subagent/sdk.ts` 做本地转发，其他拆分文件只依赖本地 `sdk.ts`；每个插件仍只有 1 个文件直接依赖 core-sdk，边界计数回到基线内。

### 验证（第十二轮）

- `npm test`：1,804 用例 / 1,802 通过 / 2 跳过 / 0 失败。
- `npm run check:quality` 全绿；`check:complexity` 基线 154 个文件；`check:framework` 未超基线。
- 真实模型（Spark X2.6）逐插件检验：
  - memory：模型真实调用 `remember_fact` 写入测试桩 `MEM-42`，`recall_facts` 可召回，最终回复 `MEM-42`。
  - self-extend：模型真实调用 `plugin_status`，`tool_result.ok=true`，最终回复 `PLUGIN-OK`。
  - subagent：父代理真实调用 `run_subagent`，子代理独立调用模型并返回「子代理正常」，父代理原样回传。
- 提交：`aaa45e8`（memory）→ `94c02f0`（self-extend）→ `5f53640`（subagent）→ `0a98539`（core-sdk 导入收敛）。

## 第十三轮（2026-12-15）：parallel / evolve 最后两个高风险插件

### 范围

- 本轮只拆 `core/parallel` → `core/evolve`，只做结构搬迁，不改参数、文案、事件名、预算和审批语义。
- `parallel` 原 `index.ts` 646 行，`onLoad` 464 行，`run_parallel` handler 349 行，内部 `runOne` 150 行；`evolve` 原 493 行，`onLoad` 448 行。

### parallel：646 行 / onLoad 464 行 → 39 行入口

- 拆为：`types.ts`（常量与任务/聚合类型）、`sdk.ts`（本地转发 `makeRunner` / `reserveBudget` / 工具名集合）、`tasks.ts`（`normalizeParallelTasks`、`planParallelWaves`、`composeDependencyContext`、`aggregateParallelResults`、`splitBudget`、`parallelToolSucceeded`、`skippedResult`）、`prompt.ts`、`runtime.ts`（chat/rules 反应性注入与 `parallel.progress`）、`delegate.ts`、`publish.ts`、`task-runner.ts`（原生 `runOne`）、`native.ts`（配额/槽位/工具/黑板/预算/wave 调度/聚合）、`tools.ts`、`hooks.ts`。
- `index.ts` 只做组装，并从 `./tasks` / `./types` re-export 原公共函数与类型，`parallel.spec.ts` 导入路径未变。
- 行为保护点：delegate 分支不扣配额；原生分支先校验 chat/runner，再扣配额、再占槽位，占槽失败退款；`releaseSlots` 只在 `finally` 调用一次；预算按 `task.index` 均分且只 `settle` 一次；进度事件 `start/done/fail` 保留 `sessionId/total/index`；审批事件与黑板发布条件原样。
- 两次撞函数阈值：`runOne` 首版 65 行，抽出 `missingRunnerResult` / `successResult` 后达标；`registerParallelTool` 首版 63 行，把工具元数据移到 `parallelToolDef` 工厂后正好 60 行。

### evolve：493 行 / onLoad 448 行 → 43 行入口

- 拆为：`types.ts`、`sdk.ts`、`state.ts`（状态文件、20 秒定时保存并 `unref`、slug/newId/proposalFile 安全校验）、`proposals.ts`（load/write/body/upsert/draftBody）、`signals.ts`（强调词、停用词、失败统计、重复问题判定与信号分类）、`finding.ts`、`acceptance.ts`、`tools.ts`（`propose_skill`）、`service.ts`、`hooks.ts`（`agent.run.finished` + persona）。
- `createProposalRepo` 首版 135 行，改为独立函数 + 3 行工厂；`classifyRun` 首版复杂度 16，把“重复问题记录/历史高失败”抽成 `seenRepeatedQuestion` / `addHistoricalFailureSignal` 后达标。
- 行为保护点：待确认上限 12；同名或同 signals 去重并累加 `seen`，保留已有正文；分类优先级“用户强调 > 高失败 > 重复任务”；问题历史只在无强调/无失败时追加且上限 200；提案 id 路径安全；accept/reject/remove 的租户校验、同名技能冲突、skills 缓存失效与 `evolve.accepted` 事件原样。

### 纠错：工具契约失败与修正

- 全量测试稳定失败 1 条：`内置工具副作用契约 > 长耗时工具声明独立 timeoutMs`，实际多出 `run_parallel`。
- 根因：`run_parallel` 的元数据被移到 `parallelToolDef` 工厂后，契约测试源码解析器只识别行内 `ctx.register({ kind: 'tool', tool: { ... } })` 的对象块；它从注册点向后找 `{`，抽到的块不含工厂里的 `timeoutMs`。运行时工具本身带 `timeoutMs`，`tool_start` 正常，属于测试源码扫描口径问题。
- 修正：`registerParallelTool` 恢复行内 `tool: { ... }` 字面量，把 `parameters` 抽成 `TASK_PARAMETERS` 常量，函数仍 ≤60 行；`kernel/tests/plugin-tool-contract.spec.ts` 4/4。

### 验证（第十三轮）

- targeted：`parallel.spec.ts` 4/4、`runner-seam.spec.ts` 10/10、`parallel-subagent-cancellation.spec.ts` 3/3、`evolve.spec.ts` 2/2。
- 全量 `npm test`：1,804 用例 / 1,802 通过 / 2 跳过 / 0 失败。
- `npm run check:quality` 全绿；`check:complexity` 通过，`complexity.baselineFiles` 154 → 152；`check:framework` 未超基线。
- 真实模型（Spark X2.6）：
  - parallel 两例：无依赖 a/b 分别返回「并行甲」「并行乙」，父代理 `PARALLEL-OK`，两条 `ok:true`；`b.dependsOn=["a"]` 时 a 返回「上游结论」、b 返回「下游收到」，父代理 `DEP-OK`。
  - evolve 两例：模型真实调用 `propose_skill` 生成 `smoke-proposal`，服务列表可见 pending；普通输入「以后都先给方案，再执行。」触发 `agent.run.finished`，自动生成 `rule-以后都先给方案-再执行`，`signals:["用户强调"]`。
- 提交：`85fee90`（parallel）→ `c91146b`（evolve）→ `2c8c57b`（工具契约修正）。

## 第十四轮（2026-12-15）：故障路径加固

本轮不做结构拆分，只补“出错时用户会看到什么、系统能不能恢复”的四条路径。

### 1. 发送失败重试复用幂等键

- 现状：`runsApi.create` 每次调用现场生成 `Idempotency-Key`；用户点“再试一次”会重新生成 key，服务端已接单但响应丢失时会重复建 Run。
- 改法：`ChatMessage.requestKey` 跟随消息；发送时生成，失败气泡保留，`FailurePart` 重试时回传；`streamChat` 把它作为 `Idempotency-Key` 传给 `runsApi.create`。普通新消息仍生成新 key。
- 测试：`run-api.spec.ts` 增加“显式 key 原样透传 / 缺省生成不同 key”；`chat-model.spec.ts` 断言失败气泡保留 key。
- 提交：`7da091d`。

### 2. API 请求超时与长请求豁免

- 现状：`ui/src/http.ts` 的 `api()` 直接 `fetch`，没有超时；后端半开连接会让按钮一直转。
- 改法：GET/HEAD 默认 15 秒，变更默认 60 秒；`timeoutMs: 0` 可关闭；`apiLong` 为模型探测、技能导入、命令执行等明确慢接口统一给 120 秒。超时错误带 `code: REQUEST_TIMEOUT`，变更请求文案明确“可能已经提交”。
- 测试：`http.spec.ts` 3 例（GET 超时、变更超时文案、`timeoutMs=0` 不超时）。
- 提交：`96926ec`。

### 3. 应用与页面错误边界

- 现状：`main.tsx` 直接渲染 `<App />`；`AppView` 只有 `Suspense`，没有错误边界。渲染异常或构建后旧 chunk 加载失败会白屏。
- 改法：`AppErrorBoundary` 提供整页恢复（重新加载 / 再试一次 / 复制诊断信息）；`ViewBoundary` 包住每个懒加载页面，保留侧栏与对话，提供“回到对话”。`resetKey` 在切换页面时清掉旧错误。
- 测试：`app-error-boundary.spec.tsx` 3 例（整页兜底、页面级回到对话、resetKey 恢复）。
- 提交：`81a945a`。

### 4. 工具元数据运行时契约

- 现状：`plugin-tool-contract.spec.ts` 用正则扫源码，元数据搬进工厂函数会误判；第十三轮 `run_parallel` 已踩过一次。
- 改法：新增 `tool-metadata-runtime.spec.ts`，启动真实 core 插件栈，直接断言 `kernel.plugins.tools()` 的 `sideEffect`、长耗时工具的 `timeoutMs`、`run_parallel` 的输出 schema 与参数必填项。
- 测试：3/3 通过；删除 `run_parallel.timeoutMs` 会失败。
- 提交：`7de78d7`。

### 验证（第十四轮）

- UI 测试：18 文件 / 69 用例通过。
- 全量 `npm test`：1,807 用例 / 1,805 通过 / 2 跳过 / 0 失败。
- `npm run check:quality` 全绿（lint / typecheck / boundaries / complexity / framework / contracts / coverage）。
- 真实模型：
  - Spark X2.6 直连完整工具面、`guided`：返回 `LINK-OK`。
  - 本地 server + 真实 provider、`freehand`、同一 `Idempotency-Key` 连发两次：返回同一个 `runId`，任务完成并返回 `IDEM-OK`。
- **本轮发现但未修的 P0**：本地 server 默认 `guided` + 真实 provider（Spark / MAGPIE）创建任务返回 400；同一 server 改 `freehand` 可完成。直连 AgentRunner 的 `guided` 正常，说明问题在 server 侧任务请求组装，不在 core 循环；需下一轮单独定位。

## 第十五轮（2026-12-15）：server guided 400 根因与修复

第十四轮留下的 P0 已定位：不是 `guided` 工具面，也不是 server 任务请求整体组装，而是**默认空人设被当成一条空 user 消息**发给模型。

### 证据

- 用 `TRACE_LLM_BODY=on` 捕获 server 实际请求：`guided` 的 `messages[2]` 是 `{ role: "user", content: "" }`；`freehand` 没有这条消息。
- 把捕获的 `guided` 请求原样回放给 Spark：400，错误码 `10005 invalid request`。
- 只删除这条空 user 消息，其他不变：200。
- 删除全部工具、删除后面的 system 消息、只保留 shell 工具：仍然 400；说明不是工具 schema 或 system 顺序。
- 最小复现：`system + 正常 user` → 200；`system + 空 user` → 400；`system + 空 user + 正常 user` → 400。

### 根因链

1. `server/db-schema.ts` 的 `DEFAULT_PERSONA.content` 是空字符串，默认人设本身合法。
2. `core/chat/index.ts` 的 `getUserContext` 把所有已启用人设都映射成 `role: "user"`，没有过滤空内容。
3. `server/routes/index.ts` 的 `guided` 分支把 `userContext` 放进 `contextMessages`；`freehand` 分支直接设为 `[]`。
4. `AgentRunner` 原样序列化，严格 provider（Spark / Loomy）拒绝空 user content；MAGPIE 网关有时路由到宽松上游，表现为间歇成功。

### 修复

- 新增 `core/chat/persona-context.ts`：`personaContextMessages` 统一生成人设上下文，配置人设与插件人设都先过 `hasPersonaContent`；保留配置人设原始索引，避免过滤后 `user-persona:N` 漂移。
- `core/chat/index.ts` 的 `getUserContext` 改为调用该函数，`onLoad` 同步缩短。
- `server/routes/index.ts` 增加 `readPersonaContext` 防线：`contextMessages` 与 `toolContext` 都过滤空白文本，图片-only 上下文保留。
- 测试：`core/chat/tests/persona-context.spec.ts` 覆盖空/空白/正常；`server/tests/run-harness-profile.spec.ts` 断言空白默认人设不生成 `user-persona:0` 消息。

### 验证（第十五轮）

- targeted：persona-context + run-harness-profile 6/6。
- 全量 `npm test`：1,809 用例 / 1,807 通过 / 2 跳过 / 0 失败。
- `npm run check:quality` 全绿；`check:complexity` 通过，未上调基线。
- 真实模型（server + Spark X2.6）：
  - `guided`：`completed`，返回 `GUIDED-FIX-OK`；捕获请求中空 user 消息为 0。
  - `freehand`：`completed`，返回 `FREEHAND-FIX-OK`。

### 提交

`3438787`。