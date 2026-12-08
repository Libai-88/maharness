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
