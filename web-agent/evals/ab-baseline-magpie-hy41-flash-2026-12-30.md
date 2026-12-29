# A/B 同模型循环对比：mainloop vs reference

- 模式：`online`（判分均为机器检查 `machineChecksOnly=true`，回放冒烟结果不代表在线模型成功率）
- 模型：`openai/workbuddy/hy4.1-flash` · agentMode=`standard` · 任务包指纹 `578ea498b4987315`
- 可比性：✅ 可比

| 循环臂 | 机器验证通过率 | 平均模型调用轮数 | 平均 token (in / cacheRead / cacheWrite / out) | 总成本 | 平均耗时 |
| --- | --- | --- | --- | --- | --- |
| mainloop (AgentRunner) | 9/9 (100.0%) | 6.89 | 24463.4 / 21596.4 / 0.0 / 931.6 | $0.07610 | 12098 ms |
| reference (ReferenceLoop) | 9/9 (100.0%) | 7.11 | 20311.2 / 18268.4 / 0.0 / 967.4 | $0.06530 | 12555 ms |

> delta（reference − mainloop）：passRate 0，平均调用轮数 0.2222，平均输入 token -4152.2222，总成本 $-0.0108，平均耗时 456.3334 ms。
