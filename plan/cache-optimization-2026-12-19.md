# maharness 缓存适配与高命中率优化方案

> 日期：2026-12-19
> 状态：待评审 / 待按阶段实施
> 范围：L3（Provider 前缀缓存）全供应商适配、L1/L2 兼容性护栏、用量与成本核算、前缀稳定性工程、配置与观测。
> 目标：**对所有供应商与模型都能安全适配、如实计量、尽量命中、净成本最优**；不改变模型输出语义，不为命中率牺牲正确性。

---

## 一、结论摘要

当前缓存体系已经有正确的地基：L1/L2 分开、L1 按 `provider + model + system + 工作区 + 日期 + 工具面` 隔离、L3 依赖消息只追加。但离“全供应商高命中、高经济性”还差五块：

1. **请求侧只接通了 DeepSeek/OpenAI 自动缓存，显式缓存提示基本没发**：OpenAI 兼容体没有 `prompt_cache_key` / `prompt_cache_options` / `prompt_cache_retention`；Anthropic `buildBody` 没有 `cache_control`，原生 Claude 线路基本不会产生缓存写入。
2. **usage 方言覆盖不全，且 0 命中被漏记**：`normalizeUsage` 只认 DeepSeek/OpenAI/Anthropic 三种字段；忽略 `cache_write_tokens`、`cache_creation.ephemeral_*`、Gemini `cachedContentTokenCount`、Bedrock `cacheReadInputTokens` 等；`agent-model-settle.ts` 只在 `cachedInput > 0` 时记账，真实 0 命中请求不进分母，导致统计偏乐观。
3. **前缀会在关键路径被自己打断**：`resolveToolPlan` 最后一轮把 `tools` 变成 `[]`，直接改变请求最前面的工具定义，最后一轮（往往上下文最大）大概率全 miss；压缩会替换历史摘要，造成一次性重写；没有统一的 `prefixFingerprint` / `cache epoch` / 变更原因。
4. **成本核算不区分缓存价**：`savedCost = cachedInput × 完整输入价`，没算 OpenAI/DeepSeek/Gemini 的读取折扣，也没算 Anthropic 5m/1h、GPT-5.6+ 30m/12h 的写入加价与显式缓存存储费。
5. **观测是进程内计数器**：没有按 provider/model 拆分的持久化账本，也没有“无反馈 / 0 命中 / 缓存写入 / 覆盖度 / 净节省”口径。

核心策略一句话：**前缀稳定是命中率的地基，能力目录决定怎么发，usage 归一决定账本是否可信，ROI 门控决定值不值得写，降级重试保证长尾供应商可用。**

---

## 二、现状审计（代码证据）

| 位置 | 现状 | 缺口 |
|---|---|---|
| `core/chat/openai-body.ts` | 只发标准 `model/messages/stream/stream_options/tools/...` | 无 `prompt_cache_key`、`prompt_cache_retention`、GPT-5.6+ `prompt_cache_options`；未知中转可能因多字段 400，需要能力门控 |
| `core/chat/anthropic.ts` | `buildBody` 只输出 system/messages/tools/temperature/max_tokens | 未发顶层或块级 `cache_control`，原生 Anthropic 缓存未启用；未处理 5m/1h TTL 成本 |
| `core/chat/provider.ts` `normalizeUsage` | 支持 DeepSeek `prompt_cache_hit_tokens`、OpenAI/智谱 `prompt_tokens_details.cached_tokens`、Anthropic `cache_read_input_tokens/cache_creation_input_tokens` | 没有 `cache_write_tokens`、Kimi/OpenRouter/Gemini/Bedrock 别名；不区分 TTL 写入构成；错误地把“未识别”与“0 命中”都变成 `undefined/跳过` |
| `core/chat/agent-model-settle.ts` | 仅 `cachedInput > 0` 时 `recordProviderCacheHit` 并算 `savedCost` | **真实 0 命中不计分母**；未计 cache write 成本；`estimateCost` 按完整输入价算总账；Trace 只记 `tokensCached` |
| `core/chat/agent-model-plan.ts` | `finalTurn ? schemasForCall=[] : schemas`，最后一轮移除 tools | 改变请求前缀，末轮大概率全 miss，应改为保持 `tools` 不变 + `tool_choice: none` 或尾部提示（按 provider 能力） |
| `core/chat/agent-model-plan.ts` `recordPrefixReuse` | 用角色+content 估算相邻调用公共前缀 | 估算不含 system/tools 序列化差异；仅进程内，且不等于 provider 真实反馈 |
| `core/chat/compact.ts` | 超预算时用摘要消息替换早期片段（摘要锚点前保留） | 压缩必然重写前缀，触发一次缓存重置；缺“压缩即新 epoch”的显式标识与首轮重建策略 |
| `kernel/cache.ts` | L1/L2 持久化；L3 计数器仅在内存 | L3 无 provider/model 维度、无持久化；L1 默认关闭、隔离键已包含 provider/model（保留）；L2 与模型无关 |
| `kernel/modelCatalog.ts` / `models` 表 / Provider 设置 | 模型画像有 context/vision/tools/reasoning/price | 无缓存机制、最小前缀、TTL、读写倍率、usage 方言、显式缓存能力字段 |

---

## 三、目标与非目标

### 目标

1. **全供应商可适配**：官方 OpenAI/Azure、Anthropic、Google Gemini、DeepSeek、阿里 Qwen、Moonshot Kimi、智谱 GLM、xAI Grok、Mistral、OpenRouter、各类 NewAPI/LiteLLM 中转、Ollama/vLLM/SGLang 本地服务，均有明确 profile 与降级路径。
2. **高命中率**：最大化可缓存前缀的长度与稳定性；能发提示的线路发对提示；不能发提示的线路至少吃自动缓存并准确计量。
3. **高经济性**：按模型/供应商真实缓存价与写入/存储成本做净节省核算，用盈亏平衡门槛决定 TTL、断点与显式缓存创建；不为指标做无意义预热。
4. **如实观测**：区分“真实反馈 / 无反馈 / 0 命中 / 写入 / 写失败降级”，按 provider/model 持久化，能定位命中率下降原因。
5. **零语义回归**：所有缓存提示都是协议层附加物；不改消息内容、不跳过真实执行、L1 默认仍关闭。

### 非目标

- 不默认开启语义近似答案缓存，不用 L1 替代本轮真实模型调用。
- 不承诺 provider 缓存 100% 命中（各家均为 best-effort，受路由、TTL、容量影响）。
- 不自动后台发付费预热请求；任何付费探测必须用户触发且显示成本。
- 不为支持缓存引入行为差异（例如改变工具可见性或上下文事实）。

---

## 四、总体设计

### 4.1 分层与模块

保持三层缓存职责不变，在 L3 周围新增纯函数化的“缓存适配层”：

```
session/system/tools/history
        │
        ▼
PromptPrefixBuilder ──► canonical 序列化 + prefixFingerprint + cacheEpoch
        │
        ▼
CachePolicy（profile + 预估前缀 tokens + 会话复用预测 + 预算）
        │ 产出 CachePlan { hints, ttl, breakpoints, explicitResource? }
        ▼
Provider Adapter
  ├─ OpenAICompatibleAdapter  → prompt_cache_key / retention / options / breakpoints
  ├─ AnthropicAdapter         → 顶层/块级 cache_control + TTL
  ├─ GoogleAdapter (P2)       → 隐式 + 显式 cachedContents 生命周期
  └─ GenericAdapter           → 仅自动缓存 + 自定义 usage 路径
        │
        ▼
Provider SSE / JSON
        │
        ▼
UsageNormalizer（按方言解析 + 不变量校验）
        │ UsageBreakdown { inputTotal, uncached, cacheRead, cacheWrite{5m,1h,30m,12h}, output, feedback }
        ▼
CostCalculator（真实缓存价 + 写入/存储费 + provider 账单优先）
        │
        ├─► Kernel Cache 聚合（内存热态）
        ├─► 持久化账本（按 provider/model/day/run）
        └─► Trace / Stats / 告警
```

实现位置建议：

- `core/chat/cache/types.ts`：`CacheProfile`、`UsageBreakdown`、`CachePlan`、`CacheFeedback`、`PrefixFingerprint` 等纯类型。
- `core/chat/cache/profiles.ts`：内置 profile 注册表 + provider/model 匹配器 + 用户覆盖合并。
- `core/chat/cache/usage.ts`：方言解析与别名表（从 `provider.ts` 的 `normalizeUsage` 演进，保留导出兼容）。
- `core/chat/cache/pricing.ts`：按 `UsageBreakdown` 计算成本、毛节省、写入溢价、存储费、净节省。
- `core/chat/cache/policy.ts`：最小前缀门控、TTL 选择、盈亏平衡预测、显式缓存 ROI 门控。
- `core/chat/cache/prefix.ts`：canonical 序列化、`prefixFingerprint`、epoch 变更原因。
- `core/chat/cache/request-hints/`：`openai.ts`、`anthropic.ts`、`generic.ts`（生成请求字段；纯函数、可快照测试）。
- `core/chat/cache/explicit-resources.ts`（P2）：Gemini/Qwen 等显式缓存资源创建/复用/续期/释放。
- `provider.ts` / `anthropic.ts` / `openai-body.ts`：接入 plan，保留原有导出与行为开关。
- `kernel/types.ts`：`ModelCapability` 增加缓存 profile 字段；`ChatOptions` 增加 `cachePlan`（或 `cacheContext`），由 agent 侧传入 epoch/session/预估 tokens。
- `server/run/usage.ts`、`server/run-store.ts`、`server/routes/stats.ts`、`ui/src/components/stats`、`ui/src/components/trace`：账本、接口、展示。

### 4.2 核心数据模型

```ts
type CacheMechanism = 'automatic' | 'breakpoint' | 'explicit-resource' | 'none';

interface CacheProfile {
  family: string;                 // 'openai' | 'anthropic' | 'gemini' | 'deepseek' | 'qwen' | 'kimi' | 'glm' | 'xai' | 'mistral' | 'openrouter' | 'generic' | 'local'
  mechanism: CacheMechanism;
  hints: {
    promptCacheKey?: boolean;     // OpenAI/xAI/Mistral/网关路由亲和
    retention?: boolean;          // prompt_cache_retention: 'in_memory' | '24h'
    gpt56Options?: boolean;       // prompt_cache_options + breakpoints
    anthropicCacheControl?: 'top-level' | 'explicit' | 'both';
  };
  minPrefixTokens: number;        // OpenAI 1024；DeepSeek 64；Qwen 1024；Gemini 1024/2048；Anthropic 按模型
  maxBreakpoints?: number;        // Anthropic 显式最多 4；GPT-5.6 每请求最多 4
  ttlOptions: ('5m' | '30m' | '1h' | '12h' | '24h')[];
  defaultTtl: '5m' | '30m' | '1h' | '12h' | '24h';
  pricing: {
    readMultiplier: number;       // 例如 0.1 / 0.25 / 0.5
    writeMultiplier: Partial<Record<'5m' | '30m' | '1h' | '12h', number>>;
    storagePerMTokHour?: number;  // Gemini/Qwen 显式缓存按小时
    discountByModel?: boolean;    // 真实折扣随模型不同时以模型画像为准
  };
  usageDialect: string;           // 'openai' | 'deepseek' | 'anthropic' | 'gemini' | 'bedrock' | 'kimi-chat' | 'generic'
  usagePaths?: string[];          // 长尾供应商自定义 JSON path，如 usage.prompt_tokens_details.cached_tokens
}
```

```ts
interface UsageBreakdown {
  inputTotal: number;             // 总输入（含 read + write + uncached，统一口径）
  uncachedInput: number;
  cacheRead: number;
  cacheWriteTotal: number;
  cacheWriteByTtl?: Partial<Record<'5m' | '30m' | '1h' | '12h', number>>;
  output: number;
  feedback: 'reported' | 'absent'; // absent = 供应商未返回任何缓存字段（不是 0 命中）
  raw?: Record<string, unknown>;   // 仅调试/兼容，不默认落库
}
```

```ts
interface CachePlan {
  prefixFingerprint: string;      // sha256(provider, model, protocol, canonical system, canonical tools, stable prefix)
  epoch: string;                  // 会话内前缀代数；变化时记录 reason
  changeReason?: 'initial' | 'new-epoch' | 'model-switch' | 'provider-switch' | 'system-change' | 'tools-change' | 'compaction' | 'date-rollover';
  estimatedPrefixTokens: number;
  hints: Record<string, unknown>; // 仅协议字段，由 adapter 合并进请求体
  ttl?: string;
  breakpoints?: number;           // 供 Anthropic/GPT-5.6 选择
  useExplicitResource?: boolean;
}
```

---

## 五、全供应商/模型适配矩阵

> 下表的费率、最小 token 数与字段名是内置默认值，均允许在模型画像/供应商高级设置中覆盖；以供应商当期账单为准。任何未知供应商默认走 `generic`：不主动发有风险的字段，只解析别名 usage，保证“不报错 + 不谎报”。

| 供应商 / 模型族 | 机制 | 请求侧策略 | usage 关键字段 | 默认经济策略 |
|---|---|---|---|---|
| **OpenAI GPT（GPT-5.6 之前）** | 自动前缀缓存，best-effort；in-memory 约 5–10 分钟空闲、最长约 1h；部分模型支持 `prompt_cache_retention: "24h"` 延长保留 | 前缀 ≥1024 tokens 自动参与；发送稳定 `prompt_cache_key`（按 profile 开启）；模型支持时可选 `prompt_cache_retention`；不发 `cache_control` | `prompt_tokens_details.cached_tokens` | 写入免费，保持稳定前缀即可；短前缀不额外折腾；24h retention 仅在长间隔复用场景 opt-in |
| **OpenAI GPT-5.6+** | 支持 `prompt_cache_options`（默认 30m TTL，可 12h）与显式 `prompt_cache_breakpoint`（每请求最多 4 个）；写缓存收费（30m 1.25×，12h 2.5×） | 稳定 `prompt_cache_key`；默认 30m；只在 profile 确认支持且会话复用预测成立时选择 12h；显式断点仅用于超长稳定文档/系统前缀，避免乱加 | `prompt_tokens_details.cached_tokens` + `cache_write_tokens`（含 `cache_write_tokens_details.ttl_30m/12h`；兼容 `input_tokens_details` 形态） | 默认 30m；12h 需 2 次以上未来读取或用户显式开启；按模型配置读写倍率 |
| **Anthropic Claude 原生** | 显式 `cache_control`：支持顶层自动缓存（自动把断点放在最后一个可缓存块）或块级显式断点（最多 4 个）；5m 默认 TTL（命中免费续期），1h 可选 | `buildBody` 顶层加 `cache_control: {type:"ephemeral", ttl?: "5m"|"1h"}`；对不支持顶层的中转回退到块级：system 末尾 + 稳定历史块；不超 4 个断点；不带 `tools` 时不硬塞断点 | `input_tokens`（不含缓存）、`cache_read_input_tokens`、`cache_creation_input_tokens`、`cache_creation.ephemeral_5m/1h_input_tokens` | 5m 默认（写 1.25×、读 0.1×）通常一次读取即回本；1h（写 2×）仅在预计空闲/工具耗时 >5 分钟且未来还会继续会话时开启 |
| **DeepSeek** | 自动磁盘上下文缓存；64 token 块；请求自动建缓存，落盘需数秒；best-effort；按实际命中计费 | 不发额外参数，保持前缀严格追加；无需断点 | `prompt_cache_hit_tokens` + `prompt_cache_miss_tokens`（和=总输入） | 读约 0.1×，无写入费；只要前缀稳定就全自动；短于 64 token 无缓存可命中 |
| **Google Gemini（隐式）** | 默认开启隐式缓存；按模型折扣（约 75%–95% 不等）；最小前缀约 1024（Flash）/2048（Pro）；隐式最长约 24h | OpenAI 兼容端点优先走自动；稳定前缀；不发送不支持的 `cache_control`；原生协议若接入则读 `usageMetadata` | `cachedContentTokenCount`（原生）；OpenAI 兼容映射时兼容 `cached_tokens` | 自动缓存无写入费，保持前缀稳定；不做显式预热 |
| **Google Gemini（显式 `cachedContents`）** | 通过 `cachedContents` 资源创建显式缓存，设 TTL/expireTime，按存储时长 + 缓存 token 计费 | P2 才接入：仅对长静态前缀、多轮高频复用创建资源；请求引用 `cachedContent`；按 TTL 续期/释放 | 隐式/显式统一 `cachedContentTokenCount`；单独记存储费 | 预测复用次数覆盖“写入/存储费”才创建；单次问答不创建 |
| **阿里 Qwen / Model Studio** | 隐式缓存 + 部分模型显式缓存（explicit 典型写 1.25×、读 0.1×，默认 TTL 5 分钟、命中续期；implicit 典型读 0.2×）；最小约 1024 tokens | 自动缓存优先；仅对 profile 标记支持显式的模型加 `cache_control` 或显式 API；普通 OpenAI 兼容默认不发自定义字段 | 兼容 OpenAI 风格 `prompt_tokens_details.cached_tokens`；显式写入字段按实际返回补别名 | 默认隐式（无写费）；显式在长文档多问且预计 ≥1–2 次读取时启用 |
| **Moonshot Kimi** | Chat Completions 自动前缀缓存；支持 `stream_options.include_usage=true` 才返回完整 usage；Messages 形态支持 `cache_control`；有 5m/1h TTL 与显式缓存接口 | 确保 `stream_options.include_usage=true`；按协议发顶层 `cache_control`/`prompt_cache_options`（能力门控）；稳定 `prompt_cache_key`（若支持） | Chat：`prompt_tokens_details.cached_tokens` + `cache_write_tokens`；Responses：`input_tokens_details.*`；Messages：`cache_read_input_tokens`/`cache_creation_input_tokens` | 自动优先；1h TTL 需确认有使用 h 级 TTL 的模型与收益 |
| **智谱 GLM** | 自动前缀缓存（部分模型最小 512 tokens） | 不发自定义提示；稳定前缀 | 常见 `prompt_tokens_details.cached_tokens`；未返回则标记 `absent` | 读折扣按模型画像；无写费，保持前缀即可 |
| **xAI Grok** | 自动前缀缓存；Chat Completions 支持 `prompt_cache_key`（映射到会话亲和）；服务器本地 best-effort，可能因负载/重启淘汰 | 发送稳定 `prompt_cache_key`；不依赖显式断点 | `prompt_tokens_details.cached_tokens`（或实际返回别名） | 读约 0.25×、无写费；保持前缀 + 亲和键；不把命中当保证 |
| **Mistral** | 自动前缀缓存；使用 `prompt_cache_key` 提升同前缀请求落同缓存轨道的概率；读约 0.1× | 发送稳定 `prompt_cache_key`；不发送 `cache_control` | `usage.prompt_tokens_details.cached_tokens`（仅命中时出现） | 无写费；稳定 key + 前缀 |
| **OpenRouter / 中转聚合（NewAPI/LiteLLM 等）** | 取决于上游；多数统一在 `prompt_tokens_details` 返回 `cached_tokens` / `cache_write_tokens`；部分支持 `prompt_cache_key` 做 sticky routing | 默认走安全自动缓存；能识别 profile 的网关开启 `prompt_cache_key`；不把 Anthropic 专属字段盲发给未知网关；对 400 未知字段做一次去提示重试并记住降级 | 先读 `prompt_tokens_details.cached_tokens/cache_write_tokens`、`cache_read_input_tokens`、`prompt_cache_hit_tokens` 等标准别名；支持每供应商 `usagePaths` 覆盖；若返回 `usage.cost` 则记为账单实收 | 无法确认上游时只吃自动缓存；优先选稳定上游/开启 sticky，统计按 provider/model 分开看 |
| **Azure OpenAI / AWS Bedrock / Vertex** | 协议能力与各自上游一致；Azure 同 OpenAI；Bedrock Converse 用 `cacheReadInputTokens`/`cacheWriteInputTokens`；Vertex 用 `cachedContentTokenCount` | 通过 profile 指定方言与提示能力；不改公共协议默认值 | 别名覆盖：`prompt_tokens_details.*`、`cacheReadInputTokens`、`cacheWriteInputTokens`、`cachedContentTokenCount`、`cache_creation` | 与对应模型族一致；显式资源只在 P2 接入 |
| **Ollama / vLLM / SGLang 本地** | 本地前缀缓存/RadixAttention 自动；部分 OpenAI 兼容实现返回 `prompt_tokens_details.cached_tokens` | 稳定前缀即可；不打断工具数组 | 有则读取，无则 `absent`；`priceIn/out=0` 时只统计 token 命中/TTFT，不算钱 | 不涉及费用；目标是 TTFT 与 GPU 计算节省；不做付费策略 |

### 5.1 适配优先级

- **P0 必须覆盖**：OpenAI 兼容（GPT 全系 + DeepSeek + Kimi/Qwen/GLM/Grok/Mistral 的 OpenAI 兼容入口）、Anthropic 原生、OpenRouter/未知中转安全降级。
- **P1 完成**：GPT-5.6+ 的 `prompt_cache_options` / 写入计费、Anthropic 顶层/显式双模式、usage 全别名与自定义路径。
- **P2 视 ROI 接入**：Gemini 显式 `cachedContents`、Qwen/Kimi 显式缓存资源、Bedrock/Vertex 原生协议适配；只有实测收益 > 复杂度时才启用，默认仍走自动缓存。

---

## 六、请求侧适配细节

### 6.1 OpenAI 兼容族

`openai-body.ts` 增加可选的 `cachePlan`（纯函数），按 profile 写入：

1. `prompt_cache_key`：稳定、短、不可逆的会话/前缀亲和键，例如
   `mh_` + `sha256(provider.id + model + sessionId + prefixFingerprint).slice(0, 32)`；
   同一会话同一前缀稳定不变，不拼原始 session id，避免泄露； compaction/模型切换生成新 key。
2. `prompt_cache_retention`：仅当模型画像声明支持 extended retention（如部分 GPT-5.x/4.1）且配置允许时发 `"24h"`，否则不传；默认保持内存策略。
3. `prompt_cache_options`（GPT-5.6+ profile 才发）：
   - 默认 `{ ttl: "30m" }`（不显式关自动断点）；
   - 仅当策略判定长间隔复用才 `{ ttl: "12h" }`；
   - 显式 `prompt_cache_breakpoint` 只在超长稳定静态文档/系统段且 profile 确认支持时加，每请求 ≤4 个；
   - 不把 `prompt_cache_options` 发给未知中转。
4. 保持 `stream_options: { include_usage: true }`；对已证明不返回 usage 的网关，不伪造缓存字段，只标记 `absent`。

### 6.2 Anthropic 原生

1. `buildBody` 接收 `cacheHint = { mode: 'top-level' | 'explicit' | 'none'; ttl?: '5m' | '1h'; breakpointCount?: number }`：
   - **默认 `top-level`**：请求体加 `cache_control: { type: 'ephemeral', ...(ttl && ttl !== '5m' ? { ttl } : {}) }`，让 Anthropic 自动把断点放到最后一个可缓存块并随对话前进，最少维护成本；
   - **回退 `explicit`**：若顶层字段被中转拒绝，给最后一个 system 块和最后一个稳定消息块加 `cache_control`，最多 4 个；优先缓存 tools+system+早期历史，避免每轮都写整个长历史；
   - `none`：关闭显式缓存，仅当用户配置或 probe 失败降级时使用。
2. `prefix < minPrefixTokens`（按模型画像）时不发 `cache_control`，避免无效写入溢价。
3. `normalizeUsage` 完整解析 `cache_creation.ephemeral_5m_input_tokens` 与 `ephemeral_1h_input_tokens`；分别按 1.25× / 2× 计写成本。
4. 版本头：当前固定 `anthropic-version: 2023-06-01`。实施时先在真实/代理 Anthropic 端点验证顶层 `cache_control` 是否需要 beta header 或新版本；若需要，把它收在 profile 的 `headers` 中，不硬编码到公共请求。

### 6.3 其他协议与长尾供应商

- **Gemini 显式缓存管理器（P2）**：`explicit-resources.ts` 以 `(provider, model, prefixFingerprint)` 为键管理 `cachedContents` 资源：创建时带 system/tools/稳定前缀、TTL；TTL 到期按策略续期；会话结束/前缀变化释放；记录存储小时数与费用。仅当预测在 TTL 内有足够复用才创建。
- **通用 OpenAI 兼容网关**：默认 `mechanism: automatic`，`prompt_cache_key` 等字段仅在 host/model 命中 profile 或用户显式开启时发；额外支持按供应商配置 `usagePaths`（JSON path 数组）从非标准响应中提取缓存 token，解决“所有供应商字段名各异”。
- **Ollama/local**：使用同一 usage 归一化；没有费用但有 `cached_tokens` 时照样计入 L3 token 命中（经济栏显示“本地/免费模型，节省按 0 计”）。
- **兼容性自愈**：请求因未知字段/不支持参数返回 400 时，provider 层识别错误文本（`unknown parameter|unsupported.*cache|prompt_cache|extra fields`），自动去掉可选缓存提示重试**一次**；成功后把 `(providerId, protocol, endpointFingerprint)` 写入降级表（带 TTL，例如 24h），后续不再发。绝不能因缓存提示导致请求失败或重复计费。

---

## 七、前缀稳定性工程（高命中率的地基）

这一节比“多加字段”更重要。前缀缓存逐 token 精确匹配，任何头部字节变化都会全 miss。

### 7.1 请求组装纪律

1. **顺序固定**：`tools（按名称稳定排序） → system（人设/规则/技能模板按 priority 固定） → messages（只追加）`。确保实际发送的 tools 数组顺序也稳定，而不仅是 `toolFingerprint` 里排序。
2. **工具面会话内冻结**：同一会话/run 内不因临时能力开关增删 tools；新增工具需要显式新 epoch。**修复最后一轮丢 tools**：`resolveToolPlan` 保持 `tools` 原样，改为 provider 支持时传 `tool_choice: 'none'`（OpenAI/Anthropic 对应字段），不支持则追加尾部 user 提示“最后一轮不调用工具”；禁止清空 `tools` 数组。
3. **动态内容只追加在请求副本尾部**：`withMeter` 已正确只追加副本；审计所有 context provider、时钟、预算、记忆注入，一律不得写进 system 或改写历史头部；运行时钟仅按日期变化（已有设计保留）。
4. **canonical 序列化**：工具 schema/参数按固定键顺序序列化，避免对象键顺序随机造成字节变化；相同语义的 system 拼接只做一次。
5. **空内容/图片/工具消息规范化**：避免同一轮因空文本从 `content: ""` 变成缺字段等导致头部差异。

### 7.2 PrefixFingerprint 与 Cache Epoch

- 每次请求前计算 `prefixFingerprint`：`sha256(providerId | protocol | model | canonical(system) | canonical(tools) | 稳定前缀首段/压缩锚点)`；历史新增消息不改变该指纹（历史是追加后缀），只有头部变化才变。
- 维护 `cacheEpoch`：首次请求 `initial`；以下情况开新 epoch 并记录原因：`model-switch` / `provider-switch` / `system-change` / `tools-change` / `compaction` / `date-rollover`。
- `Trace` 的 `llm_call` 记录 `cacheEpoch`、`prefixFingerprint`、`changeReason`；若上一轮有缓存命中而本轮 `changeReason` 指向非预期变化，产生 `cache-bust` 诊断警告。
- L1 `answerCacheKey` 可复用同一 canonical 哈希逻辑（现已有 provider/model/system/workspace/day/tools 名称，建议补 tools schema 指纹与协议字段一致性）。

### 7.3 压缩与路由

- **压缩不可避免会重写前缀**：`compact.ts` 替换早期历史后，旧前缀无法复用；实施时把压缩标记为 epoch 边界，压缩后的第一次请求负责重建缓存，后续轮继续命中；避免连续多轮重复压缩（已有锚点防重复，继续保留）；可在上下文预算上留余量减少压缩频率。
- **会话粘性路由**：同一会话/run 内优先固定 provider + model；当前 failover 一旦切换，后续轮次保持新线路直到 run 结束/用户切换，避免在两线路间来回抖动导致两边都冷缓存；路由/模型切换明确开新 epoch。
- **网关亲和**：对 OpenRouter/支持 `prompt_cache_key` 的中转发送稳定 key；不为了缓存禁用可靠性 fallback，而是把“缓存友好上游”作为排序偏好，并在统计里按上游分别监控。

### 7.4 命中前的本地辅助信号

- 估算本轮可缓存前缀 token（system + tools + 历史公共前缀），用于：
  - 判断是否达到各供应商最小缓存长度；
  - 判断本轮是否值得发显式写缓存/长 TTL；
  - 无 provider 反馈时显示“本地估算”，与真实命中率分栏显示，不混用。

---

## 八、Usage 归一化与成本核算

### 8.1 方言解析规则（优先级与不变量）

`normalizeUsage` 升级为 `normalizeUsage(raw, dialect?)`，顺序探测并记录命中的方言；核心不变量：**read / write / uncached 互斥且相加等于总输入**（不同厂商的 `input_tokens` 是否包含缓存读写不同，必须按方言处理）：

| 方言 | 判定特征 | 计算 |
|---|---|---|
| Anthropic | 无 `prompt_tokens`，有 `input_tokens` 且含 `cache_read_input_tokens` / `cache_creation_input_tokens` | `read = cache_read`；`write = cache_creation`（可拆 5m/1h）；`inputTotal = input_tokens + read + write`；`uncached = input_tokens` |
| DeepSeek | 有 `prompt_cache_hit_tokens` | `read = hit`；`miss = prompt_cache_miss_tokens ?? input - read`；`uncached = miss`（若 miss 内含写入成本则按 profile 处理） |
| OpenAI / Kimi Chat / 智谱 / Gemini 兼容 / 多数中转 | `prompt_tokens_details` 含 `cached_tokens`，可选 `cache_write_tokens` | `read = cached_tokens ?? 0`；`write = cache_write_tokens ?? 0`；`uncached = max(0, input - read - write)`；无 write 字段时 `write=0` |
| OpenAI Responses 形态 | `input_tokens_details.cached_tokens` / `cache_write_tokens` | 同 OpenAI，但基数为 `input_tokens` |
| Gemini 原生 | `usageMetadata.promptTokenCount` + `cachedContentTokenCount` | `read = cachedContentTokenCount`；`uncached = max(0, promptTokenCount - read)`；显式缓存存储另记 |
| Bedrock Converse | `inputTokens` + `cacheReadInputTokens` / `cacheWriteInputTokens` | 按 Bedrock 语义归并（write 计入写入成本，read 计入命中） |
| Kimi Messages / Anthropic 兼容 | 同 Anthropic | 同 Anthropic；注意 `cache_creation.ephemeral_5m/1h` |
| 未知/无字段 | 无任何缓存字段 | `feedback='absent'`，不伪造 0；仍记录 `inputTotal` 与请求数 |

**修复 0 命中漏记**：
- 只要 `feedback='reported'` 且 `inputTotal > 0`，无论 `cacheRead` 是否为 0，都调用 `recordProviderCacheHit(cacheRead, uncached + write?)`——注意统计口径区分：
  - 命中率（读命中率）= `cacheRead / (cacheRead + uncached + cacheWrite)` 或按供应商惯例把 write 计入 miss；建议主口径 `read / (read + uncached + write)`，并另列“纯未缓存请求命中率”。至少把所有 reported 请求放入分母。
  - 若 `feedback='absent'`，不进入真实命中率分母，单独计入“无反馈请求数/无反馈输入 token”，UI 显示“暂无反馈”而不是 0%。

### 8.2 成本公式

对每次模型调用按 `UsageBreakdown` 计算：

```
uncachedCost = uncachedInput × inputPrice
readCost     = cacheRead × inputPrice × readMultiplier
writeCost    = Σ(cacheWriteByTtl[t] × inputPrice × writeMultiplier[t])
storageCost  = explicitStorageTokens × storagePerMTokHour × storageHours  （仅显式资源）
outputCost   = output × outputPrice

actualCost   = uncachedCost + readCost + writeCost + storageCost + outputCost
baselineCost = inputTotal × inputPrice + outputPrice × output
grossSaved   = baselineCost - (uncachedCost + outputCost)  // 不含写入/存储费的毛节省
writePremium = writeCost - (cacheWriteTotal × inputPrice) + storageCost // 相对“不写缓存”的额外成本
netSaved     = baselineCost - actualCost
```

- 若供应商返回实际账单字段（如 OpenRouter `usage.cost` / `cost_details`），以 `provider_billed` 记录为权威，同时保留本地估算用于对账；UI 标注来源。
- `estimateCost` 与 `RunMeter.cost` 改为使用 `actualCost`（含缓存折扣/写入溢价），预算闸门用实际口径，避免“按全价算超预算”或“缓存没算钱”。
- `TraceStep` 与 run usage 扩展字段：`tokensCachedRead`、`tokensCacheWrite`、`tokensUncached`、`cacheWriteByTtl`、`cacheFeedback`、`cacheCost`、`cacheNetSaved`、`cacheEpoch`；旧字段 `tokensCached` 保留兼容（映射到 read）。
- 模型画像价格字段扩展：
  `priceIn/priceOut` 保留；新增 `cacheReadPrice?` / `cacheWritePrices?` 或 `cacheReadMultiplier` / `cacheWriteMultiplier`（二选一，优先直接价，缺省用倍率）；Provider/模型设置中可手填，优先级“用户填写 > 模型画像 > 内置 profile 默认 > 未知（标注估算）”。

### 8.3 盈亏平衡与 TTL 策略（高经济性核心）

设读取倍率 `r`（如 0.1），写入倍率 `w`（如 1.25/2.0/2.5），一次“不缓存”的输入价视作 1，则首次写缓存额外成本 `w - 1`，每次缓存读取节省 `1 - r`。需要至少未来读取次数：

```
N_break_even = (w - 1) / (1 - r)
```

| 场景 | r | w | N_break_even | 结论 |
|---|---|---|---|---|
| Anthropic 5m / GPT-5.6 30m（典型） | 0.1 | 1.25 | 0.28 | 1 次读取即回本 |
| Anthropic 1h | 0.1 | 2.0 | 1.11 | 至少 2 次读取才划算 |
| GPT-5.6 12h | 0.1 | 2.5 | 1.67 | 至少 2 次读取；加上 12h 长保留带来的隐私/预算约束，默认不启用 |
| OpenAI 旧模型（写免费）/ DeepSeek / Gemini 隐式 | 0.1–0.5 | 1.0 | 0 | 无写入溢价，始终值得保持前缀稳定 |
| 读 0.5× + 12h 写入 2.5× | 0.5 | 2.5 | 3.0 | 至少 3 次读取才回本，默认禁用 |

策略引擎 `CachePolicy` 的输入与决策：

- 输入：`CacheProfile`、本轮 `estimatedPrefixTokens`、会话最近 N 轮时间间隔与复用次数、当前 run 的 `maxTurns`/预计轮数、预算/模式配置（`auto | economy | aggressive | off`）、用户对长 TTL 的显式授权。
- 决策：
  1. `mechanism === 'none'` 或 profile 禁用 → 不发任何提示；
  2. `estimatedPrefixTokens < minPrefixTokens` → 不退断点、不写显式缓存；自动缓存照常交给 provider；
  3. `mechanism === 'automatic'` → 不发付费字段（自动生效），只需保持前缀；
  4. `mechanism === 'breakpoint'`：
     - 默认短 TTL（Anthropic 5m / GPT-5.6 30m）；
     - 仅当会话显示未来复用 ≥ 盈亏平衡次数，且预计等待/工具执行超过短 TTL（例如用户配置长任务、工具步骤长耗时、自动值守）时升级 1h/12h；
     - `economy` 模式只选无写入溢价/短 TTL；`aggressive` 也受最大写入溢价预算和长 TTL 开关限制；
  5. `mechanism === 'explicit-resource'`：只有 `预测复用次数 × 单次节省 > 创建/续期/存储成本` 且前缀稳定窗口足够时才创建；记录 resource id 与到期时间，TTL 到期或前缀变更主动释放；
  6. 永不自动后台预热；不做“为了命中而重复发请求”。

---

## 九、可观测、配置与交互

### 9.1 数据持久化

现有 `Cache` 的 L3 计数只在进程内，重启归零；`run-store` / `usage.ts` 已存单次调用的 `tokensCached` 与 cost。建议：

- 在 run/llm call 记录中扩展缓存明细（见 8.2），`server/routes/stats.ts` 从持久化记录聚合，不再依赖进程内计数器；
- 新增/复用迁移表（例如 `cache_usage_daily` 或直接由 `llm_call` 记录聚合）字段：`day, provider_id, model_id, requests, reported_requests, absent_requests, input_tokens, read_tokens, write_tokens, uncached_tokens, write_5m/30m/1h/12h, net_saved_usd, actual_cost_usd, baseline_cost_usd`；
- 重启后统计不丢；支持按 provider、model、时间范围过滤；数据量超阈值按日聚合，明细保留在 Trace 中。

### 9.2 UI 与 Trace

- **统计页“算力账房”三层卡**：
  - L3 主读数改为“真实命中率（仅 reported）/ 反馈覆盖度 / 无反馈请求”三栏；
  - 显示 `read / write / uncached`、按 provider/model 的表格；提供“全部/仅已反馈”筛选，避免未知供应商被误显示为 0%；
  - 显示 `毛节省 / 写入溢价 / 存储费 / 净节省`，并标注 `estimated` 或 `provider_billed`。
- **Trace 运行检修台**：
  - 每个 `llm_call` 徽标显示缓存状态：`hit 42%`、`write 1.2k`、`miss`、`无反馈`；
  - 展开显示 `cacheEpoch`、`prefixFingerprint` 短码、`changeReason`；发生异常前缀变化时给一行提示（例如“上一轮 tools 变更 → 预期 miss”）；
  - 错误/降级提示：例如“供应商不支持 prompt_cache_key，已自动关闭并记住 24h”。
- **设置页**：
  - 供应商高级：`缓存适配` 下拉 `自动（推荐）/ OpenAI / Anthropic / 仅自动缓存 / 关闭`，默认自动；可选 `usage 自定义字段路径`；
  - 模型画像（折叠高级）：缓存模式、最小前缀 tokens、读/写倍率或价格、支持 TTL、读价覆盖；
  - 全局：`cache.l3.policy`（`off | economy | auto | aggressive`，默认 `auto`）、`cache.l3.longTtl`（默认关）、`cache.l3.maxWritePremiumUsd`（可选预算上限）、`cache.l3.retentionOptIn`。
- **缓存体检**：基于历史数据生成每个供应商的“反馈覆盖率/命中趋势/最近 miss 原因”；提供用户手动触发的短探测（明确提示会产生少量调用费用），绝不自动探测。

### 9.3 向后兼容

- `OpenAI`/`Anthropic` 默认行为变化都必须可回退；保留原 `normalizeUsage` 导出并新增字段，旧 UI/测试字段不删除；新增缓存字段全部有默认值；`cache.l3.policy=off` 时请求体与当前完全一致。
- 任何模型未登记时按 `generic`（仅自动缓存 + 标准别名解析），不阻塞路由。

---

## 十、实施顺序与文件计划

### P0：可信账本与基线（先能看清，再谈优化）

1. `core/chat/cache/types.ts`、`usage.ts`：全方言解析 + 统一 `UsageBreakdown`；保留 `normalizeUsage` 兼容包装。
2. `core/chat/provider.ts`、`anthropic.ts`：usage 透传扩展字段（`cacheWriteByTtl`、raw 可选）；`normalizeUsage` 接入方言。
3. `core/chat/agent-model-settle.ts`：修复 0 命中漏记；reported/absent 分流；按 provider/model 记录。
4. `server/run/usage.ts`、`run-store.ts`、`server/routes/stats.ts`、`ui/src/components/stats/*`、`ui/src/components/trace/*`：新字段落库、聚合接口、三栏反馈展示。
5. 测试：`core/chat/tests/usage-cache.spec.ts` 扩全方言 fixtures；新增 0 命中、全 absent、不变量测试；`server` 聚合测试；UI 单测。

**P0 验收**：任何 reported 请求（含 0 命中）进入真实统计；absent 不计入 0%；旧字段兼容；`check:quality` 与全量 UI 单测通过。

### P1：全供应商请求适配 + 前缀地基（核心命中率提升）

1. `kernel/modelCatalog.ts` + `models` 表/store/API/UI：加入 `cacheProfile`（机制、最小前缀、TTL、读写倍率/价格、usage 方言、提示能力），支持手动覆盖。
2. `core/chat/cache/profiles.ts`、`pricing.ts`：内置 OpenAI/Anthropic/DeepSeek/Kimi/Qwen/GLM/Grok/Mistral/Gemini/OpenRouter/generic/local profile；成本计算替换 `savedCost`。
3. `core/chat/anthropic.ts`：顶层 `cache_control`（5m/1h）+ 显式断点回退；`core/chat/openai-body.ts`：稳定 `prompt_cache_key`、按 profile 的 `prompt_cache_options`/`prompt_cache_retention`。
4. `core/chat/agent-model-plan.ts`：最后轮保留 `tools`，用 `tool_choice: none` 或尾部提示；工具/系统 canonical 排序；`prefix.ts` 计算 fingerprint/epoch 并写入 Trace。
5. `core/chat/provider.ts` + `agent-model-settle.ts`：接入 `CachePlan`；成本/预算/Trace 改用新口径；失败 400 自动去提示重试一次并持久化降级。
6. 测试：请求体 golden snapshots（OpenAI 旧/新、Anthropic 顶层/显式、未知中转无提示）、usage 方言、成本公式、盈亏平衡、前缀 fingerprint/epoch、降级重试、原有 278 E2E 回归。

**P1 验收**：GPT/DeepSeek/Anthropic/Kimi/Qwen/OpenRouter 路径均按 profile 发送正确请求且不破坏未知供应商；最后一轮工具数组不再变化；成本/净值可按模型核算；兼容性测试全绿。

### P2：策略引擎与长尾/显式缓存

1. `core/chat/cache/policy.ts`：TTL 选择、ROI 门控、`economy/auto/aggressive` 模式、最大写入溢价预算；接入 agent 请求前。
2. `core/chat/cache/explicit-resources.ts`：Gemini `cachedContents`（可选 Qwen/Kimi）创建/复用/续期/释放 + 存储费；配置默认关闭，仅 ROI 满足启用。
3. 网关/长尾：OpenRouter/NewAPI sticky 亲和、`usagePaths` 自定义字段解析、provider 诊断。
4. 统计页/设置页深化：provider/model 表格、趋势、反馈覆盖度、缓存体检、模型画像缓存高级字段。
5. 测试：策略单测（各种倍数/预算/间隔）、显式缓存生命周期 mock、自定义 usage path、E2E 设置/统计/轨迹；真实供应商 live smoke 脚本（env 开关，手动运行）。

**P2 验收**：显式缓存不会在单次/短前缀场景浪费钱；长 TTL 仅在高复用会话启用；长尾供应商可配置字段解析；统计可按 provider/model 导出。

### P3：压缩/路由打磨与长期护栏

1. 压缩（`compact.ts`）接入 epoch 边界与首轮重建提示；评估压缩预算留余量；避免连续压缩。
2. failover/路由粘性（`agent-model-attempt.ts` / `routing.ts`）：run/session 固定线路，切换后锁定；与 prefix epoch 联动。
3. 缓存健康告警：反馈覆盖度下降、真实命中率环比下降、连续 miss 原因、写入溢价超预算；写进 Trace/统计页提示，不自动发付费请求。
4. 文档：更新 `docs/缓存体系设计.md`、`HANDOFF.md`、本方案“实施记录/实测结果”章节；全量 `check:quality`、UI 单测、Playwright E2E；按项目约定提交推送。

---

## 十一、测试与验收指标

### 单元/契约测试

- **方言 fixtures**：覆盖 OpenAI 旧版、OpenAI GPT-5.6+（cached + cache_write + ttl 明细）、DeepSeek、Anthropic（5m/1h 明细）、Kimi Chat/Responses/Messages、Qwen、Gemini 原生、Bedrock、Mistral、仅 cached、仅 write、全 0、无字段；断言 `read + write + uncached === inputTotal`。
- **请求体快照**：同一 messages 在不同 profile 下的输出字段差异；未知中转默认不带任何非标准字段；Anthropic 顶层/显式/关闭三态；断点 ≤4；低于最小前缀不发断点。
- **策略**：盈亏平衡公式边界（w=1.25/2/2.5、r=0.1/0.25/0.5）、长 TTL 仅满足条件时选、预算上限截断、prefix 变化开新 epoch。
- **兼容降级**：模拟 400 unknown field → 自动重试一次成功 → 后续不再发；模拟 400 双重失败 → 错误原样返回不吞。
- **成本**：`actualCost`、`netSaved`、`writePremium` 与手算一致；OpenRouter `usage.cost` 优先；预算闸门按新成本工作。
- **持久化**：重启后按 provider/model 的聚合统计仍在；`server/routes/stats` 返回无反馈、0 命中、写入明细。

### E2E

- 设置页配置模型画像缓存字段并持久化；
- 统计页展示“无反馈”与“0%”区别、净节省与写入溢价；
- Trace 显示 `cacheEpoch`/`changeReason`/命中或写入明细；
- 现有 278 个 Playwright 用例保持通过（新增动效/UI/X 改动不破坏视觉与可访问性）。

### 真实供应商 smoke（手动、env 开关）

对每个已配置 key 的供应商跑 2–3 轮相同稳定前缀的短请求（或固定的“重复前缀探测”文本），验证：
1. 第 1 轮是否返回 write/cached 字段；
2. 第 2 轮 read tokens 是否 >0；
3. 统计口径与账单是否一致；
4. 不支持缓存的供应商是否正确显示 `absent`，而不是 0% 或虚假节省。
不把该探测加入常规 CI；默认不自动运行。

### 量化验收目标

| 指标 | 目标 |
|---|---|
| 反馈覆盖度（标准供应商） | reported 请求占比 ≥95%；未知供应商明确显示 `absent`，不混入真实命中率 |
| 稳定多轮会话前缀命中 | 可缓存 provider 上，暖机后后续轮 `read / inputTotal` 显著提升；DeepSeek/Anthropic/OpenAI 长会话（≥1024 前缀）达到各自 profile 预期，且 Trace 能解释 miss 原因 |
| 最后一轮缓存 | 不再因移除 tools 造成非预期 cache-bust；前缀 fingerprint 在普通轮保持不变 |
| 净成本 | 多轮长上下文会话输入成本相对全价基线下降（按真实用量和缓存价核算）；单次/短前缀请求无额外写入费 |
| 可靠性 | 缓存提示导致请求失败 = 0（降级重试覆盖）；关闭策略后请求体与当前字节级一致 |
| 回归 | `check:quality`、复杂度基线不上升、UI 单测、全量 Playwright E2E 全绿 |

---

## 十二、风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 厂商 API 快速演进（如 GPT-5.6 写缓存、Anthropic 顶层字段版本差异） | profile 过期或字段被拒 | profile 版本化 + 可选覆盖 + 400 自动降级重试 + 月度 live smoke 校验 |
| 中转网关静默剥离字段/不返回 usage/计费口径不同 | 统计失真或误判命中为 0 | reported/absent 分流；`usagePaths` 自定义；优先用 gateway 返回的 `cost`；按 provider/model 分表 |
| 显式缓存写入溢价/存储费导致反而更贵 | 经济性下降 | 盈亏平衡门控、默认短 TTL、长 TTL 默认关、写入溢价预算上限、不自动预热 |
| 前缀被系统/工具/压缩改变 | 命中率骤降 | canonical 序列化、最后轮保留 tools、动态内容只进尾部、epoch/fingerprint 变更原因、单测锁序 |
| 长 TTL 带来数据保留隐私顾虑 | 数据驻留更久 | 默认 5m/30m，1h/12h/24h 必须 opt-in；设置页明确提示保留时长；本地/私有供应商可关闭保留 |
| 长尾供应商不兼容新字段 | 请求 400 | 未知默认 generic 不发风险字段；失败重试一次并记住降级 |
| 复杂度门禁回退 | CI 失败 | 新逻辑全部拆入 `core/chat/cache/*` 纯函数模块，控制单文件复杂度；逐阶段跑 `check:complexity` |

---

## 十三、参考来源

- OpenAI Prompt Caching（自动缓存、prompt_cache_key、retention、GPT-5.6 选项与写缓存）：https://platform.openai.com/docs/guides/prompt-caching
- Azure OpenAI Prompt Caching（1,024 token 最小前缀、cached_tokens/cache_write_tokens）：https://learn.microsoft.com/azure/ai-foundry/openai/how-to/prompt-caching
- Anthropic Prompt Caching（cache_control、顶层/显式断点、5m/1h TTL、cache_creation 字段）：https://platform.claude.com/docs/en/build-with-claude/prompt-caching
- Google Gemini Context Caching（隐式/显式、cachedContentTokenCount、隐式折扣与显式存储）：https://ai.google.dev/gemini-api/docs/caching
- Google Gemini API Pricing：https://ai.google.dev/gemini-api/docs/pricing
- DeepSeek 上下文硬盘缓存（prompt_cache_hit_tokens/miss、64 token 块、自动）：https://api-docs.deepseek.com/zh-cn/guides/kv_cache
- 阿里云百炼 Context Cache（显式/隐式、TTL、计费倍率）：https://help.aliyun.com/zh/model-studio/context-cache
- Kimi 上下文缓存（prompt_tokens_details.cached_tokens/cache_write_tokens、Messages 字段）：https://platform.kimi.com/docs/guide/use-context-caching-feature-of-kimi-api
- OpenRouter Prompt Caching 与 Usage Accounting（cached_tokens/cache_write_tokens/cost、sticky routing）：https://openrouter.ai/docs/guides/best-practices/prompt-caching 、https://openrouter.ai/docs/cookbook/administration/usage-accounting
- xAI Prompt Caching（自动缓存、prompt_cache_key/会话亲和）：https://docs.x.ai/developers/advanced-api-usage/prompt-caching
- Mistral Prompt Caching（prompt_cache_key、cached_tokens）：https://docs.mistral.ai/capabilities/prompt_caching
- 现有仓库文档：`web-agent/docs/缓存体系设计.md`、`web-agent/core/chat/provider.ts`、`anthropic.ts`、`agent-model-settle.ts`、`kernel/cache.ts`

---

## 十四、实施记录与验收（2026-12-19）

### 已落地

- **P0 可信账本**：`kernel/cache-types.ts` 与 `kernel/cache-ledger.ts` 承载 L3 反馈覆盖、reported/absent 分母、按 TTL 写入明细、毛/净节省与 byProvider 对账；`core/chat/cache/usage.ts` 统一 OpenAI 新旧字段、DeepSeek、Anthropic 5m/1h、Gemini、Bedrock、OpenAI-top-level 与自定义路径；`agent-model-settle.ts` 接入 `settle-accounting.ts`，真实 0 命中不再漏记。
- **P1 全供应商请求适配**：`cache/profiles.ts` 内置 Anthropic、GPT-5.6+、OpenAI 自动、DeepSeek、Gemini、Qwen、Kimi、GLM、Grok、Mistral、local、generic 画像并支持 `ModelCapability` 覆盖；`policy.ts` 负责最小前缀、TTL 选择、ROI 与写入溢价门控；`openai-body.ts`/`openai-cache-body.ts` 发 `prompt_cache_key`/retention/options 并稳定工具顺序；`anthropic.ts`/`anthropic-cache.ts` 支持顶层 cache_control、显式断点与回退；`provider-request.ts` 统一 400 降级重试并记忆被拒提示；最后一轮保留 tools、由适配器发 `tool_choice: none`；`cache/prefix.ts` 记录前缀指纹与缓存代。
- **P2 策略与长尾（已接部分）**：设置页 `cache.l3` 策略（auto/economy/aggressive/off）、长 TTL、24h 保留开关经 `config-l3.ts` 校验持久化；统计页展示真实反馈覆盖度、净节省凭条与按线路对账表；走纸带步骤展开显示缓存附笺。
- **P3 压缩与路由（已接部分）**：`agent-model-attempt.ts` 消费 `cacheChangeHint = 'compaction'` 并联动缓存代；`agent-model-budget.ts`/`compact.ts` 沿用 cache-safe 压缩策略；未改坏 Think / 工具 turn 链。
- **质量门禁重构**：`kernel/cache.ts`、`types.ts`、`provider.ts`、`anthropic.ts`、`agent.ts` 等压回复杂度基线；路由侧抽 `config-l3.ts`、`stats-cache.ts`，UI 侧抽 `cache-types.ts`、`L3CacheControls.tsx`、`CacheLedger.tsx`；新增内核账本文件按 ADR 0014 显式登记 `framework-baseline.json`（kernel 68→70 文件 / 13595→13906 行），复杂度基线保持 141 未上调。

### 本批验收

- `npm run check:quality` EXIT=0（lint / typecheck / boundaries / complexity / framework / contracts / coverage 全通过）。
- 缓存专项单测 `core/chat/tests/cache-optimization.spec.ts` 21 项通过；缓存相关定向合并 101 项通过；后端全量 `npm test` **1847 passed / 2 skipped / 0 failed**（共 1849 例）。
- 前端 `npm run ui:build` 通过；UI 单测 33 文件 / 154 例通过；设置页 / 统计页 / 走纸带定向 Playwright E2E 23 passed。

### 尚未启用 / 后续事项（如实记录）

- Gemini/Qwen/Kimi 显式缓存资源管理（`cachedContents` 生命周期）默认不启用，当前走自动缓存与 usage 归一。
- 模型画像缓存字段的数据库持久化与设置页高级编辑 UI、网关 `usagePaths` 自定义配置 UI 尚未接入；当前可通过 `ModelCapability` 代码配置与 `UsageNormalizeOptions.customPaths` 纯函数覆盖。
- 400 降级提示记忆目前为进程内 Map，重启会重新探测；`RunRecord`/`server/run/usage.ts` 尚未累计 cacheFeedback/净节省；预算仍按全价 input 估算；`plugin-process-host.ts` 的 CachePort 仍保留旧空方法兼容桩。
- 真实供应商 smoke 为手动可选脚本，不纳入 CI；本批未读取真实 API Key 运行外部计费请求。
---

## 十五、第二轮质量审查与修复（2026-12-19）

### 审查方法与依据

对照 Anthropic prompt caching 官方文档（顶层/显式断点、最多 4 个断点、5m/1h TTL）、OpenAI prompt caching 指南（最小 1024 token、`prompt_cache_key`、`prompt_cache_retention`、GPT-5.6+ `prompt_cache_options` 隐式/显式断点）以及 Claude Code / OpenCode 的静态前缀顺序、tools→system→messages 断点布局与长 TTL 显式 opt-in 实践，逐项复核本仓库 L1/L2/L3、usage 归一、定价结算、策略、请求侧提示、账本与 UI。以下为代码事实与修复结果，未读取真实 API Key 发起计费请求。

### 已修复问题

| # | 原问题 | 位置 | 修复 |
|---|---|---|---|
| 1 | L1/L2 持久化丢失 `tenantId`（L2 同时丢 `lastAccess`），重启后租户条目对 default 可见、对原租户不可见；同 key 跨租户 `l2Set` 会覆盖已有条目 | `kernel/cache.ts` | 持久化 schema 升至 v3（旧 v2 冷启动避免旧文件泄漏）；L1 存 `tenantId`，L2 用 `l2Meta` 副表存 `lastAccess/tenantId` 并恢复；`l2Set` 拒绝覆盖其他租户的同 key 条目。保持文件 1016 行（未触碰复杂度/框架基线） |
| 2 | `RunMeter.cost` 与预算仍按全价 `estimateCost`，未采用真实缓存价 | `core/chat/agent-model-settle.ts` | 先执行 `accountModelCache`，`feedback === 'reported'` 时用 `actualCost` 入账，absent/无 usage 保持全价回退 |
| 3 | OpenAI 写入缺 TTL 明细时硬编码 `30m`，非 GPT-5.6 / 自定义 profile 计错 | `core/chat/cache/usage.ts` | 保留 `cacheWriteByTtl` 缺省；结算侧用本次 `cachePlan.ttl` 兜底（`settle-accounting.ts`，`cachePlan` 已透传） |
| 4 | `prompt_tokens_details` 存在但无缓存字段时会遮蔽 `input_tokens_details`/`prompt_cache_details` 中的真实字段 | `core/chat/cache/usage.ts` | 遍历候选 details，取首个含 `cached_tokens`/`cache_write_tokens` 的对象；补遮蔽用例 |
| 5 | 设置页“积极 + 长 TTL”因运行时未传 `expectedReuse/expectedIdleMs` 永不生效 | `core/chat/cache/policy.ts` | 两项估计均缺省时，将 `aggressive + longTtl` 视为用户显式授权（仍受 `maxWritePremiumUsd` 门控）；有预测时仍做 ROI 门控 |
| 6 | Anthropic 显式断点回退只有末消息块与末工具，缺 system 前缀断点 | `core/chat/anthropic-cache.ts`、`anthropic.ts` | message→tool→system 顺序打标，预算默认 4、按 `plan.breakpoints` 收敛；system 转为 text block 数组挂 `cache_control`；限制为 2 时保持原行为 |
| 7 | 400 降级 4 次耗尽后抛出普通 Error，丢失 HTTP 状态/响应体/retry-after；降级记忆永久有效且无容量上限 | `core/chat/cache/provider-request.ts`、`request-hints.ts` | 保留最后一次失败并抛 `LLMHttpError`（含状态码/响应体/retry-after）；降级记忆加 24h TTL、LRU 容量 200 路由；`gpt56Options` 被禁用时同步把 `anthropicMode` 置 `none` |
| 8 | 前缀工具排序依赖 locale；epoch 变更原因用 `model` 前缀判断对真实 `provider\|model` 路由失效；超 500 条每次全量排序；历史锚点忽略首个真实用户前的上下文消息 | `core/chat/cache/prefix.ts` | 工具名改码点确定性排序；按 `provider\|model` 解析区分 model-switch / provider-switch（兼容旧 `model:` 键）；Map 删除重插实现 O(1) LRU；锚点纳入首个真实用户前最多 8 条上下文消息 |
| 9 | GPT-5.6+ 画像正则漏掉 `gpt-5.10` 等未来版本 | `core/chat/cache/profiles.ts` | 扩展为 `gpt-5[.-](6|[7-9]|\d{2,})` 并补断言 |
| 10 | 统计页 `hasNet` 依赖 API 永远返回的 `netSaved`（路由默认 0），无真实反馈时仍显示“净节省（已扣写入溢价）” | `ui/src/components/stats/CacheRecoveryPanel.tsx` | 仅当 `reportedRequests > 0` 且真实 token 分母 > 0 时才视为有净省；同时修正 L3 明细行 |

### 对第十四节的修正说明

- “预算仍按全价 input 估算”修正为：`reported` 且 provider 返回 usage 时按真实缓存价进入 `RunMeter.cost`；仅 `absent` / 无 usage 保留全价估算回退。
- “400 降级记忆为进程内 Map”仍成立，但已增加 24h TTL 与容量上限；跨重启持久化仍留作后续事项。
- `settle-accounting` 在写 TTL 明细缺失时以 `cachePlan.ttl` 兜底，与用量归一化不变量一致。

### 未在本轮修改 / 待真实验证

- GPT-5.6+ 隐式断点是否需要在 `economy` 或写入溢价超限时发送 `prompt_cache_options: { mode: 'explicit' }` 来关闭默认隐式断点：官方文档与网关支持形态尚未通过真实请求验证，当前保留省略 options 的行为，待 live smoke 后再接入。
- 上节“尚未启用 / 后续事项”中未列出的遗留项（Gemini/Qwen/Kimi 显式 `cachedContents`、模型画像/usagePaths UI、RunRecord 聚合 cacheFeedback/netSaved、`plugin-process-host.ts` CachePort 桩、真实供应商 live smoke）本轮未改。

### 第二轮验收

- `npm run check:quality` EXIT=0（lint / typecheck / boundaries / complexity / framework / contracts / coverage；复杂度基线 141、框架基线 70 文件 / 13906 行均未上调）。
- 后端全量 `npm test`：**1852 例（1850 passed / 2 skipped / 0 failed）**，较上轮 +3 例；`cache-optimization.spec.ts` 23 例、`kernel/tests/cache.spec.ts` 24 例通过。
- UI 单测 33 文件 / 154 例通过；`npm run ui:build` 通过；`e2e/stats-redesign.spec.ts` 7 passed。
