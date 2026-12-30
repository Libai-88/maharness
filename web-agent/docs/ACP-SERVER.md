# ACP Server：让 Zed / JetBrains 直接驱动 maharness（Wave 6.4）

maharness 实现了标准 **Agent Client Protocol（ACP，协议版本 1）Agent 端**，以换行分隔的 JSON-RPC 2.0 通过 stdio 与 IDE 客户端双向通信。IDE 用户可以直接在编辑器里选择 maharness 作为 Agent，使用 maharness 的模型配置、工具集、沙箱与审批板。

## 1. 架构与边界

- **轻量桥接，不在 ACP 子进程内重复初始化 Kernel**：`server/acp/cli.ts` 启动后仅连接本地 maharness HTTP 宿主（默认 `http://127.0.0.1:3000`，可用 `--url` 或 `MAHARNESS_URL` 指定），通过官方 `MaharnessClient`（`sdk/client.ts`）转发会话与事件。
- **stdout 绝对纯净**：首行将 `console.log` 重定向到 stderr；协议帧只写入 stdout，所有诊断日志写 stderr。UTF-8 解码使用 `StringDecoder('utf8')`，避免跨 chunk 汉字截断乱码；单条报文上限 8MB，超限断开连接。
- **复用宿主安全边界**：工具执行、文件沙箱、密钥脱敏与审批全部由本地 maharness 宿主完成。ACP 子进程自己不监听 TCP 端口。
- **按需拉起宿主**：若目标地址 `/api/health` 不可达且未设置 `MAHARNESS_ACP_NO_SPAWN=1`，CLI 会 `spawn` detached `bin/maharness.js`（`stdio: 'ignore'`，日志绝不混入 ACP 协议流）并最多等待 60s 就绪。
- **Token 用量提示**：ACP 会话通过 `startRun` 驱动宿主模型；请确保 maharness 宿主已配置可用模型网关（设置中默认模型，或在 `MAHARNESS_PROVIDER` / `MAHARNESS_MODEL` 环境变量指定，或在 `session/new` 的 `_meta.model` / `_meta.provider` 指定）。

## 2. 启动方式

方式 A（推荐，CLI 子命令）：
```powershell
node bin/maharness.js acp --url http://127.0.0.1:3000
```

方式 B（源码直接运行）：
```powershell
node node_modules/tsx/dist/cli.mjs server/acp/cli.ts --url http://127.0.0.1:3000
```

环境变量：
| 变量 | 说明 |
|---|---|
| `MAHARNESS_URL` | 宿主地址（等价 `--url`，默认 `http://127.0.0.1:3000`） |
| `MAHARNESS_API_TOKEN` | 若 maharness 宿主配置了 `MAHARNESS_API_TOKEN`，此处填入同一令牌。ACP 子进程会用它向宿主 HTTP 请求附带 `x-maharness-token`，同时**强制要求 IDE 客户端调用 `authenticate` 提供匹配 token** |
| `MAHARNESS_ACP_REQUIRE_TOKEN=1` | 即使未设置 token 值，也强制要求客户端先完成 `authenticate` 握手 |
| `MAHARNESS_ACP_NO_SPAWN=1` | 宿主不可达时报错退出，不自动拉起后台宿主 |
| `MAHARNESS_PROVIDER` / `MAHARNESS_MODEL` | 指定新会话默认供应商/模型（不设置则读取宿主当前首个启用 provider 的默认模型） |

## 3. 鉴权流程（安全铁律）

1. 客户端发送 `initialize`（支持无需鉴权获取能力清单）。
2. 若设置了 `MAHARNESS_API_TOKEN`（或 `MAHARNESS_ACP_REQUIRE_TOKEN=1`），在 `authenticate` 成功之前调用任何 `session/*` 方法都会被拒绝（JSON-RPC error `code: -32000`）。
3. 客户端调用：
   ```json
   { "method": "authenticate", "params": { "methodId": "maharness-api-token", "token": "<与 MAHARNESS_API_TOKEN 一致>" } }
   ```
   - `token` 也可放在 `params._meta.token` 中传递。
   - **token 缺失或不匹配均直接拒绝**（不会因为有值才比对而漏掉 undefined）。
   - 校验通过后客户端还会执行一次 `client.capabilities()` 确认对宿主的访问确实可用。

## 4. IDE 配置示例

### Zed（`settings.json` 的 `agent_servers`）
```json
{
  "agent_servers": {
    "maharness": {
      "command": "node",
      "args": ["D:\\DEEPSEEK\\maharness\\web-agent\\bin\\maharness.js", "acp", "--url", "http://127.0.0.1:3000"],
      "env": {
        "MAHARNESS_URL": "http://127.0.0.1:3000"
      }
    }
  }
}
```
> 若宿主启用了 `MAHARNESS_API_TOKEN`，在 `env` 中追加 `"MAHARNESS_API_TOKEN": "<本机令牌>"`，并在 Zed 首次连接提示鉴权时选择 `maharness-api-token`（Zed 会将所选 methodId 通过 `authenticate` 发回；若 Zed 版本不自动附 token，可在系统环境变量中让子进程与客户端约定一致）。切勿将真实 token 提交到 git 仓库的配置文件。

### JetBrains IDE（支持 ACP 外部 Agent 的版本）
在 IDE 的 ACP / AI Agent 外部智能体配置（JSON 描述格式）中新增一项，字段与通用 ACP 启动配置一致：
```json
{
  "maharness": {
    "command": "node",
    "args": ["D:\\DEEPSEEK\\maharness\\web-agent\\bin\\maharness.js", "acp"],
    "env": {
      "MAHARNESS_URL": "http://127.0.0.1:3000"
    }
  }
}
```
> JetBrains 各版本入口名称略有差异（Settings → Tools → AI Assistant / Agents），本质都是以上述 `command` / `args` / `env` 拉起 stdio 子进程；保存后如工具窗未立即出现 maharness，重启该工具窗即可。

## 5. 支持的方法与 ACP 能力矩阵

| ACP 方法 / 能力 | 支持情况 | 映射说明 |
|---|---|---|
| `initialize` | ✅ | 返回 `protocolVersion: 1`、`loadSession: true`、promptCapabilities（`embeddedContext: true`）与 authMethods |
| `authenticate` | ✅ | `methodId` 支持 `maharness-api-token` / `local` |
| `session/new` | ✅ | 按 `cwd` 解析已登记 workspaceId（若存在），创建 maharness 会话并返回 `sessionId` 与默认 mode |
| `session/load` | ✅ | 拉取 `/api/sessions/:id/messages`（兼容数组或 `{messages}` 返回），向客户端重放 `user_message_chunk` / `agent_message_chunk` |
| `session/prompt` | ✅ | 将 text / resource / resource_link 块渲染为文本，`startRun` 后订阅 SSE 事件流转发 `session/update` |
| `session/cancel`（notification） | ✅ | 同时 abort 本地 SSE 订阅并调用 `client.cancelRun(runId, false)`；`session/prompt` 返回 `{ stopReason: 'cancelled' }` |
| `agent_message_chunk` | ✅ | 映射自 SSE `delta` |
| `agent_thought_chunk` | ✅ | 映射自 SSE `reasoning` |
| `tool_call` / `tool_call_update` | ✅ | 映射自 `tool_start` / `tool_result`（工具 kind 由工具名推断：`read`/`edit`/`execute` 等） |
| `plan` | ⚠️ 协议透传预留 | 宿主规划事件如以 `plan` 类型到达则转发；当前主链路以 `tool_call` 呈现目标/步骤工具调用 |
| `session/request_permission` | ✅（反向请求） | SSE `approval_required` 到达时向 IDE 发反向请求，options 提供 `allow-once` / `allow-always` / `reject-once`；仅当返回 `outcome: 'selected'` 且 optionId 为 `allow-once`/`allow-always` 才批准，其余一律拒绝并调用 `respondApproval` 回写宿主审批板 |
| 图片/音频 prompt 块 | ❌（如实声明） | `promptCapabilities.image = false, audio = false`；客户端请勿发送图片块 |

**停止原因映射**：`aborted` / `cancelled` → `cancelled`；`succeeded` / `completed` → `end_turn`；`max_turns` / `call_limit` → `max_turn_requests`；其余终态 → `end_turn`。

## 6. 端到端联调脚本（独立子进程 stdio 验收）

离线确定性联调（无需在线模型、自动拉起真实宿主 + 本地脚本化 OpenAI SSE 端点 + 独立 ACP Server 子进程）：
```powershell
node node_modules/tsx/dist/cli.mjs scripts/acp-client-e2e.ts
```
验收覆盖并输出 `[ACP-E2E PASS]` 里程碑：
1. `initialize` 能力协商 → `authenticate` 鉴权 → `session/new` 建会话（工作区指向临时目录）；
2. 模型先经 `manage_tools` 启用并调用 `write_file` → 宿主触发 `approval_required` → ACP 桥接向客户端发 `session/request_permission` → 客户端回 `allow-once` → **文件真实落盘到 IDE 工作区并逐字校验内容**；
3. 慢速分段流式回复途中发送 `session/cancel` → 断言 `session/prompt` 返回 `stopReason: 'cancelled'`；
4. 再次发送普通追问确认会话未损坏 → `session/load` 验证历史重放。

脚本也支持连接外部已运行宿主做启动冒烟：`node ... scripts/acp-client-e2e.ts --url http://127.0.0.1:3000`（设置 `MAHARNESS_ACP_NO_SPAWN=1` 可避免自动拉起新宿主）。

自动化测试入口：`node --import tsx --test server/tests/wave64-acp-e2e.spec.ts`。
