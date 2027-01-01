# 构建 maharness-native 并更新 bin/ 与 SHA256SUMS（离线优先，使用本地 Cargo 缓存）。
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if (-not $env:RUSTUP_HOME -and (Test-Path 'D:\Tools\rustup')) { $env:RUSTUP_HOME = 'D:\Tools\rustup' }
if (-not $env:CARGO_HOME -and (Test-Path 'D:\Tools\cargo')) { $env:CARGO_HOME = 'D:\Tools\cargo' }
$env:Path = "D:\Tools\cargo\bin;D:\Tools\msys64\mingw64\bin;$env:Path"
cargo build --release --offline
New-Item -ItemType Directory -Force -Path (Join-Path $PSScriptRoot 'bin') | Out-Null
$dst = Join-Path $PSScriptRoot 'bin\maharness-native.exe'
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'target\release\maharness-native.exe') -Destination $dst -Force
$hash = (Get-FileHash -LiteralPath $dst -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  maharness-native.exe" | Set-Content -Encoding ascii -LiteralPath (Join-Path $PSScriptRoot 'bin\SHA256SUMS')
Write-Output "maharness-native.exe SHA-256 $hash"
