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
| Phase 3 数据与热路径 | SQLite 索引/相关子查询/游标分页/WAL 验证；SSE/JSON 批处理；大文件/快照/压缩/哈希移出主线程；工具输出背压与空闲回收 | **核心热路径已完成（2027-01-02）**：快照索引/文件读取/SHA-256/git ls-files 移入按需 worker（空闲 10s 自动回收），SSE 同 tick cork 合帧（每客户端一次底层写出），SQLite/流式落库/工具输出背压复核；见第 6 节 |
| Phase 4 选择性 Rust | 仅对 profiling 证明的热点下沉：文件搜索/watch、快照哈希/压缩、diff、进程树/PTY/沙箱；必须有端到端收益与等价测试 | **已完成（2027-01-02）**：profiling 证明快照索引的文件读取+SHA-256 是首要热点；新增 Rust `maharness-native hash-files` 并行哈希 helper（仅处理 TS 已初筛路径，安全规则仍全在 TS），worker 内优先调用、校验二进制 SHA-256、失败/非 Windows 自动回退 TS；见第 7 节 |
| Phase 5 桌面端体验 | Tauri 启动页→sidecar 预编译就绪→WebView 首帧；安装版冷盘首启、窗口首帧、托盘/休眠恢复实测与回归 | **已完成（2027-01-02）**：启动 trace 毫秒里程碑、早启 sidecar 与窗口构建重叠（`MAHARNESS_DESKTOP_SERIAL_START=1` 可回退）、深色窗口底/内联关键样式防白闪、splash 首帧 mark 与 `wait_and_navigate` 等待页面就绪；新增 `bench:desktop` 与 `smoke:desktop`（托盘隐藏→sidecar 回收→single-instance 恢复实测）；便携版/安装版主界面加载中位 1896/1882ms，同二进制串行基线 2138/2126ms（约 -242/-244ms）；见第 8 节 |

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
2. ~~Phase 3：继续 profiling 数据/流式热路径（SSE 批处理、大文件哈希/压缩移出主线程、工具输出背压、空闲回收），以基准脚本锁定。~~ **已完成（2027-01-02，见第 6 节）**
3. ~~Phase 4：对 profiling 确认的热点做选择性 Rust 原生模块，附等价测试与端到端收益证据。~~ **已完成（2027-01-02，见第 7 节）**
4. ~~Phase 5：补桌面窗口首帧与安装版冷盘启动基线；验证构建脚本全链路（web → sidecar → portable/NSIS）与固定清理流程。~~ **已完成（2027-01-02，见第 8 节）**

> Phase 0–5 已全部按序落地；后续如继续追求极致性能，必须先在真实工作负载取得可复现 profiling 证据，再决定是否新增原生下沉，不得以迁移语言本身为目标。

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

### 2027-01-02 · Phase 4（选择性 Rust）与 Phase 5（桌面端体验）

- Phase 4：Rust `hash-files` 并行哈希 helper 在 2,000×16KB 快照索引上把 worker 内 TS→原生从约 1.1s 降到 282ms（同口径 3.2–3.9x 区间，主线程阻塞毫秒级），详见第 7 节；定向 40/40、全量 2806 例通过、preflight 12/12。
- Phase 5：桌面端启动分段 trace + 早启 sidecar 重叠窗口构建 + 深色防白闪 + `wait_and_navigate`；便携版 5 轮中位主界面加载 1896ms vs 串行 2138ms，安装版 3 轮中位 1882ms vs 2126ms；托盘 suspend→sidecar 回收→single-instance 恢复冒烟通过；完整构建链重建便携/zip/NSIS 并静默安装/卸载校验通过。详见第 8 节。

## 6. Phase 3 落地详情（2027-01-02）

### 6.1 实现

- **快照索引/读取/SHA-256 移出主线程**：新增 `server/store/snapshot-index-worker.ts`（worker 入口）与 `server/store/snapshot-index-async.ts`（主线程客户端）。`indexWorkspace` 的工作区遍历、`git ls-files` 子进程、`readFileSync`、`realpath/stat` 与 SHA-256 全部在 worker 内执行；`Map` 以条目数组跨线程返回后重建。客户端按需懒启动单个 worker（初始不占线程），请求期间 `ref()`，空闲 `unref()` 并在 **10s 空闲后自动 `terminate()`**；worker 不可用/异常时回退同步 `indexWorkspace`，功能不回退。`server/store/workspace-snapshots.ts` 的 `beginTurn/endTurn/readyIndex/apply` 改为 `await indexWorkspaceAsync`，沿用 per-run 串行锁，快照/回滚语义不变。
- **预编译产物衔接**：`scripts/build-sidecar.mjs` 单独构建 `scripts/dist/snapshot-index-worker.mjs`（约 8.3KB），并把 `snapshot-index-async` 的 worker 路径重写为 `scripts/dist/snapshot-index-worker.mjs`；已脱离 tsx 直接运行该产物验证 `ok:true` 且文件哈希正确。
- **SSE 同 tick 合帧**：`server/http/sse-visibility.ts` 的 `writeSseFrame` 在连接支持 `cork/uncork` 时，同 tick 首次写帧执行 `cork()`，下一 tick 自动 `uncork()`；同 tick 的批量事件合为一次底层写出，事件顺序、单事件一次序列化、1MB 背压阈值与断开处理不变；不支持 `cork` 的响应/测试假对象直接写。
- **基准脚本**：新增 `scripts/bench-phase3.ts`（`npm run bench:phase3`），自动建临时工作区分别测同步索引与 worker 异步索引的耗时/主线程阻塞，并测 6 客户端同 tick SSE 合帧；`--json` 可机器读取，结果不一致或丢帧时非零退出。
- **既有能力复核**：SQLite `WAL`（`openStoreDatabase` 的 `journal_mode = WAL`）、会话/消息游标分页与相关子查询、流式落库合批（`stream-batching.spec.ts`）仍通过；工具输出背压为 `core/powershell/processes.ts` 的 4MB 上限/停止与 16 进程容量、完成后从活跃表删除，SSE 流为 `run-events.ts` 的 100 条批量 + `writableNeedDrain` 暂停 + 1MB 断连阈值，本轮无需改动。请求热路径未发现同步压缩；仅租户备份归档（`tenant-backup-archive.ts`）在用户手动备份时使用 `gzipSync`，不在聊天/快照热路径，未冒进改动。

### 6.2 同口径实测（本机 Windows，`npm run bench:phase3`）

| 场景 | 结果 |
| --- | --- |
| 快照索引：800 文件 × 32KB = 25.0MB，worker 预热后 | 同步中位 **449.817ms**（主线程阻塞 **449.817ms**）；worker 异步中位 **450.564ms**（主线程阻塞 **5.527ms**）；800 文件，结果 `equivalent=true` |
| SSE：2,000 事件 × 6 客户端，同 tick 写入 | 序列化+写帧 **5.535ms**；cork 后每客户端底层写出 **1 次**，每客户端送达 **2000/2000** |
| SQLite `bench:sessions`（60 会话 × 1000 消息 = 60,000 条） | `listPage(50)` **p50 0.979ms / p95 1.107ms**，rows=50，ok=true |
| SQLite `bench:messages`（5,000 条，pageSize=200） | 首屏 **p50 4.215ms / p95 5.561ms**（json 60,155B）；翻完 25 页 **111.304ms**（avg 4.452ms），unique **5000/5000** |

- 口径说明：快照索引总耗时基本持平（450ms 左右），收益是**主线程阻塞从约 450ms 降到约 5.5ms（约 -98.8%）**，避免快照期间卡住 HTTP/SSE/聊天流；首次按需启动 worker 的一次性成本未计入表中（预热后测量），空闲 10s 自动终止。不宣称索引总耗时提升倍数。SSE 数字是同 tick 突发微基准（合帧次数与序列化开销），不等同真实网络往返延迟；SQLite 数字为本轮复测，不宣称本轮改动了 SQL。

### 6.3 验证

- 定向测试 **48 例 / 0 fail**（新增 `snapshot-index-async.spec.ts` 与 SSE cork 合帧用例；含 workspace-snapshots/cache/merge、session-delete-snapshots、stream-batching）；全量 `npm test` **2804 例 / 2803 pass / 0 fail / 1 skipped（exit 0，257.1s）**；后端 `typecheck` 通过；`preflight` **12/12（46.2s）**；`build:sidecar` + 预编译 worker 独立运行验证通过。

## 7. Phase 4 落地详情（2027-01-02，选择性 Rust 原生哈希 helper）

### 7.1 为什么只下沉这一处

- 先对 2,000 文件 × 16KB（31.3MB）快照索引做 profiling：TS 同步索引约 **1.1s**，耗时集中在逐文件 `readFileSync` + SHA-256（Phase 3 只把它移出主线程，总耗时本身未降）；这是有明确端到端体验收益（写工具前 beginTurn 等待）且边界清晰的热点。
- 其余候选（文件搜索/watch、diff、进程树/PTY）在现有代码中未发现同量级阻塞，且已有异步/子进程/Go sandbox-helper 路径；本轮不做“为用 Rust 而用 Rust”的迁移，也不做全量重写。构建/打包链路保持 TS/Node 主体。
- **安全边界不下沉**：敏感路径（`.env`、`data/`）、受保护路径（`kernel/`、`core/chat/`）、符号链接、超大文件、预算上限全部仍由 TS `prepareCandidate`/`underRoot` 执行；Rust helper 只接收 TS 已初筛的候选路径并计算 SHA-256，不接收也未实现任何安全策略。

### 7.2 实现

- 新增 Rust crate `web-agent/native/rust-index`（`Cargo.toml`、`src/main.rs`、`Cargo.lock`、`build.ps1`、`README.md`）：子命令 `hash-files` 从 stdin 读 `{files:[{rel,abs}]}`，按可用并行度（上限 8 线程）读取、校验读中变化（大小/mtime）并计算 SHA-256，stdout 返回逐文件结果/跳过原因；release 二进制 `bin/maharness-native.exe` **369,664 字节（约 0.36MB）**，`bin/SHA256SUMS` 随包。
- 新增 `server/store/snapshot-index-native.ts`：按需校验 `SHA256SUMS`（不匹配即禁用）、收集候选后调用 helper；跨语言 mtime 浮点可能差 1 ULP，校验漂移 ≤0.002ms 后沿用 TS `stat.mtimeMs`，保证索引字段与 TS 路径逐字节一致；helper 缺失/超时/输出异常/输入异常返回 `undefined` 回退 TS 索引；支持 `MAHARNESS_DISABLE_NATIVE_INDEX=1` 强制回退。`snapshot-index.ts` 仅导出既有内部 helper（`gitFiles`/`walkFiles`/`prepareCandidate`/`SnapshotCandidate`），原 TS 索引逻辑不变；worker 改为 `indexWorkspaceNative(...) ?? indexWorkspace(...)`。
- 预编译 worker 路径重写自动覆盖 `maharness-native.exe` 与 `SHA256SUMS` 的 `import.meta.url`；`stage-portable.mjs` 复制 `native/` 时排除 `rust-index/target/`，避免把 Cargo 缓存打进桌面便携包；`native/rust-index/bin` 随桌面运行时打包。

### 7.3 同口径实测（`npm run bench:phase4`，2,000 文件 × 16,384B = 31.3MB，3 次中位）

| 模式 | 总耗时 | 主线程阻塞 | 说明 |
| --- | --- | --- | --- |
| TS 同步索引（主线程基线） | **1125.613ms** | 1125.613ms | 直连 `indexWorkspace` |
| worker + TS 哈希（Phase 3 基线，环境变量禁用原生） | **1098.918ms** | 10.16ms | worker 启动预热后测量，含 IPC |
| worker + Rust 原生哈希（本阶段） | **282.477ms** | 0.181ms | 含每次 `spawnSync` 启动 helper、JSON 往返全部开销 |
| 结果校验 | `equivalent=true` | — | 3 种路径逐文件路径/大小/SHA-256/mtimeMs 全部一致 |

- **加速比**：worker 内 TS→Rust 原生 **3.89x**；同步 TS→worker+原生 **3.985x**（同一 JSON 基准口径）。修改后另一次普通输出运行记录为 workerTs 1113.326ms → workerNative 283.818ms（**3.92x**）；更早一次为 354.759ms（3.24x），存在调度波动，不宣称固定倍数，只报告可复现区间约 3.2–3.9x。主线程阻塞从同步约 1.1s 降到毫秒级（本轮 0.181ms 为定时器测量值，另一轮 8.044ms，均远低于同步基线）。
- 验证：定向 **40/40**（新增 `snapshot-index-native.spec.ts` 2 例：原生/TS 逐文件一致且敏感/超大文件淘汰一致；开关强制回退），全量 `npm test` **2806 例 / 2805 pass / 0 fail / 1 skipped（237.4s）**；`preflight` **12/12（47.4s）**；后端 typecheck 通过；预编译 worker 独立运行返回 `ok:true`；`cargo build --release --offline` 通过。
- 边界说明：native 二进制当前仅 Windows x64，其他平台/CI Linux 自动走 TS 索引（测试标 skip/回退），不宣称跨平台原生收益；Rust 只做哈希，不接管路径安全、沙箱或进程执行。

## 8. Phase 5 落地详情（2027-01-02，桌面端启动与生命周期实测）

### 8.1 实现

- **启动分段可观测**：`desktop/src-tauri/src/lib.rs` 以 `run()` 开始为 0ms，通过 `MAHARNESS_DESKTOP_TRACE=<file>` 输出 `[+Nms]` 里程碑（manager ready / sidecar spawn requested/spawned / window built / sidecar ready / navigate dispatch / page started/finished / suspend / resume）；新增 `desktop_trace_mark` command，`desktop/src/main.ts` 在 splash 首次 `requestAnimationFrame` 回调标记 `splash-first-frame`；所有 trace 默认不写文件（仅设置环境变量才落盘）。
- **启动重叠**：默认在创建 Tauri 窗口前就启动 sidecar 线程，与 WebView/窗口构建并行（`MAHARNESS_DESKTOP_SERIAL_START=1` 可回退旧串行顺序）；`wait_and_navigate` 等待窗口存在且 splash 页面 `Finished`（或 1.5s 兜底）后再跳转，避免提前 eval 丢导航；增加 setup/sidecar/monitor/suspend/resume 关键 trace。
- **防白闪**：Tauri 窗口设置深色背景 `Color(7,10,18,255)`，`desktop/index.html` 内联关键样式统一深色底，避免 CSS 加载前白屏；`on_page_load` 记录页面开始/完成事件。
- **基准与生命周期脚本**：新增 `desktop/scripts/bench-desktop-startup.mjs`（`npm --prefix desktop run bench:desktop`，默认自动发现 `dist-portable` 当前版本 exe，支持 `--exe`/`--runs`/`--json`，同二进制交替 A/B early vs serial，全新临时 data/workspace/Node 编译缓存/WebView 数据目录，`taskkill /T /F` 回收进程树）；新增 `desktop/scripts/smoke-desktop-lifecycle.mjs`（`npm --prefix desktop run smoke:desktop`，真实 exe：主界面加载→健康检查→Win32 `WM_CLOSE` 触发隐藏到托盘→校验 trace suspend 与旧 sidecar 退出/端口不可访问/窗口隐藏→二次启动触发 single-instance（调用与托盘点击相同的 `show_main_window`）→校验 resume 标记、新 sidecar pid/端口健康、主界面重新加载、窗口重新可见）。

### 8.2 同口径实测

口径：`run()` 进入为 0ms，**不含 exe 加载与 OS 调度**；计时为 trace 毫秒里程碑；`splashFirstFrame` 为 splash 首次 `requestAnimationFrame` 回调，`mainPageFinished` 为 WebView `on_page_load Finished`（主界面 DOM load 完成），**不等同像素级 FCP/LCP**；每轮使用全新临时 data/workspace/Node 编译缓存/WebView 数据目录，但**未清空操作系统文件缓存**，因此这里称“全新数据目录首启基线”，不宣称为物理冷盘。安装版通过 NSIS 静默安装到临时目录 `D:\Temp\mh-nsis-test` 后以同一脚本实测，随后静默卸载清理。

| 场景（中位数） | managerReady | sidecarSpawned | windowBuilt | splashFirstFrame | sidecarReady | navigate | mainPageFinished |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 便携版 early（5 轮） | 15 | 62 | 700 | 820 | 1704 | 1704 | **1896** |
| 便携版 serial 基线（5 轮，同二进制） | 14 | 721 | 667 | 786 | 1959 | 1960 | **2138** |
| 安装版 early（3 轮） | 14 | 56 | 713 | 818 | 1696 | 1697 | **1882** |
| 安装版 serial 基线（3 轮，同二进制） | 14 | 702 | 655 | 781 | 1940 | 1940 | **2126** |

- 便携版主界面加载中位 **1896ms vs 2138ms（-242ms，约 -11.3%）**；安装版 **1882ms vs 2126ms（-244ms，约 -11.5%）**；sidecarReady 分别 -255ms / -244ms。试跑 1 轮曾为 2007ms vs 2144ms（-137ms），存在启动调度波动，报告 5 轮/3 轮中位与方向性收益，不宣称端到端固定倍数。
- **不隐藏的权衡**：并行 overlap 期间 Node 与 WebView 创建争用 CPU，便携版 `windowBuilt` 中位 +33ms、`splashFirstFrame` +34ms（安装版 +58ms / +37ms），即 splash 首帧约晚 4–9%（仍在 ~0.82s 内，深色窗口底与内联样式保证不白闪），但换来到主界面可交互提前约 0.24s；如某设备更重视最先像素，可用 `MAHARNESS_DESKTOP_SERIAL_START=1` 回退，不删功能/不动效/不降画质。
- **生命周期冒烟实测**（便携版）：首次启动 port 52377 / sidecar pid 27880 → `WM_CLOSE` 后 trace 出现 `suspend: to tray`，sidecar 进程退出、旧端口健康检查失败、窗口隐藏、桌面进程驻留 → 二次启动（同 exe/同数据目录）触发 `resume: show_main_window`，新 sidecar pid 36548 / port 58156 健康检查 200、主界面重新加载、主窗口重新可见。限制：未注入鼠标点击托盘图标，但 single-instance 与托盘点击共享 `show_main_window` 路径；未做真实休眠/睡眠唤醒（suspended 状态恢复路径已实测）。

### 8.3 构建链与验证

- `npm --prefix desktop run build:desktop` 全链路：清理旧 `dist`/`dist-portable`（含历史 0.23.5 便携产物）→ build:sidecar（desktop-sidecar 1550.0KB、plugins 23、total 3604.1KB）→ Web 构建与 `check:bundle-budget`（max 121.24/153.59KB 78.9%、entry 346.02/416.83KB 83.0%、total 1247.85/1558.72KB 80.1%，预算未动）→ Tauri release（2m24s）→ stage-portable（便携目录 560,324,054B，含 `native/rust-index/bin/maharness-native.exe`，不含 `native/rust-index/target`）→ zip（170,912,458B，SHA-256 `0fb6f6d17ed00fe721103120f01f7d1b6d31d5f2d9abfca52407aa865c9fb05d`）→ NSIS（155,224,136B，SHA-256 `e09a08fcdf477055d2bb83acebb0e811d33fff8a6efd1c201c64a8dc9e7895c0`）→ `build-info.json`。
- NSIS 安装版验证：静默安装 `setup.exe /S /D=D:\Temp\mh-nsis-test` 退出码 0，`maharness-installed.txt`/exe/uninstall.exe 存在；3 轮基准后执行 `uninstall.exe /S`，桌面快捷方式、开始菜单目录与 HKCU 卸载键已清除，临时安装目录经 NSIS 异步删除后确认完全移除；无残留 `maharness-desktop` 进程。
- 单测/门禁：`cargo test --offline` **10/10 通过**（新增 `trace_mark_sanitizes_control_chars_and_caps_length`）；`desktop npm run build`（tsc + vite）通过；`preflight` **12/12（49.7s）**。本轮仅改 `desktop/` 与规划文档，未改后端源码，未重跑后端全量测试（由远端 CI 全量回归兜底）。

## 9. Phase 6 落地详情（2027-01-02，请求 token 热路径与前端首屏/切会话体验）

### 9.1 实现

- **请求 token 估算热路径（`web-agent/kernel/tokens.ts`、`core/chat/agent-model-budget.ts`）**：`estimateTokens` 用单遍 UTF-16 扫描 + 128 字节符号查表替代两次全局正则匹配（复刻原口径：CJK 三个区间、ASCII 符号密度 >0.1 时 3 字符/token，否则 4，结果向上取整）；新增 `WeakMap` 按消息对象缓存 content 与 tool_calls（含 `JSON.stringify` 文本）的 token 估算，content 变化或 tool_calls 引用替换即失效；`countMessageTokens` 与 `sharedPrefixTokens` 共用该缓存，前缀比较避免相同引用重复序列化；`agent-model-budget.ts` 用 `ephemeralTokensOf` 闭包，首次与压缩后各计算一次，避免未压缩时重复统计与重复序列化临时上下文。
- **前端首屏与切会话**：`ui/src/lib/thinking-orb/motion.ts` 新增 `parseFastColor` 与最多 64 条缓存，支持 `#rgb/#rgba/#rrggbb/#rrggbbaa`、`rgb()/rgba()`（空格/逗号、百分比、`/ alpha`），未知格式（HSL/命名色等）回退原 1×1 canvas readback；`engine.ts` 用 `cssTokens` 一次 `getComputedStyle` 读取 foreground/success/danger。`StaticChatThread.tsx` 新增 `EmptyWelcomeThread`：空时间线且无更早消息时直接渲染轻量滚动容器，保留 `region`/`log` 语义、`aria-busy` 与 `ViewNotice`，不挂 `MessageScrollerProvider` 引擎，去掉空态全局 `scrollHeight`/`getComputedStyle(rowGap)` 强制测量。`chat-timeline-rows.tsx` 的 `EnterMotion` 冻结首次挂载是否 fresh：历史行渲染普通 `div` 不再订阅 motion，新消息仍使用 `m.div` + `rise` 入场动效。`use-virtual-chat-scroll.ts` 首帧行数从固定 18 改为 `min(24, max(12, ceil(innerHeight / 96)))`（SSR 回退 18），1440×900 稳定后虚拟行数为 9。
- **可复现基准**：新增 `web-agent/scripts/bench-phase6.ts`（`npm run bench:phase6`，旧实现 vs 当前实现 A/B 并校验 `equal`）与 `web-agent/scripts/bench-phase6-ux.mjs`（`npm run bench:phase6:ux -- --runs=N`，真实 sidecar + Playwright Chromium 1440×900，种子 3 个会话 400/100/100 条消息，测量输入框可见、首条助手气泡可见、切换会话到最新消息可见）。

### 9.2 同口径实测

- **token 基准（`npm run bench:phase6 -- --json`）**：`estimateTokens` legacy 4.217ms → current 0.529ms（**7.97x**，equal=true）；`countGrowingHistory`（160 条基础上再追加 40 轮、每轮 2 条含 tool_calls，共 98,080 字符）73.374ms → 4.516ms（**16.25x**，equal=true）；`sharedPrefix`（240 条共享前缀、每轮尾部新增不同消息，热前缀缓存统计）25.207ms → 1.135ms（**22.20x**，equal=true）。此前同脚本多轮结果约 7.0–8.0x / 14.6–16.3x / 11.7–22.2x，报告可复现区间，不宣称固定倍数。
- **前端 UX 基准（1440×900 headless Chromium，软件渲染，数值受系统负载波动影响）**：优化后 5 轮 composer 526/469/580/525/516ms（中位 **525ms**）、firstAssistant 567/506/596/570/554ms（中位 **567ms**）、switch 159/170/174/187/178ms（中位 **174ms**），稳定后 virtualRows=9。同机同口径临时基线工作树（HEAD `45a1b8c6`）交替 A/B 3 轮：base composer/firstAssistant/switch 中位 **599/615/182ms**；opt 中位 **526/543/169ms**，差值约 **-12.2% / -11.7% / -7.1%**。headless 软件渲染下布局/绘制 `(program)` 占大头，不能宣称端到端 10x/5x；可确定收益是去掉 ThinkingOrb 每次 canvas readback（profile 热路径约 90ms）、空态 scroller 强制测量（约 92ms + 31ms）、历史行 motion 订阅与首帧多余虚拟行，且不删功能、不删动效、不降画质、不放宽包体/复杂度/行数预算。

### 9.3 已否决并还原的方向

- **插件 `scanDir` 并行加载**：临时改为 `Promise.all` 并加同二进制 A/B 开关，交替 4 对测量 serial `kernelMedian=307ms` / `readyMedian=1000ms`，parallel `312ms` / `998ms`，无收益，已完整还原（`kernel/plugin-loader.ts` 无改动）。
- **`MarkdownLazy` 首帧门控延后升级**：用 `paintReady` 状态门控首帧 fallback→Markdown 升级，多条历史消息同时升级出现约 580–600ms 长任务，已还原为原实现（`MarkdownLazy.tsx` 无改动）。
- **首帧固定 18 行**：改为按视口动态 12–24 行并保留，避免高视口首帧露空与低视口多渲染。

### 9.4 验证与诚实口径

- 后端 `npm run typecheck` 通过；`npm test` **2807 例 / 2806 pass / 0 fail / 1 skipped（217.8s）**；token 定向 6/6 通过（含旧口径逐样本等价、content/tool_calls 缓存失效、前缀 tool_calls 差异截断）。
- UI `npm run typecheck` 通过；`npm test` **83 文件 / 350 例全部通过**；`npm run build` 通过（`main-BrPjiCk6.js` 379.48KB）；`preflight` **12/12 通过（41.2s）**，kernel 行数预算维持 14246 基线未放宽（通过精简 `tokens.ts` 复用实现抵消新增行数）。
- E2E 回归修复：远端 CI 全量 Playwright 发现 `chat-layout.spec.ts:729` 断言新消息入场后 `data-motion-fresh="true"` 归零；已让 `EnterMotion` 在保持首次挂载元素类型不切换（避免卸载重挂闪烁）的前提下，随 `fresh` 变为 false 更新 `data-motion-fresh`，新消息仍保留 rise 入场动效，本地目标 E2E 用例通过。
- 结论：本轮在请求 token 统计分项上达到约 8–22x，前端首屏/切会话在无头浏览器口径约 -7% 至 -12%，**未达到端到端性能 10x、体验 5x**；不以删除功能/动效/画质或放宽门禁换取虚报数字，后续继续以真实 CPU profile 寻找可验证热点。
### 9.5 远端闭环与发布（2027-01-02）

- `19431d8f` 推送后 CI `53253306998` success、E2E `53253306988` success、CodeQL `53253306970` success；Release `53255142505` success，semantic-release 发布 **v0.23.11**（release commit `df3a703b`，12 项资产：安装包/zip 及 `.sha256`、`.sig`、SBOM、UI tar、RELEASE.json、SHA256SUMS、build-info.json）。
- 本地已 `git pull --ff-only` 同步 `v0.23.11` 并按桌面唯一入口重建 `desktop/dist-portable/maharness-desktop-0.23.11-win-x64/`（534.4 MB）；zip 163.0 MB（SHA-256 `07339387fab7e9f69892d1a74f33f2ba7a0f134975e43a7734ac34867eda7d60`）、NSIS 安装包 148.0 MB（SHA-256 `892ce42d0c5f6efba26d3a4c78ab187c3adac53685831714ffc64bd93c0db9b3`）。本地构建与 CI 发布资产分别编译，哈希不同属正常。

## 10. 缓存与记忆模块全供应商适配（2027-01-02，离线协议层理论与测试，无真实模型验收）

- **缓存 usage 方言**：拆分 `core/chat/cache/usage-vendors.ts`（`usage.ts` 保持统一入口与兼容导出），支持嵌套 `usage/usageMetadata/usage_metadata`、字符串数字、Gemini snake_case（`prompt_token_count` / `candidates_token_count` / `cached_content_token_count`）、Bedrock 字符串字段、OpenAI `input_tokens_details.cached_tokens` 字符串字段，以及 OpenAI 兼容中转透传 Anthropic 缓存字段（按总输入口径拆分，维持 `uncachedInput + cacheRead + cacheWriteTotal === input` 不变量）。
- **缓存画像与请求降级**：`core/chat/cache/profiles.ts` 改为模型名优先、provider 别名兜底，覆盖 OpenRouter 的 `anthropic/claude-*`（自动缓存、不发 Anthropic 请求字段）、vertex/moonshotai/z-ai/x-ai/mistralai/ollama/llamacpp/lmstudio 等别名；`core/chat/cache/provider-request.ts` 对 422 `unknown field prompt_cache_key` 同样按缓存提示降级重试，只对明确命中缓存/思考字段的 422 生效并记住路由。
- **内核 L1 语义缓存回退**：`kernel/cache.ts` 在向量未命中、维度不一致（换 embedding 模型）或存量条目无向量时继续走精确文本与 Dice 相似度匹配，不再因向量路径未命中提前返回；同一轮统计复用 `now`，保持原有向量命中优先级。
- **共享多协议 Embedding 客户端**：新增 `core/shared/embedding-client.ts`，默认 OpenAI 兼容 `/embeddings`，遇 404/405/415 按 URL 特征探测 Azure OpenAI、Ollama（`/api/embed` 与旧 `/api/embeddings`）、Gemini（`:embedContent`）、Cohere v2/v1，成功记住方言；支持 OpenAI 数组/base64 Float32、Ollama `embeddings`、Gemini `embedding.values`、Cohere `embeddings.float`；`core/memory/embedding-client.ts` 与 `core/chat/provider.ts` 统一接入，环境变量 `EMBEDDING_BASE_URL + EMBEDDING_MODEL` 即可激活，API Key 可选（本机 Ollama 等无需密钥），README 与 `.env.example` 同步。
- **记忆 Embedding 运行时缓存**：`core/memory/runtime-embedding.ts` 增加按 `model + text` 的 LRU 向量缓存（最大 128 条，命中返回副本隔离，注入/保管库/配置变更清空），重复文本不重复发请求、不重复计费。
- **记忆 LLM 抽取全供应商适配**：`core/memory/llm-gateway.ts` 使用全部已配置供应商，健康优先、原顺序兜底；`reasoningEffort` 仅对能力表声明 `reasoning` 的模型下发，`responseFormat` 仅对声明 `structuredOutput` 的供应商下发；字段被拒（400/422 文案命中）时同 provider 剥离后重试并记住该路由，其他错误跨 provider 故障转移，AbortSignal 取消不触发转移。`core/memory/llm-extract.ts` 解析结果前剥离 `<think>/<thinking>/<reasoning>` 块，依次支持 fenced JSON、正文中裸对象/数组提取并保持逐字引用校验。
- **离线测试与门禁**：新增 `core/chat/tests/cache-provider-adapt.spec.ts`、`kernel/tests/cache-provider-adapt.spec.ts`、`core/memory/tests/embedding-adapters.spec.ts`、`core/memory/tests/llm-gateway.spec.ts`，定向 **14/14 通过**（本地 HTTP 模拟 404/422/协议响应，无真实模型）；后端 `npm run typecheck` 通过；全量 `npm test` **2821 例 / 2820 pass / 0 fail / 1 skipped（209.4s）**；`npm run preflight` **12/12 通过（40.0s）**，Biome、复杂度预算与框架基线（kernel 行数 14246）未放宽。结论：本轮增强协议覆盖与降级健壮性，未做真实模型在线验收，不宣称吞吐/延迟倍数。
- **远端闭环与发布（2027-01-02）**：推送 `f2fcf2ac` 后 CI `53261209988` success、E2E `53261209920` success、CodeQL `53261209926` success；Release `53262860254` success，semantic-release 发布 **v0.24.0**（release commit `f9a58669`，12 项资产：安装包/zip 及 `.sha256`/`.sig`、SBOM、UI tar、RELEASE.json、SHA256SUMS、build-info.json）。本地已 fast-forward 同步并按 `npm --prefix desktop run build:desktop` 重建 `desktop/dist-portable/maharness-desktop-0.24.0-win-x64/`（534.4 MB）；zip 163.0 MB（SHA-256 `1874ae5d4c065dc01e0fcca21c9414fcc0bde5cbf857249d032d8407ff7571ef`）、NSIS 安装包 148.1 MB（SHA-256 `31c577ccf6a1d341a254308b91dc5044b5958aebf90ebf61df2433fa89c55c8b`）；本地与 CI 分别编译，哈希不同属正常。

## 11. 插件、定时任务、模型配置、Skills、MCP、工具六模块全供应商适配（2027-01-02，离线协议理论与测试，无真实模型验收）

- **共享兼容画像**：新增 `contracts/compat-profile.ts`（原在 kernel 后迁到 contracts 保持分层边界），按 protocol/provider/model 推断 `schemaMode`、工具名/描述上限、`max_tokens` 字段、stream usage、temperature、reasoning_effort、response_format、tool_choice、parallel_tool_calls、strict schema 等能力；支持模型级 `compatProfile` 覆盖与严格校验（非法 400，清空恢复推断），`compatProfileSummary` 供诊断展示。
- **工具声明、请求与流式适配**：新增 `core/chat/tool-schema-compat.ts` 与 `core/chat/provider-compat.ts`，对工具名做稳定清洗/截断/重名消歧并建立双向映射，按画像逐层清洗 JSON Schema（portable/minimal），同步历史消息与流式返回的 `tool_calls` 名称；OpenAI 兼容请求体按画像收敛字段并把 `json_schema` 降级为 `json_object`，Anthropic/Gemini 工具 schema 分别按 portable/minimal 清洗；400/422 被点名的可选字段自动剥除重试并按 provider/model 记忆（最多 7 次尝试，500 等不重试）。
- **模型配置模块**：`ModelCapability` 增加 `compatProfile`；`models` 表新增 `compat_profile` 列（旧库自动 ALTER、fresh schema 同步），SQLite 读写/更新/清空语义完整；`provider-models` 的更新/预览接口与 `providers` 诊断返回 `compatProfile` 与 `effectiveCompatProfile`，契约类型与 UI 生成文件同步。
- **MCP 模块**：`core/mcp/tool-adapter.ts` 统一 MCP 暴露名 `mcp_<server>_<tool>`，非法字符清洗、超 64 字符稳定截断（后缀 sha1 8 位）、保留 `planMcpTools`/`wrapMcpTool` 一致性；工具描述补充来源 server 与只读/不可逆/审批风险提示。
- **Skills 模块**：`core/skills/service.ts` 导出技能名归一化（大小写、空白、下划线/点转连字符），解析支持精确/清洗/归一化/唯一前缀及错误建议；`router.ts` 增加标点无关匹配与中英任务意图扩展词、中文二元切片；`tools.ts` 统一用 canonical 技能名记台账与 activeSkills；`hooks.ts` 对 allowed-tools 归一化比较并列出允许列表。
- **工具与插件模块**：`contracts/tool-name-match.ts` 提供宽松工具名、唯一匹配、能力别名、相近建议、中文搜索词与 discovery 元数据补齐（`core/chat/agent-tool-resolve.ts` 复用唯一匹配与相近建议）；`core/chat/agent-tool-resolve.ts` 支持宽松解析、禁用名双查与 `manage_tools` 建议；`tool-args-normalize.ts` 增加括号配平的首个 JSON 对象提取，兼容“解释文字+JSON”回复；为守住 kernel 隔离边界与行数预算，未新增 kernel 依赖的 contracts 模块，`kernel/tool-discovery-manager.ts` 内联宽松名称/中文二元搜索词与 `manage_tools` enable/release/call 容错，`kernel/plugin-context-factory.ts` 内联为插件工具自动补齐 `pluginId/pluginVersion/keywords/capabilities` discovery 元数据（不改权限）。
- **定时任务模块**：`server/automation-trigger.ts` 支持中文时段与 `H:mm`/点分时间、6 字段秒级 cron、触发器类型别名、缺省 recurrence 推断（周/月/日）、缺失时区回退宿主时区（无效仍报错）、JSON 字符串触发器解析与明确错误。
- **离线验证与门禁**：新增 7 份离线测试（`provider-compat-adapt`、`tool-compat-resolve`、`tool-adapter-compat`、`skill-compat`、`provider-compat-config`、`plugin-discovery-enrich`、`automation-trigger-compat`）共 18 例全部通过，并同步 `provider-diagnostics.spec.ts` 的新诊断字段期望；`npm run typecheck` 通过；产品级 `npm run selftest` **90 通过 / 0 失败**（含 kernel 隔离边界）；全量 `npm test` **2839 例 / 2838 pass / 0 fail / 1 skipped（228.4s）**；`npm run preflight` **12/12 通过（43.5s）**，Biome、复杂度预算（拆分 `provider-compat.ts` 并复用 contracts 后清零新增超标）与框架基线通过，kernel 行数 14246 = 14246 基线（未放宽），未放宽门禁；UI `npm run typecheck` 通过。本轮为理论协议适配与离线测试，未做真实供应商在线验收，不宣称吞吐/延迟或在线兼容性倍数。

- **远端闭环（2027-01-02）**：修复提交 `e02a36f0`/`be48035a` 推送后 CI `53314202613` success、E2E `53314202614` success、CodeQL `53314202631` success、Release `53316366050` success（release/desktop-windows/verify-release 全成功），semantic-release 发布 **v0.25.0**（release commit `559f531a`，12 项资产）。
