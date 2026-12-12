# 更新日志

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)；版本号与 `web-agent/package.json` 一致。

## [Unreleased] - 2026-12-12

质量门禁恢复 + 项目身份/工作区收口。数据库 schema 升到 20；`present_view` 默认仍按 P0 保持 0 常驻，新增 `present_view.resident` 实验开关。

### Added

- `sessions.workspace_id`（schema v19）作为稳定的项目身份；`workspace` 保留为兼容绝对路径。迁移按项目路径与团队 `.tenants` 子目录回填。
- schema v20：合并等价 `workspaces.path`（分隔符/尾斜杠/大小写）并迁走会话引用，再建唯一索引；删除仍有会话的工作区默认 409，`force=1` 解绑后删除。
- schema v21：新增项目会话分页索引 `idx_sessions_tenant_workspace_updated(tenant_id, workspace_id, updated_at DESC)`，项目分页先按租户+工作区过滤；“全部工作区”继续使用 `idx_sessions_tenant`。
- schema v22：新增 FTS5 会话搜索索引 `session_search`（标题 + 可见消息）与一次性回填标记；中文按逐字空格规范化后用 `unicode61` 短语检索，支持租户隔离和可选工作区过滤，默认排除归档会话。
- 工作区显示名统一：登记名优先，团队 `.tenants` 回退父目录名；UI 入口统一改称“工作区”，完整路径只作为 `title`。
- 技能扫描 LRU（默认 32 个工作区）与 realpath/大小写去重；技能列表、lock、read 统一使用团队租户工作区。
- 技能导入配额：默认 2000 文件 / 20MB，可用 `MAHARNESS_SKILL_IMPORT_MAX_FILES` / `_BYTES` 覆盖；支持取消，超限 413、取消 499。
- 会话列表分页：`GET /api/sessions` 支持稳定游标 `cursor`（空串为首屏）与旧 `limit`/`offset` 兼容，返回真实首屏 `total`、`nextCursor`、`hasMore`；`cursor` 与 `offset` 互斥。新增 `GET /api/sessions/:id`；UI 首屏 50 条并支持“加载更多会话”，切换工作区后分页只在该工作区内进行。首屏自动定位到项目、点击项目历史会话或快速连续切换工作区时都会补拉/只接受最后一次项目分页，旧项目的加载更多结果不会追加到新列表。
- 会话全文搜索：侧栏新增会话内容搜索框（250ms 防抖、两字起查），服务端合并标题与可见消息命中，返回会话级结果和命中片段；会话/消息更新、删除、清空与首次回填都会同步 FTS 索引。
- 会话分页查询计划回归：EXPLAIN QUERY PLAN 断言项目分页/计数命中 `idx_sessions_tenant_workspace_updated`，“全部工作区”命中 `idx_sessions_tenant`；首屏 total 为真实 COUNT，后续 cursor 页不重复计数。
- `present_view.resident` / `PRESENT_VIEW_RESIDENT=1` 常驻实验开关（默认关闭），用于同口径 A/B；默认发现式行为不变。
- 技能导入安全回归（根目录/内部 symlink、重名与大小写冲突、缺 `SKILL.md`、remote 模式、文件数/字节配额）与工作区切换持久化测试。
- `GET /api/skills?workspaceId=` 的合法/未知项目回归；`POST /api/sessions` 持久化 `workspaceId`。

### Changed

- UI 项目会话过滤从 `session.workspace === project.path` 改为优先 `workspaceId`，修复团队 `.tenants` 路径下项目视图为空。
- 文件/git 入口的 `requestWorkspace` 优先按 `workspaceId` 解析项目，项目目录移动后旧会话仍可用。
- `/api/workspaces/switch` 改为 `config.setPersistent`，重启后保持；`GET /api/workspaces` 的 current 比较在 Windows 上大小写不敏感。
- 单测/质量门禁恢复：Linux 专属根路径用例平台无关化；复盘 E2E 的 `/api/workspaces` mock 返回 `[]`；12 个复杂度恶化文件拆回基线；`requestWorkspace` 统一复检危险根。
- 危险根判定集中到 `server/workspace-path.ts`，补齐 `LOCALAPPDATA` / `APPDATA`；登记、切换、列表与文件入口均先 `realpath` 再评估，根部 junction/symlink 按真实目录判定。
- 会话侧栏不再全量查询：`use-session-pagination` 管理首屏/加载更多，`session-bootstrap` 处理空库建会话与深链接单条补取；`api.ts` 的 HTTP 凭据与分页请求拆到 `http.ts` / `session-page-api.ts`。

### Fixed

- `App.loadAll` 对 `/api/workspaces` 非数组响应归一化，避免 `ProjectPicker` 调 `.filter` 崩页。
- `requestWorkspace` 对 `session.workspace` / `project.path` / fallback 统一 `assessWorkspaceRoot`，修复前入库的危险会话走文件 API 返回 400。
- `biome check` 的 18 个 error 级格式问题；格式化造成的行数膨胀通过拆 `FolderPicker` / `ProjectPicker` / `StatsView` / `api.ts` 消化。

### Known

- GenUI 247 token 双轮发现率 11/60（18.3%），严格 9/60（15.0%），低于 40%；常驻 A/B 结果见 `evals/reports/genui-discovery/2026-12-12-resident-on-30case.json` 与 ADR。
- 审阅类两轮 0/10，待 P3“文件工具结果自带 review 视图”。
- 本轮复跑的选定 E2E 为 32/32；全量 67 条套件未重跑，`bubble-menu.spec.ts` 的 `download.path: canceled` 已在 HEAD `2507c24` 复现，属 Playwright 1.63 环境既存问题。
- 常驻 A/B：8/30 发现、6/30 严格（20%）、无效视图 1/8（12.5%），未达 ≥12/30 与 ≤10% 门槛；ADR 已 rejected，默认保持发现式。
- Linux 结论仍待 GitHub Actions 复核；本机 Windows 已通过 1,649 项单测、47 项 UI 单测、typecheck、lint、复杂度与 `db:verify`。

## [0.2.0] - 2026-11-21

破坏性架构与语义收敛版本。API schema 升到 2，数据库 schema 升到 16；插件 API 仍为 3.0.0。

### Added

- `server/host/` 宿主服务边界：`container.ts` 统一装配，`ports.ts` 定义路由可见的窄接口，`adapters/` 是 server 访问 core 的唯一入口。
- `server/services/` 领域目录：society、organization、experience 归入明确模块。
- 社会任务 `capabilitySource`（explicit / legacy_heuristic）与 `teamMode`（auto / solo / team）。
- 社会快照改为 `observations[]` 观察指标，每项带公式、分子分母、样本量与 quality。
- 评价标准新增 `review.providerId` / `review.model`，复盘可使用独立 reviewer。
- `evals/experience-v2.ts` 与 `npm run eval:experience:v2`：7 条真实工具事实样本，按裁决一致率、证据有效率、建议可用率验收。
- 不可变迁移：`server/migrations/` 下 SQL 文件 + `manifest.json` checksum，`schema_migrations` 审计表。
- `npm run db:export` / `db:upgrade` / `db:verify` 数据库维护命令。
- ADR 0002–0005：host service 边界、社会观察指标、数据库 v16、Experience Review v2。
- `plan/api-contract-v2.md`：API v2 破坏性变更清单。

### Changed

- `server/services/society/` 拆出 `snapshot.ts`、`experiments.ts`、`institutions.ts`、`types.ts`；`server/services/organization/` 拆出 `projections.ts`；`server/experience.ts` 拆出 `services/experience/{facts,shared}` 与 `experience-error.ts`。
- 数据库最低支持版本为 v15；v14 及以下 fail-closed，必须先导出或恢复备份。
- 社会任务创建要求显式 `requiredCapabilities` 与 `needsWrite`，缺失返回 `400 TASK_CAPABILITIES_REQUIRED`。
- 复盘预算按完整复盘所需调整：fast 8,000、focused 14,000、multi 16,000 token（原 3,800 / 9,200 / 11,500 会在 JSON 未闭合时截断）。
- 复盘输出上限可借用总预算余量（最高 8,192 token），总预算仍是硬上限。
- 复盘输出被截断时自动以加倍输出上限重试一次，仍受总预算与 Provider `maxOutput` 约束。
- 社会协作关系分只由人工复核事件写入；调度入队和任务完成不再批量赋值。
- 体验复盘建议的 `category` 兼容字符串与单元素数组两种输入。

### Removed

- `Store.MIGRATIONS` 与 `server/migration-lock.ts`，由不可变迁移 manifest 取代。
- `SocialHealth.score` / `scoreKind` / `weights` 与 UI 的 `/100` 社会健康展示。

### Fixed

- `jsonText(undefined)` 返回 `undefined` 导致证据索引构建崩溃（`.length` of undefined）。
- 证据索引在缺少验收/回答时不再抛错。
- 复盘建议因 `category` 为数组被静默丢弃。

## 0.1.0 之后、0.2.0 之前（历史记录）

> 以下条目已在 0.2.0 发布前落地，保留作历史记录；本节不是待发布清单，
> 新的未发布条目请写在 `[0.2.0]` 之上的独立小节。

### Added

- 数据库 schema 版本化迁移（`PRAGMA user_version`）+ 启动备份/完整性校验/自动恢复（API-04）。
- HTTP API schema v1 契约登记与运行时校验（API-01）。
- 插件 manifest API 兼容范围与能力权限声明（SEC-04 / PL-01）。
- 确定性 eval 门禁与质量率阈值（QA-03）。
- SSRF 连接 pinning（SEC-02）、SSE 生命周期审计与配额（SEC-03 / API-03）。
- 长任务取消传播审计面 `/api/ready resources`（LR-05）。
- Provider 诊断端点与多协议探测（MD-06）。
- 文件缓存外部变更指纹（CT-06）。
- 可访问性 axe-core 门禁（UX-05）。
- 从零开发环境文档 `web-agent/docs/DEVELOPMENT.md`（DX-01）。
- 版本/迁移/兼容策略 `plan/release-policy-v1.md`（DX-03）。
- 部署模式 local/trusted/remote 与启动安全自检（API-02）。
- Windows 运维手册：安装、升级、恢复、数据目录、密钥异常、remote 暴露前置与回滚（API-08）。
- 供应链策略文档 `plan/supply-chain-policy-v1.md`：npm/技能包/插件三类对象的哈希锚定、升级与回滚路径（SEC-07）。
- 插件 SDK 公共边界：core/plugins 源码统一从 `kernel/plugin-sdk` 导入，新增依赖边界测试与 `npm run check:boundaries` / `check:quality`。
- 体验复盘支持 reasoning 模型的输出预算：reasoning token 计入总预算，输出上限可使用总预算余量；`experience-live` 支持 `EVAL_REASONING=1`。

### Changed

- 对话、个人事项与自动化共用 Run 执行链，返工关联原工作单并保留历史交付。
- 工作台聚焦个人事务；独立 AI 社会页面提供角色、分支、交付和异常观察，以及补充要求、停止、恢复、审批与返工。
- 普通任务支持预算缺省与未知价格，显式预算仍然生效；基础观察工具直接可用，其他工具按任务与阶段加载。
- 清理过时的规划文档与历史评测报告目录，文档引用统一指向现行开发与验收入口；重新生成插件锁，恢复 workbench 源码完整性校验。
- `OrganizationService` / `SocietyService` 注入可测试时钟；角色选择权重进入制度版本；`society` 政策常量与校验、角色选择评分、社会观察指标分别拆到 `server/services/society/{policy,selection,health}.ts`，宿主服务装配集中到 `server/host/container.ts`，热点路径复用单个 `OrganizationService`。

### Fixed

- 完成状态核对有效答复、必交产物与契约验收，缺项和失败保留可检查的部分成果。
- 契约产物按父任务与角色权限收窄写入，执行时复检路径；暂停、重启和恢复复用已确认副作用。
- 工具结果采用 8,000 字符内联边界，模型输出与上下文预算统一，调用用量去重并保留未知费用。
- CI 的 golden 回归改用 `evals/replay-v2-baseline.json`，与本地 `eval:ci` 使用同一基线，修复旧基线造成的假回归。

### Security

- body-parser、proxy-addr、qs、undici 与 DOMPurify 的安全修复已纳入依赖锁（SEC-07）。当前生产依赖审计与发布门禁见 `web-agent/evals/acceptance/optimization-closeout/summary.json`。
- 生产依赖审计清零：`exceljs` 的 `uuid` 固定到 11.1.1，`pptxgenjs` 的 `image-size` 固定到 2.1.0；前端将 `shadcn` CLI 移入 devDependencies。`npm audit --omit=dev` 在前后端均报告 0 漏洞。

## [0.1.0]

### Added

- 初始发布：薄内核 + 插件化 Agent + 网页面板 + 轨迹观测。
