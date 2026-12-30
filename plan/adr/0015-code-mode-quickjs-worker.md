# ADR 0015：Code-Mode（QuickJS WASM Worker + 原生组合工具桥）架构决策

- 状态：accepted
- 日期：2026-12-30
- 关联：`plan/harness-excellence-roadmap-2026-12-29.md` §3.2 Wave 6.2；ADR 0009（契约单一来源）、ADR 0011（复杂度预算）、ADR 0012（框架宪章）。

## 背景

成熟 Agent Harness（Pi、Cloudflare Code Mode 等）证明了「让模型在代码内编排多个工具、只回传聚合结果」能显著减少中间结果对上下文窗口的占用与工具往返轮数。但把脚本执行引入本地 Agent 框架必须同时满足 maharness 的四条硬约束：

1. **绝对本地安全边界**：模型生成的代码不得触碰 Node `process` / `fs` / `require` / 宿主网络直连，不可绕过统一权限/审批/副作用账本。
2. **零阻塞宿主事件循环**：同步 `while(true)` 死循环不得冻结主进程 SSE、审批卡片与其它并发 Run。
3. **零常驻开销**：功能默认关闭（`codeMode.enabled = false`）时零 Token 注入；工具本身通过 `onDemand` 按需披露；沙箱用完即销毁，WASM 线性内存归还操作系统，不驻留主进程。
4. **本地单机自包含**：纯 WASM 运行时不依赖 Docker/外部守护进程，跨平台行为一致。

在架构 spike 中实测验证过两个关键事实：

- 在主线程直接 `ctx.evalCode('while(true){}')` 虽然能被 interrupt handler 掐断，但在掐断前宿主 `setInterval` tick 次数为 **0**（宿主事件循环被完全冻结）；放到 `worker_threads` 内执行后，同样死循环下主线程 tick 间隔完全不受干扰。
- `quickjs-emscripten` 的同步 variant（默认 `RELEASE_SYNC`）配合 `postMessage` 消息桥即可支持脚本内顶层 `await tools.call(...)`，**不需要 asyncify 变体**（体积更小、栈中断语义更干净）。

## 决策

1. **运行时选型**：引入 `quickjs-emscripten@0.32.0`（MIT 许可证，精确锁版本，无原生 node-gyp 编译，包内自带 WASM 文件，运行时零联网）。
2. **进程模型：每次执行独立 Worker 线程，跑完即 `terminate()`**：
   - 沙箱内运行纯 ESM 入口 `core/code-mode/worker.mjs`，每次创建独立 QuickJS runtime（默认 64 MiB 线性内存上限、512 KiB 栈上限）。
   - 沙箱全局仅暴露冻结的 `tools.call(name, args)` 与 `tools.batch(calls)`；`process`/`require`/`fetch`/`Buffer` 均不存在，动态 `import('node:fs')` 直接 reject。
   - Worker 的 `done` / `error` / `exit`、wall-clock 超时（默认 120s，可配 5–300s）或外部取消信号（`ctx.signal`）任一触发时，宿主统一 `finish()` 幂等执行 `worker.terminate()`，并在 `finally` 中兜底 `controller.abort` 释放并发槽。**不在 worker 内手动 `runtime.dispose()`**（规避 QuickJS `gc_obj_list` 断言崩溃），整线程销毁是最干净的回收边界。
   - 主进程从不 import `quickjs-emscripten`，因此关闭态与空闲态主进程 **WASM 驻留内存为 0**；并发槽用轻量信号量限制最多 2 个沙箱同时运行。
3. **双超时机制**：
   - `computeTimeoutMs`（默认 5000ms）：QuickJS `setInterruptHandler` 单段同步 JS 执行硬中断。每次初始 `evalCode`、每次 `executePendingJobs()` 驱动微任务前刷新 deadline，因此**脚本 `await` 等待工具或用户审批时不计入计算超时，而任何连续同步死循环最多 5 秒即被掐断**。
   - `timeoutMs`（默认 120000ms）：宿主 wall-clock 总超时兜底整个任务，超时强制 `worker.terminate()`，返回 `failure.code = 'CODEMODE_TIMEOUT'`、`retryable = false`、`outcome = 'unknown'`，并在错误文案中明确提示「已发出的写工具可能已部分执行，先只读核实，不要盲目重放写操作」。
4. **唯一出口复用原生 `ToolBroker`（不重造工具闸门）**：
   - `codemode` 声明 `invokesTools: true`、`approval: false`（外层工具不单独弹卡）、`permissions: ['workspace.read', 'workspace.write', 'network', 'process']`（不含 `admin`、`delegate`）和 `discovery: { onDemand: true }`。
   - 框架原生在调用 handler 前注入 `ctx.invoke`（`core/chat/agent-tool-invoke.ts` → `createToolBroker`）。脚本内每次工具调用都经 broker 独立执行：`permissions` 子集检查（拒绝 `admin`/`delegate` 权限工具与 `codemode` 自身递归）、schema 校验、配额与并发槽位、`assessToolApproval` 审批检查、副作用账本 `effectJournal`、`toolJournal` 与 `tool_start`/`tool_result` 事件。
   - 桥接层额外拦截 `manage_tools` / `manage_capabilities` / `codemode` 在脚本内被调用。
5. **审批「原生 Promise 挂起直解」而非二次重放**：
   - 子工具需要审批时，`ToolBroker` 原生 `board.register` 挂起宿主侧 Promise 并发出 `approval_required` 卡片事件；Worker 线程内的沙箱 Promise 同步挂起在 `await tools.call(...)` 上，不占用主线程 CPU，也不产生脚本重放。
   - 用户批准后 broker 内部 `executor.invoke` **恰好执行一次**物理工具，结果通过 `postMessage` 传回沙箱 `resolve`，脚本从 `await` 断点无缝继续；用户拒绝时 broker 返回 `{ ok: false, error, failure: { code: 'TOOL_APPROVAL_DENIED' } }`，桥接层映射为脚本友好的 `{ ok: false, code, error }` 对象 **resolve（而非 reject）** 给脚本，使模型代码无需写满 `try/catch` 即可用 `if (r && r.ok === false)` 写确定性 fallback 分支。
6. **只读并发、写串行**：宿主桥根据工具声明（及 `classifySideEffect` 动态分类）判断 `sideEffect` 为 `'none' | 'read'` 的调用直接并发执行，其余进入 Promise 链严格按发出顺序串行执行（与 `ToolExecutor` 内部写锁形成双重保护）。
7. **工具披露与配置开关**：
   - 存储键 `codeMode.enabled` 默认 `false`（设置页「对话与上下文 → 高级参数」开关对应 API `agent.codeModeEnabled`）。关闭时 `server/host/container.ts` 的 `runTools()` 完全不返回 `codemode`。
   - 开启时 `runTools()` 返回 server 生命周期内同一 `codemode` 单例（保证 `normalizeAuthorized` 的 handler 引用一致性校验通过），其 `discovery.onDemand: true` 保证 `createToolCatalog` 首轮冻结工具面仍不含它；模型经 `manage_tools` `search` → `enable` → `call`（或主循环后续披露）按需调用，参数契约由 `manage_tools search details:true` 获取。
8. **边界与复杂度合规**：Server 端统一通过白名单适配器 `server/host/adapters/chat.ts` 导入 `createCodeModeTool`；`core/code-mode/` 不 import `kernel/core-sdk`（保持 `coreSdkImporters` 基线 36 不增）；`ui/src/config-types.ts` 承接从 `ui/src/api.ts` 拆出的 `RuntimeConfig` 类型使 `api.ts` 行数低于原基线；所有新文件满足 ADR 0011 行数/复杂度/导出上限。

## 后果

- **优点**：隔离性强（即使死循环或脚本崩溃也只死一个 worker，主进程 tick 不受影响）；审批无需「冻结 DAG + 二次重放纯函数」，从机制上杜绝了重放导致的重复副作用；主进程零 WASM 驻留；完全复用现有权限/审批/账本/UI 审批卡片，无平行安全通道。
- **代价**：每次脚本冷启动需起一个 Node Worker 并初始化一次 WASM（实测脚本无工具调用端到端约 200ms，单次 5 工具并发检索全流程约 130–250ms）。对需要多工具聚合的长任务可摊薄收益，对单工具任务不划算（因此工具描述明确引导「仅多工具编排场景使用」）。
- **依赖体积**：`quickjs-emscripten` 运行时包约 2.35 MB（dist 多 variant 合计，默认加载的 sync variant 远小于总和），无原生编译负担。

## 同模型 A/B 实测与适用边界（2026-12-30）

按总规划「只有实测出现正收益才写进推荐，没收益如实记录、不强推」的要求，用本地在线网关 `http://127.0.0.1:3425/v1` 的 `magpie` / `workbuddy/hy4.1-flash`（`temperature=0`）做双组对照实验（脚本 `web-agent/evals/codemode/run-ab.ts`，报告 `web-agent/evals/codemode-ab-magpie-hy41-flash-2026-12-30.{json,md}`）：

1. **中小工具返回量组（S01–S10，精简描述口径）**：两臂通过率均 **10/10 (100%)**；Code-Mode 臂平均总 Token **+113.8%**（8611.5 vs 4027.5）、平均 LLM 轮数 **+32%**（3.3 vs 2.5）。首版约 1100 字长 description 初测同样为负收益（7740.9 vs 4510.5，+71.6%）。根因是模型原生单轮并发工具调用已能在 2.5 轮内完成小数据量任务，代码生成输出 token、沙箱 schema 与调用开销及偶发代码重试超过上下文节省。
2. **大中间载荷组（L01–L08：24 页含长备注流水翻页、24 篇约 1600 字长全文扫描与交叉关联）**：两臂通过率均 **8/8 (100%)**（含部分失败 fallback 与最终写台账恰好 1 次）；Code-Mode 臂平均总 Token **-78.1%**（7734.3 vs 35266.5）、平均耗时 **-55.2%**（9600.6ms vs 21434.8ms）、平均轮数 **-5.7%**（3.3 vs 3.5）。其中六个真大载荷场景 Token 降幅 **76.9%–88.1%**。
3. **由此确定的产品边界**：`codeMode.enabled` 默认保持 `false`（零注入）、`onDemand` 按需披露；工具描述精简至约 500 字符并明确「仅适合批量读多页/多篇大返回后过滤聚合；少量或单次工具调用直接调对应工具」，把 Code-Mode 定位为大载荷批量编排的实验性加速器而非通用替代循环。

## 回滚

1. 设置页关闭 `codeMode.enabled` 即可让 `runTools()` 立即移除 `codemode`（无需重启主服务，下一次工具解析即生效）。
2. 完整回滚代码时，撤销 `core/code-mode/`、`server/routes/config-prefs.ts` 相关行与 `quickjs-emscripten` 依赖即可，无数据库 schema 迁移。
