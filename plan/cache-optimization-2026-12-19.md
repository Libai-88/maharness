# Maharness Prompt 缓存优化方案（完整版基线 v1.0）

> 日期：2026-12-19
> 定位：后续缓存开发的**唯一权威基线**。本文合并第一轮总设计、第二轮质量审查、第三轮缺陷修复；旧的分段过程稿不再单独维护。
> 范围：`web-agent` 的 L1/L2/L3 缓存体系，重点为全供应商/全模型 prompt 前缀缓存适配、真实 usage 账本、经济性门控、降级容错与可观测性。

---

## 一、结论与当前状态

缓存体系已经形成可运行的端到端闭环：

1. **画像与策略**：`core/chat/cache/profiles.ts` + `policy.ts` 按供应商/协议/模型选画像，按模式、最小前缀、TTL、复用预测与写入溢价上限生成 `ChatCachePlan`。
2. **请求适配**：OpenAI 兼容与 Anthropic 原生分别注入缓存字段；未知网关不发非标准字段；400 自动逐级降级并记住被拒提示（现为跨重启持久化）。
3. **可信计量**：usage 方言归一区分 `reported`（含真实 0 命中）与 `absent`（无反馈），不把缺失当 0；L3 账本持久化反馈覆盖、写入、毛/净节省与按线路对账。
4. **真实成本**：`previewCacheSettlement` 与 `settleUsage` 钩子让 `ModelCallRecord.cost`、`RunRecord.cost`、预算预留/结算和父子 run 传播都采用真实缓存价，不再只更新 `RunMeter`。
5. **容错与隔离**：Anthropic 顶层/显式断点、多级 400 降级、失败流已产生 usage 仍入账、L1/L2 持久化租户隔离、子进程 CachePort 统计与主进程逻辑一致。
6. **可观测**：设置页 L3 控件、统计页「省回凭条 / 按线路对账」、走纸带步骤缓存附笺、RunRecord 缓存聚合字段。

**本次（第三轮）已收口的确定性缺陷**

| # | 缺陷 | 修复 |
|---|---|---|
| 1 | `ModelCallRecord`/`RunRecord` 缺缓存反馈与净节省聚合；预算与 run 成本仍拿不到真实缓存价 | `kernel/cache-types.ts` 增加结算契约；`kernel/model-call.ts` 抽出 `absorbUsageChunk` / `settleModelRecord`；`callModel` 接受 `settleUsage` 并写入 cost/feedback/grossSaved/netSaved/writePremium/baselineCost；`RunAccount` 与 `accountAncestors` 统一累加并传播；`server/run/usage-delta.ts` 承载增量纯函数 |
| 2 | 失败流在拿到 usage 后抛错时，`settleAttemptError` 仍按全价 `estimateCost` 计费且不入缓存账本 | `settleAttemptError` 先调 `accountModelCache`，`reported` 用 `actualCost`，并把同一成本落 `ModelCallRecord`；未知价格保持未确认 |
| 3 | 400 降级提示只存在进程内 Map，重启后重新踩坑 | `request-hints.ts` 增加 `configureHintStore`，`core/chat/index.ts` 在 onLoad 指向 `data/cache-hints.json`；24h TTL、200 路由 LRU、临时文件 + rename 原子写；失败退回内存记忆 |
| 4 | `plugin-process-host.ts` 的 CachePort 统计/记录方法是空桩 | 复用 `kernel/cache-ledger.ts` 的 `createCacheCounter` / `recordCacheHit` / `snapshotL3Providers`，本地 L2 统计口径与主进程一致 |
| 5 | 内核变更后复杂度/框架基线需核对 | 缓存增量逻辑拆入 `core/chat/cache/`、`server/run/usage-delta.ts`；复杂度基线仍 141；`framework-baseline.json` 的 `kernel.lines` 13906 → 13955 已在 ADR 0014 修订中显式登记 |

**剩余边界（不是回归，按真实验收推进）**

- **P1 真实验收**：GPT-5.6+ `prompt_cache_options: { mode: 'explicit' }` 关闭默认隐式断点的真实供应商/网关验证；真实 Key live smoke 需在持有密钥环境按 P1-3 清单执行。
- **P2 真实验收**：Gemini `cachedContents` / Qwen / Kimi 显式资源主链、协议、降级与设置页开关已在第七轮补齐并通过 mock/单测闭环（`cache.l3.explicitResources` 默认关闭）；真实供应商渠道到位后按 P1-3 清单实测再决定是否默认开启。
- **协议边界**：当前已有 `openai` / `anthropic` / `gemini` 三套协议；Gemini 原生协议已接入 provider 主链（含流式 SSE、工具调用、usage 与 finishReason 归一），显式 `cachedContents` 仅走原生协议，不在 OpenAI 兼容层伪造。

---

## 二、分层架构与数据流

```
请求前：
  messages/tools/system + 路由(provider|model) + sessionKey
    → computePrefixFingerprint / historicalAnchor / sortedTools
    → CacheEpochTracker.observe（provider/model 切换、压缩等 changeReason）
    → model cache override（预留持久化）+ builtin profile
    → readCachePolicyConfig('cache.l3') + disabledHintsFor(provider, model)
    → buildCachePlan（enabled/ttl/mode/promptCacheKey/retention/breakpoints/disabledHints）
    → OpenAI body 或 Anthropic body 注入缓存字段

请求中：
  provider.chat
    → 400 命中缓存字段时逐级降级重试（provider-request）
    → 成功/失败 attempts

响应后（一次调用只记一次）：
  usage 归一化 normalizeUsageDetailed / ModelStream.usage
    → callModel.absorbUsageChunk（缓存反馈/写入 token 落 ModelCallRecord）
    → ChatOptions.settleUsage = pure previewCacheSettlement（成本/净省写入 ModelCallRecord，RunAccount 入账 RunRecord/预算）
    → settleModelUsage 或 settleAttemptError
        → accountModelCache（写 L3 账本，reported/absent 双口径）
        → RunMeter / opts.onUsage / Trace step cacheMeta
    → RunAccount 增量累加 + accountAncestors 向父 run 传播

观测：
  GET /api/config（cache.l3 策略块）
  GET /api/stats（cacheL3View：真实命中率、反馈覆盖、净节省、byProvider）
  UI：L3CacheControls / CacheLedger / CacheRecoveryPanel / TraceStepDetails / RunRecord 字段
```

关键不变量：

- **一次模型调用只记一次账**：`settleUsage` 是纯预览，不写账本；写入账本发生在 `accountModelCache`。成功流走 `settleModelUsage`，失败流走 `settleAttemptError`，互斥。
- **未知价格不编造成本**：`provider.priceSource === 'unknown'` 或价格非有限时，`settleUsage` 返回 `undefined`，`ModelCallRecord.cost` 保持未确认，`usageStatus` 保持 `unknown/estimated` 语义。
- **缺反馈不算 0 命中**：`absent` 只记无反馈请求；`reported` 即使缓存命中为 0 也进入真实命中率分母。

---

## 三、全供应商 / 模型适配矩阵

| 画像 / 供应商 | 机制 | 请求侧 | usage 方言 | 计费/倍率 | 当前状态 |
|---|---|---|---|---|---|
| Anthropic Claude | 显式断点（默认顶层 `cache_control`，可切显式） | `cache_control`（message → tool → system，≤4）、5m/1h TTL、tools 稳定排序 | `cache_read_input_tokens` + `cache_creation` 5m/1h 明细 | read 0.1×；5m write 1.25×、1h write 2× | 已接入；顶层被拒自动降级显式断点；已持久化记忆 |
| OpenAI GPT-5.6+ | 自动 + 可选 explicit | `prompt_cache_key`、`prompt_cache_retention`、`prompt_cache_options.ttl`（30m/12h 受策略门控） | OpenAI details + 写入字段 | read 0.1× / 0.25× 依画像；长 TTL 写入溢价门控 | 已接入 TTL 选项；`mode:'explicit'` 关闭默认隐式断点**待真实验证** |
| OpenAI GPT-4o/4.1/5 等 | 自动 | `prompt_cache_key` / retention（按画像能力） | `prompt_tokens_details` / `input_tokens_details` / `prompt_cache_details` 多路径遍历 | read 0.5× / 0.25× 依画像 | 已接入 |
| DeepSeek | 自动（硬盘前缀缓存） | 无专有头；稳定前缀 | `prompt_cache_hit_tokens` / `prompt_cache_miss_tokens` | read 0.1× | 已接入 |
| Gemini | 自动 + 显式 `cachedContents` 资源 | 原生 `gemini` 协议（`systemInstruction` / `contents` / `tools`、SSE 流式）；稳定前缀走自动，显式资源由 `ExplicitCacheRuntime` 创建/复用/续期/DELETE | `cachedContentTokenCount` / `usageMetadata` 归一 | read 0.1×；显式存储费另计 | 自动与原生协议已接入；显式资源已接 provider 主链，由 `cache.l3.explicitResources` 控制（默认关闭） |
| Qwen / DashScope | 自动 + 显式 | OpenAI 兼容；显式由 `ExplicitCacheRuntime` 注入 system `cache_control` 与顶层 `prompt_cache_options`（仅协议 openai） | OpenAI 风格 + 自定义路径 | 按画像倍率 | 自动与 usage 已接入；显式资源已接 provider 主链，默认关闭 |
| Kimi / Moonshot | 自动 + 显式（Messages） | OpenAI 兼容注入 `prompt_cache_options`（implicit TTL）；Anthropic 协议注入顶层 `cache_control`（Kimi 支持 openai / anthropic） | `prompt_tokens_details.cached_tokens` / `cache_write_tokens` | 按画像倍率 | 自动与 usage 已接入；显式资源已接 provider 主链，默认关闭 |
| GLM / 智谱 | 自动 | OpenAI 兼容稳定前缀 | `prompt_tokens_details.cached_tokens` 等 | 按画像倍率 | 已接入 |
| Grok / xAI | 自动 + 会话亲和 | `prompt_cache_key`（cloneHints） | OpenAI 兼容 | 按画像倍率 | 已接入 |
| Mistral | 自动 | `prompt_cache_key`（cloneHints） | `cached_tokens` | 按画像倍率 | 已接入 |
| Ollama / local | 本地前缀缓存 | 不发云端专有字段；可选 local 画像提示 | 有则归一，无则 `absent` | 0 或自定义 | 已接入，未知价格不编造 |
| 通用 OpenAI 兼容中转 | generic | 默认不发风险字段；可由 `ModelCapability` 覆盖开启 | `usagePaths` 纯函数支持自定义；**UI/DB 持久化未接** | 按配置 | 已接入基础形态 |

适配原则：

1. **画像优先、覆盖其次、未知保守**：`resolveCacheProfile` 顺序为 cap override → provider/model 正则 → generic fallback。
2. **不认识的字段不发**：宁少发不报错；400 自动降级兜底。
3. **OpenAI 兼容中转上的 Claude 不发 Anthropic 专用字段**（测试锁定）。
4. 新供应商上线标准：补 profile 行 + usage 方言样例 + 400 降级级别 + 单测 + docs 矩阵。

---

## 四、前缀稳定工程（高命中率的地基）

- **canonical 指纹**：`computePrefixFingerprint` 对 system、tools、历史锚点 canonical 序列化后 sha256；锚点包含首个真实用户前最多 8 条非 system 上下文消息（context message 更新会改变指纹）。
- **工具排序**：`sortedTools` 按码点比较（非 localeCompare），避免运行环境差异导致 tools 顺序抖动。
- **缓存代**：`CacheEpochTracker` 记录 session/route/fingerprint；`routeSwitchReason` 解析 `provider|model` 区分 `model-switch` / `provider-switch`（兼容旧 `model:` 键）；压缩重写历史触发新 epoch，`changeReason` 写入 Trace 并在下一次 attempt 消费后清除。
- **Prompt 组装纪律**：越静态越靠前；system 不写时间/路径/随机内容；动态注入只追加尾部；同会话不随意换模型；压缩时原前缀逐字节不变，摘要追加。
- **最后一轮保前缀**：禁用工具时仍保留 tools 数组，由适配器发 `tool_choice: 'none'`，避免最后一轮工具列表变化击穿缓存。

---

## 五、策略引擎与经济性

配置入口：`cache.l3`（`config-l3.ts` 白名单校验并持久化）：

| 字段 | 取值 | 作用 |
|---|---|---|
| `enabled` | boolean | 总开关；`policy='off'` 时同样关闭 |
| `policy` | `off / economy / auto / aggressive` | 经济性与长 TTL 意愿 |
| `longTtl` | boolean | 允许画像长 TTL 候选（1h/12h 等，仍受 ROI 与溢价门控） |
| `retention` | boolean | OpenAI 24h retention 提示（opt-in） |
| `defaultTtl` | `5m/30m/1h/12h/24h` 或 null | 覆盖画像默认 TTL；null 用画像默认 |
| `maxWritePremiumUsd` | 0–100 或 null | 本次请求写入溢价（相对基线多花的钱）上限，超限先退最便宜 TTL，再关闭写入提示 |

策略行为：

- `economy`：只在安全短 TTL 下开缓存，不升级长 TTL。
- `auto`：按 profile 默认 TTL，长 TTL 需 `expectedReuse` / `expectedIdleMs` 预测满足盈亏平衡。
- `aggressive`：有预测时按 ROI；无预测时 `aggressive + longTtl` 视为用户显式授权，直接选长候选，但仍受 `maxWritePremiumUsd` 门控。
- `off`：`disabledHints` 覆盖全部缓存提示，不写请求字段。
- `minPrefixTokens` 来自画像（如 OpenAI 1024、DeepSeek 64）；估算前缀不足时关闭显式缓存提示。
- 不自动发付费预热/额外缓存创建请求；不缓存无复用收益的短对话。

成本公式（`pricing.ts`）：

- 基线成本：按输入/输出标准价计算。
- 实际成本：`uncachedInput × inputPrice + cacheRead × inputPrice × readMultiplier + cacheWriteByTtl × inputPrice × writeMultiplier(ttl) + output × outputPrice`。
- `grossSaved = baselineCost - (uncached + read + output 部分)`（未扣写入溢价）；`writePremium = 写入相对标准输入多付的溢价`；`netSaved = grossSaved - writePremium`。
- 盈亏平衡：`breakEvenReads(readMult, writeMult)`；长 TTL 需复用次数与空闲时长均达阈。
- 写入 TTL 明细：usage 无 `cacheWriteByTtl` 且 write > 0 时用本次 `cachePlan.ttl` 兜底；不硬编码 `30m`。

---

## 六、usage 归一化与可信账本

### 6.1 归一化（`core/chat/cache/usage.ts`）

- 解析路径：`prompt_tokens_details` / `input_tokens_details` / `prompt_cache_details`（遍历多候选，跳过无缓存字段的空对象）、DeepSeek hit/miss、Anthropic read/creation（含 5m/1h）、Gemini `cachedContentTokenCount`、Bedrock cacheRead/cacheWrite、顶层 `cached_tokens`、自定义 `usagePaths`。
- 结果字段：`input/output/cachedInput/missInput/cacheWrite/cacheWriteByTtl/cacheFeedback`；约束 `uncachedInput + cacheRead + cacheWriteTotal === input`（在可解析范围内校正）。
- `cacheFeedback`：`reported` 表示有明确缓存反馈（含 0 命中）；`absent` 表示供应商未提供，不进入真实命中率分母。
- 旧包装 `normalizeLegacyUsage` 保持旧字段形状供兼容调用。

### 6.2 L3 账本（`kernel/cache-ledger.ts` + `kernel/cache.ts`）

- L1/L2 缓存：schema v3 持久化 `tenantId`；L2 用 `l2Meta` 副表存 `lastAccess/tenantId` 并在重启恢复；`l2Set` 拒绝覆盖其他租户的同 key 条目；v2 旧文件冷启动避免跨租户泄漏。
- L3 账本（`createCacheCounter` / `recordCacheHit` / `snapshotL3Providers`）持久化：
  - 估算口径：`l3Hits/l3Tokens`（prefix repeat）。
  - 真实口径：`l3RealHits/l3RealTokens/l3RealMissTokens`；reported 覆盖 `l3ReportedRequests`、absent `l3AbsentRequests`、input/write 汇总。
  - 经济口径：`grossSaved`、`writePremium`、`netSaved`、`byProvider`（按 provider/model 分账）。
- 真实命中率 = `realTokens / (realTokens + realMissTokens)`；反馈覆盖率 = `reported / (reported + absent)`。
- 子进程 `plugin-process-host.ts` 的 CachePort 复用同一账本 helper，子进程本地 L2 与统计字段口径一致；P2-2 起 `recordProviderCacheHit` / `recordPrefixRepeat` / `recordSavedCost` 增量事件经 `queueMicrotask` 批量聚合，通过 `cache-event` IPC 回传主进程 `ProcessPluginHost`，校验后写入主账本（不共享 SQLite/L3 存储文件），实现见 `kernel/plugin-process-cache-events.ts`。

### 6.3 运行记录与真实成本（第三轮修复）

- `ModelCallRecord` 新增：`cacheFeedback`、`cacheGrossSaved`、`cacheNetSaved`、`cacheWritePremium`、`cacheBaselineCost`；`cost` 是真实缓存价后的成本。
- `RunRecord` 新增：`cacheFeedback: { reported, absent }`、`cacheGrossSaved`、`cacheNetSaved`、`cacheWritePremium`；父子 run 通过 `accountAncestors` 精确传播一次。
- `server/run/usage.ts` 的 `finish` 使用 `usageDeltaOf` + `applyUsageDelta`（`server/run/usage-delta.ts`）；`model_call_finished` 事件携带上述字段。
- `settleAttemptError` 对失败流已产生的 usage：`accountModelCache` 入账，reported 用 `actualCost`，absent 用全价估算；与成功流互斥，避免重复计费。
- 旧调用方不传 `settleUsage` 时 `callModel` 保持原标价行为，向后兼容。

---

## 七、请求侧适配与 400 降级

- **OpenAI 兼容**（`openai-cache-body.ts` / provider request）：
  - `prompt_cache_key` 来自 `routingKeyFor`（`mh_` + sha256(provider|model|session|fingerprint) 截断）。
  - `prompt_cache_retention: '24h'` 仅在策略/画像允许时发送。
  - GPT-5.6+ `prompt_cache_options.ttl`（30m/12h）；`mode: 'explicit'` 待真实验证，未验证前不硬发。
  - 非 OpenAI 供应商上不发 Anthropic 专用字段。
- **Anthropic 原生**（`anthropic-cache.ts` / `anthropic.ts`）：
  - 默认顶层 `cache_control`；被 400 拒绝或画像要求时切显式断点。
  - 显式断点按 message → tool → system 顺序打标，预算默认 4、按 `plan.breakpoints` 收紧；system 需挂标记时字符串转 `[{type:'text', text, cache_control}]`，`breakpoints:2` 时保持字符串。
  - 5m/1h 写入明细回传；usage 归一消费。
- **400 自动降级**（`provider-request.ts` + `request-hints.ts`）：
  - 识别错误体点名的缓存字段，按级别逐级剥离并重试（最多 4 级），保留非缓存请求语义。
  - 降级耗尽时 `httpFailure` 保留最后一次 400 的 status/body/retry-after 抛 `LLMHttpError`。
  - 被禁提示按 `provider|model` 记忆 24h、最多 200 路由 LRU；`gpt56Options` 禁用时同步 `anthropicMode='none'`；`applyHintDisables` 将历史降级合并进 `cachePlan.disabledHints`。
  - 持久化：`configureHintStore(data/cache-hints.json)`，`version:1` JSON，临时文件 + rename；读取/写入失败不阻断请求，退回内存记忆；`clearDisabledHints` 同步落盘。

---

## 八、配置、接口与界面

- `GET /api/config` / `PATCH /api/config`：`cache.l3` 字段校验与持久化（`server/routes/config-l3.ts`）。
- `GET /api/stats` 中 `cacheL3View`（`server/routes/stats-cache.ts`）：`hits/tokens` 估算口径 + `realHits/realTokens/realMissTokens` 真实口径 + `reportedRequests/absentRequests/feedbackCoverage` + `grossSaved/writePremium/netSaved` + `byProvider`；P2-4 新增 `byRun`（近 10 条有缓存聚合的运行，按净节省降序）与 `insights`（反馈覆盖率告警 + 近 5 步与前 5 步真实命中率对比、骤降 ≥15 个百分点时按 `changeReason` 归因）。
- 设置页 `ui/src/components/settings/L3CacheControls.tsx`：策略下拉（off/economy/auto/aggressive）、长 TTL、24h 保留、默认 TTL、写入溢价上限。
- 统计页 `CacheLedger.tsx` / `CacheRecoveryPanel.tsx`：省回凭单、按线路对账、反馈覆盖；净节省仅在 reported >0 且真实 token 分母 >0 时显示，避免把缺失当 0。P2-4 新增 `CacheInsights.tsx`（运营洞察卡）与 `CacheRunLedger.tsx`（按运行下钻净节省表，窄屏隐藏次要列避免横向溢出）。
- 走纸带 `TraceStepDetails.tsx`：步骤展开显示命中 token/反馈状态/写入/净省/前缀代/变更原因。
- 运行诊断：RunRecord 已带 `cacheFeedback` / `cacheGrossSaved` / `cacheNetSaved` / `cacheWritePremium`，API 与模型调用记录同步输出；P2-4 新增 `RunCacheLedger.tsx`（运行缓存账本：命中/未命中/写入/溢价/毛省/净省/反馈次数，负净省警示）并由 `RunBillingCache.tsx` 与计费提示一起挂载到 `RunDiagnostics`。

---

## 九、复杂度、边界与持久化规范

- 缓存纯策略/定价/画像/usage/前缀逻辑全部放 `core/chat/cache/`；内核只保留跨插件契约与账本（`kernel/cache-types.ts`、`kernel/cache-ledger.ts`、`kernel/cache.ts`）。
- 内核改动按 ADR 0014 及修订登记 `plan/framework-baseline.json`：当前 kernel 72 文件 / 14082 行（P2 新增 `plugin-process-cache-events.ts` / `plugin-process-env.ts` 已在 ADR 0014 修订登记）；复杂度基线保持 141 文件未上调。
- 任何内核新增字段/函数必须先评估是否可下沉 `core/chat/cache/` 或 `server/run/`；不得已增加时在 ADR 记录边界成本。
- 持久化文件与租户：
  - `kernel/cache.ts`：L1/L2 schema v3，带 tenantId，跨租户拒绝覆盖。
  - `data/cache-hints.json`：400 降级记忆，不含 prompt 内容与密钥，只含 provider|model 与字段名。
  - L3 账本不保存 prompt 正文，只保存统计与哈希前缀。

---

## 十、测试与验收基线

已落地测试：

- `core/chat/tests/cache-optimization.spec.ts`：画像/策略/定价/前缀/usage/请求字段/400 降级/持久化降级记忆/L3 账本/真实 0 命中/供应商 HTTP 降级。
- `core/chat/tests/agent-loop-regression.spec.ts`：DeepSeek 结算钩子按真实缓存价算成本与净节省。
- `kernel/tests/cache.spec.ts`：L1/L2 持久化租户隔离与重启恢复。
- `kernel/tests/model-call.spec.ts`：usage 结算钩子写入 ModelCallRecord、失败流 usage 同样落账、未知价格保持未确认。
- `server/tests/run-service.spec.ts`：RunRecord/子 run 的缓存反馈与净节省聚合、预算与补录不重复结算。
- `server/tests/provider-diagnostics.spec.ts`：真实 HTTP 聊天入口重试/failover/预算/审批链路回归。

第三轮验收命令与结果：

- `npm run check:quality`（lint/typecheck/boundaries/complexity/framework/contracts/coverage）通过。
- 后端全量 `npm test`：**1856 例，1854 passed / 2 skipped / 0 failed**。
- 缓存/账单定向：`core/chat/tests/cache-optimization.spec.ts`、`core/chat/tests/agent-loop-regression.spec.ts`、`kernel/tests/model-call.spec.ts`、`server/tests/run-service.spec.ts`、`server/tests/provider-diagnostics.spec.ts` 全部通过。
- 前端 `npm --prefix ui test` + `npm run ui:build` 通过（本轮未改 UI 结构，仅确认类型/构建无回归）。

第四轮验收命令与结果（2026-12-19，P1）：

- `npm run check:quality`：EXIT=0（lint / typecheck / boundaries / complexity / framework / contracts / coverage；复杂度基线保持 141，框架基线 kernel 70 文件 / 13955 行已按 ADR 0014 修订登记）。
- 后端全量 `npm test`：**1865 例，1863 passed / 2 skipped / 0 failed**（267 suites）。
- 定向：`cache-optimization.spec.ts`、`provider-models.spec.ts`、`cache-admin.spec.ts` 及 provider 用例组 76 passed；`scripts/cache-live-smoke.ts` 空配置输出跳过并 exit 0（真实 Key 验收待发布前按 P1-3 清单执行）。
- 前端：`npm run ui:typecheck` 通过；`npm --prefix ui test` **34 文件 / 157 例**；`npm run ui:build` 成功；全量 Playwright E2E **278 passed（8.2m）**（首跑暴露 `CacheHintsPanel` 在 mock 缺失 `hints` 响应时崩溃，已补数组防御与 `settings-redesign` 的 `/api/cache/hints` mock）。
- 已知待办：真实 GPT-5.6+ 网关 explicit 接受度、真实 Key live smoke 需在持有密钥的环境按 P1-3 清单执行。

第五轮验收命令与结果（2026-12-19，P2）：

- `npm run check:quality`：EXIT=0（lint / typecheck / boundaries / complexity / framework / contracts / coverage；复杂度基线保持 141，框架基线按 ADR 0014 修订为 kernel 72 文件 / 14082 行并登记新拆分的 `plugin-process-cache-events.ts` / `plugin-process-env.ts`）。
- 后端全量 `npm test`：**1885 例，1883 passed / 2 skipped / 0 failed**（267 suites）。
- 定向：`core/chat/tests/cache-explicit.spec.ts` 11 passed；`cache-autotune.spec.ts` + `cache-optimization.spec.ts` 30 passed；`kernel/tests/process-plugin.spec.ts` 「子进程 L3」1 passed；`server/tests/stats-cache-insights.spec.ts` 4 passed。
- 前端：`npm run ui:typecheck` 通过；`npm --prefix ui test` **35 文件 / 161 例**；`npm run ui:build` 成功；`e2e/stats-redesign.spec.ts` **7 passed**（含洞察卡/按运行下钻/负净省断言与 390px axe）；全量 Playwright E2E **278 passed（8.4m）**。
- 本轮踩坑与修正：`cache-explicit.spec.ts` 联合类型收窄（`third.ok ? third.reused : undefined`）修 typecheck；`autotune.ts` 改从 `kernel/plugin-api` 引 `ProviderCacheStats` 过依赖边界；内核拆分 `plugin-process-cache-events.ts`/`plugin-process-env.ts` 并抽 `registerToolSafely`、UI 抽 `RunBillingCache.tsx` 与标签映射压回复杂度基线；统计页按运行表改为 `table-layout: fixed` + 窄屏隐藏反馈/写入列，消除 `scrollable-region-focusable` axe 违规并去除横向滚动；`stats-redesign.spec.ts` 的 `richStats` mock 补 `insights`/`byRun` 并修正 E2E 启动使用已构建 `ui/dist` 需先 `npm run ui:build`。
- 已知待办（第五轮当时）：Gemini/Qwen/Kimi 显式资源尚未接主链；第七轮已补齐主链接入与 Gemini 原生协议（`cache.l3.explicitResources` 默认关闭），真实供应商 live smoke 仍按 P1-3 清单在持有密钥环境发布前手动执行。

第七轮验收命令与结果（2026-12-19，显式资源理论闭环）：

- 实现范围：`ChatCachePlan` / `CachePolicyConfig.explicitResources` 贯通；新增 `core/chat/gemini.ts` 与 `gemini-stream.ts` 原生协议与流式主链；`core/chat/cache/explicit-runtime.ts` 接入 `provider.ts`（Gemini cachedContents 远程 create/reuse/续期/DELETE；Qwen/Kimi 请求体注入；400 剥离显式资源并释放远程资源/回落自动缓存）；设置页 L3 增加「显式资源」开关（默认 false），模型画像与预览支持 `explicitResource`；`server/usecases/provider-support.ts` 与 `providers.ts` 支持 `gemini` 协议、模型列表与工具调用探测。
- 测试：新增 `core/chat/tests/gemini.spec.ts` 8 例（协议纯函数、运行时 acquire/复用/释放/失败回落、Qwen/Kimi 注入、策略门控、Gemini SSE 主链、400 降级释放、Qwen/Kimi 主链）；`server/tests/model-tool-check.spec.ts` 循环覆盖 `gemini` 7 passed。定向合计 108 passed（gemini / cache-explicit / anthropic / cache-optimization / model-tool-check / provider-diagnostics / provider-usecases / cache-admin）。
- `npm run check:quality`：EXIT=0（lint / typecheck / boundaries / complexity / framework / contracts / coverage；复杂度基线保持 141，框架基线按 ADR 0014 修订为 kernel 72 文件 / 14105 行、`coreSdkImporters` 36→37）。
- 后端全量 `npm test`：**1894 例，1892 passed / 2 skipped / 0 failed**（267 suites）。
- 前端：`npm run ui:typecheck` 通过；`npm --prefix ui test` **35 文件 / 161 例**；`npm run ui:build` 成功。
- 真实渠道待验收（不伪称已验证）：Gemini `cachedContents` 真实创建/续期/删除与 `cachedContentTokenCount`、Qwen `prompt_cache_options.mode='explicit'`、Kimi Chat Completions/Anthropic 顶层 `cache_control`、GPT-5.6+ explicit 真实网关接受度，以及官方真实 Key 的完整 live smoke。默认关闭显式资源开关，真实渠道到位后开启复验。

第六轮验收：Magpie `never-stuck` 免费路由组真实环境初验（2026-12-19）：

- **入口配置**：本机 Magpie 网关 `http://127.0.0.1:3425/v1`，路由组 `group/never-stuck`（配置 26 个成员 / 8 家供应商，`routing: order`）。不修改 Magpie 配置；先用现成 `npm run smoke:cache -- --strict` 验组入口，再对同组成员模型做多供应商直连抽样（原因：`order` 组在首个健康成员可用时不会轮询到后面成员，仅调组入口无法覆盖多供应商）。
- **组入口 OpenAI 路径**：`ok=true`；第一次 usage `reported`，输入 1942 / 读 0 / 写 0；第二次 输入 1942 / **读 1920** / 写 0；无降级。Magpie 日志显示同窗口探针先遇到 `loomy/spark-x2.6` 429 后自动落到 `workbuddy/hy4flash-free`（`X-Magpie-Provider: workbuddy`），正式 smoke 两次均由 workbuddy 服务。
- **组入口 Anthropic 路径**：`ok=true`；第一次 `loomy/spark-x2.6` 输入 2257 / 读 0；第二次 loomy 429 后自动落到 `workbuddy/hy4flash-free`，输入 1942 / **读 1920**；无降级。验证了 Anthropic 请求体构造、usage 映射与失败回落链路均可用。
- **多供应商成员抽样（OpenAI 路径，同一约 2k token 固定前缀连续两次）**：
  - 命中通过（6 家 / 7 个模型）：`workbuddy/hy4flash-free`（经由组入口，1920/1942）、`workbuddy-ai/deepseek-v4.1-flash`（1792/2040）、`opencode-zen-free/hy4-flash-free`（2304/2377）、`opencode-zen-free/deepseek-v4.1-flash-free`（2560/2625）、`catpaw/longcat-2.5`（19584→21632 / 21693，首次已有共享缓存）、`raccoon/sn-sensenova-6-8-flash-lite`（1792/2039）、`loomy/spark-x2.6`（1728/2257，两次均已有命中）。
  - 未命中（1 家 / 3 个模型）：`kiro/deepseek-3.2`、`kiro/qwen3-coder-next`、`kiro/glm-5` 均返回 200 且 usage `reported`，但两次输入 3235 / 读 0 / 写 0。判定为供应商线路当前未提供/未透传前缀缓存命中，不是请求体或 usage 解析报错；这些模型不应计入“有缓存收益”验收面。
  - 上游拒绝（1 家 / 2 个模型）：`cline/google/gemma-4-31b-it:free`、`cline/openrouter/free` 均 HTTP 404 `model not supported`，属于免费线路不可用，待上游恢复后复验。
- **结论与边界**：Maharness 的 OpenAI / Anthropic 请求构造、稳定前缀、usage 归一化与 `cache-live-smoke` 判定链路在 Magpie `never-stuck` 真实免费模型上初验通过（6 家供应商真实命中，组入口双协议通过，400 降级链未触发）；Kiro 抽样的 3 个模型和 Cline 的 2 个模型暴露了“组内并非所有免费线路都支持缓存或可用”，与 Maharness 缓存模块本身区分记录。**未覆盖**（截至第六轮）：Gemini/Qwen/Kimi 显式资源 `cachedContents` 真实渠道实测（第七轮已完成代码/协议/测试闭环，默认关闭）、GPT-5.6+ `prompt_cache_options.mode='explicit'` 真实网关接受度（`never-stuck` 组内无 GPT-5.6+ 模型）。证据存档：`D:\Temp\cache-never-stuck-acceptance-2026-12-19\summary.json` 与同目录原始日志。

新增能力的验收门槛（后续开发遵守）：

1. 新供应商必须同时补：画像、usage 方言样例、请求字段单测、400 降级测试、文档矩阵。
2. 新计费口径必须同时验证：reported / absent / 0 命中 / 写入溢价 / 未知价格五种情况。
3. 任何缓存改动必须跑 `check:quality` 与缓存定向测试；触及 L1/L2 持久化必须跑跨租户隔离与重启恢复。

---

## 十一、后续路线图（按优先级）

### P1（下一步优先，影响正确性/可配置性）

1. **GPT-5.6+ explicit 模式验证**：用真实网关/供应商小请求验证 `prompt_cache_options: { mode: 'explicit' }` 是否被接受、是否必要关闭默认隐式断点；验证通过后在 `ChatCachePlan` 增加显式模式字段并由 `openai-cache-body.ts` 按画像/策略发送；保存典型错误响应 fixture 供无密钥回归。
2. **模型画像与 usagePaths 持久化 + 设置页 UI**：在模型/供应商能力表中落库 `CacheCapabilityOverride` 全部字段；设置页增加高级折叠区（只对开发者模式或显式展开可见），提供合法值校验与“生效画像预览”；`cacheUsagePaths` 支持 JSON pointer 形式自定义映射，并回显到诊断接口。
3. **真实供应商 live smoke**：建立可选环境变量门控的 smoke 测试（OpenAI / Anthropic / DeepSeek / 一个长尾网关），校验真实响应 usage 字段与缓存提示接受度；不把密钥写入仓库，默认不进普通 CI，作为发布前清单。
4. **降级记忆可观测**：在诊断/设置页显示当前被记住的降级路由（provider|model、禁用提示、过期时间），支持手动清除。

#### P1 实施台账（2026-12-19 第四轮，按上表顺序落地）

- [x] **P1-1 GPT-5.6+ explicit 模式**：`ChatCachePlan.gpt56Explicit` + `cache.l3.gpt56Explicit`（默认 false）；`openai-cache-body.ts` 仅在开启时发送 `prompt_cache_options: { ttl, mode: 'explicit' }`，默认不发 `mode`；`degradeOpenAIHints` 改为逐层顺序剥离（修复原数组字面量 eager 执行导致一次剥多层的问题）；真实网关 400 样例 `core/chat/tests/fixtures/gpt56-explicit-rejected.json`；设置页 L3 控件新增「显式断点（实验）」复选。**真实网关接受度仍待 P1-3 用真实 Key 验证**，未验证前保持默认关闭。
- [x] **P1-2 模型缓存画像与 usagePaths 持久化**：`models.cache_profile` JSON 列（bootstrap 幂等 `ALTER TABLE`，`pullModels` 保留已有覆盖）；8 字段白名单校验/归一化（`server/usecases/model-cache-profile.ts`）；`PATCH /api/providers/:id/models?model=` 对象替换 / `null` 清空 / 省略保留；`POST /api/providers/:id/cache-profile/preview` 无副作用回显生效画像与请求计划；供应商诊断仅对存在覆盖的模型回显 `cacheProfile` 与 `effectiveCacheProfile`（保持无覆盖诊断响应兼容）。`usage.ts` 支持点路径与 RFC 6901 JSON Pointer（`~0`/`~1` 转义、拒绝原型污染键），优先于内置启发式，自定义方言随 usage 结果回显。设置页「模型供应商」底部原生 `<details>` 高级折叠区（防抖预览、按 TTL 写入倍率、usagePaths、提示禁用、保存/恢复默认）。
- [x] **P1-3 真实供应商 live smoke**：新增 `scripts/cache-live-smoke.ts` 与 `npm run smoke:cache`，环境变量门控（OpenAI / Anthropic / DeepSeek / 长尾网关各自 `CACHE_SMOKE_*_KEY|BASE_URL|MODEL`，网关另支持 `USAGE_PATHS` / `USAGE_DIALECT` / `PROTOCOL`），约 2k token 稳定前缀连续两次非流式小请求；断言第二次 usage `reported` 且读/写 > 0、400 自动降级并记录降级链；`--strict` 未配置即失败，`CACHE_SMOKE_REQUIRE_EXPLICIT=1` 要求显式模式不被降级。**发布前清单**：① 在持有 Key 的环境执行 `npm run smoke:cache -- --strict`（GPT-5.6+ 目标加 `CACHE_SMOKE_EXPLICIT=1 CACHE_SMOKE_REQUIRE_EXPLICIT=1`）；② 打开设置页确认生效画像预览与降级记忆面板；③ 观察统计页按线路对账。脚本本身不进入普通 CI、不读取仓库密钥。
- [x] **P1-4 降级记忆可观测与手动清除**：`listDisabledHints(now)` 返回排序清单且自动清理过期项；`GET /api/cache/hints` / `DELETE /api/cache/hints?provider=&model=`（缺参 400、清全部、chat 服务缺失降级）；设置页缓存卡新增折叠面板（剩余过期时间、单条/全部清除）。HTTP 契约测试通过 `data/cache-hints.json` 注入初始记忆，验证插件装载隔离下的真实读盘恢复与清除写盘。

### P2（能力扩展，按收益排）

1. **显式缓存资源生命周期（Gemini/Qwen/Kimi）**：新增原生协议适配器与 `ExplicitCacheManager`（create/update TTL/reuse/delete、资源 ID 缓存、账单计量、失败回落自动缓存、跨会话隔离）；先在 core 提供接口与 mock 单测，再接真实协议。
2. **跨进程 L3 统计回传**：若插件子进程需要主进程账本视图，增加 IPC 汇总而不是共享 SQLite 文件。
3. **自动调参与预测**：用 L3 历史命中/复用数据估算 `expectedReuse/expectedIdleMs`，只在 `auto` 模式给出保守建议，不自动开启付费写入。
4. **运营视图增强**：统计页按 run/模型下钻净节省、反馈覆盖率告警、缓存命中率骤降的 changeReason 归因卡片；RunDiagnostics 展示 RunRecord 缓存聚合字段。

#### P2 实施台账（2026-12-19 第五轮，按上表顺序落地）

- [x] **P2-1 显式缓存资源生命周期（core 接口/协议适配层 + 管理器 + 主链接入）**：新增 `core/chat/cache/explicit-types.ts`、`explicit-manager.ts`（按 family/provider/model/sessionKey/prefixHash 复用、临近过期续期、删除/清会话/sweep、`maxResources` 淘汰、失败 `fallback:'automatic'`、存储计费 `storageTokenMs`/`storageCostUsd`）、`gemini-cached-content.ts`（REST `cachedContents` create/patch ttl/delete 真实传输与 body 构造）与 `inline-explicit-cache.ts`（Qwen `cache_control` + 顶层 `prompt_cache_options`、Kimi Chat Completions 隐式 TTL、Kimi Anthropic 顶层 `cache_control`，本地租约 `remote:false`）。第七轮补齐：`ChatCachePlan` 显式字段与 `cache.l3.explicitResources`（默认 false）策略门控；`provider.ts` 主链接入 `ExplicitCacheRuntime`（acquire/释放/400 降级剥离并回落自动缓存）；Gemini 原生协议与流式主链；设置页 L3「显式资源」开关与模型画像 `explicitResource` 字段；`core/chat/tests/gemini.spec.ts` 8 例与 `cache-explicit.spec.ts` 11 例通过。**边界**：默认关闭，真实供应商 live smoke 待持有渠道后按 P1-3 清单验收。
- [x] **P2-2 跨进程 L3 统计回传**：`kernel/plugin-process-protocol.ts` 新增 `CacheIpcEvent`（`usage`/`prefix`/`saved`）与 `HostToParent` 的 `cache-event`；`kernel/plugin-process-host.ts` 改用 `kernel/plugin-process-cache-events.ts` 的 `createCacheEventQueue(send)`，同一微任务批次事件合并一次回传；`kernel/plugin-process.ts` 的 `onMessage` 收到后调用 `applyCacheIpcEvents` 校验并写入主账本；同时把最小环境变量透传抽至 `kernel/plugin-process-env.ts` 并从原文件再导出，`register` 分支抽出 `registerToolSafely` 压复杂度。`kernel/tests/process-plugin.spec.ts` 新增「子进程 L3 缓存账本增量经 IPC 回传主进程聚合」通过；ADR 0014 修订登记 kernel 72 文件 / 14082 行。
- [x] **P2-3 L3 账本自动调参与复用预测**：新增 `core/chat/cache/autotune.ts`（`AUTOTUNE_MIN_SAMPLES=5`、`predictReuseFromHistory`、`autoTuneSuggestion`）；`pricing.ts` 新增 `idleThresholdMs(ttl)`；`policy.ts` 的 `pickTtl` 在 `auto` + 显式 `longTtl` + L3 预测下才升级长 TTL，默认 auto 保持短 TTL；`agent-model-attempt.ts` 从 `kernel.cache.stats().byProvider` 取同 provider/model 历史传入 `buildCachePlan`。`core/chat/tests/cache-autotune.spec.ts` 与 `cache-optimization.spec.ts` 合计 30 例通过。
- [x] **P2-4 缓存运营视图增强**：`server/routes/stats-cache.ts` 扩展 `cacheL3View(cache, runs, llmSteps)`：`byRun`（近 10 条有缓存聚合运行，按净节省降序，含反馈/命中/写入/溢价/毛省/净省）与 `insights`（反馈覆盖率 none/ok/watch/alert 阈值、命中率骤降近 5 步 vs 前 5 步 ≥15pt 判定及 `changeReason` 归因）。`server/routes/stats.ts` 传入 `store.runs.list(tenantId)` 与 `kernel.trace.query(undefined,{type:'llm_call'})`。UI：`cache-types.ts` 增类型；`CacheInsights.tsx` 洞察卡、`CacheRunLedger.tsx` 按运行下钻表、`CacheRecoveryPanel` 挂载；运行检修台新增 `RunCacheLedger.tsx`（缓存账本）与 `RunBillingCache.tsx`（计费提示 + 缓存账本），`RunDiagnostics.tsx` 以一行挂载并抽出标签避免行长超基线。单测：`server/tests/stats-cache-insights.spec.ts` 4 例 + `ui/src/tests/cache-insights.spec.tsx` 4 例；`stats-redesign.spec.ts` mock 扩展 `insights`/`byRun` 并断言洞察卡与按运行净节省（含负净省警示）。

---

## 十二、风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 厂商 API 演进（GPT-5.6 写缓存、Anthropic 顶层字段差异） | 字段被拒或画像过期 | 画像版本化 + 400 自动降级 + 持久化记忆 + 月度 live smoke |
| 中转网关剥离字段/不返回 usage | 统计失真、误判 0 命中 | reported/absent 分流 + 模型画像 `cacheUsagePaths` 持久化（支持 JSON Pointer，设置页可预览生效画像）+ 按线路对账 + 未知价格不编造 |
| 写入溢价/存储费导致净亏损 | 成本反升 | 盈亏平衡门控 + 长 TTL 默认关 + 写入溢价上限 + 默认不预热 |
| 前缀被 system/tools/压缩改动 | 命中率骤降 | canonical 指纹 + 稳定排序 + 动态内容只追加尾部 + epoch/changeReason + 单测锁序 |
| 长 TTL 数据保留隐私 | 数据驻留更久 | 默认短 TTL；1h/12h/24h 必须 opt-in；设置页显示保留时长 |
| 长尾供应商不兼容 | 请求 400 | 画像保守 + 逐级降级重试 + 记忆文件失败退回内存 |
| 复杂度/框架基线回退 | CI 失败 | 新逻辑优先放 core/cache 或 server/run；内核增量写入 ADR 0014 登记 |
| 多租户缓存串用 | 数据/成本泄漏 | L1/L2 schema v3 存 tenantId，跨租户覆盖拒绝，v2 冷启动 |

---

## 十三、参考来源

- OpenAI Prompt Caching（自动缓存、`prompt_cache_key`、retention、GPT-5.6 选项与写缓存）：https://platform.openai.com/docs/guides/prompt-caching
- Azure OpenAI Prompt Caching（最小前缀、cached_tokens/cache_write_tokens）：https://learn.microsoft.com/azure/ai-foundry/openai/how-to/prompt-caching
- Anthropic Prompt Caching（cache_control、顶层/显式断点、5m/1h TTL、cache_creation）：https://platform.claude.com/docs/en/build-with-claude/prompt-caching
- Google Gemini Context Caching（隐式/显式、cachedContentTokenCount）：https://ai.google.dev/gemini-api/docs/caching
- Google Gemini API Pricing：https://ai.google.dev/gemini-api/docs/pricing
- DeepSeek 上下文硬盘缓存（prompt_cache_hit_tokens/miss、64 token 块）：https://api-docs.deepseek.com/zh-cn/guides/kv_cache
- 阿里云百炼 Context Cache（显式/隐式、TTL、计费倍率）：https://help.aliyun.com/zh/model-studio/context-cache
- Kimi 上下文缓存（cached_tokens/cache_write_tokens）：https://platform.kimi.com/docs/guide/use-context-caching-feature-of-kimi-api
- OpenRouter Prompt Caching 与 Usage Accounting（cached_tokens/cache_write_tokens/cost、sticky routing）：https://openrouter.ai/docs/guides/best-practices/prompt-caching 、https://openrouter.ai/docs/cookbook/administration/usage-accounting
- xAI Prompt Caching：https://docs.x.ai/developers/advanced-api-usage/prompt-caching
- Mistral Prompt Caching：https://docs.mistral.ai/capabilities/prompt_caching
- 仓库内实现与设计：`web-agent/docs/缓存体系设计.md`、`web-agent/kernel/cache-types.ts`、`web-agent/kernel/cache-ledger.ts`、`web-agent/kernel/cache.ts`、`web-agent/kernel/model-call.ts`、`web-agent/server/run/usage.ts`、`web-agent/server/run/usage-delta.ts`、`web-agent/server/run-store.ts`、`web-agent/core/chat/cache/*`

---

## 附录：实施台账（简）

- **第一轮（2026-12-19，提交 `421900d`）**：建立 L3 账本 + 全供应商画像/策略/usage/请求适配/设置与统计页/走纸带附笺；新增 ADR 0014 与内核账本文件。
- **第二轮（2026-12-19，提交 `743b2cb`）**：对照官方文档修复 10 类问题（L1/L2 tenant 持久化、RunMeter 真实成本、usage 缺 TTL 兜底、策略显式授权、Anthropic 断点顺序、400 降级保留错误体、hints TTL/LRU、前缀指纹锚点、GPT-5.6 正则、净节省显示口径）。
- **第三轮（2026-12-19，本文件 + 当前提交）**：修复 RunRecord/ModelCallRecord 真实成本与净节省聚合、失败流缓存结算、hints 跨重启持久化、plugin-process-host CachePort 空桩；补齐单测与完整版基线文档。
- **第四轮（2026-12-19，P1 实施）**：落地 P1-1 explicit 模式与逐层降级、P1-2 模型缓存画像/usagePaths 持久化与设置页高级编辑器、P1-3 环境变量门控 live smoke、P1-4 降级记忆观测与清除；新增 `core/chat/cache/diagnostics.ts`、`server/usecases/model-cache-profile.ts`、`server/routes/cache-admin.ts`、`server/tests/cache-admin.spec.ts`、`scripts/cache-live-smoke.ts` 与设置页 `CacheProfileEditor.tsx` / `CacheHintsPanel.tsx`。质量门禁与全量回归结果见本节「第四轮验收」。
- **第五轮（2026-12-19，P2 实施）**：落地 P2-1 explicit 资源管理器/Gemini/Qwen/Kimi 适配器、P2-2 子进程 L3 IPC 回传与内核边界拆分、P2-3 autotune 复用预测接入策略、P2-4 统计页洞察卡/按运行下钻与运行检修台缓存账本；新增 `core/chat/cache/{explicit-types,explicit-manager,gemini-cached-content,inline-explicit-cache,autotune}.ts`、`kernel/plugin-process-cache-events.ts`、`kernel/plugin-process-env.ts`、`server/tests/stats-cache-insights.spec.ts`、`ui/src/components/stats/{CacheInsights,CacheRunLedger}.tsx`、`ui/src/components/{RunCacheLedger,RunBillingCache}.tsx`、`ui/src/tests/cache-insights.spec.tsx`。质量门禁与全量回归结果见本节「第五轮验收」。
- **第六轮（2026-12-19，Magpie 免费路由组初验）**：用本机 Magpie `group/never-stuck` 路由组 + 同组成员抽样跑真实 `cache-live-smoke`；OpenAI/Anthropic 两条协议入口均通过（第二次命中 1920 token），6 家供应商 / 7 个模型真实命中，Kiro 3 模型无命中、Cline 2 模型 404 记上游限制；未改 Magpie 配置。详见本节「第六轮验收」及 `D:\Temp\cache-never-stuck-acceptance-2026-12-19\`。
- **第七轮（2026-12-19，显式资源理论闭环）**：`ExplicitCacheRuntime` 接入 `provider.ts` 主链，`cache.l3.explicitResources`（默认关）贯通策略与设置页；新增 Gemini 原生协议 `core/chat/gemini.ts`、`gemini-stream.ts` 与 `provider-support.ts` Gemini 探测/模型列表；新增 `core/chat/tests/gemini.spec.ts` 8 例并扩 `model-tool-check.spec.ts` 覆盖 gemini；ADR 0014 登记 kernel 72 文件 / 14105 行、`coreSdkImporters` 37。详见本节「第七轮验收」。