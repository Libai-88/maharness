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

### 5.1 P3 执行进展（2026-12-12 收口）

- P3.1 命名/IA：新增 `ui/src/workspace-label.ts`，统一工作区显示名（登记名 → 团队 `.tenants` 的父目录名 → 普通路径末段）；ProjectPicker / FilesWorkspaceMenu / SkillsView / SettingsSkillsSection / GettingStarted / use-material-attach 统一改称“工作区”，完整路径只放在 `title`。新增 3 条 `workspace-label` 单测；`project-picker` E2E 选择器同步改词。
- P3.2 约束与删除：新增 `006_v20_workspace_integrity.sql`（schema 20）。迁移按 `lower(rtrim(replace(path, char(92), '/'), '/'))` 合并等价路径并把会话引用迁到保留行，再建唯一索引 `idx_workspaces_path_key`；`addWorkspace` 按平台感知键查找；`DELETE /api/workspaces/:id` 默认对仍有会话的工作区返回 409，`force=1` 解绑后删除。db/auth 回归覆盖迁移、引用搬迁、唯一索引与 409。
- P3.3 危险根：判定集中到 `server/workspace-path.ts`，补齐 `LOCALAPPDATA` / `APPDATA`；登记、切换、列表与 `assertWorkspaceRoot` 均先 `realpath` 再评估并返回真实根；`kernel/sandbox.ts` 的根部 junction/symlink 按真实根判定。新增根链接测试与 LocalAppData/AppData 拒绝断言。
- P3.4 技能缓存/可见性：`core/skills/scan.ts` 改为默认 32 项的 LRU，父目录与条目按 realpath + Windows 大小写去重；技能列表、lock、read 统一走 `tenantSandboxPath`，与 Agent 的 `.tenants/<tenant>` 工作区一致。新增 LRU 淘汰、重复 project 去重与团队可见性测试。
- P3.5 导入配额：导入逻辑抽到 `server/skills-import.ts`，默认 2000 文件 / 20MB（`MAHARNESS_SKILL_IMPORT_MAX_FILES` / `_BYTES` 可覆盖）；异步复制支持取消，拒绝根/内部 symlink 与特殊文件，staging 成功后 rename。超配额 413、取消 499；`skills-manage.spec.ts` 扩到 7 条。
- P3.6 会话分页：`GET /api/sessions` 默认仍返回全量数组；带 `limit`/`x-maharness-limit` 时返回分页数组，offset 支持 query 或 `x-maharness-offset`；新增 `GET /api/sessions/:id`。UI 首屏 50 条，“加载更多会话”按 offset 追加并去重，深链接缺页时单条补取；分页状态抽到 `use-session-pagination.ts`，首屏选择抽到 `session-bootstrap.ts`。
- P3.6 后续修正：项目视图的分页改为服务端 `workspaceId` 过滤；UI 把“项目筛选”和“列表查询范围”分开，用户显式切项目时才换范围并重拉，避免第一页全是其他项目导致项目列表空白。
- P3 质量门禁：`npm test` 1,649 项（1,647 通过 / 2 跳过 / 0 失败）；UI 单测 47/47；`npm run typecheck` 与 `npm --prefix ui run typecheck` 通过；`npm run lint` 0 error；`npm run check:complexity` 通过（464 文件 / 基线 166，无恶化）；`npm run db:verify` 显示真实库 schema 20、无 checksum 不匹配。
- P3 E2E：本轮改动后复跑 `project-picker.spec.ts` + `chat-layout.spec.ts` + 新增 `session-pagination.spec.ts` 共 32/32 通过；分页用例验证首屏 50 条、按 offset 追加、按钮消失。未重跑完整 67 条套件，`bubble-menu.spec.ts` 的既存下载环境问题仍待全量复核。

### 5.2 P4.1（接续优化）

- 现象：P3.6 之后首屏只取 50 条，但项目视图仍在客户端从这 50 条里过滤。项目较多时，选中一个老项目可能显示“还没有对话”，即使该项目有大量历史会话。
- 改动：`GET /api/sessions` 新增 `workspaceId` 查询条件；`listSessionsPage` 在 SQL 的 `WHERE` 中过滤 `s.workspace_id`，分页和无 limit 分支都生效。UI 的 `sessionScope` 与 `projectId` 分离：点会话自动同步项目筛选时不重拉列表，用户显式切项目才以新 scope 拉取；项目页的加载更多也保持在同一工作区；切回“全部工作区”用 `all` 哨兵，避免 `undefined` 触发默认参数而误拉旧项目。
- 验证：`npm test` 1,650 项（1,648 通过 / 2 跳过 / 0 失败）；UI 单测 47/47；`chat-layout` + `project-picker` + `session-pagination` E2E 33/33；两端 typecheck、`lint`、`check:quality` 均通过。
- 边界：本次只解决“项目分页被其他项目挤占”，没有新增会话全文搜索；搜索仍留待后续单独评估索引与匹配成本。

### 5.3 P4.2（切换竞态）

- 现象：快速连续切换项目时，较慢的旧 `/api/sessions` 响应可能覆盖新 scope；旧项目的“加载更多”响应也可能被追加到新列表。
- 改动：`useSessionPagination` 增加 `requestSeq`；刷新响应若已过期返回 `null` 且不写 `sessions`/`sessionPage`；`loadMoreSessions` 发请求前记录序号，响应后校验；`useProjectSelection` 只在 scoped 结果非空时聚焦，失败时清空选中。
- 验证：新增 E2E“快速连续切换工作区，慢的旧响应不会覆盖新项目”；`session-pagination` + `project-picker` 5/5，UI 单测 47/47，UI typecheck 与 `check:complexity` 通过。

### 5.4 P4.3（点击会话补拉项目分页）

- 现象：P4.1 为区分“项目筛选”和“列表查询范围”，点会话时只同步 `projectId` 不换 scope。若项目会话不在首屏 50 条里，侧栏仍只能显示当前页里的少量项目会话。
- 改动：新增 `useSessionScopeSync`，只在 `currentSession.id` 真正变化时触发；项目不同则 `setProjectId` 并补拉该项目分页。`lastSessionId` 防止用户显式切换项目时被尚未更换的旧会话拉回原项目。
- 验证：新增 E2E“点击历史项目会话时补拉该项目分页，不被首屏 50 条截断”；`session-pagination` + `project-picker` 6/6，`chat-layout` 29/29，UI 单测 47/47，UI typecheck 与 `check:complexity` 通过。

### 5.5 P4.4（首屏项目范围）

- 现象：首屏 `hydrateProjects` 会按当前会话把 `projectId` 定位到某个项目，但 `useSessionPagination` 的初始 scope 仍是 `all`；侧栏继续在首屏 50 条全局会话里过滤，项目历史仍可能不全。
- 改动：`loadAll` 在 `hydrateProjects` 后，若初始会话带 `workspaceId`，显式调用 `switchSessionScope` 补拉该项目分页；当前会话由 `withActiveSession` 保留，不会因换 scope 丢失。
- 验证：新增 E2E“首屏自动定位项目时按该项目补拉分页”；`session-pagination` + `project-picker` 7/7，UI typecheck 与 `check:complexity` 通过。

### 5.6 P4.5（项目分页索引）

- 现象：schema 20 只有 `sessions(workspace_id)` 单列索引；项目分页查询 `WHERE tenant_id = ? AND workspace_id = ? ORDER BY pinned DESC, updated_at DESC` 仍要过滤租户并临时排序。
- 改动：新增 v21 迁移 `007_v21_session_scope_index.sql`，建立 `idx_sessions_tenant_workspace_updated(tenant_id, workspace_id, updated_at DESC)`；“全部工作区”继续使用 `idx_sessions_tenant`。手工 `EXPLAIN QUERY PLAN` 已确认项目查询使用新索引做过滤。
- 验证：`db.spec.ts` 35/35；迁移清单从 15 连续到 21，checksum、重开幂等、旧库升级和索引存在性均有断言。

### 5.7 P1（会话稳定游标分页）

- 现象：旧 `limit/offset` 在会话更新时会让同一条记录跨页漂移；UI 只靠 `nextOffset` 推断下一页，服务端也没有真实 `total`。
- 改动：新增 `server/session-cursor.ts`，游标为不透明 base64url 编码的 `(pinned, updatedAt, id)`；新增 `server/store/sqlite/session-query.ts` 作为会话列表/计数 SQL 的唯一构造处，排序统一为 `pinned DESC, updated_at DESC, id DESC`，游标用三元组 keyset 条件，查询 `limit + 1` 判断 `hasMore`。
- 接口：`GET /api/sessions` 支持 `cursor=`（空串表示首屏）；首屏返回真实 `total`，后续页省略 `total`、返回 `nextCursor` 与 `hasMore`。`cursor` 与 `offset` 互斥，非法游标返回 400；旧 `limit/offset` 仍返回数组，保持兼容。`SessionPage` 契约新增可选 `total` / `nextCursor`，保留可选 `nextOffset`。
- UI：`fetchSessionPage` 首屏传空游标，`use-session-pagination` 用 `nextCursor` 加载更多，`App.loadAll` 同步分页对象；所有会话 E2E mock 的 `**/api/sessions` 改为 `**/api/sessions*`，首屏分页用例按 cursor 返回对象。
- 验证（Windows 本机）：`npm test` 1,651 项，1,649 通过、2 跳过、0 失败；UI 单测 47/47；`session-pagination` 5/5，`project-picker` + `chat-layout` 31/31；`npm run check:quality` 通过，`check:complexity` 通过。
- 边界：本项不改 schema；`server/db.ts` 通过压缩委托方法保持 1,446 行基线，新增分页逻辑集中在仓储与路由文件。

### 5.8 P3（查询计划与真实 total 收口）

- 查询计划：`server/tests/db.spec.ts` 新增 EXPLAIN QUERY PLAN 回归，直接复用线上同一套 `sessionListQuery` / `sessionCountQuery`；断言项目分页与项目 total 命中 `idx_sessions_tenant_workspace_updated`，全部工作区分页命中 `idx_sessions_tenant`。
- 真实 total：首屏 cursor 分页返回 `countSessionsScoped` 的真实计数；后续页省略 `total`，避免每页重复 COUNT；旧 offset 数组响应保持兼容。
- 验证：`db.spec.ts` 36/36；P1 的 cursor 用例已断言首屏 total=3、后续页 total 缺省。

### 5.9 P2（会话全文搜索）

- 现象：侧栏只能按当前分页列表浏览，历史项目会话或很久以前的消息没有检索入口；直接 `LIKE` 扫描消息表在长会话下会拖慢主线程。
- 索引：新增 schema v22 的 FTS5 表 `session_search`，按“标题 + 可见消息”各建文档；中文逐字加空格后用 `unicode61` 短语检索，解决 `unicode61`/`trigram` 对“项目”“会话”这类连续两字中文 0 命中的问题。标题与消息写入、标题/正文更新、会话删除、清空消息都会同步索引；首次启动用 `session_search_state` 标记做一次性回填，整轮回填成功后才落标记。
- 接口：新增 `GET /api/sessions/search?q=&workspaceId=&limit=`，按租户隔离，默认排除归档会话；标题/消息命中合并为会话级结果，返回 `session`、`snippet`、`kind`、`score`。少于 2 个字符返回 400。
- UI：侧栏“对话”组新增搜索框，250ms 防抖、两字起查；结果展示标题与命中片段，点击沿用现有 `selectSession` 流程。
- 验证：新增 `session-search.spec.ts` 4/4（中文标题/消息、隐藏角色、租户/工作区隔离、更新/删除/清空同步、重开回填）；`auth.spec.ts` 44/44；搜索 E2E 1/1；完整服务端测试 1,657 项（1,655 通过 / 2 跳过 / 0 失败）；`check:quality`、`check:complexity` 通过。真实库已从 schema 21 升到 22，并回填 20 条搜索文档（`rebuilt_at=1797085702492`），`db:verify` 无 checksum 不匹配。
- 取舍：真实库的 FTS 回填发生在 Store 构造时；`db:upgrade` 只负责建表，单独跑迁移后需启动一次应用或实例化 Store 才会回填历史会话。

## 6. 建议提交顺序

1. `fix(test): make workspace root test platform-neutral` → 重跑 quality。
2. `fix(ui): normalize workspaces response and update experience-review mock` → 全量 E2E。
3. `refactor: split project workspace UI/routes to restore complexity budget`。
4. `fix(security): revalidate session workspace in requestWorkspace` + 回归测试。
5. 再进入 P2.1/P2.2 的数据模型改造。

## 7. 本轮边界

- 已修改源码并完成 P1/P3/P2 三项：P1 `3d9fcad`、P3 `f506344`、P2 `408e173`，均已提交并推送到 `origin/maharness`。
- 远端 `maharness` 已由 `git ls-remote` 核对到 `408e173`，P1/P3 的早先连接重置已恢复。
- 全程只在 Windows 本机验证；按用户要求不再跟进 Linux 兼容或 Linux CI。
- 已跑完整服务端测试 1,657 项（1,655 通过 / 2 跳过 / 0 失败）；搜索、分页、项目选择、聊天布局 E2E 37/37；`check:quality`、`check:complexity` 通过。
- 未重跑完整 E2E；`bubble-menu.spec.ts` 的 `download.path: canceled` 属 Playwright 1.63 环境既存问题。
- 真实库 `web-agent/data/agent.db` 已执行到 schema 22，并回填 20 条搜索文档，`db:verify` 无 checksum 不匹配。
