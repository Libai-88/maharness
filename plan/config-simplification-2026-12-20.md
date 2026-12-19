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

## 第二轮减法候选清单（2026-12-20 盘点，待拍板）

| 优先级 | 位置 | 现状 | 减法建议 |
|---|---|---|---|
| P0 | 模型页 Provider 卡片（ProviderCard.tsx） | 每张卡常驻「验证密钥 / 检测工具调用 / 诊断 / 编辑 / 删除」5 个动作，协议、工具、密钥、价格、模型全铺开 | 主卡只留名称、状态、默认模型与启停；主按钮「编辑」，其余动作收进「更多」；价格/密钥/诊断折叠或移入编辑页；保存时已自动测试，避免重复验证入口 |
| P0 | 通用页「开始使用」（GettingStarted.tsx） | 四步启用清单长期占据设置首屏，配置完成后仍像待办 | 配置完成后自动折叠为一行「已就绪 · 继续配置」摘要，只保留未完成步骤的引导 |
| P0 | 通用页「文件与资料处理」（DocumentSettings.tsx / DocumentCapabilityCard.tsx） | OCR 原始命令、4 个 JSON 参数文本与能力格子放在通用首屏 | 首屏只留四项能力状态；OCR 参数折叠进「文件处理高级」或移入高级页，后续可提供常见引擎预设 |
| P0 | 高级页 Agent 模式与 AI 复盘（ExperienceSettings.tsx / AgentModeControl.tsx） | 「Agent 模式」在输入区和高级页重复出现；AI 复盘展示 rubric、三档 token 上限等固定技术读数 | 只保留输入区一个 Agent 模式入口；高级页改为复盘入口与最近状态，rubric/预算读数折叠或移入运行记录 |
| P0 | 规则页「策略规则」（RulePolicyCard.tsx） | allow/deny/正则、预览影响、npm 示例直接铺在「规则与技能」 | 默认折叠为「审批策略（高级）」并保留现有能力，首屏聚焦人设与规则正文；或整体迁到高级页 |
| P1 | 模型页「备用线路」（RoutingSection.tsx） | 默认就展示主备链路与所有 Provider 的备用开关 | 无备用线路时折叠成一行「备用线路（可选）」；启用后再展开顺序与开关 |
| P1 | 上下文页高级缓存诊断（ContextSection.tsx / L3CacheControls.tsx / CacheHintsPanel.tsx） | 容量、轮数、L2 TTL、L3 策略+4 个复选、降级记忆都塞在同一高级折叠 | 上下文页只留容量与轮数；L2/L3 与降级记忆迁到「缓存与成本」统一管理，并保留自动策略 |
| P1 | 高级页安全卡（SettingsSecuritySection.tsx） | 租户 ID、变更凭据输入框与状态信息同级暴露 | 保留状态徽标与告警；租户/变更凭据收进「开发者/专家设置」折叠，默认只看安全是否正常 |
| P1 | 通用页「对话」卡（GeneralSection.tsx） | 「流式输出：已开启」是只读伪设置项 | 删除或并入说明文字；保留真正可操作的自动滚动 |
| P1 | 自动化时间表单（TriggerFields.tsx） | 每次周期任务都要手填时区文本 | 默认自动读取浏览器时区，时区输入收进高级选项 |

保留边界：Provider 新增三步、输入区模型卡三选一、上下文自动摘要、工作区权限与审批安全门、技能锁文件/提案能力保留，只做入口收敛与默认值，不删除能力。

## 第二轮减法 P0 实施记录（2026-12-20）

- **Provider 卡片主次分离**（`ui/src/components/providers/ProviderCard.tsx`）：主卡只保留名称、默认模型、启停、状态/视觉/工具能力徽标；密钥、地址、协议、输出价格、工具能力说明全部收进默认折叠的「详情与诊断」；主按钮保留「编辑」，验证密钥 / 检测工具调用 / 诊断 / 删除收进「更多」菜单；保留诊断结果提示与全部原有动作。
- **开始使用自动折叠**（`ui/src/components/GettingStarted.tsx`）：当已选可用 Provider、当前工作区与权限就绪时，默认显示「开始使用 · 已就绪」一行摘要与「继续配置」按钮；点开后恢复四步清单，可「收起清单」；未配置完时仍直接显示完整四步。
- **OCR 技术表单迁入高级**（`ui/src/components/settings/DocumentCapabilityCard.tsx`、`DocumentSettings.tsx`、`GeneralTab.tsx`、`AdvancedSection.tsx`）：通用页只保留四格能力状态与说明；OCR 引擎/参数配置归到「高级 → 文件、审计与安全」中的「OCR 引擎配置」，原配置能力与 JSON 校验完整保留。
- **高级页去重与复盘折叠**（`ui/src/components/ExperienceSettings.tsx`、`AdvancedSection.tsx`）：删除高级页重复的 Agent 模式卡，只保留输入区入口；「AI 用户复盘」只显示最近状态与入口，「评分口径与 Token 预算（固定）」默认折叠；分段改为「运行与复盘 / 扩展入口 / 文件、审计与安全」。
- **策略规则默认折叠**（`ui/src/components/SettingsRulesSection.tsx`）：审批策略编辑器默认折叠在「审批策略（高级）」details 中，保留 allow/deny/需审批、预览影响与保存全部能力；规则页首屏聚焦人设与规则正文。

### 验证记录

- `npm run typecheck`、`npm run ui:typecheck`、`npm run lint`、`npm run check:complexity`（重构 `DocumentSettings` 与 `SettingsRulesSection` 拆分 helper 后通过）、`npm run check:framework`、`npm run check:boundaries`、`npm run check:contracts`、`npm run check:coverage` 全部通过。
- UI 单测 35 files / 161 pass；后端覆盖率门禁全达标。
- 定向 E2E：`settings-redesign` + `settings-layout` 40/40 pass；`bubble-menu` Provider 诊断与 `file-workbench` OCR 空配置回归 2/2 pass；全量 E2E 结果见后续记录。
- 验收截图：`D:\Temp\config-simplification-p0-2026-12-20\`。

- 全量 E2E：278/279 直接通过；唯一失败是 `experience-review.spec.ts` 仍断言旧版默认可见的 Rubric 区域，已改为先展开折叠后复跑 `experience-review.spec.ts` 5/5 通过（即 279/279 覆盖通过）。

## 第二轮减法 P1 实施记录（2026-12-20）

- **备用线路默认折叠**（`ui/src/components/settings/RoutingSection.tsx`）：无启用备用线路时折叠成一行「02.1 备用线路 · 可选 · 未启用（主线路正常时不调用）」；点开后才展示主备链与 Provider 开关；配置已有备用线路时自动展开并显示「已启用 N 条」；继续使用原生 `details` 保留键盘与读屏可达性，保存逻辑不变。
- **缓存策略归口「缓存与成本」**（`ui/src/components/settings/ContextSection.tsx`、`ui/src/components/stats/CachePolicyPanel.tsx`、`ui/src/components/StatsView.tsx`、`ui/src/components/settings/useContextSettings.ts`、`ui/src/components/stats/stats-theme.css`）：上下文页删除缓存行、L2 TTL、L3 控件、命中率与降级记忆入口，「高级参数」只保留上下文上限与单次任务轮数；三层缓存下方新增「缓存策略」面板，默认折叠并显示当前 `L2 30 分钟 · L3 自动` 摘要，展开统一管理 L2 有效期、L3 策略与四个复选、自动降级记忆；`useContextSettings` 支持 `pollStats: false` 避免统计页重复轮询；算力账房内补齐局部样式，上下文页缓存卡文案指向「缓存与成本」。
- **安全卡专家字段折叠**（`ui/src/components/SettingsSecuritySection.tsx`）：保留监听地址、变更策略、审批一次性凭据、主密钥状态与告警；当前租户输入/切换与变更凭据输入收进默认折叠的「开发者 / 专家设置：当前租户与变更凭据（一般不用改）」，服务端未要求凭据时只显示说明。
- **通用页删除只读伪设置**（`ui/src/components/settings/GeneralSection.tsx`）：移除只读「流式输出 · 已开启」，保留真正可操作的自动滚动；卡片说明改为「消息显示与对话阅读偏好。」。
- **自动化时区默认本机并折叠**（`ui/src/components/automations/TriggerFields.tsx`、`ui/src/automation-form.ts`）：时区输入收进「高级：时区（默认跟随浏览器：…）」折叠；`emptyDraft()` 对浏览器时区增加 `Asia/Shanghai` 兜底，默认不再要求手填；预览提示改为「填好周期和时间后…」；E2E 验证提交的 `trigger.timeZone` 等于浏览器时区。

### 验证记录

- `npm run typecheck`、`npm run ui:typecheck`、`npm run lint`、`npm run check:complexity`（拆分 `RoutingBody`、`L2TtlRow`、`CachePolicyBody` 后通过）、`npm run check:framework`、`npm run check:boundaries`、`npm run check:contracts`、`npm run check:coverage` 全部通过。
- UI 单测：35 files / 161 passed。
- 定向 E2E：`settings-redesign.spec.ts` 9/9、`settings-layout.spec.ts` 31/31、`stats-redesign.spec.ts` 8/8（新增「缓存与成本页统一管理缓存策略，默认折叠」覆盖 L2 TTL、L3 策略与降级记忆）；测试更新覆盖备用线路折叠、上下文页缓存入口移除、安全专家字段折叠、只读伪设置移除、自动化时区默认与折叠。
- 全量 E2E：280/280 passed（8.6m，日志 `D:\Temp\config-simplification-p1-e2e.log`）。
- 验收截图：`D:\Temp\config-simplification-p1-2026-12-20\`（含设置页 1440 明暗与四个页签、`security-expert-1440.png`、`cache-policy-collapsed-1440.png`、`cache-policy-expanded-1440.png`、统计页 1440/768/390 明暗与空态）。
