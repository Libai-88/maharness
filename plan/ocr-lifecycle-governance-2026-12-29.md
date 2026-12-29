# 内置 OCR 按需启停与资源治理专项验收（2026-12-29）

## 1. 起因与用户问题

用户在 Wave B 交付说明中圈选“集成官方 PP-OCRv4 ONNX 模型 + `onnxruntime-node` 常驻隔离子进程”，追问：

> 这是不是意味着你为系统引入了额外的性能开销？是否能随使用情况启停？

基于真实代码核查，原有设计的结论是：
- **未使用时确实零开销**：`onnxruntime-node` 仅在子进程 `core/document/ocr-engine.ts` 内 `require`；主进程只有 `import type`；子进程只在首次真实调用内置 OCR 时懒 `fork`，模型下载/离线导入不启动子进程；未用时 0 进程、0 CPU、0 常驻内存（磁盘占模型约 15.5 MiB，位于数据盘 `<dataDir>/ocr-models`）。
- **但有 3 个手动控制缺口**：① 设置页只有下载/导入，看不到子进程内存占用，也没有“立即释放内存”按钮；② `document` 插件没有挂 `onUnload`，停用插件后子进程最多要等 120s 空闲计时器才回收；③ 没有卸载本地模型入口，空闲保留时长写死 120s 且 `PUT /api/document/ocr` 不支持只改 `engine`/`idleMs`。

用户拍板：“补上，一定要注意性能优异性”。

## 2. 落地的 4 项补齐与性能护栏

### 后端（`core/document` + `server`）
1. **插件卸载立即回收**：`core/document/index.ts` 新增 `onUnload() { closeBuiltinOcr(); }`；`service:document` 端口新增 `stopOcrProcess` / `uninstallOcrModels` / `ocrRuntimeStatus`。停用/禁用/热重载插件时立即 `SIGKILL` 子进程并拒绝未完成 pending，不等 120s。
2. **实时运行时快照（O(1) 纯内存，零外部进程）**：
   - 子进程 `ocr-process.mjs` 在每次任务 IPC 回包里顺带捎上 `rss: process.memoryUsage().rss`（**不新增额外 IPC 消息条数**），父进程记入 `state.lastRssBytes`。
   - `getBuiltinOcrRuntime()` 只读内存变量返回 `{ state, running, pid, rssBytes, rssMb, activeJobs, jobsCompleted, idleMs, idleRemainingMs, startedAt }`，**绝不 spawn `tasklist`、不扫磁盘**。快照挂在既有 `GET /api/materials/capabilities` 的 `ocr.runtime` 字段中返回，不新增 GET 状态轮询接口。
3. **空闲保留可配 + 用完即停（`idleMs`）且不杀排队任务**：
   - `OcrConfig.idleMs` 支持 `0`（用完即停）到 `600_000`ms，默认 `120_000`；`resolveOcrIdleMs` 严格只收整数（`null`/`''`/小数/越界安全回退 120s）。
   - 回收判定放在 `runBuiltinOcr` 串行队列的 `finally` 中（递减 `activeTasks` 后再判断）：只要后面还有排队的并发任务（`activeTasks > 0`）就不关闭、不启动计时器；**最后一个任务交付结果后**才立即关闭子进程（`idleMs=0`）或启动 `unref` 空闲计时器。
   - OCR handler 每次执行实时 `ctx.config.get('document.ocr')`，修改 `idleMs` 下一次识别即生效。
4. **引擎模式与配置部分更新**：
   - `PUT /api/document/ocr` 支持部分更新 `{ engine: 'auto'|'builtin'|'external' }` 或 `{ idleMs }`（保留已有外部命令/modelDir），仍兼容完整 `command/args/pdfCommand/pdfArgs` 更新；非法值返回 400 明确错误码。
   - 切到 `external` 时后端立即调用 `stopOcrProcess` 释放内置子进程常驻内存。
5. **安全卸载模型（不递归删目录）**：
   - 新增 `POST /api/document/ocr/process/stop` 与 `POST /api/document/ocr/models/uninstall`（挂在 `server/routes/ocr-models.ts` 的 `registerOcrRuntimeRoutes`，经 `service:document` 端口调用，`server` 层不 import `core/`，守住依赖边界；`server/api-contract.ts` 已登记两条契约）。
   - 卸载先 `closeBuiltinOcr()` 释放 Windows 文件句柄，再 `Promise.all` 仅 `rm` 4 个已知官方文件名（`force: true`），**保留同目录用户其它文件、不删除目录本身**。

### 前端（`ui/src/components/settings/OcrBuiltinModels.tsx`）
- **状态面板**：`未运行 · 子进程未运行 · 0 内存占用` / `空闲常驻 · 内存约 XX.X MB · 约 Xs 后自动释放`（含 PID）/ `正在识别中`；配“立即释放内存”按钮（未运行时禁用）。
- **两个原生下拉**（`<label htmlFor>` 无障碍关联）：`引擎模式`（自动优先内置 / 强制内置 / 仅用外部命令）与 `空闲保留`（用完即停 0s / 30s / 120s / 300s）。选 `external` 或 `idleMs=0` 且当前空闲常驻时，前端顺带调用停止接口立即生效并回填最新快照。
- **卸载模型两步确认**：点击后行内展开“确认删除模型文件 / 取消”（不用阻塞式 `window.confirm`），确认后调用卸载接口并刷新能力状态与 toast。
- **低耗 UI 刷新护栏**：只在子进程 `running === true` 且 `document.visibilityState === 'visible'` 时才启动 5s 低频 `onRefresh`；**子进程停止时 0 后台轮询、0 定时器、0 网络请求**；组件卸载清理 interval。

## 3. 测试与门禁证据（全部真实执行）

### 单元 / 集成测试
- 新增后端 `core/document/tests/ocr-lifecycle.spec.ts`（4 用例，配合 `wave-b-ocr.spec.ts` 共 **12/12 通过，0 失败 0 跳过**，真实官方模型端到端）：
  - `resolveOcrIdleMs` 边界（0、30s、600s 生效；-1、600001、1.5、undefined 回退 120000）。
  - 卸载只删 4 个官方模型文件，目录内 `user-notes.txt` 与目录本身保留；不存在目录幂等成功。
  - 真实 ONNX 子进程：`idleMs=0` 两个并发任务同时入队**双双识别成功且队列结束后 `running === false`**（验证不误杀排队任务）；常驻模式 `rssMb > 50` 且 `idleRemainingMs ∈ (0, 60000]`；`service.stopOcrProcess` 立即归零；`plugin.onUnload()` 立即归零；`idleMs: 1000` 后 1.8s 自动归零。
  - HTTP 路由：部分更新 `idleMs: 0` 保留原 `command`/`args`、非法 `engine`/`idleMs` 返回 400、切 `external` 幂等停止、两个新 POST 路由与 `capabilities.ocr.runtime` 正常、HTTP 卸载保留用户文件。
- 新增 UI 测试 `ui/src/components/material/ocr-runtime-controls.spec.tsx`（4 用例：未运行零轮询与按钮禁用、空闲内存展示与手动释放、切 external/idleMs=0 触发停止、卸载二次确认与取消路径）+ 原 `wave-b-material.spec.tsx` 共 **7/7 通过**。
- 测试过程发现并修正 1 个真实边界缺陷：`resolveOcrIdleMs` 初版 `Number(value)` 会把 `null`/`''` 误算为 0（误开用完即停）并对小数向下取整，已改为严格整数类型校验并加单测锁死。

### 全量门禁（全部 exit 0）
- `npm run check:quality` 七门禁全过：Biome `lint` 0 error、`tsc` 0 error、`check:boundaries` 通过、`check:complexity` 通过（新文件与修改文件函数行数均 ≤60）、`framework-audit --check` 通过（`coreSdkImporters` 未增）、`check:contracts` 一致、`check:coverage` 21 文件全 ≥70%。
- 后端全量 `npm test`（`scripts/run-tests.mjs`）：**tests 2420 / suites 340 / pass 2419 / fail 0 / skipped 1**（较 Wave D 新增 4 个测试全部通过，0 失败，耗时 188.7s，退出码 0）。
- UI 全量 vitest：**78 个测试文件全过、332 项测试全过**（相比 Wave D 增加 1 个测试文件与 4 项测试）。
- `npm run ui:build` + `check-bundle-budget.mjs` 通过：首屏 `main` gzip **148.42 KB / 153.59 KB**（与 Wave D 完全一致，零首屏膨胀），全部 86 个 JS chunk gzip **1498.32 KB / 1558.72 KB**。

### 真实 Chromium + 真实服务端实机验收（9/9 检查全 true，0 pageerror）
验收在独立临时数据目录（`D:\Temp\maharness-ocr-gov`）起真实 `server/index.ts`（`startServer()`）并加载生产 `ui/dist`，通过服务端 `kernel` 真实调用已注册的 `ocr_image` 工具跑官方 PP-OCRv4 模型：

| 验证项 | 实测证据 | 结果 |
| --- | --- | --- |
| 初始未运行态 | `capabilities.ocr.runtime.state === 'stopped'`，卡片显示“子进程未运行 · 0 内存占用”，释放按钮禁用 | ✅ |
| 真实中文识别 | `ocr_image` 返回 `OCR按需启停性能验收报告 / 样例编号FC851强度78.6MPa` | ✅ |
| 空闲常驻与 RSS 回传 | `state: 'idle'`, `pid: 40060`（当轮实测）, `rssMb` 实测 202.2 MB / UI 截图显示 191 MB，倒计时 `约 120s 后自动释放` | ✅ |
| 手动“立即释放内存” | 点击按钮后 UI 立即变“未运行”，HTTP `capabilities` 返回 `running: false, pid: null`，弹出成功 toast | ✅ |
| 空闲下拉设“用完即停 0s” | `config.idleMs === 0` 持久化生效，再跑一次真实 `ocr_image` 后服务端 `runtime.running === false` | ✅ |
| 引擎切 `external` | `config.engine === 'external'`，正在常驻的子进程立即被后端释放（`runtime.running === false`），切回 `auto` 正常 | ✅ |
| 插件 `disable` 触发 `onUnload` | 插件 `disable` 接口 200；OS 级 `process.kill(pid, 0)` 探活确认子进程 PID `37552` 已真实消亡（`aliveAfter: false`） | ✅ |
| 卸载两步确认与执行 | 确认弹层出现不提前调接口；点“确认删除模型文件”后临时目录 4 个模型被删，卡片徽章立即变 `未安装` | ✅ |
| 进程残留检查 | 验收结束后本机无残留 `ocr-process.mjs` 子进程（0 个） | ✅ |

## 4. 性能开销最终结论（给用户实话）

- **完全不用 OCR 时**：`0` 个子进程、`0` MB 常驻内存、`0` CPU、`0` 后台定时器与网络轮询；主服务进程不加载 `onnxruntime-node` 原生库；磁盘仅占约 15.5 MiB 模型文件（可一键卸载）。设置页停在卡片上且子进程未运行时也不会发出任何定时轮询请求。
- **连续 OCR 任务时**：模型只在第一次冷启动加载（实测约 1.5–2.2s），后续复用内存中的 ONNX session，子进程回包顺带捎回 RSS 不占额外 IPC。
- **任务跑完后**：用户可按需选择 30s / 120s（默认）/ 300s 空闲自动彻底回收，或选 **0s“用完即停”**（队列排空瞬间整进程回收）；任何时候都可以点“立即释放内存”、切“仅用外部命令”或停用插件立刻回收全部内存。
