# maharness `sandbox-helper`（Windows 原生 OS 沙箱助手）

零第三方 Go 依赖（`go.mod` 无 `require`）、零 CGO 的单文件 Windows 沙箱启动器。源码进仓 `native/sandbox-helper/`，发布预编译二进制 `bin/sandbox-helper.exe` 与哈希清单 `bin/SHA256SUMS`，运行时无需任何外部编译工具链。

## 职责与机制

1. **L1 Job Object 硬限额**：匿名 Job 对象设置 `KILL_ON_JOB_CLOSE | DIE_ON_UNHANDLED_EXCEPTION`，支持 `MaxJobMemoryBytes` / `MaxProcessMemoryBytes` / `MaxActiveProcesses`（防 fork bomb）/ `MaxCpuTimeMs` / `CpuRatePercent`（硬速率上限）。
2. **环境白名单与密钥脱敏**：子进程环境块由 `Env` 构建，默认剥离 `*_KEY` / `*_API_KEY` / `*_TOKEN` / `*_SECRET` / `*_PASSWORD` / `*_CREDENTIALS` / `PRIVATE_KEY` 等敏感后缀（仅 `AllowEnvKeys` 精确名单或 `AllowSecretEnv=true` 例外）。
3. **挂起创建、先入 Job 再降权最后放行**（零未受控窗口）：
   - `CreateProcessW(CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW)` 挂起创建；
   - 先 `AssignProcessToJobObject`（失败立即 `TerminateProcess` 并退出 125，**fail-closed 不静默降级**）；
   - L2 时对目标进程令牌设置 Low Mandatory Label（`S-1-16-4096`，`seGroupIntegrity`），成功后 `lowIntegrityApplied=true`；
   - 最后 `ResumeThread` 放行主线程。
4. **L2 可写目录 Low MIC 授权与完整恢复**：仅对 `WritableDirs` 目录执行「以目录 Owner 身份合并当前用户 SID `GENERIC_ALL` DACL → 写 `S:(ML;;NW;;;LW)` 标签」，进程结束（或异常路径/父进程死亡回调）按精确备份恢复原 Label 与原 DACL。未授权目录、junction/重解析点、`\\?\` 长路径、尾部点/空格变体写外部由 NTFS/内核 MIC 直接 `EPERM` 拒绝。
5. **stdio 直传（零内部管道转发）**：子进程 `StartupInfo` 直接使用 helper 从 Node 继承的 stdin/stdout/stderr 句柄，不设中间管道或拷贝 goroutine，把冷启动附加耗时控制在 `<50ms`。
6. **父死即回收（watchdog）**：goroutine 用 `OpenProcess(SYNCHRONIZE)` + `WaitForSingleObject` 监视 `ParentPid`（默认 `os.Getppid()`），宿主异常退出时立即 `TerminateJobObject` 并退出；正常退出关闭 Job 句柄由 `KILL_ON_JOB_CLOSE` 清理 Job 内残留孙进程。
7. **协议**：环境变量 `MH_SANDBOX_SPEC_B64`（base64 编码的 JSON `Spec`）传入；`--version` 输出 `maharness-sandbox-helper 1.0.0`；可选 `StatusFile` / `ReadyFile` 写 JSON 状态（含 `pid`、`exitCode`、`setupElapsedUs`、`peakJobMemoryBytes`、`lowIntegrityApplied`）。

## 可复现构建

- 工具链：Go `go1.27.5.windows-amd64.zip`（官方地址 `https://golang.google.cn/dl/go1.27.5.windows-amd64.zip` 或 `https://go.dev/dl/go1.27.5.windows-amd64.zip`，官方 SHA-256：`d32fac0b088b92c35df5c230fd5e8a71f3b68c5196c5c53dd349cbcb989e1847`）。
- 命令：`pwsh -File build.ps1 -GoBin <go.exe 路径>`（内部执行 `go vet .` + `CGO_ENABLED=0 go build -trimpath -buildvcs=false -ldflags="-s -w -buildid="`，并刷新 `bin/SHA256SUMS`）。
- 同一 Go 版本、同一平台架构下两次构建的 `sandbox-helper.exe` SHA-256 实测完全一致（`go vet` 0 告警）。
- 已知 L2 兼容性边界（实机 Spike 实测）：Windows PowerShell **5.1** 在 Low IL 下启动后卡死，`pwsh` **7** 在 Low IL 下可正常执行并写授权工作区。因此 L2 默认使用 `pwsh`（若找不到 pwsh 7 则 fail-closed 报错并提示改用 L1，不在 L2 下硬跑 5.1 卡死）。

## Authenticode 签名与杀软验证

- 签名脚本：`sign.ps1`（Windows PowerShell 5.1 / pwsh 7 均可运行；使用 UTF-8 BOM 兼容 5.1）。
  - 生产签名：设置 `MAHARNESS_CODE_SIGN_PFX`（密码用 `MAHARNESS_CODE_SIGN_PFX_PASSWORD`，可选 `MAHARNESS_CODE_SIGN_TIMESTAMP` 时间戳服务器）或 `MAHARNESS_CODE_SIGN_THUMBPRINT`（CurrentUser\My 中带私钥的代码签名证书）后运行 `powershell -File sign.ps1`。
  - 开发自签名：`powershell -File sign.ps1 -GenerateDevCert`，生成/复用 `CN=Libai Maharness Dev Code Signing` 自签证书（当前 Thumbprint `CEEFFF7D71F9E3A30EF03F8A9CD5ADDBA5EAC205`，NotAfter 2030-01-01），公钥导出到 `bin/sandbox-helper-dev.cer`。
  - 签名后脚本自动以签名后的二进制重写 `bin/SHA256SUMS`；当前签名二进制 SHA-256 为 `615847ebf2d0514dacd82bb460b276839ec7ec9adcce330f6b099c79a80ff9c3`。
  - **信任边界如实说明**：当前入库签名是开发自签名，`Get-AuthenticodeSignature` 的 `Status` 为 `UnknownError`（终结点证书不受系统公共信任根信任），仅证明 Authenticode 签名存在且二进制未被篡改；对外发布前应使用受信任代码签名证书执行生产签名并重跑签名/扫描门禁。
- 杀软验证：本机无 `MpCmdRun.exe`（Windows Defender 组件缺失），无法本机实测；`.github/workflows/windows-helper-scan.yml` 在 GitHub Actions `windows-latest` 上用真实 Windows Defender 引擎对 `sandbox-helper.exe` 执行 `MpCmdRun -Scan -ScanType 3` 自定义扫描，并校验 Authenticode 签名存在与 `SHA256SUMS` 一致（0 检出才通过）。推送后在 CI 结果中记录实际结论。
- 可复现构建说明：`build.ps1 -GoBin <go.exe>` 仍生成字节确定性未签名二进制；加 `-Sign` 或随后运行 `sign.ps1` 会追加 Authenticode 签名并刷新 `SHA256SUMS`（签名后的哈希与未签名构建不同属预期）。

## 许可

本目录源码遵循仓库根许可证（私有/项目仓库默认遵循仓库整体授权）。
