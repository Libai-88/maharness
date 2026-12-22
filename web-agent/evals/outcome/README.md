# Outcome Benchmark

面向真实任务结果的本地基准：固定 33 道题，覆盖代码修改、资料研究、Word/文档审阅、多轮故障恢复四类，全部使用机器可验证断言，不引入 LLM judge。

## 文件结构

| 路径 | 作用 |
| --- | --- |
| `tasks/code.ts` | 9 道代码修改/修复题（行为断言含运行脚本与测试） |
| `tasks/research.ts` | 8 道资料研究与引用核验题（引用、证据逐字回溯、结构化判定） |
| `tasks/document.ts` | 8 道 Word/DOCX 定点修订与文档审阅题（真实 docx 夹具；按最新交付文档判定：原文件就地修改或 `outputs/` 下修订副本均可） || `tasks/recovery.ts` | 8 道多轮/恢复题（需求变更、中断恢复、审批拒绝、路径冲突、保护区、长上下文） |
| `tasks/index.ts` | 固定任务顺序与按类别查询 |
| `suite.ts` | 套件校验、稳定指纹、确定性自检（setup → 断言 → 参考解 → 断言） |
| `report.ts` | 样本汇总、基线对比、人工复核合并、Markdown 报告 |
| `run.ts` | 复用 `evals/loop/harness` 执行 maharness 样本；外部基线命令执行 |
| `baseline-command.ts` | 调用外部基线 harness 命令（stdout/stderr 有界、超时回收进程树） |
| `cli.ts` | 参数解析、任务筛选、目标加载、报告落盘与退出码 |

## 命令

```powershell
# 列出任务
npm run outcome:list

# 不调用模型：逐题校验 setup 后断言未全部通过、参考解后断言全部通过
npm run outcome:check

# 真实模型运行（目标文件格式与 eval:loop 一致）
npm run outcome:eval -- --targets evals/targets.json --repeat 1

# 只跑部分类别或题目
npm run outcome:eval -- --targets evals/targets.json --categories code,document
npm run outcome:eval -- --targets evals/targets.json --cases code-range-inclusive,doc-word-fix-amount
```

未配置 `--targets` / `EVAL_TARGETS` 时可用 `EVAL_BASE_URL`、`EVAL_API_KEY`、`EVAL_MODELS` 环境变量。没有可用目标时脚本只提示用法并以 2 退出，不会发送模型请求。

## 指标与基线对比

每次 live 运行在 `evals/reports/outcome/<时间戳>/`（已忽略）生成：

- `report.json`：逐题样本、按 Harness/目标与按类别的汇总、套件指纹、人工复核。
- `summary.md`：成功率、检查通过率、耗时、调用次数、成本、未通过明细。

自动记录：任务成功率、检查通过率（部分完成度）、平均/P95 耗时、模型调用次数、成本（未知记为未知，不伪造 0）、Tokens。

对比方式：

- `--baseline-report <report.json>`：与历史报告对比成功率/检查通过率/耗时/调用/成本，输出变化与回归项；套件指纹不同会明确提示不可直接比较。
- `--baseline-command "<命令>"`（或 `OUTCOME_BASELINE_CMD`）：先跑 maharness 再跑同一任务的基线 harness。命令在任务工作区作为 cwd 执行，读取环境变量 `OUTCOME_PROMPT`、`OUTCOME_TASK_ID`、`OUTCOME_WORKSPACE`、`OUTCOME_TARGET_ID`、`OUTCOME_PROVIDER`、`OUTCOME_MODEL`，退出码 0 视为命令成功；产物仍由同一组 `checks` 判定。基线未上报用量时成本记为未知。
- 人工复核（可选）：`--manual-review <reviews.json>`，格式：
  `{ "reviews": [{ "task": "code-range-inclusive", "harness": "maharness", "target": "target-id", "manualEdits": 1, "accepted": true, "notes": "..." }] }`
  `task` 必填，其余可省略；合并后汇总平均人工改动与接受率。

## 门槛与定位

- 默认 `--min-pass-rate 1`：maharness 样本成功率低于门槛时退出码为 1，可作为定期/慢速 CI 门槛；任务失败但产物全对也算通过（与 eval:loop 一致）。
- 该基准衡量端到端任务结果，不替代 `eval:workbench` 的确定性链路回归，也不替代 `eval:loop` 的工具循环专项题。
- 真实模型运行会产生费用与耗时；当前仓库默认测试只跑 `npm run outcome:check` 的确定性自检，不做真实模型调用。
