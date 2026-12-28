# Headless CLI 与权限模式说明（对标 OpenHands headless / Claude Code print mode）

本文档描述 `scripts/headless-cli.ts`（`npm run` 入口见 `package.json` 的 `sdk` 相关脚本）在非交互环境下的权限边界，并由 `scripts/check-doc-facts.mjs` 纳入事实校验。

## 命令与核心参数

- 入口：`maharness exec --prompt "..." --model <model> --provider <provider>`（`--message/-m`、`--prompt/-p` 等价）。
- `--agent-mode minimal|standard|full`：对应内核工具面与提示词档位；不传时使用服务端默认档位。
- `--max-turns <n>`：限制 agent 循环轮数（1–500）。
- `--budget <usd>`：成本上限（USD，正数）；与 SDK 的 `budgetPolicy: 'advisory' | 'enforce'` 配合，enforce 时超预算终止。
- `--session <id>` / `--workspace <id>`：延续已有会话或指定工作区。
- `--interactive/-i`：终端内审批（不可与 `--json` 同时使用）。
- `--json`：逐事件输出 NDJSON，适合 CI 管道。
- `--no-spawn`：不自动拉起本地服务，仅连接 `--url`（默认 `http://localhost:3000` 或 `MAHARNESS_URL`）。

## 权限与审批语义

- 默认非交互审批策略为 **wait**：遇到 active 审批或卡片不加回调时保持挂起，不会静默放行。
- `runHeadless` 的 `onApproval` 只接受 `approve` / `deny` / `wait`；缺省、抛错或回传失败一律回退 `wait`。
- `onCard` 处理 `question` / `secret` / `approval` 三类通用卡片；回传使用稳定幂等键 `headless:<runId>:<cardId>`，网络重试不会重复提交。
- 写工具在 `standard/full` 档位仍需服务端审批令牌；高风险工具（`write_file`、外部代理写模式 `apply_external_changes` 等）不会因 headless 模式绕过审批。
- 外部代理写模式只在隔离 Git worktree 执行，返回待确认 diff/`changeId`，必须审批后才会应用；`--no-spawn` 连接远端/他机不在产品边界内，本机自包含。
- 预算：`budgetPolicy: 'enforce'` 达到上限时终止后续模型调用；`advisory` 仅提示不阻断。

## 版本兼容

`sdk/compat.ts` 导出 `SDK_API_VERSION`、`SDK_MIN_NODE_MAJOR`、`SDK_COMPAT_MATRIX` 与 `checkSdkCompatibility()`；`scripts/check-sdk-compat.mjs` 校验当前服务端版本与 Node 版本。SDK 1.x 要求 Node >= 20 与服务端 0.11.x（同主版本）。