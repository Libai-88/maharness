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


