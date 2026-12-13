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
- 已重跑完整 E2E 158 项：157 通过；唯一失败 `bubble-menu.spec.ts` 的 `download.path: canceled` 是 Playwright 1.63 / Windows 环境既存问题，与本轮改动无关。
- 真实库 `web-agent/data/agent.db` 截至 P2.4 已执行到 schema 23，并重建 20 条搜索文档，`db:verify` 无 checksum 不匹配。

## 8. 新候选（2026-12-13）

> P2.3/P2.4、P3.1–P3.3 已按顺序落地；证据与验证记录见 8.9。

### 8.0 落地状态（P1 + P2.1 + P2.2 + P2.3 + P2.4）

- P1 搜索结果上下文：搜索响应复用列表 SQL 返回 `lastMsg/lastRole`，结果点击携带完整 `hit.session`；侧栏缺失会话先 seed 插入，再同步项目范围；聊天时间线把折叠后的原始消息 id 映射到气泡锚点，打开后滚动并高亮命中消息。
- P1 时序修正：自动跟随搜索结果切项目时，`switchSessionScope(id, preserveActive)` 保留刚插入的 active 会话；显式切项目仍走原逻辑聚焦项目最新会话。否则分页刷新会把 active 会话丢掉，头部退回“新会话”。E2E 已锁定。
- P2.1 多词搜索：`buildSearchMatch` 先按空白切词，再逐词规范化，词项间用 `AND`；显式中英文引号保留整段短语，中文无空格仍按整段短语，最多 8 个词。
- P2.2 键盘与 a11y：搜索框改为 combobox/listbox 语义，支持上下键、Enter、Escape、`aria-activedescendant`；Tab 进入结果时不再立刻卸载浮层；hover 与键盘共用 activeIndex。
- P2.3 搜索范围：UI 默认跟随当前项目并传 `workspaceId`；结果浮层提供“全部项目/只搜当前项目”切换；归档会话默认包含并标“归档”，结果行显示项目名。服务端 `includeArchived` 默认仍为 false，旧客户端行为不变。
- P2.4 索引生命周期：schema v23 给 `session_search_state` 增加 `index_version`（当前规则版本 2）；启动时版本不匹配自动整轮重建；新增 `db:reindex-search`（含 FTS5 `integrity-check`）；`createSession`、标题更新、`addMessage`、`updateMessageContent` 的主表与索引写入收进同一事务。
- 真实库：升级前备份 `data/backups/agent-2026-12-13T02-17-15.db`（完整性 `ok` / schema 22），随后升到 schema 23，`db:reindex-search` 重建 20 条文档并 `integrity: ok`。
- 可维护性：`SessionSearch` 拆出 scope/keyboard/row 组件；`ChatThread` 拆出 `TimelineMarker`；`replay` 抽出 `flushBubble`；分页 hook 抽出 `mergeSession` / `loadNextSessionPage`。未使用 `--update-baseline`，复杂度门禁通过。
- 验证：`npm test` 1,662 项（1,660 通过 / 2 跳过 / 0 失败）；UI 单测 48/48；`npm run check:quality`、`check:complexity`、服务端与 UI typecheck、UI build 均通过；搜索 E2E 5/5；完整 E2E 158/159，唯一失败即上述 Playwright 下载环境问题。

### 8.1 P1 搜索结果打开后上下文丢失

- 证据：`SessionSearch.tsx` 点击结果只调用 `onPick(hit.sessionId)`，丢掉服务端已返回的 `messageId`；`App.selectSession` 只 `setActiveId`，没有把结果会话补进分页 `sessions`。临时 E2E 用“首屏没有的旧会话”命中搜索后，侧栏无选中项，头部显示“新会话”，项目名也丢失。
- 影响：搜索的核心场景就是找首屏 50 条之外的历史会话；现在虽然消息能加载，但导航上下文是错的，用户无法判断自己在哪个项目/会话。
- 动作：搜索结果向 App 传完整 hit；`selectSession` 遇到不在列表的 id 先 `sessionApi.get` 并插入；`useSessionScopeSync` 跟随补齐项目范围；`ChatThread` 按 `messageId` 滚动到命中消息并高亮。
- 验收：新增 E2E：搜索命中首屏外会话 → 头部标题/项目正确、侧栏 active 正确、打开后定位到命中消息。

### 8.2 P2 多词查询被当成“有序短语”

- 证据：`buildSearchMatch` 把整个查询规范化后包成一个 FTS5 短语。实测同一内容“项目管理和排期”：查询“项目 管理”有命中，查询“管理 项目”为 0 命中；英文多词同样受词序影响。
- 影响：用户输入多个关键词时召回不稳定，容易被误判为“没有结果”。
- 动作：按用户输入的空白先切词，再分别规范化；每个词生成一个短语，短语之间用 `AND` 组合。显式引号才保留整段短语；中文无空格查询仍按整段短语处理。补反向词序、英文多词和中文混合用例。
- 验收：`管理 项目` 能命中“项目管理和排期”；`项目 管理` 仍命中；结果数量与顺序有回归断言。

### 8.3 P2 搜索结果键盘不可达

- 证据：`SessionSearch.tsx` 只处理 Escape；输入框 `onBlur` 在 150ms 后关闭浮层。临时 E2E 按 Tab 后结果节点被卸载，无法用键盘进入选项；`role="option"` 也没有方向键/Enter 导航。
- 影响：键盘用户和无精确鼠标操作场景无法选择搜索结果；与项目已有 a11y E2E 基线不一致。
- 动作：按 combobox/listbox 语义补 `aria-activedescendant`、上下键移动、Enter 选择、Escape 关闭；浮层关闭改为显式 focus/blur 管理，避免 Tab 立刻卸载；补 axe 扫描。
- 验收：E2E 全键盘完成“输入→下移→回车打开”；axe 无 serious/critical。

### 8.4 P2 搜索范围与项目/归档状态不一致

- 证据：UI `searchSessions(query)` 不传 `workspaceId`，服务端虽然支持工作区过滤；接口默认 `archived = 0`，但侧栏有“归档”分组，归档会话无法被搜索到；结果也没有项目名，跨项目同名会话不可区分。
- 影响：用户在项目视图下搜索会看到其他项目结果；归档历史只能翻列表不能搜；结果缺少归属信息。
- 动作：默认跟随当前 `projectId`，提供“全部项目”切换；归档默认包含并在结果上标“归档”；结果行显示项目名。服务端 `includeArchived` 默认仍为 false，兼容旧客户端。
- 验收：项目内搜索只返回该项目；切换全部工作区后返回跨项目结果；归档开关行为有 E2E。

### 8.5 P2 FTS 索引生命周期与一致性

- 证据：`ensureSessionSearchIndex` 只检查 `session_search_state.id = 1`，状态表没有索引版本；以后改分词/过滤规则不会自动重建。`addMessage` 的 `messages` 插入与 FTS 写入、`updateMessageContent` 的正文更新与 FTS 写入并非始终在同一个事务里，异常中断可能留下“消息在、索引不在”的漂移；当前只有首次回填，没有校验/重建入口。
- 影响：搜索会静默漏结果，且难以发现；改索引规则后旧库继续用旧索引。
- 动作：状态表加 `index_version`，版本不匹配时重建；补 `db:reindex-search` 与 FTS `integrity-check`；消息/标题写入和索引写入收进同一事务。已在 v23 落地。
- 验收：升级索引版本自动重建；人为删一条 FTS 文档后 `db:reindex-search` 可修复；对账测试覆盖新增、更新、删除、清空。

### 8.6 P3 数据库体积与运行记录保留

- 证据：真实库 `agent.db` 24.07MB，`page_count=6161`、`freelist_count=3113`；复制后 `VACUUM` 降到 11.55MB，可回收 12.52MB。`dbstat` 显示 `run_model_inputs_v2` 约 5.66MB、`run_events_v2` 约 1.55MB；`run_events_v2`/`run_model_inputs_v2` 没有按时间清理策略，只有删除会话时级联删除。
- 影响：长期使用后备份、启动和数据库维护变慢；当前真实库已有一半空闲页。
- 动作：增加显式 `db:maintain`（VACUUM + integrity + 统计）和可配置的已完成 Run 事件/模型输入保留天数；不在聊天请求内自动 VACUUM。保留审计与最近 N 次运行，删除前先备份。
- 验收：维护命令可重复执行；保留策略有单测；真实库 VACUUM 后体积下降且 `integrity_check=ok`。

### 8.7 P3 会话列表 SQL 的双相关子查询与临时排序

- 证据：`session-query.ts` 的 `SESSION_SELECT` 对每个会话执行两次几乎相同的相关子查询（`lastMsg`、`lastRole`），`EXPLAIN QUERY PLAN` 显示 `CORRELATED SCALAR SUBQUERY 1/2` 和 `USE TEMP B-TREE FOR ORDER BY`。2,000 会话基准首屏约 1.25ms，当前数据量下不紧急。
- 影响：会话数继续增长后，首屏查询会线性放大；排序无法完全走索引。
- 动作：用一个 `LEFT JOIN`/窗口查询一次取出最后一条消息的 content+role；评估 `(tenant_id, workspace_id, pinned DESC, updated_at DESC, id DESC)` 复合索引是否能消掉临时排序；用现有 EXPLAIN 回归锁定。
- 验收：查询结果与现实现逐字段一致；EXPLAIN 不再出现两条重复子查询，目标查询不再 `USE TEMP B-TREE`；2k/10k 会话基准不退化。

### 8.8 P3 长会话消息全量加载

- 证据：`GET /api/sessions/:id/messages` 无分页，`listMessages` 执行 `SELECT *` 全量返回；UI `sessionApi.messages` 一次拉完整历史。1,000 条中等长度消息实测服务端读取约 7ms、JSON 约 533KB；当前真实库只有 14 条消息，所以不是本轮紧急项。
- 影响：超长会话的首屏网络、JSON 解析和 React 时间线构建会线性增长；内容可见性优化只能降低渲染，不能降低传输和内存。
- 动作：增加“最近 N 条 + 向上加载更早消息”的游标接口；保留当前全量接口兼容脚本/回放；ChatThread 支持 start 方向加载与滚动锚点。
- 验收：长会话首屏只请求一页；向上加载无重复/缺口；现有回放与 GenUI 用例不回归。
### 8.9 落地状态（P3.1 + P3.2 + P3.3，2026-12-13）

- P3.1 数据库维护：新增 `server/db-maintenance.ts`、`scripts/db-maintain.ts` 与 `npm run db:maintain`。默认 dry-run；`--apply` 先在线备份并校验，再删 completed run 的重明细，`--vacuum` 额外回收空闲页。默认保留 30 天、每会话最近 20 次运行；跳过 pending/running 恢复、checkpoint 引用、仍有活跃子运行的 parent 与已 `prunedAt` 的 run。`runs_v2` 审计行保留并写 `prunedAt`。删除会话补齐 `run_model_calls_v2`、`run_artifacts_v2`、`run_plugins_v2` 的级联清理。
- 真实库维护：预维护备份 `data/backups/agent-pre-p3-20261213-025803.db`（SHA256 与源库一致），命令备份 `data/backups/agent-maintain-2026-12-12T18-58-15-238Z.db`。`completedRuns=6`、`candidateRuns=0`（6 条都在每会话最近 20 次窗口内）；`25,235,456` → `12,132,352` bytes，`page_count 6161 → 2966`、`freelist_count 3107 → 0`，`integrity_check=ok`。
- P3.2 会话列表：新增 `010_v24_session_list_indexes.sql` 与 schema v24，删除旧 `idx_sessions_tenant`、`idx_sessions_tenant_workspace_updated`，改为 `(tenant_id, pinned DESC, updated_at DESC, id DESC)` 与带 `workspace_id` 的同构索引。`SESSION_SELECT` 移除 `lastMsg`/`lastRole` 两条相关子查询；仓储对当前页会话 id 用 `ROW_NUMBER() OVER (PARTITION BY session_id ...)` 批量补水。新库建表缺 `sessions.pinned` 时，在应用迁移前补列。
- 真实库 v24：升级后 `integrity_check=ok`；`sessions` 索引为 `idx_sessions_tenant_order`、`idx_sessions_tenant_workspace_order`。查询计划：全部项目 `SEARCH s USING INDEX idx_sessions_tenant_order (tenant_id=?)`，项目视图走 `idx_sessions_tenant_workspace_order`，计数走 covering index，均无 `TEMP B-TREE` 与相关子查询。合成基准（30 次 p50）：2,000 会话首屏 `0.766ms` / 游标页 `0.788ms`；10,000 会话 `0.737ms` / `0.742ms`。
- P3.3 消息分页：`GET /api/sessions/:id/messages` 保持无参数时返回旧数组；带 `limit`/`before` 时返回 `{ messages, hasMore, nextCursor, totalCost }`，`limit` 默认 200、上限 500，非法游标 400。游标为 base64url `{v:1,t,r}`（created_at + rowid）；页首不是 user 时向前补到该轮 user，且把 `tool` 行纳入分页，避免工具卡与 assistant 气泡被切页。UI 首屏只取一页；`useMessagePage` 向上加载并保持滚动锚点；搜索结果命中首屏外时才回退旧全量接口。
- 验证：`npm test` 1,667 项（1,665 通过 / 2 跳过 / 0 失败）；UI 单测 48/48；`npm run check:quality`、`check:complexity`、服务端与 UI typecheck、UI build 均通过；新增消息分页 E2E 通过。
- E2E 适配：首屏改为 `GET /messages?limit=200` 后，旧 mock 的 `**/api/sessions/*/messages` 不再匹配查询串，统一改为 `.../messages*`；`chat-layout` 29/29 通过。全量 Playwright 159/160，唯一失败仍是既有 `bubble-menu.spec.ts:624` 的 `download.path: canceled`（单独重跑同样失败，属于 Playwright 1.63/Windows 的 blob 下载环境问题，与本轮分页逻辑无关）。
- 真实服务冒烟：临时以 `PORT=3311` 启动真实库服务，`/api/health` 返回 200；会话列表正常；`/api/sessions/:id/messages?limit=2` 返回 `{messages, hasMore, nextCursor, totalCost}`，随后已停止进程。真实库维护后复核：12,148,736 bytes、`page_count=2966`、`freelist=0`、`completedRuns=6`、`candidateRuns=0`，`integrity_check` 与 FTS `session_search` 完整性均为 ok。

### 8.10 后续批次：长会话样本、Trace 导出与维护报告（2026-12-13）

- P1 长会话样本：`db.spec.ts` 新增 1,000 条消息、250 轮工具调用回归，按 `limit=200` 逐页向前翻完，断言 5 页拼接与完整时间线逐 id 一致、无重复缺口、每页从 user 开始；`message-pagination.spec.ts` 新增 600 条消息三页 E2E，连续两次向上加载，验证锚点 y 位移 <120px、气泡各 300 个、游标依次为 `cursor-400`/`cursor-200`。
- P1 基准：临时合成 5,000 条消息、1,250 轮（含 tool 行），首屏 200 条 p50 `2.277ms`、p95 `2.464ms`，首屏 JSON `44,443` bytes；25 页向前翻完 `59.5ms`，5,000 条 id 全部唯一。样本为临时库，未污染真实 `data/agent.db`。
- P2 Trace 导出：根因不是应用撤销 Blob URL，而是 Playwright 1.63 的 headless shell 在 Windows 上会取消所有 Blob 下载；最小复现中 `download.path()`、`createReadStream()`、`saveAs()` 均为 `canceled`。把 JSONL 语义抽到 `ui/src/trace-export.ts` 并用 `trace-export.spec.ts` 覆盖内容；E2E 只断言下载事件与文件名，不再依赖 `download.path()`。bubble-menu 目标用例由失败转为通过。
- P3 维护报告：`db:maintain` 新增 `--report <path>` 与 `--quiet`，报告包含 `ok`、`generatedAt`、`durationMs` 与原有体积/计划/清理字段；目录不存在时自动创建，适合 Windows 计划任务落盘审计。新增 CLI 子进程测试，验证安静模式无 stdout 且报告可解析。真实库 dry-run 报告：`12,148,736` bytes、`completedRuns=6`、`candidateRuns=0`、`85ms`。
- 当前验证：`npm test` 1,669 项（1,667 通过 / 2 跳过 / 0 失败）；UI 单测 50/50；`npm run check:quality`（lint/typecheck/boundaries/complexity/framework/contracts/coverage）全部通过；UI build 通过；全量 Playwright 161/161（新增 600 条分页用例，bubble-menu 下载用例已转绿）。

### 8.11 后续批次：删除清理、孤儿巡检、基准固化与 Windows 定期任务（2026-12-13）

- P1 会话删除补齐：`deleteSessions` 在原有运行明细清理之外，新增删除 `approval_requests` 与 `scheduled_recovery_jobs_v3`（两者均有 `session_id`）；`automation_occurrences_v3` 保留原 `run_id`，让自动化历史继续通过 `runMissing` 标记已删除的运行，同时由 P2 巡检作为“仅提示”项报告；`organization_contracts_v1` 历史合同不删除。回归用例同时断言审批/恢复任务清零、自动化记录保留且原 `run_id` 不变。
- P2 孤儿巡检：`db-maintenance.ts` 新增只读 `auditOrphans`，报告字段 `orphans.actionable`（审批、恢复任务）与 `orphans.informational`（自动化 run 引用、组织合同 run 引用）。`db:maintain` 的 JSON 报告直接携带该字段；维护命令不自动删除“仅提示”的审计引用。
- 真实库基线：`data/agent.db` 当前 `12,161,024` bytes、`completedRuns=6`、`candidateRuns=0`；`actionable=0/0`，`informational=0/3`（3 条均为 delivered 历史合同的悬空 run 引用，按审计保留）。本轮只做 dry-run，未对真实库执行 `--apply`。
- P3 基准固化：新增 `scripts/bench-messages.ts` 与 `npm run bench:messages`，默认在系统临时目录建 5,000 条消息（1,250 轮、含 tool 行），测首屏 p50/p95、首屏 JSON 字节、25 页翻完耗时和 id 唯一性，结束后清理临时库。本机实测：seed `4,939.7ms`、首屏 p50 `2.051ms` / p95 `2.405ms`、首屏 JSON `60,155` bytes、25 页 `60.727ms`、`5,000/5,000` 唯一；内容长度与上一轮临时样本不同，绝对值只作同脚本回归对照。
- P4 Windows 定期任务：新增 `scripts/register-db-maintenance.ps1`，默认只打印任务名、时间、工作目录、数据库、保留策略、报告路径与等价命令；显式 `-Apply` 才调用 `Register-ScheduledTask`。任务以当前用户交互登录身份运行，默认每日 03:30，执行 `db:maintain --apply --report data/backups/maintain-latest.json --quiet`；默认不注册任何系统任务。脚本解析稳定 `node.exe` 时跳过 `sandbox_runtime`，避免把会话级路径写进计划任务。本机执行了预览、PowerShell 语法检查与 `-Apply -WhatIf`（注册前后任务数均为 0），未创建系统任务。
- 验证：`npm test` 1,670 项（1,668 通过 / 2 跳过 / 0 失败）；维护测试 5/5、自动化测试 36/36；UI 单测 50/50；`npm run check:quality`（lint/typecheck/boundaries/complexity/framework/contracts/coverage）全部通过；UI build 通过；`bench:messages` 通过；计划任务脚本语法检查通过。
- 边界：本轮无 UI 代码改动，未重跑 Playwright；删除会话的数据库路径由服务端单测与自动化历史用例覆盖。框架审计把 `server/db-maintenance.ts` 加入 schema 兼容读者集合，因为它只读 `organization_contracts_v1` 做孤儿巡检，不属于领域读写代码。
- 提交：`19c415f feat(db): close session cleanup and schedule maintenance` 已更新到 `origin/maharness`。本机 `git push` 的 GitHub HTTPS 直连被重置，改用 Git Data API 创建同一 tree/commit 并快进 ref；远端 `maharness` HEAD 与本地提交 SHA 一致。

### 8.12 后续批次：代码精简（P1-P4，2026-12-13）

- P1 运行明细清删统一：新增 `server/store/sqlite/schema-maintenance.ts`，集中导出 13 张 `RUN_DETAIL_TABLES`、`tableExists` 与 `deleteRunDetailRows`。`db-maintenance.ts` 的 `applyRunMaintenance` 与会话删除 `sessions.ts` 都改走同一 helper，按 400 一批删除，reservation 表同时按 `run_id`/`parent_id` 清理；`automation_occurrences_v3` 仍保留原 `run_id`，让自动化历史用 `runMissing` 表示运行已删。新增“统一表清单覆盖 13 张表”的内存库测试。
- P2 SettingsView 拆分：原 1,024 行文件拆为 `SettingsView.tsx`（515 行）+ `SettingsRulesSection.tsx` + `SettingsSecuritySection.tsx`。首次拆分后复杂度门禁指出两个新 Section 仍是单函数 333/175 行；继续把规则区拆为 `settings-rules/` 下的文件编辑 hook、策略草稿/动作 hook、`RuleFileCard`、`RulePolicyCard`（各自再拆字段/行/预览/底部按钮），安全区拆为绑定、租户、变更授权、凭据、辅助状态与告警子组件。最终 `SettingsRulesSection` 主函数 60 行、安全区各函数均低于 60 行，未修改复杂度基线。
- P3 App 会话动作 hook：新增 `ui/src/hooks/use-session-actions.ts`，把新建、删除、归档、置顶、批量删除、批量归档、重命名、切模式从 `App.tsx` 移出，并按生命周期/排序/批量/模式拆成小 hook；`refreshSessionPage` 进入依赖数组，修掉归档、置顶、批量归档、重命名原先空依赖的旧闭包风险。
- P3 纠错：第一次抽取时漏掉新建会话后的 `writeViewLocation('chat', s.id)`，审查 diff 时发现并补回；最终行为与原实现一致。该条保留在案，避免以后机械抽 hook 时再次漏掉 URL/导航副作用。
- P4 run-store 解析收口：`searchHistory` 不再对同一 `row.message` 连续 `JSON.parse` 三次；解析逻辑移到 `server/run/history-search.ts` 的 `toHistorySearchHit`，一次解析后复用 `content`/`truncated`。新增 `run-history-search.spec.ts` 覆盖 4,001 字符截断与短内容不截断。
- 复杂度门禁过程：首轮 `check:complexity` 报 4 个文件（run-store 行数恶化、Rules 333 行、Security 175 行、session-actions 148 行）；通过上述二次拆分后，最终 `check:complexity` 通过，run-store 文件回落到 592 行。
- 验证：`npm test` 1,673 项（1,671 通过 / 2 跳过 / 0 失败）；UI 单测 50/50；UI build 通过；`npm run check:quality`（lint/typecheck/boundaries/complexity/framework/contracts/coverage）全部通过；`settings-layout.spec.ts` 30/30 通过（含规则正文切换与 390/900/1440 可访问性）。
- 边界：本轮只针对 Windows 本机开发与验证，未引入 Linux 路径/CI；P5（MCP/db 架构级拆分）仍未启动。
- P5 方案已单独成文：`plan/p5-mcp-db-split-2026-12-13.md`（待评审，未开工）。