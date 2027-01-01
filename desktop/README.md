# maharness 桌面端（Tauri 2）

Windows 桌面壳 + 现有 Node/TS 后端 sidecar：双击 `maharness-desktop.exe` 即可启动本地 maharness，自动选择本地端口、加载工作台；关闭窗口会最小化到系统托盘并休眠后端（零闲置开销），从托盘恢复时按需重启后端；托盘菜单提供显示/隐藏休眠/打开日志/检查更新/退出。支持便携目录 + zip 与 NSIS 安装包两种交付，并支持从 GitHub Release 下载安装包、校验 SHA-256 与 Ed25519 独立发布签名后静默覆盖更新的自动更新流程。

## 目录

- `src/`：启动页（Vite + 原生 TS），展示启动/错误状态、重试与打开日志。
- `src-tauri/src/lib.rs`：Rust 桌面壳，负责单实例、数据目录/工作区、sidecar 拉起、`/api/health` 探活、窗口导航、系统托盘与关闭到托盘休眠/恢复、退出回收。
- `src-tauri/src/updater.rs`：自动更新（查询 GitHub Release、下载 NSIS 安装包、校验 SHA-256 与独立发布签名、退出后静默覆盖安装并重启；便携版仅提示打开 Release 页）。
- `scripts/stage-portable.mjs`：组装 Windows 便携版（exe + `node.exe` + 精简 `web-agent/`；GNU 构建存在 `WebView2Loader.dll` 时一并复制）。
- `scripts/package-nsis.mjs`：基于便携目录生成 NSIS 安装包（per-user，无需管理员，优先默认安装到 `D:\Programs\maharness`，卸载保留用户数据）。
- `scripts/bench-sidecar-startup.mjs`：桌面 sidecar 启动基准（`npm run bench:sidecar`），与桌面壳同口径轮询 `/api/health`，输出冷/热启动就绪耗时与 PID 树 RSS。
- `../web-agent/scripts/desktop-sidecar.ts`：桌面壳专用后端入口，通过 stdin 的 `shutdown` 或 EOF 优雅关闭服务。

## 构建

保证每次产物都来自最新源码，推荐在仓库根统一入口构建：

```powershell
node scripts/build-all.mjs             # Web 端 + 桌面端
node scripts/build-all.mjs --web       # 仅 Web 端（web-agent/ui/dist）
node scripts/build-all.mjs --desktop   # 仅桌面端（自动先重编 Web 端）
```

固定产物路径与清理规则：

- Web 端唯一产物：`web-agent/ui/dist/`；每次构建前由 `web-agent/scripts/clean-web-build.mjs` 清空旧产物。
- 桌面端唯一交付目录：`desktop/dist-portable/`，每次组装前整目录清空，只保留本次版本的便携目录、zip、`.zip.sha256`、`-setup.exe`、`-setup.exe.sha256` 与 `build-info.json`（含 exe/zip/installer 的 SHA-256）。
- 桌面端 `npm run build:desktop` 会先清理 `desktop/dist`、`desktop/dist-portable` 与 `target/release/bundle`，自动运行 Web 端最新构建，再执行 Tauri release 构建，依次组装便携版与 NSIS 安装包，并校验全部产物哈希与目录残留。
- 仓库根 `dist/` 属于 benchmarks 基准包目录，不属于桌面构建产物，不会被清理。

前提：Node.js 20.6+、Rust（MSVC 或 GNU 工具链均可；本机工具链在 `D:\Tools\cargo`、`D:\Tools\rustup`、`D:\Tools\msys64`，使用 GNU 时构建脚本会自动探测并加入 `PATH`/`RUSTUP_HOME`/`CARGO_HOME`）。

如需手动分步执行：

```powershell
$env:PATH = 'D:\Tools\cargo\bin;D:\Tools\msys64\mingw64\bin;D:\NodeJS;' + $env:PATH
$env:RUSTUP_HOME = 'D:\Tools\rustup'; $env:CARGO_HOME = 'D:\Tools\cargo'

Set-Location D:\DEEPSEEK\maharness\desktop
npm install
npm run tauri build -- --no-bundle   # 生成 src-tauri/target/release/maharness-desktop.exe
npm run stage:portable               # 生成 dist-portable/maharness-desktop-<version>-win-x64/、.zip、.sha256、build-info.json
npm run package:nsis                 # 基于便携目录生成 -setup.exe 与 .sha256，并回写 build-info.json
```

NSIS 工具默认查找 `MAKENSIS` 环境变量、`D:\Tools\nsis\makensis.exe`、`%LOCALAPPDATA%\tauri\NSIS\makensis.exe` 与常见安装目录；本机已复制到 `D:\Tools\nsis`。

开发模式：`npm run tauri dev`。

## 运行时契约

- 后端监听 `127.0.0.1:<随机空闲端口>`，以单 Node 进程运行（`node --import tsx scripts/desktop-sidecar.ts`，不再经 `tsx cli.mjs` 多起一个父进程），设置 `MAHARNESS_NO_OPEN=1`、`MAHARNESS_DESKTOP=1`、`AUTO_STOP_IDLE_MS=0`（窗口关闭由桌面壳负责回收，避免 SSE 空闲误停）。
- 就绪探测：启动前 6 秒每 50ms 探测一次 `/api/health` 以缩短进入工作台的等待，超窗后退避为 500ms 轮询（总超时 45 秒）。
- 关闭主窗口不会退出：窗口隐藏到系统托盘，本地后端立即停止回收（状态 `suspended`）；点击托盘图标、托盘菜单「显示主窗口」或再次启动第二个实例都会恢复窗口并按需重新拉起后端；托盘菜单「退出 maharness」才真正退出并回收 sidecar。
- 数据目录：便携版默认 `<exe 目录>/data`（目录中无 `maharness-installed.txt`）；NSIS 安装版目录带该 marker，默认使用系统用户 AppData 下的 `com.libai.maharness/data`，卸载不会删除用户数据；`MAHARNESS_DESKTOP_DATA_DIR` 可覆盖。日志在 `data/logs/maharness-desktop.log`，WebView2 缓存在 `data/webview`。
- 默认工作区/沙箱根目录：`data/workspace`（`MAHARNESS_WORKSPACE` 可覆盖），可在界面里切换工作区。
- 运行时定位优先级：环境变量（`MAHARNESS_SERVER_ROOT` / `MAHARNESS_NODE_BIN`）→ exe 同级 `web-agent/`、`node.exe` → 开发仓库 `../web-agent`。
- 退出时先向后端 stdin 写 `shutdown` 等待优雅关闭，超时再用 `taskkill /T /F` 清理进程树；后端 stdin EOF 也会自动关闭。
- 自动更新：托盘菜单「检查更新」查询 GitHub `releases/latest`；若存在新版且发布资产包含 `maharness-desktop-<version>-win-x64-setup.exe` 与同名 `.sha256`，对安装版会下载并校验 SHA-256 与 `maharness-desktop-<version>-win-x64-setup.exe.sig` 独立发布签名（Ed25519，公钥内置在 `updater.rs` 的 `UPDATE_PUBLIC_KEY`；签名缺失/不匹配/内容被篡改即删除下载文件并拒绝安装），确认后写入 `updates/apply-update.cmd`，等待当前进程退出后静默运行 NSIS `/S` 并重启新版本；便携版只提示打开 Release 页面。`MAHARNESS_UPDATE_API` 可覆盖检查地址（便于代理/本地测试），网络需代理时可设置 `HTTPS_PROXY`。发布工作流 `release.yml` 的 `desktop-windows` job 会在发版后自动构建、用仓库 Secret `MAHARNESS_RELEASE_SIGNING_KEY`（`node .release/sign-release.mjs sign <setup.exe>`）生成 `.sig` 并随资产上传，同时纳入 SLSA attestation 与 `SHA256SUMS`；发布后 `verify-release` job 自动执行 `verify-release.mjs --verify-attestations` 复核全部资产与来源证明。

## Windows GNU 工具链注意事项

- `src-tauri/Cargo.toml` 的 `[lib] crate-type` 固定为 `["rlib"]`：Windows GNU 下生成 `cdylib` 会触发 `ld: export ordinal too large`。
- Windows GNU 构建产物动态依赖 `WebView2Loader.dll`，必须与 `maharness-desktop.exe` 放在同一目录（`stage-portable.mjs` 检测到该 DLL 时自动复制）；MSVC 构建静态链接 `WebView2LoaderStatic.lib`，不需要也不生成该 DLL。

## 验证清单

- `cargo test --lib`：8 项单测（端口选择、健康探活拒绝、日志尾部、单进程 sidecar 启动参数、版本号比较、更新资产选择与 SHA 解析、更新脚本生成、发布签名验签）。
- 性能基准：`cd desktop && npm run bench:sidecar` 默认 3 轮，冷启动用全新数据/快照目录，热启动复用同目录取中位数与 PID 树 RSS；不接触真实用户数据。
- 便携版实机：无环境变量启动 → 窗口标题 `maharness` → 后端 `/api/health` 200 → 工作台页面加载 → 第二个实例唤起首个实例 → 关闭窗口后桌面进程仍在、node 后端退出（休眠到托盘）→ 再次启动恢复后端 → 托盘退出后全部进程回收。
- NSIS 安装版实机：静默安装到临时目录 → 校验 marker/快捷方式/注册表 → 启动 `/api/health` 200 → 卸载后安装目录清理、用户数据保留。
