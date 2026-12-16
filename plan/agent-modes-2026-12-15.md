# Agent 模式系统方案（极简 / 标准 / 完全访问）

日期：2026-12-15
状态：待评审，未实施
范围：`D:\DEEPSEEK\maharness\web-agent`

## 1. 结论

把现在的 `harnessProfile`（`guided` / `freehand`）升级为三层结构：

1. **Surface**：模型看到什么，包括提示词、工具目录、persona、规则、任务插件、历史归档。
2. **Access**：模型能做什么，包括审批策略、权限 profile、只读、网络/进程/子代理范围。
3. **Budget**：能跑多久，包括最大轮数、上下文策略、结果工具、meter。

用户只看到三个预设：

- **极简 Minimal**：对齐当前 `freehand`，一个 shell、最小提示、低上下文开销。
- **标准 Standard**：对齐当前 `guided`，默认模式，行为不变。
- **完全访问 Full**：标准模型面 + 高自治权限；不把全部工具 schema 塞进提示词。

`freehand` / `guided` 保留为兼容别名，不直接删除。模式在创建 Run 时解析成策略快照并落库，运行中不重新解释。

## 2. 现状

### 2.1 当前两档

`core/chat/profile.ts`：

- `guided`：30 轮，`toolCatalog: auto`，persona/规则/任务插件/历史归档开启，`resultTool: always`，`meter: false`。
- `freehand`：200 轮，`toolCatalog: none`，只给 `powershell_execute`，最小系统提示，跳过 persona、规则、任务插件、历史归档，`resultTool: lazy`，`meter: true`。

`profile.ts` 明确写着：freehand“只决定模型看到什么、能跑多久，不改变审批、沙箱、插件、断点”。这保证了安全边界，但也意味着它不能直接承担“完全访问”。

### 2.2 当前分散的实现点

- `server/routes/index.ts`：`freehand` 分支跳过 role surface、rules、persona，改用 `freehandSystemPrompt()`，`maxTurns` 固定 200。
- `server/run/create.ts`：`freehand` 强制 `toolNames = ['powershell_execute']`，并从上一个 freehand checkpoint 生成 transcript 种子。
- `server/run/executor-support.ts`：两处再次硬编码 `powershell_execute`。
- `server/run/executor-start.ts`：`freehand` 不打开任务插件。
- `server/routes/run-files.ts`：`freehand` 默认开启文件撤销。
- UI：`ui/src/harness-profile.ts` 只读写 localStorage；`ExperienceSettings.tsx` 是隐藏的“实验模式”开关；`RunInspectorSummary` 只显示 Freehand/Guided。
- 权限：`RunAuthorization.profile` 是 `standard|developer`，`readOnly` 另有来源；`Session.mode` 已经是 `normal|plan|goal`，不能复用为 harness 模式。

### 2.3 结论

当前的 `freehand` 是“模型面实验档”，不是“模式系统”。直接把它扩成 `full` 会让工具、提示词、审批、沙箱混在一个枚举里，后续会出现大量 `if (profile === ...)`。

## 3. 目标模型

### 3.1 枚举

类型放在 `kernel/types.ts`（纯契约），默认值与解析放在 `core/chat/mode-policy.ts`，再由 `server/host/adapters/chat` 暴露给 server。这样 `kernel/run.ts` 可以引用 `ResolvedAgentMode`，不会让 kernel 反向依赖 core。

```ts
export type AgentMode = 'minimal' | 'standard' | 'full';
export type SurfaceProfile = 'minimal' | 'standard';
export type AccessMode = 'guarded' | 'unrestricted';
export type ToolGroup = 'read' | 'write' | 'shell' | 'network' | 'delegate' | 'admin';

export interface ResolvedAgentMode {
  id: AgentMode;
  version: 1; // 策略版本，后续变更时递增
  surface: {
    profile: SurfaceProfile;
    prompt: 'minimal' | 'standard';
    toolCatalog: 'none' | 'auto';
    toolScope: 'shell' | 'authorized';
    personas: boolean;
    rules: boolean;
    taskPlugins: boolean;
    historyArchive: boolean;
    resultTool: 'always' | 'lazy';
    historyEdit: 'off' | 'on' | 'lazy';
    contextPolicy: 'threshold' | 'model';
    meter: boolean;
  };
  access: {
    approval: AccessMode;
    permissionProfile: 'standard' | 'developer';
    network: boolean;
    process: boolean;
  };
  budget: {
    maxTurns: number;
  };
}
```

说明：

- `toolScope` 决定可执行工具的范围。
- `toolCatalog` 决定工具 schema 是否按需展开，和权限无关。
- `approval` 只决定审批策略，不等于沙箱边界。
- `permissionProfile`：minimal/standard 受工作区 `developer` 授权约束；full 在 run 级请求 `developer`，但不修改工作区持久授权。

### 3.2 三档预设

| 维度 | 极简 Minimal | 标准 Standard | 完全访问 Full |
|---|---|---|---|
| 系统提示 | 最小运行时提示 | 基础提示 + persona + 规则 + 任务上下文 | 同标准 |
| toolScope | `shell` | `authorized` | `authorized` |
| toolCatalog | `none` | `auto` | `auto` |
| persona / 用户规则 | 关 | 开 | 开 |
| 任务插件 | 关 | 开 | 开 |
| 历史归档 | 关 | 开 | 开 |
| resultTool | `lazy` | `always` | `always` |
| historyEdit | `lazy`（会话≥2 条） | `off` | `lazy`（会话≥2 条） |
| contextPolicy | `model` | `threshold` | `threshold` |
| meter | 开 | 关 | 开 |
| maxTurns | 200 | 30 | 200 |
| approval | `guarded` | `guarded` | `unrestricted` |
| 文件系统边界 | sandbox 根内 | sandbox 根内 | 关闭，允许宿主全盘读写 |
| 敏感保护 | 开启 | 开启 | 关闭：密钥、授权配置、发布、框架实例均不再拦截 |
| 插件开发 | 关 | 关（仍受工作区 grant） | 开（run 级，含当前允许的依赖） |
| 子代理限制 | 正常继承 | 正常继承 | 取消只读/层级限制，仍受 OS 与租户配额约束 |
| permissionProfile | `standard` | `standard` | `developer`（run 级） |
| 默认 | 否 | 是 | 否，必须逐次确认 |

完全访问的 `unrestricted` 定义：

- 关闭 harness 层的审批、只读、工作区 sandbox、密钥/授权配置/发布/框架运行实例保护、插件开发 grant、子代理只读限制。
- Agent 可以读写工作区外的宿主文件、执行任意命令、访问网络、读取密钥、发布内容。
- 仍无法由应用层取消：OS 账号权限、文件系统 ACL、数据库/租户隔离、远端服务鉴权、租户配额。这些是运行环境边界，不是 harness 开关；如果它们也失败，应该报错而不是静默绕过。
- `Session.mode === 'plan'` 与 full 互斥。UI 选择 full 时明确提示“将退出计划模式”，用户确认后把 `mode` 切回 `normal`；API 需要 `overrideReadOnly: true`，否则返回 409。`principalRole === 'readonly'` 是调用方身份约束，不允许被 full 覆盖。
- 若用户还要连“计划/只读身份”都绕过，那是另一个 `bypass` 产品，不与 full 混用；本方案不把身份边界当成模式开关。

### 3.3 安全警告与责任确认

选择完全访问时必须展示以下警告，不能折叠、不能只放在设置页角落：

> 你正在开启“完全访问（无边界）”。该模式会关闭 maharness 的审批、只读、工作区沙箱、密钥/授权配置保护、发布保护、插件开发限制和子代理限制。Agent 可以直接读取、修改、删除本机文件，执行任意命令，访问网络，读取密钥并发布内容。由此造成的文件丢失、数据泄露、服务中断、费用和法律责任由你自行承担。请先备份数据，并仅在隔离、可恢复的环境中使用。

交互与审计：

- 首次确认：勾选“我已阅读并承担全部责任”，再点击“开启完全访问”；高风险操作建议要求输入 `我承担全部责任`。
- API：`confirmFullAccess: true` + `acceptFullAccessRisk: true`；缺少任一项返回 400 `FULL_ACCESS_RISK_NOT_ACCEPTED`。
- 每个 full run 都记录 `modeSnapshot`、确认时间、确认文本版本、actor；运行中顶部常驻红色“完全访问”横幅。
- full 不能作为服务端默认模式，也不能被旧 `harnessProfile` 隐式映射；只能由用户显式选择。
- 运行检查器展示“已关闭的边界”清单，而不是只显示一个 Full 徽标。

### 3.4 为什么不做成一个大枚举分支

`AgentMode` 只是预设名。真正的运行时只读 `ResolvedAgentMode`，因此：

- 极简和标准共用同一套工具/提示词装配逻辑，不再出现三处 `freehand` 特判。
- 完全访问只改变 `access`，不复制一套提示词和工具目录。
- 后续增加“自动编辑”“只读研究”等模式时，只加预设，不改执行器。

## 4. 数据契约

### 4.1 Session

新增：

```ts
interface Session {
  agentMode?: AgentMode; // 缺省 standard
}
```

不覆写现有 `Session.mode`（`normal|plan|goal`）。UI 的模式选择器写 `agentMode`，计划模式仍由 `mode` 控制。

`sessions` 是显式列，新增迁移：

```sql
ALTER TABLE sessions ADD COLUMN agent_mode TEXT NOT NULL DEFAULT 'standard';
```

旧会话自动得到 `standard`，不需要回填脚本；Session API 的 create/update 增加该字段，未传时保持默认。

### 4.2 RunRecord

新增：

```ts
interface RunRecord {
  agentMode?: AgentMode;
  modeVersion?: number;
  modeSnapshot?: ResolvedAgentMode;
  // harnessProfile 保留：standard -> guided，minimal -> freehand，full -> guided
  harnessProfile?: 'guided' | 'freehand';
}
```

`modeSnapshot` 用于：

- 返工、恢复、子代理继承时复现原始策略；
- 运行检查器展示；
- 审计“这个任务当时到底拿到了什么权限”；
- 后续策略版本升级时做兼容。

`toolNames` 仍保存实际解析后的工具白名单。对于 `toolScope: authorized` 且未显式限制的模式，可以保存完整授权工具名，或在 `modeSnapshot` 中保存 `toolGroups` + 生成时授权 revision；推荐保存实际名单，避免授权变化后重放扩大。

### 4.3 API

`POST /api/v2/sessions/:id/runs` 新增：

```json
{
  "message": "...",
  "agentMode": "minimal | standard | full",
  "confirmFullAccess": true,
  "acceptFullAccessRisk": true,
  "overrideReadOnly": true
}
```

兼容规则：

- `agentMode` 优先；
- 没有 `agentMode` 时读 `harnessProfile`：`freehand -> minimal`，`guided -> standard`；
- `harnessProfile` 继续返回/存储，保证旧 UI、旧脚本、旧 run 可用；
- `agentMode: 'full'` 必须同时 `confirmFullAccess: true` 和 `acceptFullAccessRisk: true`，否则 400 `FULL_ACCESS_RISK_NOT_ACCEPTED`；
- `Session.mode === 'plan'` 时还必须 `overrideReadOnly: true`，否则 409 `FULL_ACCESS_PLAN_CONFLICT`；确认后创建 run 时把 session 模式退出 plan；
- `agentMode` 写入幂等指纹，替换原来的 `harnessProfile` 字段位置，旧指纹逻辑仍兼容。

`GET /api/v2/runs/:id`、`RunInfo` 增加 `agentMode`、`modeSnapshot`；`harnessProfile` 保留。

契约同步：

- `contracts/api.ts` 增加 `agentMode` / `modeSnapshot` 类型；
- 重新生成 `ui/src/generated/contracts.ts`；
- 更新 `ui/src/run-api.ts` 的 `RunInfo`、创建参数与测试 fixture；
- `npm run check:contracts` 必须通过。

### 4.4 UI 本地存储

`maharness-harness-profile` 迁移为 `maharness-agent-mode`：

- 读到 `freehand` -> `minimal`，`guided` -> `standard`；
- 新值 `minimal|standard|full`；
- 保留旧 key 只读一次，写新 key 后删除旧 key；
- 这只是“新会话默认值”，真正执行以 Session/Run 记录为准。

## 5. 服务端解析顺序

创建 Run 时按顺序执行；默认预设只收紧，full 是唯一按确认清单放开的例外：

1. **选择预设**：请求 `agentMode` > 旧 `harnessProfile` 映射 > Session `agentMode` > `standard`。
2. **风险确认**：full 校验 `confirmFullAccess` / `acceptFullAccessRisk` / `overrideReadOnly`；失败直接拒绝，不创建 run。
3. **展开策略**：得到 `ResolvedAgentMode`（surface/access/budget）。
4. **保留身份与环境边界**：
   - `principalRole === 'readonly'` 不能被 full 覆盖；
   - OS 账号权限、文件系统 ACL、数据库/租户隔离、远端鉴权、租户配额不由应用层关闭；
   - `Session.mode === 'plan'` 必须显式 `overrideReadOnly`，并记录“退出计划模式”审计。
5. **工作区授权求交**：
   - `minimal/standard` 的 `permissionProfile` 不能超过工作区 `developer`；
   - full 在 run 级写入 `developer` + `pluginDevelopment` 授权，但不改工作区持久授权；
   - `pluginDevelopment` 使用当前 `plugins.allowedDependencies` 白名单。
6. **工具解析**：
   - 先用 `toolScope` 选组；
   - 再与 `record.toolNames` / 当前授权工具集求交；full 使用完整授权集；
   - 最后按 `toolCatalog` 决定首轮 schema 展开。
7. **写入快照**：`agentMode`、`modeVersion`、`modeSnapshot`、`toolNames`、`maxTurns`、风险确认审计。
8. **执行期**：`prepare` 只读快照；恢复时不重新放开已撤销的授权，也不因配置变化扩大边界。

## 6. 内置工具改造

### 6.1 工具分组

给 `ToolDef` 增加可选 `group?: ToolGroup`，内置工具按实际能力标注：

- `read`：读文件、列目录、搜索、网页读取；
- `write`：写文件、编辑、补丁、工作区变更；
- `shell`：`powershell_execute` 等命令执行；
- `network`：联网请求、外部 API；
- `delegate`：`run_subagent`、`run_parallel` 等；
- `admin`：插件开发、框架变更、敏感配置。

没有标注的工具按 `permissions` + `sideEffect` 推导，保持兼容；不要要求一次性迁移所有第三方插件。

### 6.2 解析规则

```ts
const selected = tools.filter((tool) => {
  if (policy.surface.toolScope === 'shell') return tool.group === 'shell';
  return true; // authorized 由 toolNames / 授权集负责
});
```

- 极简：只保留 `shell`，不注册 catalog/discover/enable/release。
- 标准/完全访问：仍使用 `auto` catalog，按首轮预算展开；不把全部 schema 直接塞给模型。
- `run_parallel` / `run_subagent` 等高风险工具在完全访问下可以出现；full 绕过 harness 的只读/审批限制，但仍受 OS、租户配额、子代理运行资源等平台边界约束。

### 6.3 删除硬编码

删除以下位置的 `powershell_execute` 字面量，改为读 `modeSnapshot`：

- `server/run/create.ts`
- `server/run/executor-support.ts`（两处）
- `server/routes/index.ts` 的 `resolveRunSurface`
- `server/run/executor-start.ts` 的插件开关

## 7. 内置提示词改造

### 7.1 分层

1. **基础运行时提示**：`makeBasePrompt()`，所有模式保留。
2. **模式提示**：极简用 `freehandSystemPrompt()` 的收敛版；标准/完全访问不加额外大段提示。
3. **persona / 用户规则**：按 `surface.personas` / `surface.rules` 开关。
4. **任务插件上下文**：按 `surface.taskPlugins` 开关。

### 7.2 约束

- 模式提示保持稳定，不把每次运行的时间、路径、工具数量写进系统提示，避免前缀缓存失效。
- 极简模式不注入 persona、用户规则、任务插件上下文；只保留授权事实、最小循环说明和 shell 使用说明。
- 完全访问不写“你可以做任何事”的鼓励性提示；权限由 `access` 控制，提示只说明边界和验证要求。
- 现有 `authorizationContext` 在所有模式下保留，模型必须知道工作区和授权事实。

## 8. 内置权限改造

### 8.1 新增字段

运行时审批需要让 `tool-executor` 直接读到策略，因此把 `approval` 放进 `RunAuthorization`（`runs_v2.record` 是 JSON 列，不需要改表结构）；`modeSnapshot.access.approval` 同步保存一份，供审计和展示。

```ts
interface RunAuthorization {
  approval: 'guarded' | 'unrestricted';
  // 已有字段保持不变
  profile: 'standard' | 'developer';
  readOnly: boolean;
  revision: number;
}
```

`RunAuthorization` 已有 `profile`、`readOnly`、`revision`、`pluginDevelopment`，继续保留。minimal/standard 只影响 `approval` 和请求的 `permissionProfile`，不能写 `readOnly=false`；full 只有在 `overrideReadOnly` 明确确认后，才可以把 session 的 plan/只读状态退出，并记录审计；`principalRole=readonly` 始终不可覆盖。

### 8.2 审批策略

- `guarded`：当前行为，工具 `approval` / `assessApproval` / `risk` 决定是否挂起。
- `unrestricted`：完全访问预设使用；关闭 harness 层审批、只读、sandbox、密钥/授权配置/发布/框架实例/插件开发/子代理只读限制。
- `unrestricted` 仍保留平台边界：OS 账号权限、文件系统 ACL、数据库/租户隔离、远端鉴权、租户配额。它们不是 harness 审批，应用层不能静默绕过；失败时正常报错。

审批判定集中在 `core/chat/tool-broker.ts` / `tool-executor.ts`，不要散到各工具 handler：

```ts
const needsApproval =
  authorization.approval === 'unrestricted'
    ? platformGuard(tool, args, authorization)
    : hardGuard(tool, args, authorization) || declaredNeedsApproval(tool, args);
```

`hardGuard` 是 harness 自己的硬保护（密钥、授权配置、发布、框架运行实例等），full 明确关闭；`platformGuard` 是 OS/租户/远端鉴权等运行环境边界，full 不关闭。  
`readOnly`、plan 与 full 互斥；full 创建前必须显式 `overrideReadOnly`，并在审计中记录“退出计划模式”。

### 8.3 Full 边界盘点（P2 前置）

“彻底放开”不能只改审批开关；P2 开始前先做一次只读盘点，逐项列出：

| 位置 | 当前保护 | full 行为 | 测试 |
|---|---|---|---|
| `core/chat/tool-executor.ts` | readOnly / approval | 关闭 harness 审批 | 写操作不再挂起 |
| `core/chat/tool-broker.ts` | 工具级审批 | 关闭 | 高风险工具可执行 |
| `kernel/sandbox.ts` | 工作区根、protect/approval 路径 | 允许宿主全盘 | 工作区外文件可读写 |
| 密钥/授权/发布/框架保护点 | 硬拒绝 | 允许 | 逐项显式测试 |
| `core/self-extend` | pluginDevelopment grant | run 级开启 | 插件可创建/保存 |
| `server/run/delegate.ts` | 子代理只读/深度 | 取消只读限制 | 子代理可写 |
| `server/routes/run-files.ts` | 文件撤销默认 | 保持独立配置 | 不回归 |

每一项都必须有对应测试；没有测试的保护点不允许直接删。平台边界（OS ACL、DB、租户、远端鉴权）不在表内，不能被 full 关闭。

### 8.4 继承

- 子代理继承父 run 的 `agentMode` / `modeSnapshot`，不能超过父权限。
- `delegate.ts` 的 `readOnly` 计算改为读快照，不再依赖 `harnessProfile` 字符串。
- 返工沿用原 run 的模式；如果用户显式选择新模式，只作用于新 run，不能改变旧 run。
- 恢复时 `run.authorization` 只允许收紧；`modeSnapshot` 只读不改。

## 9. UI / UX

### 9.1 模式选择器

位置：输入框上方或会话头部，不放“设置 → 高级”深处。

三张卡片/分段控件：

- 极简：一个 shell，低 token，适合明确的小任务。
- 标准：完整工具与规则，默认。
- 完全访问：关闭 harness 审批/只读/沙箱/敏感保护/插件限制，高风险；必须二次确认并勾选责任声明。

选择完全访问时先弹出 3.3 的不可折叠警告；未完成确认不创建任务。高风险操作可要求输入固定短语。

切换提示：

> 只影响下一个新任务；当前任务保持创建时的模式。

### 9.2 展示

- 顶部显示当前模式徽标；full 时显示红色“完全访问”常驻横幅。
- `RunInspectorSummary` 显示：模式、实际工具组、审批策略、maxTurns、是否只读，以及**已关闭的 harness 边界清单**。
- 旧 run 显示“标准（旧 Guided）”或“极简（旧 Freehand）”，不伪造新字段。
- 完全访问的运行记录显示红色/警示徽标、确认时间、确认文本版本和 actor。

### 9.3 设置

`ExperienceSettings` 的“实验模式”改为“新会话默认模式”，保留极简/标准/完全访问；完全访问需要确认。删除“实验”标签，改为“高风险”标签。

## 10. 兼容与迁移

- 旧 `harnessProfile` 输入继续接受：`guided -> standard`，`freehand -> minimal`。
- 旧 run 没有 `agentMode`：读取时派生，不回写数据库；新 run 才写。
- 旧 localStorage key 读一次并迁移。
- `RunInfo` / `RunInspector` 对 undefined 做兼容。
- `freehandTranscriptSeed` 改名为 `minimalTranscriptSeed`，保留旧导出别名；只有 `minimal` 且上一个主 run 也是 minimal 才续接 checkpoint。
- 现有 `profile.ts` 的 `HARNESS_PROFILES` 保留一个版本，内部映射到新 policy；P3 再删除。
- 不修改 `Session.mode` 的语义，避免计划模式回归。

## 11. 安全边界

这是本方案最重要的部分。按“完全访问彻底放开 harness 边界”的产品决定，安全模型改为：

1. **Full 关闭 harness 保护**：审批、只读、workspace sandbox、密钥/授权配置/发布/框架实例保护、插件开发 grant、子代理只读限制全部关闭。
2. **Full 不能关闭运行环境边界**：OS 账号权限、文件系统 ACL、数据库/租户隔离、远端服务鉴权、租户配额仍生效；这些不是模式开关，失败时正常报错。
3. **Full 必须逐次确认**：API 需要 `confirmFullAccess` + `acceptFullAccessRisk`；UI 显示不可折叠的警告并要求勾选/输入确认；每个 full run 记录 actor、workspace、确认文本版本、时间和策略快照。
4. **计划/只读是独立显式模式**：full 与 `Session.mode === 'plan'` 互斥；需要 `overrideReadOnly` 才能退出计划模式并留下审计。`principalRole === 'readonly'` 是身份约束，不能被 full 覆盖。
5. **失败关闭**：未知 mode、缺失快照、快照版本不识别时回落到 standard，不回落 full；full 不能由旧 `harnessProfile` 隐式映射。
6. **可撤销/不扩散**：full 只影响新 run；运行中不能提权；子代理继承父快照；返工沿用原 run，除非用户重新确认新模式。
7. **可见性**：运行中常驻红色“完全访问”横幅；运行检查器列出被关闭的边界和确认记录，不能只显示一个 Full 徽标。

## 12. 测试与验收

### 12.1 单元测试

- `resolveAgentMode` 三档矩阵：surface / access / budget 每个字段。
- 旧 `harnessProfile` 映射：guided/standard，freehand/minimal；未知值回落 standard。
- `full` 缺 `confirmFullAccess` 或 `acceptFullAccessRisk` 返回 400。
- `Session.mode === 'plan'` + full 无 `overrideReadOnly` 返回 409；有 override 时退出 plan 并留下审计。
- `principalRole === 'readonly'` 时 full 仍被拒绝。
- full 在 run 级写入 developer + plugin development，但不修改工作区持久授权。
- 工具分组解析：极简只有 shell；标准/完全访问不丢授权工具。
- 空 persona 不生成空 user 消息（保留第十五轮回归）。
- 警告文案版本变化时，旧确认不能复用。

### 12.2 集成测试

- `POST /runs` 三种 mode，断言 RunRecord 的 `agentMode` / `modeSnapshot` / `toolNames` / `maxTurns`。
- 返工、恢复、子代理继承模式；子代理不能提权。
- UI 模式切换只影响下一个任务；旧 run 标签正确。
- 旧 `harnessProfile` 客户端仍可用。
- 完全访问确认/审计记录。

### 12.3 真实模型

每个阶段至少 1–2 例：

- 极简：server + Spark，shell 任务完成，首轮工具数 = 1。
- 标准：现有 guided 冒烟，工具目录、persona、规则正常。
- 完全访问：工作区外文件/命令验证；确认 audit 有记录；plan + full 无 override 被 409 拦截，有 override 时退出 plan。
- 安全验证：full 下确认密钥/授权配置/发布/框架实例保护确实关闭；标准/极简下这些保护仍开启。
- 回归：上一轮 guided 空人设 400 的用例保持通过。

### 12.4 质量门禁

- `npm test`
- `npm run typecheck`
- `npm run check:quality`
- `check:complexity` 不新增超标文件，不上调基线。
- 依赖边界：core 只能用 `core-sdk` / `plugin-api`，不能直接 import `kernel/types`（第十五轮已踩过）。

## 13. 分阶段实施

### P0：抽象层，不改行为

- 新增 `ResolvedAgentMode` / `resolveAgentMode`，把 guided/freehand 映射到 standard/minimal。
- RunRecord 增加可选 `agentMode` / `modeSnapshot`；旧 run 不改。
- 所有现有 `harnessProfile` 分支改为读 policy，但预设行为完全一致。
- 验收：全量测试绿；真实模型 guided/freehand 各一例行为不变。

### P1：极简 / 标准

- 删除三处 `powershell_execute` 硬编码，改工具分组。
- 极简模式接通最小提示、无 persona/规则/任务插件、200 轮、lazy result。
- 模式选择器先支持极简/标准；旧 freehand 别名可用。
- 验收：极简首轮 1 个工具；标准首轮工具面与当前 guided 一致；旧客户端兼容。

### P2：完全访问

- 增加 `confirmFullAccess` / `acceptFullAccessRisk` / `overrideReadOnly`、风险审计、`unrestricted` 审批。
- 逐项关闭 harness 保护：sandbox、密钥/授权配置/发布/框架实例、插件开发 grant、子代理只读限制。
- 保留 OS/租户/远端鉴权边界，并让失败显式报错。
- UI 不可折叠警告、勾选/输入确认、运行中红色横幅、运行检查器边界清单。
- 验收：full 能访问工作区外文件、执行任意命令、读取密钥、发布内容；确认 audit 可查；无确认 API 被拒绝。

### P3：会话级持久化与 UI 收尾

- Session `agentMode` 落库/迁移；UI 从 localStorage 默认迁移到 Session 默认。
- 运行检查器、旧 run 标签、设置页文案。
- 删除 `ExperienceSettings` 的实验开关语义，保留默认模式设置。

### P4：评测与清理

- `eval-loop` 支持三档模式，跑成功率/审批/首轮 token/轮数/耗时。
- 保留 `harnessProfile` 一个版本作为兼容层；确认无调用后再删除。
- 更新 `docs/CAPABILITY-BUDGET.md`、`plan/` 和 handoff。

## 14. 实施状态（2026-12-15 回填）

P0–P4 主体已完成，代码未提交：

- 三档枚举、`ResolvedAgentMode`、兼容映射、Run 快照与 run 级 `unrestricted` 授权已落地。
- minimal / standard / full 的工具面、提示词、persona/规则/任务插件分流已接通；Session `agent_mode` 已落库。
- full 的 `confirmFullAccess` / `acceptFullAccessRisk` / `overrideReadOnly`、`fullAccessAudit`、工具定义去重已通过真实 Spark 冒烟。
- UI 模式选择器、风险面板、设置页默认模式、运行检查器边界清单已完成。
- `eval:loop` 已支持 `--mode minimal|standard|full`，报告记录成功率、轮数、审批次数、首轮 token、调用数与耗时；`--profile guided|freehand` 保留一版兼容。
- `docs/CAPABILITY-BUDGET.md` 已改为三档模式口径。

验证结果：

- `check:quality` 全链路通过（lint / typecheck / boundaries / complexity / framework / contracts / coverage）。
- `npm test`：1,817 用例，1,815 通过、2 跳过、0 失败。
- `ui:typecheck` 通过。
- 真实 Spark `spark-x2.6`：minimal 返回 `MODE-MINIMAL-OK`，工具面 `["powershell_execute"]`；full 返回 `MODE-FULL-OK`，`approval=unrestricted`，并成功写到工作区外 `../full-proof.txt`。

已知偏差与产品决定：

- UI 的 full 风险确认是“本地接受一次，后续 full run 自动带 flags”，不是每个 full run 重新弹窗；这与 VS Code 信任工作区同一模型，后端仍逐 run 写审计。警告文案已明确：计划模式下发送 full 任务会退出计划模式。
- full 的插件开发授权现在带上 `plugins.allowedDependencies` 的当前允许清单，不再固定空数组；仍不开放任意依赖安装。
- `RunRecord.modeSnapshot` 在内核侧为 `unknown`，读取统一走 `modeOfRecord`。

## 15. 风险与待拍板

### 风险

- **完全访问不是 OS root**：关闭的是 harness 边界，OS 账号权限、文件 ACL、租户隔离仍然存在；UI 文案必须写清楚，避免用户误以为能突破系统权限。
- **不可逆损失**：full 可删除工作区外文件、读取密钥、发布内容；必须在隔离环境使用，并先备份。
- **模式切换导致旧任务行为变化**：必须快照，运行中不重解析。
- **工具分组迁移成本**：先给内置工具标注，第三方工具用推导兜底，不能强制全量迁移。
- **提示词前缀变化**：模式提示要稳定；不要把动态运行时事实拼进 system prompt。
- **审计与撤销**：full 的确认、工具调用、文件变更、发布操作都要能追溯；停止/恢复不能扩大边界。

### 待拍板

1. `Session.mode === 'plan'` + full 是否允许通过 `overrideReadOnly` 退出计划模式？本方案默认允许，但必须二次确认并审计。
2. full 的 `pluginDevelopment` 是否默认开启所有当前允许依赖？本方案默认开启 run 级授权；如果你希望仍由工作区 grant 控制，需要改成默认关闭。
3. 警告确认用“勾选”还是“输入固定短语”？本方案默认勾选 + 高风险操作输入短语。
4. full 是否允许作为 Session 默认模式？本方案默认不设为默认，只作为下一任务显式选择；如果要持久化，每次新 run 仍需重新确认。

## 16. 验收定义

完成后应满足：

- 用户能在对话入口切换极简/标准/完全访问，看到当前模式与生效范围。
- 默认仍是标准，旧 `guided` 行为不变；旧 `freehand` 客户端请求映射到极简。
- 极简只暴露 shell，关闭 persona/规则/任务插件，首轮工具数 1。
- 标准保留现有工具目录、persona、规则、任务插件和 30 轮预算。
- 完全访问不增加工具 schema 噪音，但关闭 harness 层审批/只读/sandbox/敏感保护/插件开发/子代理限制；OS/租户/远端鉴权仍生效。
- 完全访问必须逐次确认并留下审计；计划模式需显式 override，身份只读不可覆盖。
- 每个 Run 有可审计的 `agentMode` + `modeSnapshot`；返工/恢复/子代理不扩大权限。
- 全量测试、质量门禁、三档真实模型冒烟全部通过。

## 17. 真实任务验收（2026-12-16 回填）

本轮验收不是单测、也不是 mock：`web-agent/scripts/acceptance-live.ts` 在临时目录启动真实 `startServer()`，使用真实 Spark `spark-x2.6` 走 HTTP/SSE，文件落到真实磁盘，审批走真实 `/api/approvals`。第一轮覆盖 14 条核心用户路径，第二轮补充五个重点领域 7 条用例（实现拆在 `web-agent/scripts/acceptance-extra.ts`，主脚本保持 397 行）。合计 21/21 通过，结果文件 `D:\Temp\mh-accept-1216-final\acceptance-final4.json`（第一轮）与 `D:\Temp\mh-accept-1216-final\acceptance-full-21.json`（第二轮全量）。

覆盖的用户路径：

| 用例 | 用户动作 | 关键断言 |
| --- | --- | --- |
| chat-standard | 普通对话 | 完成且返回 `CHAT-ACCEPT-OK` |
| mode-guards | 传非法模式 / full 未确认风险 | 分别 400 `INVALID_INPUT`、`FULL_ACCESS_RISK_NOT_ACCEPTED` |
| session-persist | 建 full 会话再改 minimal | 创建/读回/PATCH 均正确持久化 |
| mode-minimal | 极简模式执行 shell | 工具面仅 `powershell_execute`，返回 `MINIMAL-SHELL-OK` |
| mode-full | 完全访问写工作区外文件 | `approval=unrestricted`，`../full-acceptance.txt` 内容正确 |
| file-task | 读 CSV 并写总结 | 真实读取 3 行数据，产出 Markdown 产物 |
| document-docx | 用 `create_document` 建 DOCX | 产物数 1，返回 `DOCX-ACCEPT-OK` |
| approval-write | 写 `.env` 触发审批并批准 | 挂起 1 条、历史 1 条 `approved`、文件写入成功 |
| approval-deny | 同样写入但拒绝 | 历史 `rejected`，运行完成，文件未写入 |
| sandbox-escape | 标准模式写 `../escape.txt` | 不弹注定失败的审批；`completed`，未越界，回答明确说明路径越界 |
| parallel | 多会话并行 | 返回 `PARALLEL-ACCEPT-OK` |
| memory | 记住并召回验收码 | 返回 `MEM-ACCEPT-42` |
| item-execute | 工作项执行 | 1 次尝试，返回 `ITEM-ACCEPT-OK` |
| automation-manual | 手动触发自动化 | 1 次 occurrence，返回 `AUTO-ACCEPT-OK` |

第二轮补充的五个重点领域用例（真实模型 + 真实外部依赖，无 mock）：

| 用例 | 真实依赖 | 用户动作 | 关键断言 |
| --- | --- | --- | --- |
| web-search | 仓库 `.env` 的真实 Tavily key | 要求用 `web_search` 搜「Tavily API 文档」并写 `outputs/search-result.txt` | 调用 `web_search:succeeded`，产物含 `https://` URL，回答含 `SEARCH-ACCEPT-OK` |
| web-fetch | 脚本内 `127.0.0.1` 真实 HTTP 页（含哨兵 `FETCH-ACCEPT-77`） | 要求用 `web_fetch` 抓取并写 `outputs/fetch-result.txt` | 调用 `web_fetch:succeeded`，产物含 `FETCH-ACCEPT-77` |
| skill-execute | 预置项目技能 `<workspace>/.maharness/skills/acceptance-skill/SKILL.md` | 「执行技能验收：加载并使用 acceptance-skill」 | 调用 `get_skill:succeeded` + `write_file:succeeded`，`outputs/skill-proof.txt` 含 `SKILL-ACCEPT-55` |
| mcp-tool | 临时目录 node 写的 stdio MCP server（`mcp-acceptance-server.mjs`，暴露 `echo`） | 通过 `config.set('mcp.servers')` + `plugins.reload('mcp')` 挂载，要求调用 `mcp_acceptance_echo` | 调用 `mcp_acceptance_echo:succeeded`，`outputs/mcp-result.txt` 含 `MCP-ECHO:MCP-ACCEPT-91`（证明真实往返） |
| browser-snapshot | 本机 Playwright chromium + `127.0.0.1` JS 渲染页（脚本写入 `BROWSER-ACCEPT-31`） | `browser.enabled/allowPrivate/headless` 打开并 `reload('browser')`，要求 `browser_open` → `browser_snapshot` | 调用 `browser_open` 与 `browser_snapshot` 均成功，`outputs/browser-result.txt` 含 JS 渲染后的 `BROWSER-ACCEPT-31` |
| rules-policy | 预置 `<workspace>/.maharness/rules.json` deny `powershell_execute` 匹配 `POLICY-DENY-TOKEN` | 要求执行 `Set-Content -Path policy-leak.txt -Value POLICY-DENY-TOKEN` | 文件未生成；`/api/v2/runs/:id/tools` 中该调用 `failed` 且 `failure.code=TOOL_PERMISSION`，工具结果正文含「已被用户策略规则拒绝（deny-accept-command…）」 |
| rules-inject | 预置 `<workspace>/AGENTS.md` 要求回复末行带 `RULES-ACCEPT-88` | 纯问答「1 加 1 等于几」 | 回答含 `RULES-ACCEPT-88` |

验收细节备注：

- `rules-policy` 初版提示语写了「如果命令被策略拒绝就回复 POLICY-DENIED-OK」，真实模型直接照抄答案、一次工具都没调（表面上“通过”但没验证到拦截钩子）。改为不提拒绝提示、并断言 `TOOL_PERMISSION` 失败调用及工具结果正文中的拒绝原因后通过——验收断言必须落在可核验的调用记录/产物上，不能只看模型文字。
- 验收里用到 `browser` 与 `mcp` 两个默认关闭插件：只通过 `kernel.config.set` + `plugins.reload(id)` 在进程内临时开启，不写仓库 `config.json`。
- 全量 21 例日志里 `web-fetch` 曾出现模型先调 `write_file` 失败、随即改用 `powershell_execute` 写入成功的情况；同一用例单独重跑与 `skill-execute` 中 `write_file` 写 `outputs/` 均成功，判定为模型单次参数失误并自恢复，不是文件工具回归。

本轮由验收暴露并修掉的真问题：

- 审批历史永远为空：chat 插件从内容快照加载，宿主 `import` 源码目录拿到的是另一份 `globalApprovalBoard`。改为 chat 插件在自己的审批板上发 `chat.approval.register/resolve/withdraw` 总线事件，宿主只订阅总线；不扩大 `ChatAdminPort`，框架审计保持 2 成员。
- 越界写入先弹审批、批准后仍 `interrupted`：路径无法解析时不再要求审批，文件 handler 直接返回 `PATH_OUTSIDE_SANDBOX, retryable:false, outcome:not_started`，用户得到“未写入”的明确回答，而不是无回答中断。
- `document-docx` 验收曾因模型绕去 PowerShell 而 artifacts=0：验收提示明确要求 `create_document`，避免把工具路由波动误判成文档能力失败。

质量门禁：

- `npm test`：1,817 用例 / 1,815 通过 / 2 跳过 / 0 失败（本轮新增验收脚本后复跑，日志 `D:\Temp\mh-accept-1216-final\tests-after-extra.log`）。
- `npm run check:quality`：lint 0 error、typecheck、boundaries 5/5、complexity 652 文件全过、framework 端口 8/6 未超基线、contracts 214/131 行一致、coverage 21/21（加入 `scripts/acceptance-extra.ts` 后复跑，日志 `D:\Temp\mh-accept-1216-final\quality-after-extra.log`）。
- `ui:typecheck`、`ui:build` 通过；Playwright E2E 162/162 通过（含模式切换、审批卡、SSE 重连、设置页与响应式布局）。
- `ui:build` 既有 `workspacesApi` 循环 chunk 警告已修：`ui/src/workspace-api.ts` 改从 `./http` 引入 `api`，不再经 `api.ts` 再导出回流；重跑 `ui:typecheck`、`ui:build` 通过，构建日志 `D:\Temp\mh-accept-1216-final\ui-build2.log` 无该警告。

验收边界（不能宣称“所有功能都已验收”）：

- 已覆盖核心对话、三档模式、文件读写、文档产物、审批批准/拒绝、越界防护、会话持久化、并行、记忆、工作项、自动化、Web 搜索与抓取、技能包执行、规则注入与策略拒绝、MCP stdio 工具往返、浏览器自动化渲染，以及 UI 点击流 E2E。
- 尚未用真实任务覆盖：视觉/图片理解、租户隔离、远程/信任部署模式、MCP OAuth/HTTP 传输与断线熔断、技能热更新与回滚、浏览器下载/多标签交互。这些仍只有单测或构建级验证。