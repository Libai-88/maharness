# P5 方案：MCP 客户端与 Store 启动层架构拆分（2026-12-13）

> 状态：P5.1-P5.4 已完成并本地验证；待统一推送。  
> 范围：仅 Windows 本机开发与验证，不引入 Linux 路径/CI。  
> 证据基线：`maharness` 分支 HEAD `4482c2c`（P5.4 后），工作区仅余本文档变更。  
> 关联复盘：`plan/optimization-review-2026-12-12.md` 8.12；P1-P4 已完成。

## 1. 结论先行

P5 值得做，但只做两块真正降低复杂度的拆分：

1. **MCP 客户端**：`core/mcp/index.ts` 2,105 行，其中 `onLoad` 单函数 933 行、复杂度 27，把配置、OAuth、采样、连接、12 个管理工具、persona 和可选 RPC 端点全塞在一个闭包里。任何小改动都要在 933 行作用域里找状态。
2. **Store 启动层**：`server/db.ts` 1,420 行，最差函数 115 行、复杂度 25；启动、迁移、基线 schema、备份恢复与 800 多行门面混在一起。门面本身是 ADR 0007 有意保留的薄层，**不拆**；只把启动/迁移/备份这类有独立生命周期的代码移出去。

不做的事同样重要：**不为了 400 行门禁把 `Store` 的薄门面拆成多个类**。那会把 30 多个调用方和一层简单委托变成多层间接，收益低、回归面大。

预期结果：

| 指标 | 当前（P5 前） | P5 后目标 | P5 后实测 |
| --- | --- | --- | --- |
| `core/mcp/index.ts` | 2,105 行 | ≤ 120 行（入口 + 兼容 re-export） | 59 行 |
| `core/mcp/index.ts` 最差函数 | 933 行 / 复杂度 27 | 单函数 ≤ 60 行、复杂度 ≤ 15 | `onLoad` 3 行 |
| `server/db.ts` | 1,420 行 | ≤ 1,050 行（保留门面） | 1,047 行 |
| `server/db.ts` 最差函数 | 115 行 / 复杂度 25 | 单函数 ≤ 60 行、复杂度 ≤ 15 | 旧 115 行函数已迁出；新文件最差函数经拆分后过门禁 |
| 新增模块 | — | 每个文件 ≤ 400 行，无新增复杂度基线 | `bootstrap.ts` 282 行、`backup.ts` 130 行、`baseline-schema.ts` 75 行，全部达标 |

## 2. 证据

### 2.1 代码体量与集中度

- `core/mcp/index.ts`：2,105 行，`onLoad` 933 行 / 复杂度 27，是当前全仓最差函数。
- `server/db.ts`：1,420 行；复杂度基线记录 1,446 行、最差函数 115 行 / 复杂度 25（当前已比基线低 26 行）。
- `core/mcp/index.ts` 内部已经能看出清晰分段：
  - 1-149：协议常量、`ServerCfg`、`BearerAuthConfig`、`McpCallLimiter`；
  - 150-415：env 白名单、HTTP 头、审批门、私网/SSRF 校验；
  - 416-511：连接/资源/prompt 接口、`ServerStatus`、`PendingEntry`、Windows cmd 引号与 spawn plan；
  - 512-789：`StdioConnection`；
  - 790-1001：`HttpConnection`；
  - 1002-1093：sanitize、分页、内容转文本、sampling 参数、工具过滤与元数据；
  - 1095-1164：`wrapMcpTool`；
  - 1168-2105：插件 `onLoad` 生命周期与 12 个 `mcp_*` 管理工具。
- `server/db.ts` 的分段：
  - 68-115：构造函数、SQLite 打开、WAL、迁移、仓储装配；
  - 150-299：迁移入口与基线 schema；
  - 301-414：启动备份、完整性校验、损坏恢复、备份列表；
  - 416-541：列级幂等迁移；
  - 550-642：provider 密钥解密/加密/keyBroken 状态；
  - 644-1420：`Store` 门面（大量单行委托）。
- `server/db.ts` 顶部注释已写明“SQL 已搬到 `server/store/sqlite/*`，Store 只做装配与门面（ADR 0007）”。P5 应顺着这个既定方向，而不是另起一套。

### 2.2 测试保护

- MCP 测试 8 个 spec，合计 1,192 行：
  - `security.spec.ts` 410 行（SSRF、env、审批、spawn 等安全面）；
  - `oauth.spec.ts` 192 行；
  - `resources.spec.ts` 134 行；
  - `health.spec.ts` 120 行；
  - `registry-install.spec.ts` 101 行；
  - `server.spec.ts` 97 行；
  - `registry.spec.ts` 73 行；
  - `sampling.spec.ts` 65 行。
- `server/tests/db.spec.ts` 1,089 行，覆盖新库、历史库、版本过高、迁移 checksum、列迁移、备份轮转、损坏恢复、密钥加密/无主密钥/解密失败等。
- 最近一次全量验证：`npm test` 1,673 项（1,671 通过 / 2 跳过 / 0 失败），`check:quality` 全通过。P5 的验收必须保持这条基线，不允许用“重构所以测试少跑”解释。

### 2.3 现有模块化基础

- `core/mcp/` 已有 `health.ts`（101 行）、`oauth.ts`（199 行）、`registry.ts`（140 行）、`server.ts`（66 行），说明按职责拆文件已经是项目既定风格。
- `server/store/sqlite/` 已有 provider/model/session/tenant 仓储和 `schema-maintenance.ts`，说明 DB 侧应继续在 `store/sqlite/` 内收口，而不是新建平行的 store 层。
- `core/mcp/registry.ts` 只 `import type { ServerCfg } from './index'`；拆分后应改为从 `protocol.ts` 取类型，避免类型反向依赖入口。
- MCP 测试目前多处从 `../index` 导入，拆分时必须保留桶文件兼容，或同阶段把测试改成直接导入新模块。

## 3. 目标结构

### 3.1 MCP

```text
core/mcp/
  index.ts                 # 默认插件入口 + 兼容 re-export（≤120 行）
  protocol.ts              # 协议常量、ServerCfg、连接/资源/prompt/状态类型
  limits.ts                # McpCallLimiter
  security.ts              # env 白名单、HTTP 头、审批门、SSRF/私网校验
  spawn.ts                 # Windows cmd 引号、taskkill 参数、spawn plan
  stdio-connection.ts      # StdioConnection
  http-connection.ts       # HttpConnection（stateless HTTP + OAuth 刷新）
  tool-adapter.ts          # sanitize/listAllPages/contentToText/sampling/filter/metadata/wrapMcpTool
  runtime-types.ts         # 管理工具依赖的 McpRuntimeHost 接口，避免 runtime ↔ admin 循环
  runtime.ts               # 连接表、限流/熔断、OAuth client、采样、刷新、注册/卸载
  admin/
    read-tools.ts          # mcp_status / resources_list / resource_read / prompts_list / prompt_get
    manage-tools.ts        # mcp_reconnect / oauth_* / registry_*
  server-endpoint.ts       # 可选 /api/plugins/mcp/rpc 端点
  health.ts                # 既有熔断器
  oauth.ts                 # 既有 OAuth client
  registry.ts              # 既有 registry
  server.ts                # 既有 JSON-RPC server handler
```

依赖方向必须单向：

```text
protocol
  ├─ security
  ├─ spawn
  ├─ limits
  └─ health
       ↓
stdio-connection / http-connection / tool-adapter
       ↓
runtime-types ← admin/*
       ↓
runtime
       ↓
index
```

不允许 `protocol/security/spawn/connection/tool-adapter` 反向 import `index.ts` 或 `runtime.ts`。`admin/*` 只依赖 `runtime-types.ts` 的接口，由 `runtime.ts` 注入实现。

### 3.2 DB

```text
server/db.ts                         # Store 装配 + 门面 + 兼容 static（≤1,050 行）
server/store/sqlite/
  bootstrap.ts                       # open/migrate/baseline/列级迁移（≤400 行）
  baseline-schema.ts                 # 基线建表 SQL 常量（≤250 行）
  backup.ts                          # autoMaintain/listBackups/备份轮转（≤200 行）
  provider-key-vault.ts              # 可选 P5.5：密钥解密/加密/keyBroken 状态
  models.ts / providers.ts / sessions.ts / tenants.ts / schema-maintenance.ts  # 既有
```

`server/db.ts` 继续保留：

- `export * from './db-schema'`；
- `Store` 构造函数与仓储装配；
- `Store.DB_SCHEMA_VERSION` / `Store.BACKUP_KEEP` / `Store.autoMaintain` / `Store.listBackups` 的兼容静态入口；
- 全部现有 `Store` 公共方法与属性形状。

## 4. 分阶段实施

### P5.1 MCP 协议、安全与 spawn 基础层（优先级最高，先做）

**动作**

- 新建 `protocol.ts`：迁移 `MCP_PROTOCOL_VERSION`、`ServerCfg`、`BearerAuthConfig`、`McpToolDef`、`McpResource`、`McpPrompt`、`McpCallResult`、`McpConnection`、`ServerStatus`、`PendingEntry`。
- 新建 `security.ts`：迁移 `ENV_ALLOWLIST`、`buildSpawnEnv`、`buildHttpHeaders`、`assessApprovalGate`、私网/SSRF 校验、`assertSafeMcpUrl`、`resolveSafeMcpTarget`。
- 新建 `spawn.ts`：迁移 `taskkillArgs`、`quoteCmdArg`、`buildSpawnPlan` 及其类型。
- 新建 `limits.ts`：迁移 `McpCallLimiter`。
- `index.ts` 只加 re-export，保持现有 `../index` 导入不破；`registry.ts` 的 `ServerCfg` 改为从 `protocol.ts` 类型导入。
- 测试从 `../index` 改为直接导入新模块，锁住模块边界；`index.ts` 的 re-export 保留给插件加载器和外部调用方。

**验收**

- `core/mcp/tests/security.spec.ts` 410 行全通过，特别是 SSRF/私网、env 白名单、审批默认值、Windows `.cmd` spawn plan。
- `core/mcp/tests/oauth.spec.ts`、`server.spec.ts` 通过。
- `npm run typecheck`、`npm run check:boundaries` 通过。
- 新增文件均 ≤400 行，单函数 ≤60 行；`index.ts` 行数净减少，不新增逻辑。
- diff 以移动为主，除 import/export 路径外不改逻辑。

**风险**

- `security.spec.ts` 的导入面较大，桶文件必须先保留；不要在同一提交里既搬家又改安全逻辑。
- `buildSpawnPlan` 有 Windows 专属分支；本轮只在 Windows 跑，不引入 Linux 断言。

### P5.2 MCP 传输层与工具适配层

**动作**

- 新建 `stdio-connection.ts`：迁移 `StdioConnection` 及其 JSON-RPC 读写、pending、initialize、tools/resources/prompts、close。
- 新建 `http-connection.ts`：迁移 `HttpConnection`、stateless HTTP、OAuth 刷新、`pinnedFetch`。
- 新建 `tool-adapter.ts`：迁移 `sanitize`、`listAllPages`、`contentToText`、`normalizeSamplingParams`、`filterMcpToolsByAllowlist`、`mcpToolMetadata`、`wrapMcpTool`。
- `index.ts` 继续 re-export 兼容符号；测试改为直接导入 `stdio-connection` / `http-connection` / `tool-adapter`。

**验收**

- `health.spec.ts`（`wrapMcpTool` + 熔断）、`resources.spec.ts`（HTTP 资源）、`sampling.spec.ts`（stdio sampling）、`oauth.spec.ts`（HTTP 头/OAuth）全通过。
- `security.spec.ts` 再跑一次，确认搬家未改变 URL/审批语义。
- `npm run check:complexity -- --report` 不新增超标文件；`index.ts` 行数明显下降，但暂不要求达到 400 行。
- Windows 下 stdio 子进程启动/关闭、`taskkill` 参数、`.cmd` 包装 smoke 通过。

**风险**

- `StdioConnection`/`HttpConnection` 依赖协议常量与 `ServerCfg`；必须先完成 P5.1，避免循环依赖。
- `HttpConnection` 的 OAuth 刷新和 `pinnedFetch` 是安全敏感路径；只移动，不改重试/超时/证书校验。
- 测试里对 `../index` 的导入若一次性全改，diff 会变大；可在本阶段按文件逐个改，保持每个测试仍可独立运行。

### P5.3 MCP 运行时与管理工具（MCP 的收口阶段）

**动作**

- 新建 `runtime-types.ts`：定义 `McpRuntimeHost`，暴露管理工具需要的只读能力：
  - `servers`、`statusSnapshot()`、`entries(server?)`、`connection(name)`；
  - `guarded(name, cfg, fn)`、`refresh(name, cfg, reconnect?)`；
  - `oauthClientFor(name, cfg)`、`limiterFor`/`breakerFor` 的必要视图；
  - `admin` 模块接收 `PluginContext` 与 `McpRuntimeHost` 两个参数，不反向 import `runtime.ts`。
- 新建 `runtime.ts`：把 `onLoad` 的状态与生命周期收进 `McpRuntime`：
  - 配置读取、连接表、工具注销表、限流器/熔断器/OAuth client 表；
  - `start()`：初始连接循环、失败回收、`ctx.effect` 卸载清理；
  - `refreshServer()`：连接复用、initialize、`onListChanged`、工具 diff 注册/注销；
  - `samplingHandler`、`rootsProvider`、`statusSnapshot`、`guarded`；
  - `registerAdminTools()` 调用 `admin/read-tools.ts` 与 `admin/manage-tools.ts`；
  - `registerPersona()`、`registerServerEndpoint()`。
- 新建 `admin/read-tools.ts`：`mcp_status`、`mcp_resources_list`、`mcp_resource_read`、`mcp_prompts_list`、`mcp_prompt_get`。
- 新建 `admin/manage-tools.ts`：`mcp_reconnect`、`mcp_oauth_login`、`mcp_oauth_complete`、`mcp_oauth_status`、`mcp_oauth_logout`、`mcp_registry_search`、`mcp_registry_install`。
- 新建 `server-endpoint.ts`：可选 `/api/plugins/mcp/rpc` 端点，保持现有 allowlist、Trace step、ToolContext 语义。
- `index.ts` 最终只保留默认插件对象（`onLoad` 委托 `McpRuntime`）和兼容 re-export。

**验收**

- 12 个 `mcp_*` 工具名称、参数 schema、`approval` 默认值、`contentTrust`、`outputSchema` 全部不变；`mcp_status` 的 `count/servers` 形状不变。
- `mcp-rules` persona 的 id、priority、正文不变。
- 插件加载/卸载：连接全部关闭、工具全部注销、限流/熔断/OAuth 表清空；`ctx.effect` 清理可重复执行。
- `reconnect`、OAuth 登录/完成/状态/登出、registry 搜索/安装各至少一条现有测试或新增 smoke。
- `core/mcp/index.ts` ≤120 行，`onLoad` ≤60 行；`check:complexity` 不再出现 933 行/复杂度 27 的条目。
- `npm run check:quality` 全通过。

**风险**

- 这是 MCP 风险最高的一步：`onLoad` 的闭包状态多，抽类时最容易漏掉 `connections`、`toolUnregisters`、`oauthClients` 的清理或 `onListChanged` 回调。
- 管理工具注册顺序、工具名、审批默认值不能变；不要“顺手统一”参数或错误文案。
- `ctx.register` 的卸载作用域与 `ctx.effect` 的清理顺序要保持；新增测试必须真的加载/卸载一次插件，而不只测纯函数。
- 如果 P5.3 出现无法快速定位的行为差异，保留 P5.1/P5.2 的提交，单独回滚 P5.3，不倒退前两层。

### P5.4 DB 启动、迁移与备份层

**动作**

- 新建 `bootstrap.ts`：
  - `DB_SCHEMA_VERSION` 常量；
  - `openStoreDatabase(dbFile)`：`new Database` + WAL；
  - `migrateDatabase(db, dbFile, opts)`：版本过高拒绝、空库/历史库基线、`applyMigrations`、checksum 校验、`ensureSessionOrderingColumns`、`applyColumnMigrations`；
  - 失败时关闭连接的现有行为保持在 `Store` 构造函数或 bootstrap 的明确边界内。
- 新建 `baseline-schema.ts`：把 `createBaselineSchema` 的 SQL 原样搬为常量/函数；不改表、不改索引、不改顺序。
- 新建 `backup.ts`：
  - `autoMaintain(dbFile)`：启动备份、WAL/SHM 复制、轮转、完整性校验、损坏恢复；
  - `listBackups(dbFile)`；
  - `BACKUP_KEEP` 常量。
- `server/db.ts`：
  - 构造函数改为 `openStoreDatabase` + `migrateDatabase`；
  - 删除已迁出的私有方法；
  - `Store.DB_SCHEMA_VERSION`、`Store.BACKUP_KEEP`、`Store.autoMaintain`、`Store.listBackups` 保留为兼容静态入口，内部委托新模块；
  - `export * from './db-schema'` 和全部公共方法形状不变。

**验收**

- `server/tests/db.spec.ts` 1,089 行全通过，重点覆盖：
  - 新库建到 v24；
  - 历史无版本库补齐基线并推进到 v24；
  - `user_version` 高于程序支持时拒绝打开；
  - 迁移 checksum 被改动时拒绝；
  - `pinned`/`protocol`/`reasoning`/`task_verification`/`run_id` 等列级迁移；
  - 启动备份、7 份轮转、损坏库从最近备份恢复；
  - 加密密钥、无主密钥透传、解密失败 `keyBroken` 与 `keyStatus()`。
- 真实库只做临时副本 smoke：复制 `data/agent.db` 到临时目录，打开、migrate、`integrity_check`、列会话、关闭；不碰真实库。
- `server/db.ts` ≤1,050 行，最差函数 ≤60 行、复杂度 ≤15；新增文件 ≤400 行。
- `check:complexity` 通过，`server/db.ts` 基线只下调不上调。
- 不修改任何 `server/migrations/*.sql`、manifest、schema 版本号；本轮没有数据迁移。

**风险**

- 数据完整性风险最高：迁移顺序、基线 SQL、checksum 语义、备份在迁移之前的调用顺序都不能变。
- Windows 路径/文件句柄：`autoMaintain` 的 `\` 分隔、备份文件复制、损坏库关闭连接逻辑必须原样保留。
- `Store.autoMaintain` 在 `server/index.ts:358` 启动时调用，`Store.listBackups` 在管理端点调用；静态入口不能删。
- 如果迁移相关测试出现失败，先回滚 P5.4，不尝试在拆分中“顺手修迁移”。

### P5.5（可选）DB provider 密钥状态收口

只有在 P5.4 干净通过、且 `db.ts` 仍因密钥逻辑显得混杂时再做。

**动作**

- 新建 `provider-key-vault.ts`，迁移 `decryptKey`、`encryptKey`、`withKeyState`、`isKeyBroken`、`keyStatus` 的内存状态与警告去重。
- `Store` 组合 `ProviderKeyVault`，providerRepo 的 `decrypt/encrypt/withKeyState/forget` 回调委托给它；公共方法 `isKeyBroken`/`keyStatus` 保持签名。
- `keyStatus` 所需的 `listProviders()` 通过回调注入，避免 vault 反向依赖 Store。

**验收**

- `db.spec.ts` 的密钥相关用例全通过；`hasMasterKey`、`hasCiphertext`、`broken` 口径不变。
- `db.ts` 再减约 60-80 行；无新增复杂度超标。

**默认建议**：P5.5 暂不做。它不是当前主要复杂度来源，密钥路径又敏感；除非 P5.4 后评审认为 `db.ts` 仍然难读，否则留到后续。

### P5.6 明确不做：DB 门面按域拆分

- `Store` 的 800 多行里大量是 `return this.providerRepo.xxx()` / `return this.sessionRepo.xxx()` 的单行委托。
- 调用方遍布 `server/index.ts`、`server/automations.ts`、`server/experience.ts`、`server/scheduler.ts`、`server/security-policy.ts`、`scripts/*`、`evals/*`、`kernel/tests/*`。
- 把门面拆成多个类，要么改调用方 API，要么在 `Store` 里再加一层转发；前者回归面大，后者只是把行数搬家。
- 结论：**P5 不拆门面**。如果未来 `db.ts` 因新领域逻辑重新膨胀，再按“新逻辑进新文件”处理，而不是机械拆分旧委托。

## 5. 验收矩阵

| 阶段 | 目标测试 | 全局门禁 | 量化验收 |
| --- | --- | --- | --- |
| P5.1 | `security.spec.ts`、`oauth.spec.ts`、`server.spec.ts` | `typecheck`、`check:boundaries`、`check:complexity` | 新文件 ≤400 行；无逻辑 diff |
| P5.2 | `health.spec.ts`、`resources.spec.ts`、`sampling.spec.ts`、`security.spec.ts` | `lint`、`typecheck`、`check:boundaries`、`check:complexity` | 连接/工具适配模块独立可导入；Windows spawn smoke |
| P5.3 | 新增插件 load/unload smoke；`mcp_*` 工具契约测试 | `npm test`、`check:quality`、`build` | `index.ts` ≤120 行；933 行条目消失 |
| P5.4 | `server/tests/db.spec.ts` 1,089 行 | `npm test`、`check:quality`、`build` | `db.ts` ≤1,050 行；最差函数 ≤60；schema 仍为 v24 |
| P5.5 | 密钥相关 db 用例 | 同上 | 可选；不做也允许 |

每个阶段结束都跑：

```powershell
cd D:\DEEPSEEK\maharness\web-agent
npm test
npm run check:quality
npm run check:complexity -- --report
npm run build
git diff --check
```

`check:complexity` 的基线只允许下调，不允许 `--update-baseline` 上调；新增文件如果超过 400 行，必须继续拆，而不是加基线。

## 6. 风险与回滚

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| MCP 安全辅助搬家时改变 SSRF/审批语义 | 高 | P5.1 只移动；`security.spec.ts` 410 行全跑；不顺手改逻辑 |
| 连接类循环依赖 | 中 | 先落 `protocol.ts`/`security.ts`，再落连接；依赖方向单向 |
| `onLoad` 闭包状态漏清理 | 高 | P5.3 单独提交；新增真实 load/unload smoke；保留 P5.1/2 可回退 |
| 管理工具名称/schema/审批默认值变化 | 高 | 12 个工具逐个对照；契约测试锁名称、参数、`approval` |
| DB 迁移顺序/checksum 改变 | 高 | 只移动 SQL 与调用顺序；不改 migration 文件；`db.spec.ts` 全跑 |
| 备份/损坏恢复在 Windows 上失效 | 高 | 保留 `autoMaintain` 原逻辑；临时副本 smoke；7 份轮转测试 |
| `Store` 静态入口被删 | 中 | 保留 `DB_SCHEMA_VERSION`/`BACKUP_KEEP`/`autoMaintain`/`listBackups` 兼容包装 |
| 为了行数过度拆分 | 中 | P5.6 明确不拆门面；新模块按职责而非行数切 |

回滚策略：

- 每个阶段一个独立提交，提交信息建议：
  - `refactor(mcp): extract protocol security and spawn`
  - `refactor(mcp): extract transports and tool adapter`
  - `refactor(mcp): extract runtime and admin tools`
  - `refactor(db): extract bootstrap schema and backup`
  - 可选：`refactor(db): isolate provider key vault`
- P5.1/P5.2 是机械搬家，出问题回滚单提交即可。
- P5.3 出问题只回滚 P5.3，保留前两层；不要整批 revert。
- P5.4 不改变 schema、不写数据迁移；代码回滚即可。若迁移行为异常，优先用 `data/backups/agent-*.db` 恢复，再排查。
- 全部阶段本地验证通过后再统一推送；不把半成品推到 `origin/maharness`。推送仍按现有 GitHub HTTPS 失败时的 Git Data API 兜底流程。

## 7. 工作量与执行顺序

| 阶段 | 预估 | 说明 |
| --- | --- | --- |
| P5.1 | 0.5 天 | 纯移动 + 测试导入调整 |
| P5.2 | 0.5 天 | 连接类搬家，Windows spawn smoke |
| P5.3 | 1 天 | 933 行 `onLoad` 收口，风险最高 |
| P5.4 | 0.5-1 天 | 迁移/备份搬家，数据完整性测试 |
| P5.5 | 0.5 天 | 可选，默认不做 |

合计约 2.5-3.5 个工程师日。建议顺序严格为 **P5.1 → P5.2 → P5.3 → P5.4**；P5.5 视评审结果再定。

## 8. 评审时需要拍板的三个默认项

1. **P5.5 默认不做**：先完成 P5.1-P5.4；如果 P5.4 后 `db.ts` 仍在 1,000 行左右但函数已变薄，接受现状。
2. **`index.ts` 保留兼容 re-export**：P5 期间不删旧导出，避免测试/插件加载器大面积改 import；清理桶文件另开任务。
3. **DB 门面不拆**：不以 400 行文件门禁为目标去拆 `Store` 薄委托；以“单函数复杂度、启动/迁移隔离、API 稳定”为验收。

如果这三项没有异议，下一步按 P5.1 开始，先在独立分支完成第一阶段的移动与测试，不直接动 P5.3/P5.4。

## 9. 执行记录（滚动）

### P5.1 MCP 协议、安全与 spawn 基础层（已完成）

- 新建 `protocol.ts`、`limits.ts`、`security.ts`、`spawn.ts`，`index.ts` 保留兼容 re-export。
- `registry.ts` 的 `ServerCfg` 改为从 `protocol.ts` 类型导入。
- 纠错：`security.ts` 首次落盘 `isPrivateV4Octets` 复杂度 27，超过阈值；第一次拆分后仍为 22。最终拆成 `isPrivateFirstOctet` 与 `isPrivateV4Range`，复杂度门禁通过。
- 验证：`security.spec.ts` 29 项通过；`typecheck`、`check:complexity` 通过。
- 提交：`d9a6e06 refactor(mcp): extract protocol security and spawn`（6 文件，537 insertions / 469 deletions）。

### P5.2 MCP 传输层与工具适配层（已完成）

- 新建 `stdio-connection.ts`（297 行）、`http-connection.ts`（220 行）、`tool-adapter.ts`（189 行）。
- `index.ts` 从新模块导入并保留全部兼容 re-export；当前 1,023 行，较拆分前 2,105 行减少 1,082 行。
- 测试改为直接导入新模块，不再依赖 `../index` 桶文件：`health` → `tool-adapter`/`protocol`，`oauth` → `security`/`http-connection`，`resources` → `http-connection`，`sampling` → `stdio-connection`/`tool-adapter`，`security` 按模块拆分导入。
- 纠错一：`tool-adapter.ts` 首次落盘 `wrapMcpTool` 为 70 行、复杂度 18，触发新增超标；抽出 `createMcpToolHandler` 与 `formatMcpSuccess` 后函数行数达标。
- 纠错二：`normalizeSamplingParams` 仍有复杂度 18；抽出 `samplingText` 与 `pushSamplingMessage` 后通过。
- 纠错三：`lint` 暴露两处既有问题——`tool-adapter.ts` 格式不符合 Biome、`core/chat/result-tool.ts` 字符串拼接触发 `useTemplate`。前者随 P5.2 格式化修复，后者单独提交 `eedcc50 fix(chat): use template literal in result tool error`，避免把无关改动混进架构提交。
- 验证：`typecheck`、`lint`、`check:boundaries`、`check:complexity` 全部通过；MCP 全部 52 项测试通过。
- 提交：`c61f9d8 refactor(mcp): extract stdio http transports and tool adapter`（9 文件，736 insertions / 687 deletions）。

### P5.3 MCP 运行时与管理工具（已完成）

- `index.ts` 从 1,023 行降到 59 行，只保留插件对象与兼容 re-export；`onLoad` 缩到 3 行，委托 `McpRuntime.start()`。
- 新建 `runtime-types.ts`（35 行）定义 `McpRuntimeHost`；`runtime.ts`（324 行）承接连接表、限流/熔断/OAuth 表、sampling、刷新、启动/卸载清理与 persona。
- 管理工具按注册顺序拆到 `admin/read-tools.ts`（5 个只读工具，243 行）、`admin/manage-tools.ts`（重连 + 4 个 OAuth 工具，251 行）、`admin/registry-tools.ts`（registry 搜索/安装，176 行）。
- 与原方案偏差：`manage-tools.ts` 首次落盘 427 行、超过 400 行文件门禁，因此把 registry 两个工具单独拆到 `registry-tools.ts`；调用顺序仍是 read → manage → registry → persona → endpoint。
- 新建 `server-endpoint.ts`（65 行）承接可选 `/api/plugins/mcp/rpc`，`createRpcRouter` 与 `invokeRpcTool` 分开，Trace/ToolContext 语义不变。
- 新建 `sdk.ts` 作为 MCP 对 core-sdk 的唯一进口面。拆分后 `runtime.ts` 与 `stdio-connection.ts` 曾各自 import core-sdk，使框架审计的 core-sdk 依赖文件数从 34 升到 35；收口到 `sdk.ts` 后恢复为 34。
- 新增 `tests/plugin-lifecycle.spec.ts`：真实 `loadAll` → 校验 12 个 `mcp_*` 工具顺序、`mcp-rules` persona、`mcp_status` 空配置形状、readonly principal 拒绝重连；再 `reload('mcp')` 校验工具与 persona 无残留。
- 修复工具契约测试：`kernel/tests/plugin-tool-contract.spec.ts` 原来只扫 `core/*/index.ts`，拆分后漏掉子目录工具；改为递归扫描插件源码（跳过 tests/spec/快照），继续强制 `sideEffect`、`contentTrust`、`timeoutMs`、`outputSchema`。
- 验证：MCP 53 项通过；全量 `npm test` 1,674 项（1,672 通过 / 2 跳过 / 0 失败）；`npm run check:quality` 全通过。
- 提交：`970fd44 refactor(mcp): extract runtime and admin tools`（11 文件，1,243 insertions / 997 deletions）。

### P5.4 SQLite 启动、迁移与备份拆分（已完成）

- `server/db.ts` 从 1,420 行降到 1,047 行；构造函数改为 `openStoreDatabase` → `migrateDatabase` → `applyColumnMigrations`，失败仍关闭连接并原样抛出。
- 新建 `server/store/sqlite/bootstrap.ts`（282 行）：`DB_SCHEMA_VERSION`、`openStoreDatabase`、`migrateDatabase`、`applyColumnMigrations`。
- 新建 `server/store/sqlite/baseline-schema.ts`（75 行）：基线建表 SQL 从原方法原样提取为 `BASELINE_SCHEMA`。
- 新建 `server/store/sqlite/backup.ts`（130 行）：`autoMaintain`、`listBackups`、`BACKUP_KEEP`；`Store.autoMaintain`/`Store.listBackups`/`Store.DB_SCHEMA_VERSION`/`Store.BACKUP_KEEP` 保留兼容静态入口。
- 纠错一：首次落盘 `applyColumnMigrations` 为 115 行 / 复杂度 25，`autoMaintain` 为 83 行 / 复杂度 21；分别拆成 `applyColumnAdditions`（再拆 providers/messages、run/model、sessions 三组）、`ensureTenantInfrastructure`、`migrateProviderSecrets`，以及 `backupDatabase`/`rotateBackups`/`restoreFromBackups`/`integrityErrors`。
- 纠错二：拆分后 `migrateDatabase` 仍有 74 行，超过单函数 60 行门禁；拆成 `backupBeforeMigration`、`initializeBaseline`、`applyPendingMigrations` 后通过。
- 纠错三：`framework-audit.mjs` 的 `legacySchemaCompat` 原先只豁免 `server/db.ts` 与 `server/db-maintenance.ts`；`organization_society_tasks_v1` 的 replay 兼容建表随 P5.4 搬到 `bootstrap.ts` 后，staleDomain 从 0 变 2。已把 `server/store/sqlite/bootstrap.ts` 加入同一豁免集，并在注释中说明它只是已发布迁移的兼容建表，不是领域读写者；`organization_*` 表数仍为 17。
- 验证：`server/tests/db.spec.ts` 39 项通过；全量 `npm test` 1,674 项（1,672 通过 / 2 跳过 / 0 失败）；`npm run check:quality` 全通过（coverage、framework audit、staleDomain=0）。
- 提交：`4482c2c refactor(store): extract sqlite bootstrap and backup`（5 文件，520 insertions / 406 deletions）。

### 下一步

- P5.1-P5.4 已全部完成并本地验证，下一步按方案统一推送 `maharness` 到 `origin/maharness`；若 Git HTTPS 推送失败，继续用 Git Data API 兜底。
- P5.5 默认不做；P5.6 不拆 `Store` 薄门面。若后续还要压 `db.ts` 行数，另开任务并以公共 API 稳定为前提。
