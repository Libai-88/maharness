# maharness 极致性能优化方案与执行记录（不牺牲用户体验）

> 制定：2027-01-01。原则：**不追求以牺牲用户体验、功能完整性、安全边界或测试门禁为代价的虚假性能**；每项收益必须有同口径可复现基准与回归门禁。主线保持 TS/Node 主体 + 选择性 Rust 热路径，不做全量 Rust 重写。

## 1. 不可牺牲红线

- 不删除功能、不削弱交互反馈与动效、不降低渲染/图片/PDF 质量。
- 不缩小会话、文件、插件、工具能力；不把等待转嫁给用户首次点击。
- 不制造白屏/闪烁/布局跳动；不破坏滚动锚点、焦点与输入法。
- 不放松 SQLite 持久性（WAL/fsync 语义）、沙箱、权限、审批与副作用账本。
- 不放宽测试、复杂度/框架/包体门禁；不修改评测脚本或虚报倍数。
- 所有新增能力按需懒启动、用完即停、空闲回收；本地部署保留硬件余量。

## 2. 分阶段路线

| 阶段 | 目标 | 状态 |
| --- | --- | --- |
| Phase 0 基线 | 端到端可复现基线：sidecar 启动/健康 ready/RSS、前端包体、会话查询、桌面 Rust 单测 | 已有脚本：`desktop/scripts/bench-sidecar-startup.mjs`、`scripts/bench-sessions.ts`、`scripts/bench-messages.ts`、`scripts/check-bundle-budget.mjs`；持续补齐 |
| Phase 1 启动路径 | 生产 sidecar 预编译、移除主进程运行时 tsx 转译、Node 编译缓存、启动分段可观测、桌面壳优先预编译产物、构建自动产出 | **2027-01-01 已落地**（见第 3 节） |
| Phase 2 前端渲染 | 保持现有虚拟滚动/rAF 合帧/缓存；继续拆包恢复包体 ≥15% 余量；流式渲染/重型预览移出首屏关键路径 | **包体余量已达标（2027-01-01）**：max 78.9% / entry 83.0% / total 80.1%；其余渲染基线继续 |
| Phase 3 数据与热路径 | SQLite 索引/相关子查询/游标分页/WAL 验证；SSE/JSON 批处理；大文件/快照/压缩/哈希移出主线程；工具输出背压与空闲回收 | 部分完成（会话最后消息查询 33.25ms→0.43ms、单页 ~0.95ms；其余待推进） |
| Phase 4 选择性 Rust | 仅对 profiling 证明的热点下沉：文件搜索/watch、快照哈希/压缩、diff、进程树/PTY/沙箱；必须有端到端收益与等价测试 | 未开始；桌面壳本身已是 Rust/Tauri |
| Phase 5 桌面端体验 | Tauri 启动页→sidecar 预编译就绪→WebView 首帧；安装版冷盘首启、窗口首帧、托盘/休眠恢复实测与回归 | 预编译 sidecar 与 `NODE_COMPILE_CACHE` 已接入 Rust；窗口首帧/安装版冷盘基线待补 |

## 3. Phase 0/1 落地详情（2027-01-01）

### 3.1 实现

- **生产侧预编译**：`web-agent/scripts/build-sidecar.mjs` 用 esbuild 把 `scripts/desktop-sidecar.ts` 与全部 23 个内置插件（`core/*/plugin.json`、`plugins/*/plugin.json`）构建为 ESM splitting 产物到 `web-agent/scripts/dist/`：`desktop-sidecar.mjs`、`chunks/*`、`plugins/<id>/index.mjs`（及兼容 shim `index.ts`）、`plugin-process-host.mjs`。npm 依赖保持 external，避免打包原生模块；构建期重写 `import.meta.url` 保持技能/插件/worker 相对路径语义；内置插件清单旁路，不再在启动时复制快照和逐插件 tsx 转译。
- **运行时桥接**：`web-agent/server/startup/compiled-plugins.ts` 在 `MAHARNESS_BUNDLED_SIDECAR=1` 时覆写内置插件 `snapshotOf` 指向预编译目录，并用 Node 22 `module.registerHooks` 为源码/用户 TS 插件提供按需扩展名解析与 esbuild 转换（仅 bundled 模式生效；源码/dev/测试行为不变）。
- **启动期观测**：`web-agent/server/startup/profile.ts` 提供 `startupMark/startupSpan`，仅 `MAHARNESS_PROFILE_STARTUP=1` 输出 `[startup]` 分段耗时，默认零日志；已埋点 bootstrap/open-store/kernel-start/routes/listen。
- **桌面壳**：`desktop/src-tauri/src/lib.rs` 优先直接运行 `node scripts/dist/desktop-sidecar.mjs`，缺失时回退 `node --import tsx scripts/desktop-sidecar.ts`；为 sidecar 注入 `NODE_COMPILE_CACHE=<data_dir>/cache/node-compile`；新增 `sidecar_prefers_precompiled_bundle` 单测。
- **构建与门禁**：`desktop/scripts/build-desktop.mjs` 构建桌面前强制 `npm run build:sidecar`；`scripts/build-sidecar.mjs` 接入 `web-agent/scripts/preflight.mjs`（11→12 项）；`tsconfig.json` 排除 `scripts/dist`；`.gitignore` 忽略生成产物；`package.json` 增加 `build:sidecar` 与 esbuild devDependency。
- **基准脚本**：`desktop/scripts/bench-sidecar-startup.mjs` 支持 `--launch=auto|bundle|import|cli`，默认自动选择预编译 bundle，并与桌面壳同样设置 `NODE_COMPILE_CACHE`。

### 3.2 同口径实测（本机，Windows，bench-sidecar-startup）

| 场景 | ready 耗时 | RSS |
| --- | --- | --- |
| 旧基线（历史双进程 tsx） | 冷 5561ms / 热中位 3798ms | 冷 312MB / 热 275MB |
| 本轮之前（单进程 tsx import） | 冷 4517ms / 热中位 2695ms | 冷 187MB / 热 156MB |
| 本轮 bundle + `NODE_COMPILE_CACHE` | **冷 1016ms / 热中位 863ms** | **冷 ~91MB / 热中位 ~93MB** |

- 相对本轮之前：冷启动约 -77.5%，热启动中位约 -68.0%，热 RSS 约 -40%；节点进程保持 1 个。
- 源码 tsx 回退路径复测可正常启动（`--launch=import` 热启动约 3.0s / 167MB），说明回退可用。
- 口径边界：以上是「sidecar 进程启动 → `/api/health` ready」与进程树 RSS，**不等同**桌面窗口首帧、WebView 渲染或安装版冷盘首启总耗时；分段起点为 `desktop-sidecar.ts` 入口（Node 自身启动不在内）。未虚报端到端总倍数。

## 4. 后续待办（按顺序）

1. Phase 2：前端主 chunk 148.93/153.59KB（97.0%）、总 JS 1505.17/1558.72KB（96.6%）；目标恢复 ≥15% 余量，结合真实窗口/浏览器指标验证首屏与切换体验不退化。
2. Phase 3：继续 profiling 数据/流式热路径（SSE 批处理、大文件哈希/压缩移出主线程、工具输出背压、空闲回收），以基准脚本锁定。
3. Phase 4：对 profiling 确认的热点做选择性 Rust 原生模块，附等价测试与端到端收益证据。
4. Phase 5：补桌面窗口首帧与安装版冷盘启动基线；验证构建脚本全链路（web → sidecar → portable/NSIS）与固定清理流程。

## 5. 执行日志

### 2027-01-01 · Phase 0/1

- 完成生产 sidecar 预编译、23 个内置插件预编译加载、`NODE_COMPILE_CACHE`、启动分段观测、桌面 Rust 优先预编译启动、`build:sidecar` 接入桌面构建与 preflight。
- `npm run preflight` 12/12 通过；`cargo test` 9/9 通过；`bench-sidecar-startup` 冷 1016ms / 热中位 863ms / RSS ~91-93MB；回退 import 路径可用。
- 后端全量测试：**2802 例 / 2801 pass / 0 fail / 1 skipped（exit 0，255.1s）**；`preflight` **12/12（46.0s）**；UI build + 包体门禁通过（max chunk 148.93/153.59KB 97.0%、总 JS 96.6%），前端包体余量 ≥15% 仍保留为 Phase 2 待办。

### 2027-01-01 · Phase 2（前端包体余量 + 重组件懒加载）

- **目标与结果**：前端包体三项预算从 max 148.93/153.59KB（97.0%，余量 3.0%）、入口 374.19/416.83KB（89.8%，余量 10.2%）、总 JS 1505.17/1558.72KB（96.6%，余量 3.4%）降到 **max 121.25/153.59KB（78.9%，余量 21.1%）、入口 346.03/416.83KB（83.0%，余量 17.0%）、总 JS 1247.88/1558.72KB（80.1%，余量 19.9%）**，三项均恢复 ≥15% 余量；预算文件未放宽、未运行 `--update` 收紧。
- **Shiki 语法数据化**：新增 `ui/scripts/build-shiki-langs.mjs`（接入 `predev/prebuild/pretest`），把 29 个支持语言及其传递依赖拆为 35 份按模块去重的 JSON（`regs` + `deps`，共 2266KB 原始 / 269KB gzip，与旧语法 JS chunk 的约 280KB gzip 基本持平，不重复嵌套语言；如 Ruby 不再被放大到 2.5MB）；`lib/streamdown-code.ts` 运行时按依赖图递归按需 fetch + `loadLanguage`，并把 shiki core/engine/themes 改为首次高亮时动态 import；全部语言仍离线可用，首屏/JS 解析与总 JS 预算下降，新增 2 条真实高亮回归测试（TypeScript、C++）。
- **重组件懒加载 + 保留体验**：`TracePanel.tsx` 包装层懒加载 `trace/TracePanel`（AppView 保持原样以不抬高复杂度基线）；`GoalPlanTrace` 懒加载 `PlanEditorPanel`；`ComposerTray` 懒加载 `PendingInferenceCard`（含 questionnaire 依赖）；`app-shell.ts` 的 idle 预取补齐三者，首次点击前已预取；保留加载占位，不白屏。
- **验证**：UI 全量单测 **83 文件 / 349 例通过**（含新增 2 例）；真实浏览器定向 E2E：`trace-redesign` 8/8、`wave56-alignment` 1/1、`chat-layout` 32/32 通过；`preflight` **12/12（45.4s）**；UI 构建与 `check-bundle-budget` 通过。口径说明：语法 JSON 仍在离线包内（gzip 约 269KB），收益是 JS chunk/解析与门禁余量，不宣称磁盘总字节大幅下降。