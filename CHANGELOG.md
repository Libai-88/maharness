# 更新日志

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)；版本号与 `web-agent/package.json` 一致。

## [Unreleased] - 2026-12-10

生成式 UI P2.1 阶段进展。数据库 schema 升到 17；`present_view` 仍按 P0 保持 0 常驻。

### Added

- `present_view` 单工具与 8 个 recipe（dashboard/compare/timeline/review/chart/sources/plan/form），服务端校验、source 回读与 `tool_result.view` SSE。
- `messages.view_json`（schema v17）持久化与刷新/回放；聊天内 GenUI 懒加载、Tabs、表格排序/筛选/勾选、文件树折叠与 prompt/open/copy/export 动作。
- 30 条 `GENUI_DISCOVERY_CASES` 与 `npm run eval:genui:discovery` live runner；报告含 `completed`、`discoveredCompleted`、`strictDiscoveryRate` 与 `--label`。
- 内置浏览器 12 项验收（8 正常 + 6 损坏 fixture、交互、390px、axe）通过；这是手工/脚本验收，不是 CI Playwright e2e。

### Changed

- `present_view` 模型面从 473 token 压到 247 token，测试守住 ≤250。
- 数据库 schema 从 16 升到 17，迁移 `server/migrations/003_v17_view.sql`。

### Fixed

- `manage_tools` 显式启用的 `onDemand` 工具在下一轮刷新时丢失，导致“工具不存在: present_view”。
- 发现率评测 run 强制 `authorization.readOnly: true`，避免评测写文件。

### Known

- 247 token 双轮发现率 11/60（18.3%），严格 9/60（15.0%），低于 40%；旧 473 token 为 8/30（26.7%）。压缩没有带来提升，P0 不自动改常驻，决策见 `plan/genui-tool-surface-adr.md`。
- 审阅类两轮 0/10，待 P3“文件工具结果自带 review 视图”；CI Playwright e2e 仍未新增。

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
