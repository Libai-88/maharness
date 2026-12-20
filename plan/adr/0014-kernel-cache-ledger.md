# ADR 0014：Prompt 缓存账本与契约类型的内核登记

## 背景

2026-12-19 缓存适配与高命中率优化（`plan/cache-optimization-2026-12-19.md`）需要让 L3 账本记录跨层反馈覆盖、按 TTL 写入明细、净节省与按线路对账，并让 `kernel/types.ts` 与 `kernel/cache.ts` 维持复杂度基线不恶化。为此从既有内核文件中抽出两块：

- `kernel/cache-types.ts`：缓存反馈 / TTL / 写入明细 / 战略计划 / Trace 附笺等契约类型（由 `kernel/types.ts` 再导出）。
- `kernel/cache-ledger.ts`：L3 账本进程级状态与持久化快照（WeakMap 计数、reported / absent 分母、byProvider 对账、序列化与恢复）。

## 决策

1. `kernel/cache-types.ts` 属于 ADR 0006 的「契约」类；`kernel/cache-ledger.ts` 属于「跨插件机制 / 进程级状态」类（缓存实例与统计接口共用账本）。
2. 两文件从 `kernel/types.ts`、`kernel/cache.ts` 抽离，是为把两个既有超标文件压回复杂度基线，不新增运行时能力。
3. 依 ADR 0012 第 5 条显式登记边界成本：`plan/framework-baseline.json` 的 `kernel.files` 68 → 70，`kernel.lines` 13595 → 13906。只增这两项，其余基线不动；复杂度基线不升。

## 后果

- 内核文件数 +2、行数 +311（账本实现 + 类型声明），`check:framework` 与 `check:complexity` 均可通过。
- 后续若继续扩缓存账本，应先考虑把纯函数下沉 `core/chat/cache/`，或偿还既有内核债务后再下调基线。

## 回滚

删除 `kernel/cache-ledger.ts`、`kernel/cache-types.ts` 并把内容并回 `kernel/types.ts`、`kernel/cache.ts`，同时恢复 `framework-baseline.json` 两项数字即可；不涉及数据迁移或外部契约变更。

## 修订（2026-12-19，缓存缺陷收口）

为把真实缓存成本与净节省写入 `ModelCallRecord`、`RunRecord` 与预算账本，并让子进程 CachePort 复用账本计数逻辑，本次仅对既有内核契约与实现做最小增补：

- `kernel/cache-types.ts` 新增 `CacheUsageInput` / `CacheUsageSettlement`（用量结算钩子契约，仍由 `kernel/types.ts` 再导出）。
- `kernel/types.ts` 增加 `ChatOptions.settleUsage`（1 行，文件总行数保持 1024 不变）。
- `kernel/model-call.ts` 把 usage chunk 赋值与结算抽为 `absorbUsageChunk` / `settleModelRecord`，记录 `cacheFeedback`、`cacheGrossSaved`、`cacheNetSaved`、`cacheWritePremium`、`cacheBaselineCost`；`callModel` 主函数复杂度不升。
- `kernel/run.ts` 增加缓存反馈计数与节省聚合字段；`kernel/plugin-process-host.ts` 复用 `cache-ledger.ts` 的计数 helper 补齐子进程 CachePort。

依 ADR 0012 第 5 条显式登记：`framework-baseline.json` 的 `kernel.lines` 13906 → 13953（文件数保持 70，复杂度基线保持 141 未上调）。纯策略、定价与 UI 逻辑仍留在 `core/chat/cache/` 与 `server/run/usage-delta.ts`，未继续扩张内核。

## 修订（2026-12-19，P1 explicit 缓存模式）

- `kernel/cache-types.ts` 的 `ChatCachePlan` 新增可选字段 `gpt56Explicit?: boolean`（仅 2 行：字段 + 注释），用于在请求计划中携带 GPT-5.6+ 显式断点开关；默认关闭，不改变既有行为。
- 依 ADR 0012 第 5 条显式登记：`framework-baseline.json` 的 `kernel.lines` 13953 → 13955（文件数保持 70，复杂度基线保持 141 未上调）。显式开关策略、请求体拼装、降级链与模型画像持久化全部留在 `core/chat/cache/`、`server/` 与 `ui/`。

## 修订（2026-12-19，P2 跨进程 L3 统计回传）

- 新增 `kernel/plugin-process-cache-events.ts`：子进程侧微任务批量队列（`createCacheEventQueue`）与主进程侧事件校验落账（`applyCacheIpcEvents`），避免 `plugin-process.ts` / `plugin-process-host.ts` 超出复杂度基线。
- 新增 `kernel/plugin-process-env.ts`：把最小环境变量透传（`buildProcessEnv`）从 `plugin-process.ts` 抽出，并由 `plugin-process.ts` 原路径再导出，兼容既有调用。
- 依 ADR 0012 第 5 条显式登记：`framework-baseline.json` 的 `kernel.files` 70 → 72，`kernel.lines` 13955 → 14082；复杂度基线与 `complexity-baseline.json` 不升。

## 修订（2026-12-19，显式资源主链接入与 Gemini 原生协议）

- `kernel/cache-types.ts` 的 `ChatCachePlan` 新增可选字段 `explicitResource` / `explicitFamily` / `explicitScopeKey` / `explicitResourceId`（默认关闭；运行时资源 id 不持久化），用于把 Gemini cachedContents / Qwen / Kimi 显式缓存计划传入 provider 主链。
- `kernel/model-response.ts` 的 `FinishReason` 归一化改用别名表，补齐 Gemini 的 `STOP` / `MAX_TOKENS` / `SAFETY` / `RECITATION` / `BLOCKLIST` / `PROHIBITED_CONTENT` / `SPII`；函数体复杂度由 18 降至 1。
- 新增 `core/chat/gemini.ts`、`core/chat/gemini-stream.ts`、`core/chat/cache/explicit-runtime.ts` 与 `core/chat/request-signal.ts`；其中 `gemini-stream.ts` 依赖 `kernel/core-sdk/model`，`coreSdkImporters` 36 → 37。
- 依 ADR 0012 第 5 条显式登记：`framework-baseline.json` 的 `kernel.lines` 14082 → 14105，`coreSdkImporters` 36 → 37；`kernel.files` 保持 72，复杂度基线文件数不升（重构后 141 个超标文件未新增）。
## 修订（2026-12-20，配置减法 P0–P2 内核契约增补）

- `kernel/run.ts` 的 `RunRecord` 新增可选字段 `reasoningEffort` / `contextPreset` / `contextTokens`（运行快照记录本次模型偏好）；`kernel/loop.ts` 的 `RunOptions` 新增可选 `reasoningEffort`，向后兼容旧记录。
- `kernel/modelCatalog.ts` 的 `extractFromProviderMeta` 增补上游模型能力提取：Gemini `inputTokenLimit` / `outputTokenLimit`、Anthropic `max_input_tokens`、Ollama `model_info.context_length`，以及 `capabilities.image_input` / `capabilities.thinking` / `thinking`；附带把重复的数值/能力提取拆为内部 helper，文件复杂度不升。
- 依 ADR 0012 第 5 条显式登记：`plan/framework-baseline.json` 的 `kernel.lines` 14105 → 14144（`kernel.files` 保持 72）；复杂度基线文件数按实测由 152 下调为 141，不新增超标文件。默认值解析、供应商适配与 UI 全部留在 `server/`、`core/chat/` 与 `ui/`。

## 修订（2026-12-20，缓存前缀稳定 M0–M4）

- `kernel/loop.ts` 的 `RunOptions` 新增可选 `ephemeralContext` / `promptCacheLineage` 与 `compactFn` 第 5 个可选参数 `request?: CompactRequestContext`（`CompactRequestContext` 在 `loop.ts` 内非导出，`core/chat/compact.ts` 经 `RunOptions` 推导类型，`kernel/types.ts` 保持 1024 行不变）。
- `kernel/tool-discovery.ts` 的目录刷新在授权集合/能力 revision 变化时只更新 `CatalogState`、不改写冻结 payload；`manage_tools({action:'call'})` 形状校验与工具目录状态类型拆到新文件 `kernel/tool-discovery-manager.ts`，`tool-discovery.ts` 保持原导出面（`CATALOG_MANAGER_TOOLS` 再导出），避免既有文件超复杂度基线。
- 依 ADR 0012 第 5 条显式登记：`plan/framework-baseline.json` 的 `kernel.files` 72 → 73、`kernel.lines` 14144 → 14340；`coreSdkImporters` 保持 37（压缩摘要复用 `core/chat/agent-runtime.ts` 适配入口）；复杂度基线按实测由 141 下调为 139（`kernel/tool-discovery.ts` 与 `server/model-tool-check.ts` 已达标移出），不新增超标文件。前缀稳定契约、压缩前缀复用、统计与 UI 全部留在 `core/chat/`、`server/` 与 `ui/`。
