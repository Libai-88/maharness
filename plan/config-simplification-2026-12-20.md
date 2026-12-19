# 配置减法方案（2026-12-20）

> 目标：默认开箱即用，复杂参数只作为可选配置项；新增减法不删除底层能力，旧的手动配置继续生效。

## 字段分级（P0 基线）

| 层级 | 字段/入口 | 处理 |
|---|---|---|
| 必填 | 服务商品牌、API Key、模型 | 新增 Provider 仅这 3 项；自定义服务商额外填 Base URL |
| 常用 | 模型、思考强度、上下文 | 输入区模型卡选择；默认全部 auto |
| 高级 | Base URL、协议、价格、context.maxTokens、agent.maxTurns、L2 TTL、L3 策略/显式开关、降级记忆、缓存画像/usagePaths | 折叠在高级连接/高级参数/专家诊断中 |
| 诊断 | 缓存降级记忆、模型工具探测、运行复盘预算 | 留在统计/运行记录/诊断入口 |

## 平衡默认值

- `context.preset = auto`：跟随模型上游窗口；未知时回退 60K。旧配置写过 `context.maxTokens` 且无 preset 时视为 `custom`，保持原值。
- `agent.reasoningEffort = auto`：交给供应商默认；不向不支持推理的模型发送参数。
- 上下文压缩：仍由运行时自动触发（达到模型安全预算时）；不在主设置页要求配置。
- L3 缓存自动策略；显式断点/显式资源保持默认关闭。
- L2 工具缓存 30 分钟；agent.maxTurns 30；Agent 模式默认 standard。

## 阶段

- P0：字段分级 + 有效配置解析器与单测（`server/usecases/model-defaults.ts`）。
- P1：Provider 品牌预设、3 步新增、保存即测试、上游上下文字段补齐（Gemini `inputTokenLimit/outputTokenLimit`、Anthropic `max_input_tokens/max_tokens`、Ollama `/api/show`）。
- P2：模型卡（模型+思考强度+上下文）、OpenAI/Anthropic/Gemini 思考强度映射、每次运行 contextWindow/reasoningEffort 快照。
- P3：设置页 5 分类收敛；上下文页首屏只留自动摘要与「高级参数」折叠；缓存画像降级为专家诊断。
- P4：零配置首次对话 E2E/旧配置兼容/质量门禁/文档回填。
## 实施记录（2026-12-20）

- P0–P3 全部落地：
  - 后端解析器 `server/usecases/model-defaults.ts`（`context.preset` auto/standard/long/max/custom + 旧 `maxTokens` 兼容 + 模型窗口 clamp），run 偏好校验 `server/routes/run-preferences.ts`、配置 PATCH 校验 `server/routes/config-prefs.ts`，运行快照 `server/run/model-preferences.ts`；`/api/routes/index.ts` 用有效窗口跑裁剪/压缩，`/api/chat` 与 `/api/runs` 透传 `reasoningEffort`/`contextPreset`。
  - Provider 能力提取加强：`kernel/modelCatalog.ts` 读取 Gemini `inputTokenLimit/outputTokenLimit`、Anthropic `max_input_tokens`、Ollama `model_info.context_length`，并写回 `capabilities` 与 `contextWindow`；同时保持 `RunRecord`/`RunOptions` 向后兼容，已登记 ADR 0014 修订与 `framework-baseline.json`（kernel.lines 14144，complexity.baselineFiles 141）。
  - 思考强度映射：Anthropic `thinking.budget_tokens`（low/medium/high，保留 `maxTokens-1024` 余量；`none` 不发送）、Gemini 3 `thinkingLevel` / 2.5 `thinkingBudget`（`none`→0）；OpenAI 兼容透传 `reasoning_effort`。新测试 `core/chat/tests/reasoning-effort.spec.ts`（3 例）。
  - Provider 预设扩展为 8 家（DeepSeek / 通义千问 / Kimi / OpenAI / Anthropic / Gemini / OpenRouter / Ollama 本地）；新增表单只要求「选品牌→填 Key→选模型」，地址/协议/价格自动带出并折叠进 details，保存按钮为「保存并测试」。
  - 模型卡（`ui/src/components/chat/ModelCardPopover.tsx`）：同一张卡选模型 + 思考强度 chips + 上下文动态档位（auto/32K/128K/最大），切到窗口更小的模型自动回退 `auto`；改动 PATCH 为全局默认。`use-chat-prefs.ts` 读取配置默认。
  - 设置页导航收敛为 5 类：通用 / 模型 / 对话与上下文 / 规则与技能 / 高级；备用线路作为「模型」页 02.1 子节保留；人设、用户规则、技能合并进「规则与技能」（04 / 04.2 / 04.3），高级为 05。
  - 上下文页首屏改为「自动模式」摘要卡（上下文/思考强度/历史压缩/缓存 + 默认平衡配置徽标 + 已自定义时出现「恢复自动」），原始容量卡与缓存诊断分别折叠进 `context-advanced-params` / `context-advanced-cache` 两个 details；语义缓存、L3 高级诊断仍完整保留。

## 验证记录

- `npm run typecheck`、`npm run ui:typecheck`、`npm run lint`、`npm run check:boundaries`、`npm run check:complexity`、`npm run check:framework`、`npm run check:contracts`、`npm run check:coverage` 全部通过。
- 后端全量单测：1904 tests / 1902 pass / 2 skip / 0 fail；UI 单测：35 files / 161 pass。
- `npm run ui:build` 通过。
- E2E 更新与新增：`settings-redesign` 9 例（含新增「模型卡把模型、思考强度与上下文收进同一张卡」+改造后的自动模式摘要/高级折叠用例）、`settings-layout` 31 例、`skills-redesign`+`bubble-menu` 相关回归；`settings-redesign` + `settings-layout` 40/40 通过，`skills-redesign` 全过，Provider 诊断用例通过。
- 兼容性修正：`RoutingSection` 对旧配置缺失 `agent` 做可选链兜底，避免模型页因老配置崩溃；旧 `context.maxTokens` 无 preset 视为 custom。
