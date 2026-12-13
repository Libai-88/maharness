# maharness 原生配置审计（2026-12-14）

> 范围：系统提示词、原生工具面、`config.json` 加载、角色/人设/缓存等模块的职责边界。
> 基线：`maharness` 分支，HEAD `1908b12`，工作区干净。
> 实测：`probe:surface` 授权 88 个工具，首轮 10 个 / 2,175 tokens；`audit:persona` 人设池 18 条 / 4,034 字符，默认 6 条 / 804 字符 / 494 tokens。预算本身没有超标，问题集中在信任边界、配置闭环和重复实现。

## P1（先修，安全与正确性）

### P1-1 配置与规则文件的写入边界不完整

**证据**

- `kernel/sandbox.ts` 中 `sensitiveTarget()` 已定义“敏感路径 + 原因”，但除测试外没有调用方；实际写入门禁由 `isApprovalRequiredWritePath()` 单独维护，只覆盖 `.env` 与 `data/`。
- `core/tools-fs/index.ts` 的 `writeNeedsApproval()` 默认 `false`；`write_file` 对普通工作区文件默认免审批。
- `config.json`、`AGENTS.md`、`CLAUDE.md`、`.claude/CLAUDE.md`、`.agents/AGENTS.md`、`.maharness/rules/**` 都不在现有审批路径里。它们会进入运行配置或后续 run 的提示规则，属于“持久化权限”。
- `config.json` 可以关闭 `tools.writeRequiresApproval`，也可以改变浏览器/MCP 等安全默认值；写入后重启生效。

**动作**

1. 把读拒绝、写审批、硬保护统一成一张路径策略表，由 `sensitiveTarget()` 或等价函数作为单一来源，删除三套各自维护的路径循环。
2. 将 `config.json` 与项目规则候选文件加入“写必须审批”，但保留用户明确批准后修改的能力；`kernel/`、`core/chat/` 继续硬拒绝。
3. 同步 `write_file` / `edit_file` / `delete_file` 的工具描述，补“配置与规则文件需要审批”的说明。
4. 覆盖 `write_file`、`edit_file` 两条入口的审批测试，并验证普通工作区文件仍免审批。

**验收**

- 写 `config.json`、`AGENTS.md`、`.maharness/rules/*.md` 均触发审批；取消审批后文件不变。
- 写普通 `notes.md` 不触发审批。
- 写 `kernel/`、`core/chat/` 仍硬拒绝。
- `sandbox.spec.ts` 与 `tools-fs` 相关测试通过。

### P1-2 L1 语义缓存可绕过工具执行与上下文隔离

**证据**

- `core/chat/agent-context.ts:180` 的 `answerFromCache()` 只检查 `cache.semanticAnswers`、首轮、问题长度和 `opts.task`；没有检查 `opts.tools` 或 `opts.contextMessages`。
- `core/chat/agent-finish.ts:49` 的 `promptKey` 只由 `provider.id + model + systemPrompt` 组成；人设和用户规则实际走 `contextMessages`，不进入 `systemPrompt`。
- 当首轮没有工具历史、没有额外 system message 且问题不超过 2,000 字符时，写入的 L1 条目 `scope` 为 `undefined`，即全局作用域；下一次同名问题可以在其他会话/工作区命中。
- `docs/缓存体系设计.md` 仍声称“人设/插件变化通过 systemPrompt 指纹隔离”，与当前实际装配方式不一致。

**动作**

1. 共享一个 `answerCacheDecision()`：全局 L1 只允许“无工具、无上下文规则、无任务契约”的纯问答；否则不查全局缓存，或强制使用会话级作用域。
2. `promptKey` 纳入上下文指纹（至少人设/规则摘要）和工具面指纹；避免同名问题跨人设、跨工作区复用。
3. 保留 `cache.semanticAnswers` 开关，但默认关闭；补充“读取文件”“总结当前项目”等工具型问题不命中的回归测试。
4. 修正缓存文档中的提示词隔离描述。

**验收**

- 启用缓存后，带工具或带人设上下文的 run 不返回其他会话的旧答案。
- 纯问答在同人设、同作用域内仍可命中。
- 新增跨人设、跨工作区、工具型问题三组测试。

### P1-3 Config 键路径存在原型污染面

**证据**

- `kernel/config.ts` 的 `writeAtPath()` / `readAtPath()` 直接按 `.` 分段访问对象，没有拒绝 `__proto__`、`constructor`、`prototype`。
- `config.json` 中出现 `{"__proto__":{"polluted":true}}` 时，写入/读取路径可能落到 `Object.prototype`，污染整个进程。

**动作**

- 在读、写两个入口统一拒绝危险段名；读取使用 own-property 检查，缺失时返回默认值。
- 加一个最小回归测试：危险键不改变 `Object.prototype`，正常嵌套键仍可读写。

**验收**

- 恶意/误写的 `__proto__`、`constructor`、`prototype` 配置段被忽略或拒绝，进程对象原型不变。

## P2（结构与行为闭环）

### P2-1 系统提示词单源化，删除死链路

**证据**

- `core/chat/agent.ts` 有 `DEFAULT_SYSTEM_PROMPT`，与 `core/chat/index.ts` 的 `makeBasePrompt()` 文案不同；直接使用 `AgentRunner` 而没传 `systemPrompt` 的入口会拿到较弱的后备文案。
- `core/chat/index.ts` 维护 `service.systemPrompt`、`refreshPrompt()`、`getSystemPrompt()`，但运行时始终走 `getRuntimePrompt()`，这三个成员没有实际调用方。
- `server/http/chat-service.ts` 仍暴露 `getSystemPrompt`；`server/routes/personas.ts` 的预览接口声称返回“完整系统提示词”，实际只返回基础提示词。
- `core/chat/policy.ts` 的 `MODE_PROMPTS`、`ROLE_READONLY_TOOLS`、`validateCheckpointHistory` 只被导出，没有消费者。

**动作**

1. 新建 `core/chat/prompt.ts`，导出唯一的基础提示词构造函数，`agent.ts` 与 `index.ts` 共用。
2. 删除 `service.systemPrompt`、`refreshPrompt`、`getSystemPrompt`，人设变更只更新 `userPersonas`，不再重建死字段。
3. 预览接口改为返回“基础 system prompt + 实际注入的人设上下文”，或改名为 `basePrompt`，避免误导。
4. 清理 `MODE_PROMPTS`、`ROLE_READONLY_TOOLS`、`validateCheckpointHistory` 死导出。

**验收**

- 所有运行时入口拿到同一份基础提示词。
- 人设更新后预览内容与真实注入上下文一致。
- 类型检查、提示词相关测试通过。

### P2-2 清理无消费者的配置项与 UI 开关

**证据**

- `context.truncateInject` 只在 `SettingsView.tsx` 和 `config.example.json` 出现，没有运行时消费者；设置页开关不产生行为变化。
- `context.compact`、`agent.thinkInEnglish`、`agent.reasoningBudget`、`agent.reasoningTotalBudget`、`agent.maxTurnsPlan`、`agent.maxTurnsGoal`、`budget.maxSessionCost` 只有配置 API/示例/测试引用。
- `cache.l1Enabled` 在 `kernel/cache.ts` 的 getter 永远返回 `true`；`cache.l3Enabled` 只有配置 API/UI，没有缓存实现读取。
- `PATCH /api/config` 仍接受 `maxTurnsPlan` / `maxTurnsGoal`，但运行记录没有按模式选择它们。

**动作**

- 逐项决定“删除”或“接线”：没有当前需求的键从 API、UI、`config.example.json` 删除；确实要保留的键必须补消费者和测试。
- `cache.l1Enabled` 的状态展示改为读缓存实际状态，不再由配置伪造。
- 增加一个轻量配置审计脚本或测试，至少防止“设置页可点但无消费者”的回归。

**验收**

- 设置页不存在无效果开关。
- `GET/PATCH /api/config` 返回的字段都有明确消费者或明确标注为启动期配置。
- 配置示例与实际默认值一致。

### P2-3 handoff 角色接管没有闭环

**证据**

- `core/chat/index.ts` 注册了 `role` 与 `handoff_to`，`ui/src/App.tsx:507` 也提示“会话角色由后端持久化”。
- `server` 没有在 handoff 事件上调用 `updateSession({ role })`；`prepare` 始终使用 `chat.getPrompt()`，没有按 `session.role` 选择角色提示词或工具范围。
- `session.role` 目前只在命令重置时被清空，没有真正接管后续 run。

**动作（先定产品口径）**

- 保留能力：从 chat runtime 暴露窄接口 `getRole(id)`，handoff 时持久化 `session.role`，下一次 `prepare` 使用角色 systemPrompt/工具范围，普通命令可交回 `main`。
- 不保留能力：删除 `handoff_to` 的注册、UI 通知和相关字段，避免“看起来移交、实际没有”。

**验收**

- 选择保留时：handoff 后的下一轮 run 的提示词和工具面确实切换；交回 main 后恢复。
- 选择删除时：代码、UI、文档中不再出现可用的 handoff 承诺。

## P3（精简与性能）

### P3-1 工具只读/委派常量三处重复

**证据**

- `core/subagent/index.ts` 的 `READ_ONLY_TOOLS`、`core/parallel/index.ts` 的 `READ_ONLY_TOOLS` 内容相同。
- `core/chat/policy.ts` 的 `ROLE_READONLY_TOOLS` 与它们相同但没有消费者。
- `DELEGATION_TOOLS` 在 subagent/parallel 也各有一份。

**动作**

- 将共享集合收敛到 `kernel/tool-contract.ts`（通过 `core-sdk/tools` 暴露），subagent/parallel 共用；删除 `ROLE_READONLY_TOOLS`。
- 保留 `MODE_PROMPTS` 清理在 P2-1 一起做，避免重复提交。

**验收**

- 边界测试、工具权限测试通过；只读工具新增/改名只需改一处。

### P3-2 配置文档与示例漂移

**证据**

- `config.example.json` 的 `agent.maxTurns` 为 12，服务端实际默认 30。
- README 声称示例包含“上述全部键”，但运行时读取的 `files.undo.*`、`skills.*`、`sse.*`、`trace.*` 等大量键不在示例中。
- `kernel/config.ts` 顶部注释提到“显式 env”层，但实现只加载默认值与 `config.json`，没有环境变量层。

**动作**

- 修正 `maxTurns` 和注释；把示例定位改成“核心键示例”，或补齐真正需要用户配置的键。
- 如果保留 env 的规划，明确标注为未实现；不要在注释里承诺不存在的行为。

**验收**

- 示例默认值与实际默认值一致；文档不再声称覆盖全部键。

### P3-3 每轮 run 重复构建工具目录

**证据**

- `server/routes/index.ts` 的 `resolveRunSurface()` 先调用一次 `createToolCatalog()`，只为首轮工具名/人设激活服务。
- `core/chat/agent.ts` 的 `assembleTools()` 随后又构建一次目录，还要追加 `recall_tool_result`、`history_edit` 等。
- 当前授权 88 个工具、首轮 10 个 / 2,175 tokens；重复的 JSON 序列化与 token 估算属于纯浪费。

**动作**

- 抽出“首轮工具名选择”纯函数，或让 `prepare` 复用第一次构建的目录结果。
- 保持 `probe:surface` 结果不变，只减少重复计算；补一条首轮工具面回归测试。

**验收**

- 首轮工具集合与当前完全一致；`probe:surface` 数字不变；run 准备阶段耗时下降。

## 建议执行顺序

1. P1-1 配置/规则写入边界
2. P1-2 L1 语义缓存隔离
3. P1-3 Config 原型污染
4. P2-1 提示词单源化
5. P2-2 死配置清理
6. P2-3 handoff 口径（先确认保留或删除）
7. P3-1 工具常量收敛
8. P3-2 配置文档
9. P3-3 工具目录去重

全部验证只在 Windows 本机执行，不引入 Linux/WSL/CI 依赖；每完成一项回填本文件的“执行进展”，测试通过后按仓库规范提交并推送远程。

## 执行进展（2026-12-14）

### P1-1 配置与规则文件写入边界

- `kernel/sandbox.ts` 收敛为单一 `PATH_RULES` 策略表，`sensitiveTarget()`、`isProtectedWritePath()`、`isApprovalRequiredWritePath()`、`isDeniedReadPath()` 全部由 `classifyPath()` 派生。
- `config.json`、`AGENTS.md`、`CLAUDE.md`、`.claude/CLAUDE.md`、`.agents/AGENTS.md`、`.maharness/rules/**` 进入“写入需审批”；`kernel/`、`core/chat/` 保持硬拒绝。
- `core/tools-fs/index.ts` 的 `writeGate` / `sensitiveBypass` 改用统一分类，工具描述与审批原因同步。
- 发现并修正规则名大小写不匹配（`AGENTS.md` vs 归一化后的 `agents.md`）。
- 验证：`node --test --import tsx kernel/tests/sandbox.spec.ts core/tools-fs/tests/read-boundary.spec.ts`，15 项通过。

### P1-2 L1 语义缓存隔离

- 新增 `core/chat/answer-cache.ts`：统一生成 `promptKey` 与 `scope`，覆盖 provider/model/systemPrompt/工作区/日期/工具名/上下文指纹；运行时钟只按日期参与，避免秒级失效。
- `agent-context.ts`、`agent-finish.ts` 共用 helper；任务契约 run 不写语义缓存；`server/run/executor-flow.ts` 设置 `scope: record.sessionId`。
- 新增 `core/chat/tests/answer-cache.spec.ts`：同日不同秒不击穿、跨天换键、工作区/人设/工具面变化隔离、工具观察/插件注入/超长问题进入会话作用域。
- 验证：3 项通过；P1-3 后组合 29 项通过。

### P1-3 Config 键路径原型污染

- `kernel/config.ts` 拒绝 `__proto__`、`prototype`、`constructor` 与空段；读写使用 own-property 检查；逐键容错，非法键不阻止合法键生效。
- 新增原型污染回归测试。
- 验证：`kernel/tests/config.spec.ts` + `sandbox.spec.ts` + `answer-cache.spec.ts` 共 29 项通过；`npm run typecheck` 通过。

### P2-1 系统提示词单源化

- 新增 `core/chat/prompt.ts`，`agent.ts` 与 `index.ts` 共用唯一 `makeBasePrompt()`。
- 删除 `service.systemPrompt`、`refreshPrompt`、`getSystemPrompt`、`MODE_PROMPTS`、`ROLE_READONLY_TOOLS`、`validateCheckpointHistory` 及其导入；`setPersonas` 只更新人设列表。
- `ChatRuntimePort` 收敛为单一 `getRuntimePrompt`；`/api/personas/preview` 返回基础提示词 + 实际注入上下文，并注明人设不拼进 systemPrompt。
- 验证：`npm run typecheck`、`node --test --import tsx core/chat/tests/base-prompt.spec.ts`（4 项）通过。

### P2-2 清理无消费者配置项

- 从 `GET/PATCH /api/config`、`RuntimeConfig`、设置页、`config.example.json` 删除：`context.truncateInject`、`context.compact`、`cache.l1Enabled`、`cache.l3Enabled`、`agent.reasoningBudget`、`agent.reasoningTotalBudget`、`agent.thinkInEnglish`、`agent.maxTurnsPlan`、`agent.maxTurnsGoal`、`budget.maxSessionCost`。
- 设置页 L1 状态改读运行时统计，L3 改为“Provider 自动处理”说明；不再存在可点但无行为的开关。
- 删除键在 PATCH 中显式报错而不是静默接受；新增回归测试。
- 验证：`node --test --import tsx server/tests/config-provider.spec.ts`（5 项）、`npm run typecheck`、`npm run ui:typecheck` 通过。

### P2-3 handoff 角色接管闭环

- 选择“保留能力并补齐”：`core/chat` 暴露窄接口 `getRole(id)`；`server/run/executor-flow.ts` 在 `handoff` 事件把目标角色写入会话（交回 `main` 清空）。
- `server/routes/index.ts` 的 `prepare` 读取会话角色：角色提示词 + 基础提示词组合，按 `tools: 'readonly'` 过滤工具；freehand 保持固定提示词。
- 验证：新增 `server/tests/executor-flow.spec.ts`（2 项）通过。

### P3-1 工具只读/委派常量收敛

- `kernel/tool-contract.ts` 新增 `READ_ONLY_TOOL_NAMES`、`DELEGATION_TOOL_NAMES`、`toolsForRoleScope()`；subagent/parallel/角色接管共用。
- 删除 `core/chat/policy.ts` 的 `ROLE_READONLY_TOOLS`（P2-1 已移除导出）。
- 验证：`kernel/tests/tool-contract.spec.ts` 新增 1 项通过。

### P3-2 配置文档与示例漂移

- `config.example.json` 的 `agent.maxTurns` 修正为 30；删除无消费者键；补 `cache.semanticAnswers`、`cache.l1Threshold`、`budget.subagentMaxTotal`。
- README 改为“核心键示例，不是全量键清单”。
- `kernel/config.ts` 注释明确环境变量由启动层读取，不进入本类合并。
- 验证：`config.example.json` 可解析；`npm run typecheck` 通过。

### P3-3 首轮工具目录去重

- 新增 `firstTurnToolNames()` 纯函数：只计算首轮工具名与预算，不构造 manager/capability schema；`resolveRunSurface()` 改用它，完整目录仍由执行循环构建一次。
- 新增回归测试，验证纯函数与 `createToolCatalog()` 的名称选择一致。
- 验证：`kernel/tests/tool-catalog.spec.ts` 5 项通过；`npm run probe:surface` 仍为 88 个授权工具、首轮 10 个（2,193 tokens）。

### 框架基线

- `kernel` 因统一路径策略表（P1-1）与共享工具契约（P3-1）净增 115 行，`plan/framework-baseline.json` 从 13,222 更新为 13,337；`docs/FRAMEWORK-CHARTER.md` 同步。对话端口保持 6 个成员，未新增宿主端口。

