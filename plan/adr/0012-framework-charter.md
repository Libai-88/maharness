# ADR 0012：框架宪章与公共面预算

## 背景

`AI 原生脚手架`、`插件化设计`、`极简架构` 三个词在 README、ARCHITECTURE、HANDOFF 中反复出现，但此前没有可检查的定义，也没有预算：

- 审计起点：`kernel/` 60 个源文件、13,634 行；`plugin-loader.ts` 2,121 行；
- 审计起点：`kernel/plugin-sdk.ts` 用 43 条导出语句摊开 41 个模块，48 个 core 文件依赖它；2026-12-05 已拆成 `plugin-api`（8 条 / 6 模块）与 `core-sdk`（40 模块 / 48 个 core importer）；
- 审计起点：`ChatService` 有 13 个成员，host ports 有 25 个方法；2026-12-05 已把对话端口拆成 `ChatRuntimePort` 6 + `ChatAdminPort` 2；
- 审计起点：已下线的 organization / workOrder / teamCycle 留下 60 处引用与 17 张表；代码引用已在 P3 清零，表保留为惰性遗留；
- 复杂度基线仍有 170 个超标文件；
- `server/routes/index.ts` 曾有 2 个中文意图正则；2026-12-05 已删除，路由层意图正则为 0。

这些数字说明：运行时机制是强项，但「公共面」和「概念边界」没有收口。继续加功能会把「插件化」变成「目录分离」，把「极简」变成「门禁冻结」。

## 决策

1. **采用 `web-agent/docs/FRAMEWORK-CHARTER.md` 作为三个概念的唯一规范定义。**  
   AI 原生 = 模型判断、环境承担结构；插件化 = 窄契约 + 生命周期 + 权限 + 可逆效应；极简 = 内核不可约，不是功能少。

2. **插件 API 分两层。**  
   - `plugin-api`：稳定公共契约，只放类型、能力描述、工具/任务契约、服务键、错误/结果形状；用户插件只能依赖它。  
   - `core-sdk` / `kernel/internal`：第一方 core 使用的运行时机制；不属于第三方插件契约。  
   公共面已从 41 个模块收到 6 个；`core-sdk` 已从 40 个平铺模块收到 6 个机制域入口（`plugin-api` + runtime / model / content / tools / plugins），域内 39 个模块仍只服务第一方 core；第一轮 importer 收口后 `coreSdkImporters` 48 → 34，域导入收口后扁平导入 34 → 0（由 `dependency-boundary.spec.ts` 直接禁止），所有 core 文件均走 `plugin-api` 或域入口。`coreSdkImporters` 统计任何 `core-sdk` 路径（含域入口），分域不会降低计数，目标是导入精度而非归零；新增公共导出必须改 ADR。

3. **host service 走按用例切分的窄端口。**  
   对话端口已拆为 `ChatRuntimePort`（6 个运行时成员）与 `ChatAdminPort`（2 个管理成员）；Experience 拆为 review-read 3 / review-write 7 / findings 5，Automation 拆为 read 3 / write 6 / run 2。server 不得通过「类型相同的对象」拿到 core 的内部函数。

4. **内核新增文件必须登记身份。**  
   每个 `kernel/*.ts` 必须属于 ADR 0006 的三类之一：契约、跨插件机制、进程级状态。提交说明写一句属于哪一类；不属于任何一类就先放 `core/` 或 `server/`。

5. **公共面预算只降不升。**  
   `plan/framework-baseline.json` 登记 kernel 文件/行数、SDK 导出、core importer、对话端口成员、host port 方法、死领域引用、organization 表、复杂度基线、路由意图正则、文档过时口径。  
   `npm run check:framework` 在 CI 中校验；新增必须显式更新基线并写 ADR，能删就下调。

6. **文档只描述当前代码。**  
   已下线能力必须标注「已下线/历史/兼容」，不能继续写成当前能力；死链必须删除；历史验收数字必须标注日期与失效条件。

## 后果

- 本轮新增 `FRAMEWORK-CHARTER.md`、`framework-audit.mjs`、`framework-baseline.json`，并把 `check:framework` 接入 `check:quality`。
- P1 第一刀已完成：`plugin-api` 是用户插件唯一入口，`core-sdk` 是第一方 core 运行时；`plugin-sdk` 只保留 deprecated 兼容别名，core/plugins importer 为 0；`plugin-api` 的公共导出面已有冻结快照。
- P2 第一刀已完成：对话宿主端口从 13 收到 6 + 2；`routeForTask` 等策略/校验成员不再出现在 server 端口。
- P2 第二刀已完成：Experience / Automation 拆成 3+7+5 与 3+6+2，单个 host 端口最大 7（原为 15）。
- P3 模块归属已完成：`fssearch` 的文件检索/编辑实现迁 `core/tools-fs`（glob 留内核），`history-tools` 迁 `core/chat`；`material`、`rules`、`skillsSync` 按 ADR 0006 保留为契约/跨插件机制。kernel 62 文件 / 13,627 行 → 61 文件 / 13,174 行。
- P4 统一验收回放已完成：`eval:acceptance` 支持多 Provider/模型目标矩阵，报告 schema 3 带任务包指纹与可比性检查；目标级验收覆盖字段被拒绝，矩阵不完整或检查目录漂移即不可比。
- `check:framework` 只冻结当前边界，不代表当前边界正确；基线中的 17 张惰性表、166 个复杂度超标文件仍是待偿还债务，不是目标。死领域代码引用已在 P3 清零。
- 复杂度基线中的 `kernel/plugin-sdk.ts`（43 导出）已替换为 `kernel/core-sdk.ts`（41 导出），这是同一 barrel 债务的迁移，不是新增债务；2026-12-07 已把 `core-sdk` 收成 6 个机制域入口，域内 39 个模块，第一轮 importer 收口后 `coreSdkImporters` 48 → 34，域导入收口后扁平导入 34 → 0（由 `dependency-boundary.spec.ts` 直接禁止）；域拆分新增 21 行 import（`chat/agent.ts` +18、`self-extend/runtime.ts` +3）已显式登记，函数体与复杂度不变；依赖面指标不设归零。
- 文档中的「薄内核」「万物都是插件」不再作为主口号；改用「只放机制与契约」「能力默认是插件，但内核/宿主/UI 不是插件」。

## 回滚

本 ADR 只新增规范、审计脚本与预算，不改变运行时行为；回滚即删除新文档/脚本/基线，并恢复旧文案。P1/P2 的具体代码迁移各自另立 ADR 或提交说明，不能借本 ADR 一次性重写。
