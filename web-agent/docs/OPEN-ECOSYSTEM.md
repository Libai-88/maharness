# 开放生态互操作：插件包安装与 Claude Code 资产导入（Wave 6.4）

本模块遵循 maharness 的单机/本机/自包含边界，接外部生态但**绝不把外部不可信代码或生命周期脚本无条件放进宿主进程执行**。

---

## 1. 标准插件包安装（npm / git / 本地 `.tgz`）

入口：Web 界面「插件」页 →「标准插件包安装（npm / git / 本地 .tgz）」卡片，或调用 `/api/plugins/packages/*` 接口。

### 1.1 支持的来源与镜像
- **npm 包**：如 `my-plugin`、`my-plugin@1.2.3`（精确版本、dist-tag、`latest`、`*`、`x`；当前版本解析仅支持精确版本与 tag，`^`/`~` 范围解析留作后续增强）。
  - 默认镜像：`https://registry.npmmirror.com`（国内网络直连友好），也可一键切换 `https://registry.npmjs.org` 或输入自定义镜像。
  - 镜像安全白名单：**仅允许 `https://` 或本机回环 `http://127.0.0.1`**（本地测试用），禁止 `http://` 远端明文镜像与 URL 内嵌明文凭据。
  - 完整性校验：优先用 registry packument 中的 `dist.integrity`（SRI `sha512-`/`sha256-`）核验 tarball 字节，不一致立即拒绝（HTTP 400）；lock 记录 `integrity` 与 `tarballSha256`。
  - 「检测镜像」按钮调用 `/api/plugins/packages/registry-check`（探测 `/is-number` 元数据并返回延迟 `latencyMs`）。
- **本地 `.tgz` 路径**：直接读取本地 `.tgz`（上限 50MB）解包；lock 中 `version` 取 manifest 版本或记录为本地预检版本。
- **git URL / 本地目录**：`git clone` 通过 Wave 6.1 `runSandboxedProcess`（L1 沙箱、脱敏环境变量）执行：
  - 参数固定 `--depth 1 --no-recurse-submodules`，并通过 `-c core.hooksPath=<空目录>` 禁用仓库 git hooks；
  - URL 仅支持 `https://`（或本机离线文件路径测试），拒绝空白与 `-` 开头的参数注入；若 `git clone` 失败但目标是本机含 `plugin.json`/`package.json` 的目录，回退为本地复制（同样做完整预检）。

### 1.2 插件定位与清单要求
- 解包后优先根据根 `package.json` 中的 `"maharness": { "pluginDir": "dist" }` 定位插件子目录；未声明时在包根/常见子目录查找含 `plugin.json` 的目录。
- 插件目录内必须有合法的 `plugin.json`：
  - `apiVersion: 2` 或 `3`；
  - `id`（`^[a-zA-Z0-9][a-zA-Z0-9_-]*$`）、`name`、`version`、`entry`；
  - `permissions.capabilities` 对象（合法 capability kind 字符串数组）。
- 插件入口（如 `index.mjs`）默认导出插件对象（`export default { async onLoad() {}, ... }`）。声明了 `permissions.runtime` 的入口还会过内核同款 `reviewPluginRuntimeSource` 权限源码审查。
- **依赖边界（如实声明）**：本安装协议**不运行 `npm install`、不拉取安装 npm 第三方 `dependencies`**。因此外部插件包必须是**自包含、无外部运行时依赖或仅依赖宿主内置模块**的实现，以避免传递依赖树引入未经审查的代码与脚本。根 `package.json` 中声明的 `dependencies` 名称会在预检卡片中列出供审阅。

### 1.3 供应链铁律：生命周期脚本 0 执行
- 全流程**纯解包**（纯 Node `zlib.gunzipSync` + 手写安全 USTAR 解析，零外部 tar 依赖），**绝不调用 `npm install` 或执行任何脚本**。
- 根 `package.json` 与插件目录 `package.json` 中的 `preinstall` / `install` / `postinstall` / `prepare` 只被静态提取并在 UI 红色警告框展示（标注「安装 0 执行」），用户看到的是脚本内容原文，而不是它的执行结果。
- tar 解包安全防线：
  - 拒绝路径穿越（`..`）、绝对路径（`/` 开头）、Windows 盘符路径（`C:`）、NUL 字节与反斜杠逃逸；
  - 拒绝所有 symlink（`type=2`）与 hardlink（`type=1`）等特殊条目（仅允许普通文件 `0`、目录 `5`，跳过扩展头 `x/g/L`）；
  - 限制解压总大小（gzip bomb 防护）与条目数量；最终写入前复核目标路径 resolve 后仍在目标根目录内。

### 1.4 预检 → 权限确认 → 原子安装流程
1. **Staging 预检**（`server/plugin-package/staging-review.ts`）：
   - `validatePluginManifest` 清单校验；
   - 内置/非用户目录插件 id 冲突拦截（外部包不允许覆盖 `core/` 或 `plugins/` 下的内置插件）；
   - entry 存在性与 `reviewPluginRuntimeSource` 运行时权限源码审查；
   - `scanSkillDirectory` 对插件目录做风险扫描（含独立脚本文件），产出 `riskScore` / `riskSeverity` / `riskFindings`；
   - `flattenPermissions` 与已安装同 id 插件权限对比，列出 `addedPermissions` / `removedPermissions`。
   - 存在 `blockingErrors` 时，「确认安装」按钮禁用且后端硬拒绝。
2. **高风险显式勾选门禁**：`riskSeverity` 为 `high` 或 `critical` 时，用户必须勾选「我已审阅并接受 high/critical 高风险权限」才能点击安装，后端同样强制校验 `allowHighRisk === true`。
3. **TOCTOU 防篡改**：预检保存插件目录树哈希 `pluginSha256`；安装前重新计算 staging 目录树哈希，预检后文件若被增删改，立即拒绝安装。
4. **原子替换与热加载**：先对运行中的旧实例 `disable` 回收副作用 → 备份旧目录并 `rename`（跨盘回退复制）新目录到用户插件目录 `<userPluginsDir>/<pluginId>` → 通过 `kernel.plugins.register` / `reload` / `start` 激活。
   - 若**激活失败**：自动 `disable` 失败实例、删除半成品目录、从备份恢复旧目录并重新注册，保证原子性回滚。
5. **Lock 记录**：写入 `<dataDir>/plugin-packages-lock.json`（版本、来源、registryUrl、integrity、tarballSha256、pluginSha256、permissions、安装时间），并在 `/api/plugins/packages/presets` 返回。

---

## 2. Claude Code 资产导入（`.claude`）

入口：Web 界面「插件」页 →「导入 Claude Code 资产（.claude）」卡片，或 `/api/claude-import/*`。

### 2.1 路径与只读铁律
- 导入目标 `workspace` **必须是已登记 workspace 或当前会话沙箱根目录**（防止借导入接口扫描任意系统目录）；留空默认取请求工作区。
- 全流程**只读**用户 `.claude/` 文件，导入前后逐个重算源文件 SHA-256 并断言 `sourceHashesUnchanged === true`，绝不反向修改用户的 `.claude/` 源文件。

### 2.2 agents → 本地 persona（默认停用）
- 解析 `.claude/agents/*.md` 的 frontmatter（复用 `kernel/frontmatter.ts`，兼容 Claude Code `tools: Read, Grep` 逗号分隔写法）：
  - `name` → 名称（slug 经 `safeImportSlug` 过滤防路径穿越）；
  - `description` → 描述；
  - `tools` → 工具白名单数组；`model` → 建议模型；
  - Markdown 正文 → persona system content。
- 导入后落盘到受管目录 `<dataDir>/claude-import/agents/<slug>.json`，同时 `store.upsertPersona` 写入 `personas` 表（id `claude-agent-<slug>`），**`enabled: 0` 默认停用**——用户需在「人设」页手动启用后才会生效，绝不静默修改当前全局人设。

### 2.3 commands → 本地斜杠命令（真正发给模型）
- 解析 `.claude/commands/*.md` → `<dataDir>/claude-import/commands/<slug>.json`。
- 出现在 `/api/commands/list`（标记 `source: 'claude-import'`）与斜杠命令面板；若命令名与内置命令冲突（如 `help`），自动加 `c-` 前缀（`c-help`）避免覆盖内置命令。
- 参数模板展开（`renderArgumentTemplate`）：
  - `$ARGUMENTS` → 全部原始参数；
  - `$1`–`$9` → 按位置参数展开（支持 `"带空格的参数"` 引号拆分）；
  - 无占位符时参数自动附加到模板末尾。
- 执行链路：用户在输入框发 `/my-cmd 参数` → `/api/commands` 返回 `{ type: 'action', data: { action: 'send_prompt', text } }` → 前端 `app-commands.ts` 调 `sendText` → `use-chat-send.ts` 递归走正常 `dispatchSend` **真正作为用户消息发给模型**，而不是弹一个本地系统消息气泡。

### 2.4 增量差异预览
- 受管 `manifest.json` 记录每个 `sourceRel` 的已导入 SHA-256。每次扫描计算 `syncState`：`added`（新增）/ `unchanged`（未变）/ `changed`（源文件有改动），UI 预览面板展示差异状态后再决定是否重新导入。

### 2.5 外部 hooks：默认 0 执行 + 哈希绑定审批 + L1 沙箱运行
- 扫描 `.claude/settings.json` 中的 `hooks`（如 `PreToolUse` / `PostToolUse`），每条 hook 标记 `externalShell: true, autoExecute: false`，**默认绝不自动执行**（0 执行）。
- UI 列出每条 hook 的 `event`、`matcher` 与完整 `command` 文本供用户审阅：
  - **显式批准**（`POST /api/claude-import/hooks/approve`）：只把该命令的 SHA-256 登记进 `<dataDir>/claude-import/approved-hooks.json`，**批准动作本身不执行任何命令**。
  - **沙箱试运行**（`POST /api/claude-import/hooks/run` 或 `runApprovedClaudeHook`）：仅当当前命令 SHA-256 在已批准集合中（哈希未变）才允许运行；经 `runSandboxedProcess` 在 **L1 沙箱 + `envMode: 'scrub-secrets'`（密钥脱敏环境变量白名单）** 下执行，返回 `{ ok, exitCode, stdout, stderr, sandboxLevel }` 供预览。
  - 用户一旦在 `.claude/settings.json` 修改了 hook 命令文本，其 SHA-256 改变，旧批准哈希自动失效，必须重新批准——防止「批准 A 命令、偷换成 B 命令执行」。
  - 注意：导入 hooks 目前提供**手动沙箱试运行与审批台账**，不会自动挂载到 maharness 生命周期事件上后台触发（保证外部 shell 100% 由用户知情触发）。

---

## 3. API 速查
- 插件包：`GET /api/plugins/packages/presets`、`POST /api/plugins/packages/registry-check`、`POST /api/plugins/packages/preview`、`POST /api/plugins/packages/install`
- Claude 导入：`GET /api/claude-import/preview?workspace=...`、`POST /api/claude-import/import`、`POST /api/claude-import/hooks/approve`、`POST /api/claude-import/hooks/run`
- 命令面板：`GET /api/commands/list`、`POST /api/commands`

测试入口：
- `node --import tsx --test server/tests/wave64-plugin-packages.spec.ts server/tests/wave64-claude-import.spec.ts`
- `ui/node_modules/.bin/vitest run src/tests/wave64-open-ecosystem.spec.tsx`
