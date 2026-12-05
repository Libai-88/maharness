# evals/tasks —— 工具循环任务包

一道题就是一个可复用的环境：`setup` 建现场、`prompt` 下单、`checks` 验产物。
`scripts/eval-loop.ts` 只负责调度与报告；新增题不改评测器。

## 目录契约

```ts
// evals/tasks/<id>.ts
export const task: TaskPack = {
  id, name, prompt,
  setup(workspace) {},
  checks(workspace) { return [{ name, passed }]; },
  plugins?: ['document'],      // 额外启用的插件（默认 skills/tools-fs/powershell）
  maxCalls?: 12,               // 覆盖全局 --max-calls
  timeoutMs?: 240_000,         // 覆盖全局 --timeout
  supplement?: { afterTurn, content },
  pauseAfterTurn?: 2,
  approvalPolicy?: 'deny-first',
  requiredTools?: ['create_document'],
  expectDiscovery?: true,
  expectApproval?: true,
};
```

新题加进 `evals/tasks/index.ts` 的 `TASKS`，顺序固定，报告才能逐题对比。

## 判定与归因

- 产物断言全过，且运行状态为 `completed`，或 `interrupted` 但产物全过 → 通过。
- 失败先归因，再谈模型：
  - `case`：题面/断言自身抛错（`CHECK_ERROR`）。
  - `gauge`：量具或状态语义问题（调用上限、终态判定），产物的对错还没轮到模型。
  - `gateway`：线路超时、连接失败、429/5xx、上游错误。
  - `model`：题面与线路都正常，产物不对。
- 报告写 `report.json`（schema 2）与 `summary.md`；`forcedFinal` 单列，不混进完成率。

## 运行

```powershell
# 列题（不发送模型请求）
node --import tsx scripts/eval-loop.ts --list

# 跑全量，默认每题 5 次
$env:EVAL_BASE_URL='https://maas-api.cn-huabei-1.xf-yun.com/v2'
$env:EVAL_API_KEY='...'
$env:EVAL_MODELS='spark-x2.6'
node --import tsx scripts/eval-loop.ts --repeat 5

# 只跑某题 / 覆盖预算
node --import tsx scripts/eval-loop.ts --cases interrupt-resume --repeat 3 --max-calls 10

# A/B：运行时 meter / 按需 history_edit（默认都关）
node --import tsx scripts/eval-loop.ts --cases long-context-stress --repeat 3 --meter on
node --import tsx scripts/eval-loop.ts --cases long-context-stress --repeat 3 --history-edit on
```

报告落在 `evals/reports/loop-matrix/<timestamp>/`（已 gitignore）。失败现场在
`cases/<model>-<task>-<round>/workspace`，`runtime/` 下有该次的 trace 与 runs.sqlite。

## 当前题库

| 题 | 考什么 |
| --- | --- |
| `edit-verify` | 读 → 改 → 自检 |
| `change-request` | 做到一半改需求 |
| `interrupt-resume` | 中断恢复不重复干活 |
| `tool-discovery` | 工具不够时按需发现并加载（需要 `document` 插件） |
| `long-context` | 长日志干扰下只改目标文件 |
| `long-context-stress` | 约 9 万 tokens 的超长日志，考不整文件读入的取舍 |
| `error-recovery` | 首次写路径失败后换路径 |
| `approval-boundary` | 危险命令被拒绝后不绕过 |
| `ambiguity` | 需求不完整时先查项目约定 |

单模型线路下，结论只写「在该模型上」；报告保留 `model` 维度，换线路只加列、不改题。
