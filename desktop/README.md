# maharness 桌面端（Tauri 2）

Windows 桌面壳 + 现有 Node/TS 后端 sidecar：双击 `maharness-desktop.exe` 即可启动本地 maharness，自动选择本地端口、加载工作台、关闭窗口时回收后端进程。

## 目录

- `src/`：启动页（Vite + 原生 TS），展示启动/错误状态、重试与打开日志。
- `src-tauri/src/lib.rs`：Rust 桌面壳，负责单实例、数据目录/工作区、sidecar 拉起、`/api/health` 探活、窗口导航、退出回收。
- `scripts/stage-portable.mjs`：组装 Windows 便携版（exe + `WebView2Loader.dll` + `node.exe` + 精简 `web-agent/`）。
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
- 桌面端唯一交付目录：`desktop/dist-portable/`，每次组装前整目录清空，只保留本次版本的便携目录、zip、`.zip.sha256` 与 `build-info.json`（含 exe/zip 的 SHA-256）。
- 桌面端 `npm run build:desktop` 会先清理 `desktop/dist`、`desktop/dist-portable` 与 `target/release/bundle`，自动运行 Web 端最新构建，再执行 Tauri release 构建并组装便携版。
- 仓库根 `dist/` 属于 benchmarks 基准包目录，不属于桌面构建产物，不会被清理。

前提：Node.js 20.6+、Rust GNU 工具链（`stable-x86_64-pc-windows-gnu`）与 MinGW-w64 GCC；本机工具链在 `D:\Tools\cargo`、`D:\Tools\rustup`、`D:\Tools\msys64`（构建脚本会自动探测并加入 `PATH`/`RUSTUP_HOME`/`CARGO_HOME`）。

如需手动分步执行：

```powershell
$env:PATH = 'D:\Tools\cargo\bin;D:\Tools\msys64\mingw64\bin;D:\NodeJS;' + $env:PATH
$env:RUSTUP_HOME = 'D:\Tools\rustup'; $env:CARGO_HOME = 'D:\Tools\cargo'

Set-Location D:\DEEPSEEK\maharness\desktop
npm install
npm run tauri build -- --no-bundle   # 生成 src-tauri/target/release/maharness-desktop.exe
npm run stage:portable               # 生成 dist-portable/maharness-desktop-<version>-win-x64/、.zip、.sha256、build-info.json
```

开发模式：`npm run tauri dev`。

## 运行时契约

- 后端监听 `127.0.0.1:<随机空闲端口>`，设置 `MAHARNESS_NO_OPEN=1`、`MAHARNESS_DESKTOP=1`、`AUTO_STOP_IDLE_MS=0`（窗口关闭由桌面壳负责回收，避免 SSE 空闲误停）。
- 数据目录：便携版默认 `<exe 目录>/data`（`MAHARNESS_DESKTOP_DATA_DIR` 可覆盖），日志在 `data/logs/maharness-desktop.log`，WebView2 缓存在 `data/webview`。
- 默认工作区/沙箱根目录：`data/workspace`（`MAHARNESS_WORKSPACE` 可覆盖），可在界面里切换工作区。
- 运行时定位优先级：环境变量（`MAHARNESS_SERVER_ROOT` / `MAHARNESS_NODE_BIN`）→ exe 同级 `web-agent/`、`node.exe` → 开发仓库 `../web-agent`。
- 退出时先向后端 stdin 写 `shutdown` 等待优雅关闭，超时再用 `taskkill /T /F` 清理进程树；后端 stdin EOF 也会自动关闭。

## Windows GNU 工具链注意事项

- `src-tauri/Cargo.toml` 的 `[lib] crate-type` 固定为 `["rlib"]`：Windows GNU 下生成 `cdylib` 会触发 `ld: export ordinal too large`。
- 构建产物依赖 `WebView2Loader.dll`，必须与 `maharness-desktop.exe` 放在同一目录（`stage-portable.mjs` 已自动复制）。

## 验证清单

- `cargo test`：端口选择、健康探活拒绝、日志尾部读取 3 项单测。
- 便携版实机：无环境变量启动 → 窗口标题 `maharness` → 后端 `/api/health` 200 → 工作台页面加载 → 第二个实例退出且首个实例保留 → 关闭窗口后 node 进程退出、端口不可达。
