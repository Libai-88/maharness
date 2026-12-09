# 模型配置修复（2026-12-08）

## 现象与根因

- 编辑价格为 `0` 的 Provider 后保存，价格变成 `null`，UI 显示 `$?`。根因是表单用 truthy 判断，`0` 被当成空值。
- 拉取模型成功后 Provider 卡片和顶栏仍显示旧模型。根因是 `pullModels` 只更新了表单内部列表，没有触发 Provider 刷新。
- 新建会话只提交 `model`，没有提交 `provider`；切会话时顶栏也不跟随目标会话，刷新带 `?session=` 的旧会话时还会拿列表第一条的模型。
- 手填的默认模型不在已拉取列表时，`/api/models` 不返回它，顶栏看不到该模型。

## 修复

- `SettingsProviders`：价格用 `!= null` 保留 `0`；拉取成功后调用 `onChanged()`。
- `sessionApi.create` 同时提交 `provider`；首次建会话和新建会话都传入当前选择。
- `App` 用一个 effect 让顶栏 `sel` 跟随 `activeId` 对应会话的 `provider + model`，移除初始加载里的重复选择逻辑；切换会话由同一处生效。
- `listChatModels` 在 Provider 的默认模型未被拉取列表覆盖时补一条 inferred 项。

## 验证

- `npm run check:quality`：通过（复杂度基线未上调）。
- `npm test`：1,593 项，1,592 通过 / 0 失败 / 1 跳过。
- UI E2E：127/127 通过。
- 手工回归：编辑价格 `0` 保存仍为 `0`；拉取 magpie 236 个模型后列表刷新；新建会话带 `provider`；切换 NEWAPI / MAGPIE 会话顶栏标签同步；`/api/models` 返回 237 条（含两个默认模型）。

## 未归因

- `magpie-99t6` 偶发 `Loomy（讯飞）上游 400`；同一份完整请求体直连网关重放返回 200，重试也能成功，判断为网关上游瞬态，不是 Provider 保存或模型配置链路错误。

## 追加排查（2026-12-08）：切换模型后本地会话状态过期

- 现象：会话 A 从模型 X 切到模型 Y，顶栏先显示 Y，后端也已保存 Y；切到另一个会话再切回 A，顶栏退回 X。刷新页面后才恢复 Y。
- 根因：`selectModel` 的 PATCH 成功后只更新 `sel`，没有同步本地 `sessions`。顶栏同步 effect 依赖 `sessions`，切回 A 时仍用旧的 X 把 `sel` 覆盖回去。
- 修复：PATCH 成功后同步更新 `sessions` 中该会话的 `model` 与 `provider`；PATCH 失败时把 `sel` 回滚到切换前的值，避免顶栏显示一个后端没保存的模型。
- 回归用例：`settings-layout.spec.ts` 新增“切换模型后切走再切回仍保持新模型”。未修复构建上该用例失败（期望 `design-model-v2`，实际 `design-model`），修复后通过。
- 验证：`npm run check:quality` 通过；`npm test` 1,593 项（1,592 通过 / 1 跳过）；UI E2E 128/128 通过。

## 追加排查二（2026-12-08）：`/model` 命令与命令面板

- `/model <provider>` 后端只把构造出的默认模型写进会话，没有把 `provider` 一起落库。实测临时会话在命令前是 `magpie-99t6/group/never-stuck`，`/model newapi` 后模型变成 `claude-sonnet-4-5:free`，供应商仍是 `magpie-99t6`；刷新或切会话后顶栏与实际请求目标不一致。
- 修复：`server/routes/commands.ts` 的 `updateSession` 同时写入 `provider: p.id`；UI 收到 `set_model` 后同步本地 `sessions` 的 `provider` 与 `model`，避免顶层同步 effect 用旧会话数据覆盖顶栏。
- 另一个输入链路缺陷：命令匹配原来包含 `query.startsWith(command.name)`，输入 `/model design-model-v2` 时菜单一直匹配 `/model`，Enter 被 `applyCommand` 截获并把输入重置成 `/model `，命令实际没有执行。改为只按命令名前缀匹配，带参数时菜单收起，Enter 直接提交。
- 回归：新增 `server/tests/commands.spec.ts` 验证 provider 落库与未知模型不写入；E2E 新增 `/model` 命令后切走再切回仍保持新模型。修复前该 E2E 失败（顶栏仍是 `design-model`），修复后通过。
- 验证：`npm run check:quality` 通过；`npm test` 1,595 项（1,594 通过 / 1 跳过）；UI E2E 129/129 通过。

## 追加排查三（2026-12-08）：失效会话模型导致顶栏沿用错误选择

- 现象：会话原本使用的 Provider 被删除、或模型被移出列表后，切到该会话时顶栏可能空白，也可能继续显示上一个会话的模型；此时发送会用着错误的选择。
- 根因：顶层同步 effect 只在找到精确匹配时 `setSel`，匹配不到时不清空/回退；旧的 Provider 清理 effect 只覆盖“运行中删除 Provider”且只改 `sel`，不覆盖初始加载和会话切换。
- 修复：新增纯函数 `resolveSessionModel`，按“会话精确模型 → 同 Provider 可用模型 → 全局第一个模型”解析；顶栏只在有活动会话时套用结果，草稿态保留用户选择。删除旧的 `providers` 清理 effect。
- 回归：`ui/src/chat/tests/selection.spec.ts` 覆盖精确匹配、同 Provider 回退、Provider 删除、无会话/无模型；E2E 用失效会话验证初始加载和切会话后都不沿用上一个会话。
- 验证：`npm run check:quality` 通过；UI 单测 24/24；UI E2E 130/130 通过。

## 追加排查四（2026-12-08）：`/model` 无法切换到非默认模型

- 现象：`/model` 只按 `defaultModel`、Provider 标签或 Provider id 匹配；顶栏列出的同一 Provider 下其他已启用模型（如 `/model auto/deepseek-v4.1-flash`）会返回“未找到模型”。README 将命令写作 `/model <名称>`，与“切换模型”的语义不一致。
- 根因：`server/routes/commands.ts` 把参数当成 Provider 标识解析，没有查询 Provider 的 `models` 能力列表。
- 修复：新增 `resolveModel`：先按 Provider id/标签解析并取默认模型，否则在全部 Provider 的已启用模型中按模型名精确匹配；`/model` 写入解析出的 `provider` 与 `model`。禁用模型仍被拒绝。
- 回归：`server/tests/commands.spec.ts` 新增“切换到已启用的非默认模型”“拒绝禁用/未知模型”。
- 验证：`npm run check:quality` 通过（首次因 `commands.ts` 复杂度 24→25 失败，抽出 `resolveModel` 后恢复基线）；`npm test` 1,596 项（1,595 通过 / 1 跳过）；UI 单测 24/24；UI E2E 130/130 通过。

## 追加排查五（2026-12-08）：斜杠命令候选收窄后索引越界

- 现象：在 `/` 命令面板里用方向键移到某条候选，再继续输入字符把候选列表收窄（如先按 ↓ 选到 `/model`，再输入 `/h` 只剩 `/help`），按 Tab 或 Enter 会执行 `matched[cmdIdx]`，此时 `cmdIdx` 已越界为 `undefined`，前端抛错，命令既没补全也没提交。
- 根因：`useChatComposer` 的键盘处理直接用 `matched[cmdIdx]`，没有在候选数量变化时收敛索引。
- 修复：键盘处理前先取 `matched[Math.min(cmdIdx, matched.length - 1)]`，越界时自动落到最后一条有效候选。
- 回归：`ui/e2e/chat-layout.spec.ts` 新增“斜杠命令结果收窄时不会执行越界候选”。
- 验证：`npm run check:quality` 通过；UI 单测 24/24；UI E2E 131/131 通过。

## 追加排查六（2026-12-08）：Provider 价格可被静默写成 NULL 或负数

- 现象：设置页 Provider 的“输入价格/输出价格”只是普通文本输入，前端只设 `inputMode="decimal"`，没有合法性校验。后端 `createProvider` / `updateProvider` 直接用 `Number(priceIn)`：
  - `abc` → `NaN`，better-sqlite3 绑定到 SQLite 时实际落为 `NULL`，接口仍返回成功；
  - `-1` → 原样保存负数，成本统计/预算计算会得到负成本；
  - `null` → `Number(null) === 0`，不是“清空”；
  - 纯空白字符串 → `0`，会把空输入静默写成免费。
- 根因：价格字段只在表单层是字符串，用例层没有 finite / 非负校验，也没有区分“未传、空字符串、非法值”。
- 修复：新增 `server/usecases/provider-price.ts` 共用 `priceOf`：`undefined` / `null` / 空白字符串返回 `undefined`；非 number/string 或 `NaN` / `Infinity` / 负数返回 400；`createProvider`、`updateProvider` 与模型画像 `updateModelProfile` 统一使用。更新时字段为 `undefined` 继续保留旧值。
- 回归：`server/tests/provider-usecases.spec.ts` 覆盖新建 `priceIn: 'abc'`、`priceOut: '-1'` 返回 400；更新 `priceIn: 'abc'` 返回 400 且数据库价格未写入；`server/tests/provider-models.spec.ts` 覆盖模型画像价格非法时 400 且原价保留。
- 验证：`npm run check:quality` 通过；`npm test` 1,596 项（1,595 通过 / 1 跳过）；UI 单测 24/24；UI E2E 133/133 通过。

## 追加排查七（2026-12-08）：带引用/附件时斜杠命令被当成普通消息

- 现象：先引用一条消息（或挂上附件），再执行 `/help` 或 `/model other`，`submit` 会把 `【引用 …】` 前缀拼到命令前面；后端收到的正文不再以 `/` 开头，命令被当成普通聊天发送，引用块和附件也被一起带上。无参数命令和带参数命令都有此问题。
- 根因：`useChatComposer.submit` 对所有发送统一拼引用前缀；`applyCommand` 只是用 `submit('/name')` 触发命令，没有区分“命令正文”和“普通消息正文”。
- 修复：`submit` 先判断 `text.startsWith('/')`；命令正文不拼引用前缀，也不携带附件；普通消息保持原有引用与附件行为。覆盖 Tab 补全后的 `/model ` 再输入参数、以及直接回车执行两种路径。
- 回归：`ui/e2e/chat-layout.spec.ts` 新增“引用消息时执行斜杠命令不会把引用前缀带进命令”和“带参数的斜杠命令带引用时仍按命令执行”；断言命令接口被调用、没有创建聊天任务、引用条清理。
- 验证：`npm run check:quality` 通过（首次因 hook 函数行数 212→214 失败，压缩发送分支后恢复基线）；`npm test` 1,596 项（1,595 通过 / 1 跳过）；UI 单测 24/24；UI E2E 133/133 通过。

## 追加排查八（2026-12-08）：删除会话与模式/清空命令的本地状态不同步

- 删除当前会话时，`deleteSession` 在 `setSessions(prev => ...)` 的 updater 内调用 `selectSession`（内部还会 `setActiveId`、`setMessages`、写 location、abort 请求）。updater 应是纯函数，StrictMode 下可能重复执行，属于渲染期副作用。
- 批量删除在 `await sessionApi.list()` 之后仍用旧的 `sessions` 闭包计算“下一个会话”，并发删除时可能选中已删会话。
- UI 的模式下拉切回普通模式时只 PATCH `{ mode }`，没有像 `/normal` 命令那样清除接管角色；`/normal` 命令返回 `roleReset` 后 UI 也忽略，侧栏和会话头会保留“XX 接手了”直到刷新。`/clear` 后端会删除 checkpoint，但 UI 只清消息，断点横幅仍留在页面上。
- 修复：
  - `deleteSession` 改为先按 `sessionsRef.current` 计算 `next`，再 `setSessions(next)`，updater 外再决定是否 `selectSession`。
  - `batchDelete` 改用刚拉取的 `latest` 计算下一个会话，去掉对旧 `sessions` 的依赖。
  - 抽出文件级 `roleResetOf` / `sessionModePatch`：模式下拉切 `normal` 时同时提交并本地清除 `role`；`set_mode` 命令按返回的 `roleReset` 同步清除。
  - `/clear` 同时 `setCheckpoint(null)`。
  - 顶栏模型同步改为“有活动会话时 `setSel(resolved)`”，无可用模型时清空而不是继续显示上一个模型。
- 回归：新增“删除当前会话”“模式切回普通清除角色”两条 E2E；修复过程中首次模式用例选“普通模式”时因当前已是 normal 不触发 PATCH，改为先切计划模式再切普通模式。
- 验证：`npm run check:quality` 通过（复杂度一度从 25→26，抽出文件级 helper 后恢复到 25 / 1128 行基线）；UI 单测 24/24；UI E2E 135/135 通过。

## 追加排查九（2026-12-08）：欢迎态无法执行斜杠命令与命令结果类型漏字段

- 删空全部会话后进入欢迎态，输入 `/help` 或 `/new` 没有反应：`useChatComposer.submit` 要求 `sessionKey` 非空，`App.send` 也要求 `activeId` 非空；但 `/help`、`/new` 在后端本来就不需要会话。
- 修复：命令正文允许在无活动会话时通过；普通消息仍必须有会话。`App.send` 用 `sendTarget` 统一计算“命令可空会话、普通消息必须有会话”，命令请求传空 `sessionId`，后端按无会话处理。`/clear`、`/model` 等需要会话的命令仍由后端返回明确错误。
- 同轮 CI 的 `npm run ui:typecheck` 发现 `CommandResult.data` 缺少 `roleReset` 字段，导致 `r.data?.roleReset` 类型报错；补齐 `roleReset?: boolean`。这是本地 `check:quality` 不包含 UI typecheck 导致的漏检，之后收口固定同时跑 `npm run ui:typecheck`。
- 回归：新增 E2E“没有活动会话时斜杠命令仍可执行”，断言命令请求发出且 `sessionId` 为空。
- 验证：`npm run check:quality` 通过（`App.tsx` 复杂度 25→24，行数回到基线）；UI typecheck 通过；UI 单测 24/24；UI E2E 136/136 通过；PR #5 CI 全绿。

## 追加排查十（2026-12-08）：会话视图残留状态、欢迎态发送按钮与表情面板测试抖动

- 会话视图重置分散在 `selectSession`、`createSession`、删除最后一个会话、批量删除最后一个会话和 `/clear` 五处，各清各的：有的只清消息和 trace，漏掉 `currentRun`、`sessionCost`、`plan`、`checkpoint`、`budgetHit`、`streamStatus`、`pendingInference`。删空会话或 `/clear` 后仍可能看到上一轮运行卡片、成本或计划。
- 修复：`App.tsx` 抽出 `resetSessionView`，统一中止 SSE、置 `streaming=false`、`currentRun=null`、清消息/trace/traceId/plan/checkpoint/budgetHit/sessionCost/streamStatus/pendingInference；上述五条路径全部改走该 helper。
- 欢迎态执行 `/help` 时，`useChatComposer.canSubmit` 仍要求 `sessionKey` 非空，Enter 能执行但发送按钮禁用。改为 `(!!sessionKey || text.startsWith('/')) && !!text && !streaming && !uploading`；普通消息仍要求活动会话。
- 回归：欢迎态命令用例改为先 Escape 关闭命令面板，再断言发送按钮可用并点击；新增“清空会话时同时清掉上一轮运行状态”，先确认 `run-controls` 出现，再 `/clear` 并断言运行卡片消失、清空提示出现。
- 全量 E2E 暴露一条既有测试抖动：表情面板用例用 `getByTestId('emoji-panel').getByRole('button').first()`，全量跑时点击目标反复 detached，重试 45 秒后失败；单独跑和直接 `panel.locator('button').first()` 均通过。改为先 `await expect(panel).toBeVisible()`，再用 `panel.locator('button').first()`，避免角色查询命中面板重渲染期间的不稳定节点。
- 本地质量门禁的 CRLF 债务：工作区文件是 CRLF、Git blob 是 LF，只设 `core.autocrlf=false` 不会重写已有工作区，Biome formatter 会对未改动文件报错。处理为 `core.autocrlf=false` + `core.eol=lf`，将跟踪的文本文件统一为 LF，再用 `git add -A` / `git reset` 刷新索引 stat（只保留 3 个真实改动文件），未提交 700 个纯换行文件。
- 验证：`npm run check:quality` 通过；`npm run check:complexity` 通过（`App.tsx` 1124 行/函数、复杂度 24，基线 1139/25）；UI typecheck 通过；UI 单测 24/24；UI build 通过；Playwright E2E 137/137 通过。已提交 `8494942`，PR #6 合并为 `ad43b54`，CI 全绿；本地与远端 `fix/session-view-cleanup` 已清理。
- 未纳入本轮：`selectModel` 快速连续切换的晚到响应覆盖、模型画像数值字段的非负/有限校验、Loomy 400 上游瞬态；均需单独复现与回归，不与本次 UI 状态清理混提。

## 追加排查十一（2026-12-09）：模型切换竞态与模型画像数值校验

- `selectModel` 快速连续切换时，每个 PATCH 都会在返回后 `setSessions`；较早请求晚到会用旧模型覆盖后发选择，会话切走后失败回滚也可能写错当前视图。
- 修复：增加 `modelSwitchSeqRef` 请求序号，只有最后一次 PATCH 且活动会话未变时才同步 `sessions`/回滚；新增可控延迟 E2E，旧构建可复现“后发选择被晚到响应覆盖”，修复后通过。PR #7 合并为 `d88482d`。
- `updateModelProfile` 的 `contextWindow`、`maxOutput`、`latencyMs` 原来用 `Number(...) || null`：负数、小数、无穷大可能落库或静默变 `null`，`latencyMs: 0` 也会被当成清空。
- 修复：统一走 `integerOf`，只接受非负安全整数；非法值返回 400，空白/`null` 明确表示清空，`latencyMs: 0` 保留。补单测覆盖非法值、0 和清空语义，失败写入不覆盖原值。PR #8 合并为 `fdf26e0`。
- 验证：两分支合并后的临时集成分支 `check:quality`、`check:complexity` 通过（`App.tsx` 1129 行/函数、复杂度 24，基线 1139/25；`provider-models.ts` 覆盖率 95.35%）；UI typecheck 通过；UI 单测 24/24；全量 E2E 138/138 通过。PR #7/#8 CI 全绿，本地与远端两个修复分支已清理。
- 仍未纳入：Loomy 400 上游瞬态；当前无稳定复现，直接加重试可能重复计费，暂不处理。

## 追加排查十二（2026-12-09）：Loomy 400 复核与不自动重试的边界

- 本机网关 `127.0.0.1:3425` 仍在监听（pid 20008），`GET /v1/models` 返回 200；用 `group/never-stuck` 发一个 8 token 的小请求也返回 200，响应为 reasoning-only、`finish_reason=length`，本轮未复现 400。
- 现有错误分类把 HTTP 400 归为 `parameter` / 不可重试；若为了 Loomy 直接改成可重试，会把真正的请求参数错误也重试，可能重复计费，且无法稳定验证收益。
- 结论：不加深层自动重试或 Provider 特判，保留手动“重试这条消息”的入口；下次复现时先保留请求体、响应体与网关日志，再决定是否加一次性退避。
