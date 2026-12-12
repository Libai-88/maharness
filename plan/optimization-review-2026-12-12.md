# maharness 优化复盘（2026-12-12）

> 范围：2026-12-08 ~ 2026-12-12 的四轮提交（Agent OS 收口 / 模型与 run 重构 / GenUI P2.1 / 工作区隔离）。
> 证据：`git log`、GitHub Actions（quality `48821795968`、E2E `48821796042`、上一轮 E2E `48549552264`）、本地 `npm test` / `check:*` / `probe:surface`、`experience-review.spec.ts` 本地复跑。
> 结论：功能面在推进，但最近一次推送让 quality 与 E2E 两条 workflow 同时变红，复杂度门禁也在本地稳定复现失败。先恢复绿灯，再排新功能。

## 1. 最近几轮进展

| 日期 | 轮次 | 关键落地 |
| --- | --- | --- |
| 12-08 | v0.2.0 / Agent OS reset | 工具面 21→10、persona 默认 6 条 / 494 tokens、`run` 1,618→426 行；PR #4/#5/#6 |
| 12-09 | 模型与运行时 | 模型切换竞态、画像数值校验、`tools=false` 不发 schema；未知模型 tool-check 接入运行时 |
| 12-10 | GenUI P2.1 + 文件流 | `present_view` + 8 recipe + schema v17 + SSE/回放；30 条发现率严格 9/60；文件草稿、长内容、回放加固 |
| 12-12 | 工作区隔离 | schema v18；`sessions.workspace`；ProjectPicker/FolderPicker；按工作区扫描技能；`/api/skills/import` |

## 2. 当前实测

- 本地单测：1,628 项，1,626 通过、2 跳过、0 失败（Windows）。
- CI Linux：1,628 项，1,620 通过、1 失败、7 跳过（quality `48821795968`，1m39s）。
- 类型/契约/边界/覆盖率：`typecheck`、`ui:typecheck`、`check:contracts`（191/110 行）、`check:boundaries` 5/5、`check:coverage` 21/21 通过。
- 复杂度：`check:complexity` 失败，434 文件 / 基线 166，12 个文件“超标恶化”。
- 工具面：授权 88；首轮 10 件 / 2,157 tokens；persona 总池 18 / 4,034 字符，默认 6 / 804 字符 / 494 tokens。
- E2E：最新 CI 142 通过 / 5 失败；上一轮 146 通过 / 1 失败（genui-replay）。本地复跑 `experience-review.spec.ts` 5/5 失败。

## 3. P1（先恢复可发布状态）

### P1.1 修复 Linux 专属单测，恢复 quality 绿灯

- 证据：`server/tests/auth.spec.ts:631` 用 `assessWorkspaceRoot('D:\\a')` 断言 `too-shallow`；Linux 上该字符串被 `resolve` 成多段路径，规则不命中，CI 因此 1 failed。
- 动作：改成平台无关的短路径（`join(parse(tmp).root, 'a')`），或按 `process.platform` 分支；同时把“过短路径”测试改成“根 + 单段短名”。
- 验收：Windows 与 Linux 均 0 fail；CI quality 绿。

### P1.2 修复复盘 E2E 的 `/api/workspaces` 形状回归

- 证据：本地 `npx playwright test e2e/experience-review.spec.ts` 5/5 失败；`experience-review.spec.ts:151` 的 catch-all 对未命中 `/api/**` 返回 `{}`，而 `App.loadAll` 新增的 `workspacesApi.list()`（`ui/src/App.tsx:376`）把 `{}` 写入 `projects`，`ProjectPicker` 调 `.filter` 崩溃，页面不渲染“运行记录”。
- 动作：spec 对 `/api/workspaces` 明确返回 `[]`；`App.loadAll` 加 `Array.isArray` 归一化；把 `/api/workspaces` 加进 `run-fixture` 的默认 mock。
- 验收：`experience-review` 5/5；全量 E2E 147/147；CI e2e 绿。

### P1.3 处理复杂度门禁的 12 个恶化文件

- 证据：`node scripts/check-complexity.mjs` exit 1；`FilesView.tsx` 694→727 行 / complexity 33→36、`core/skills/index.ts` 731→748、`server/routes/skills.ts` 函数 138→182、`App.tsx` 1187→1226、`AppView` complexity 43→47；`SettingsView` / `Sidebar` / `SkillsView` / `WorkbenchView` / `types.ts` 也各 +1~26。
- 动作：按“新功能进新文件”拆：`useProjects` 与 ProjectPicker 状态从 `App.tsx` 抽出；FilesView 的工作区切换抽 `WorkspaceSwitcher`；`/api/skills/import` 抽 `routes/skills-import.ts`；`core/skills` 的 scan 抽 `skills-scan.ts`。不要用 `--update-baseline` 抬基线（脚本明确只降不升）。
- 验收：`npm run check:complexity` 0 error；CI quality 绿。

### P1.4 补上工作区边界的第三个入口

- 证据：`server/routes/workspaces.ts` 的 A6-2 只拦登记与切换（`:177` 前、`:199`）；`requestWorkspace` 直接返回 `session.workspace`（`server/routes/shared.ts:29`）或 `tenantSandboxRoot(project.path)`（`:34`），不再调用 `assessWorkspaceRoot`。修复前入库的盘符根/家目录会话仍可通过 `?session=` / `?workspaceId=` 走文件、git、materials API。
- 动作：在 `requestWorkspace` 统一复检；启动时把危险 `sessions.workspace` 标成不可用并在 UI 提示；加“legacy dangerous session”回归测试。
- 验收：危险 session 的文件 API 返回 400/403；正常项目不受影响。

## 3.1 执行进展（2026-12-12 当日回填）

- P1.1 已修：`auth.spec.ts` 改用 `join(parse(tmp).root, 'a')`；`auth.spec.ts` 37/37 通过。
- P1.2 已修：spec 对 `/api/workspaces` 返回 `[]`，`App.loadAll` 做 `Array.isArray` 归一化；本地 `experience-review` 5/5。
- P1.3 已完成：`check:complexity` 从 12 个恶化项降到 0（452 文件 / 基线 166，exit 0）；新增 `core/skills/scan.ts`、`server/routes/skills-manage.ts`、`server/routes/session-workspace.ts`、`server/routes/workspace-folders.ts`、多个 UI hook/组件与 `workspace-api.ts` / `git-api.ts`。
- P1.4 已完成：`server/routes/shared.ts` 的 `requestWorkspace` 对 `session.workspace`、`project.path` 与默认根统一走 `assessWorkspaceRoot`；`auth.spec.ts` 新增 legacy 危险会话回归（危险 400 / 正常 200），37/37 通过。
- P1.5（执行中新发现）：`npm run lint` 有 18 个 error 级格式问题（不是 warning），已用 Biome 逐文件格式化；格式化带来的行数膨胀又通过拆 `FolderPicker` / `ProjectPicker` / `StatsView` / `api.ts` 消化，`check:quality` 已 exit 0。
- 实测修订：全量单测 1,639 项（1,637 通过 / 2 跳过 / 0 失败）；UI 单测 44/44；`check:quality` 通过；全量 E2E 148/149（P1 完成时为 146/147，P2 新增 2 条项目选择 E2E 后为 148/149），唯一失败为 `bubble-menu.spec.ts` 的 `download.path: canceled`，已在 HEAD `2507c24` 的临时 worktree 复现，属于 Playwright 1.63 环境下既存问题，不是本轮改动引入。P1.2 原先写的“全量 E2E 147/147”按此修订为“148/149 + 1 个已复现的 HEAD 既存失败”。

## 4. P2（下一轮高价值项）

### P2.1 项目身份从路径字符串改为 workspaceId

- 证据：`sessions.workspace` 存绝对路径；团队模式 `createSession` 存 `<project>\.tenants\<id>`（`server/routes/sessions.ts:54`），而 UI 用 `session.workspace === project.path` 过滤（`ui/src/App.tsx:1115`），非 default 租户的项目视图会为空；项目改名/移动/删除后会话悬挂。
- 动作：`sessions` 增 `workspace_id`（外键），展示与过滤用 id，路径在服务端解析；保留 `workspace` 作为兼容列，迁移回填。
- 验收：团队模式项目过滤、项目删除、目录移动三组用例。

### P2.2 工作区切换持久化

- 证据：`/api/workspaces/switch` 用 `kernel.config.set`（`server/routes/workspaces.ts:202`），而 `kernel/config.ts:84` 明确 `set` 不落盘；重启后回到默认根。
- 动作：用户显式切换走 `setPersistent` 或 settings 表；`GET /api/workspaces` 的 `current` 比较改成 Windows 大小写不敏感。
- 验收：重启后仍停在上次工作区；重复路径不产生两行。

### P2.3 新功能补测试

- 证据：`ProjectPicker` / `FolderPicker` 无 E2E；`POST /api/skills/import` 无路由测试（symlink、remote、重名、大小写）；`GET /api/skills?workspaceId=` 无测试。
- 动作：4–6 条 E2E + 3 条安全单测；把“新增 API 必须带契约/安全用例”写进发布清单。
- 验收：新增路径在 CI 有可重复覆盖。

### P2.4 GenUI 从“能渲染”推进到“会被用”

- 证据：247 token 双轮合并 11/60（18.3%），严格 9/60（15.0%）；审阅类 0/10；C-lite 常驻开关 A/B 未做。
- 动作：按 `plan/genui-tool-surface-adr.md` 跑 `resident=true/false` 同口径 30 条；门槛严格 ≥12/30、无效视图 ≤10%、P95 恶化 ≤20%。不达标就转 P3“文件工具结果自带 review 视图”，不再加 prompt 硬拉。无论 A/B 结果，先定三个语义：失败/中断 run 已产生的 view 是否持久化、`form` 无 `actionId` 是报错还是禁用、前后端 20 组件白名单合并为单一来源。
- 验收：报告落 `evals/reports/genui-discovery/`，ADR 状态从 proposed 变为 accepted/rejected。

### P2.5 文档与事实同步

- 证据：`HANDOFF.md:32` 仍写 schema 17（实际 18）；`CHANGELOG.md:5` 的 Unreleased 停在 12-10；`plan/freehand-gap-2026-12.md` 仍写 12 工具 / 2,153 tokens（实际 10 / 2,157）；该文档说“设置页尚未暴露 freehand”，但 `ExperienceSettings.tsx` 已暴露。
- 动作：每次合并同步 HANDOFF / CHANGELOG / 相关 plan；把“只改代码不改文档”列入发布门禁。
- 验收：schema、工具面、E2E 数字三处与实测一致。

## 4.1 P2 执行进展（2026-12-12）

- P2.1 项目 identity：新增迁移 `005_v19_session_workspace_id.sql`，`sessions.workspace_id` 回填覆盖精确项目路径与团队 `.tenants` 子目录；`POST /api/sessions` 持久化 id，`requestWorkspace` 优先按 id 解析项目路径；UI 的 `projectViewProps`、`hydrateProjects` 与会话切项目 effect 全部改为 id 优先、路径回退。新增 `project-picker.spec.ts` 两条 E2E（id 过滤、文件夹选择新建项目）与 db/auth 回归。
- P2.2 切换持久化：`/api/workspaces/switch` 改 `setPersistent` 并 `persistNow` 校验，写盘失败回滚内存并返回 500；`GET /api/workspaces` 的 current 比较改用 Windows 大小写不敏感 canonical。新增 `workspaces-switch.spec.ts` 两条测试（重启读回、失败不污染）。
- P2.3 补测试：技能导入新增 `skills-manage.spec.ts` 6 组安全用例（正常、重名/大小写、根 symlink、内部 symlink、缺 SKILL.md、remote）；`auth.spec.ts` 补 `GET /api/skills?workspaceId=` 合法 200 / 未知 404；E2E 补 ProjectPicker/FolderPicker 两条。
- P2.4 GenUI A/B：已加 `present_view.resident` / `PRESENT_VIEW_RESIDENT=1` 开关（默认仍关）。30 条常驻实测 8/30 发现、6/30 严格（20%）、无效视图 1/8（12.5%）、P95 120,049ms；严格门槛（≥12/30）与无效视图门槛（≤10%）均未通过，P95 通过。结论：拒绝 C-lite，默认保持发现式，转 P3“文件工具结果自带 review 视图”；报告 `evals/reports/genui-discovery/2026-12-12-resident-on-30case.json`，ADR 已置 rejected。
- P2.4 附带语义：失败/中断 run 的视图只走事件回放、不写 `messages.view_json`；`form` 无 `actionId` 保持禁用预览；20 组件白名单合并到 `contracts/ui.ts` 的 `VIEW_COMPONENT_NAMES`，服务端与前端目录共用。
- P2.5 文档同步：`HANDOFF.md` schema 17→19 并补 12-12 实测；`CHANGELOG.md` Unreleased 更新到 12-12；`README.md` schema 19；`plan/freehand-gap-2026-12.md` 改为 10 工具 / 2,157 tokens、88 授权、18 persona，并修正“设置页未暴露 freehand”。

## 5. P3（清理与体验）

1. **命名/IA**：工作台“项目”和会话“项目”同名，ProjectPicker 与 FilesView 的“工作区”又是两个入口；建议统一为“工作区/空间”或“文件夹项目”，团队模式显示项目名而不是 `.tenants` 路径。
2. **workspaces 表约束**：`path` 无唯一索引（大小写重复）、删除不处理 session、`name` 不唯一；加 `COLLATE NOCASE` 唯一索引 + 删除前提示/迁移。
3. **危险根判定细节**：`assessWorkspaceRoot` 注释列了 LocalAppData/AppData，但 `systemDirs()` 没实现；junction/符号链接根会被 `resolveInSandbox` 判成逃逸（功能坏而不是绕过）；建议登记时 `realpath` 后评估。
4. **技能缓存与团队可见性**：`scanCache` 按 workspace 无上限；`packRoots` 同时扫 pack 根与 `skills/` 子目录可能重复；团队模式 UI 用 `project.path`、Agent 用 tenant 子路径，技能可见性不一致。
5. **导入配额**：`POST /api/skills/import` 无文件数/字节上限，`cpSync` 可把大目录复制进 `data/`；加配额和取消。
6. **会话列表**：两条相关子查询 + 全量返回，无分页；会话多时侧栏会变慢。

## 6. 建议提交顺序

1. `fix(test): make workspace root test platform-neutral` → 重跑 quality。
2. `fix(ui): normalize workspaces response and update experience-review mock` → 全量 E2E。
3. `refactor: split project workspace UI/routes to restore complexity budget`。
4. `fix(security): revalidate session workspace in requestWorkspace` + 回归测试。
5. 再进入 P2.1/P2.2 的数据模型改造。

## 7. 本轮边界

- 已修改源码并完成 P1/P2.1–P2.3/P2.5；P2.4 的常驻 30 条 live A/B 已启动，报告与 ADR 决策在跑完后回填。
- 未提交、未推送；提交前需清理 `span-check.cjs`、`lint.out` 等诊断残留。
- 未在 Linux 本机复跑，Linux 结论来自 GitHub Actions 日志；P1.1 已做平台无关化，等远端 CI 复核。
- 全量 E2E 148/149，唯一失败已在 HEAD `2507c24` 复现，属既存环境问题。
