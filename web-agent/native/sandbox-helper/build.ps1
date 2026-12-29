# sandbox-helper 可复现构建脚本（Windows PowerShell 5.1+ / PowerShell 7+）
# 用法：pwsh -File native/sandbox-helper/build.ps1 [-GoBin "D:\path\to\go.exe"]
param(
  [string]$GoBin = "go"
)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Push-Location $here
try {
  $env:CGO_ENABLED = '0'
  $env:GOOS = 'windows'
  $env:GOARCH = 'amd64'
  $env:GOPROXY = 'off'
  $env:GOFLAGS = '-mod=readonly'
  if (-not $env:GOCACHE) { $env:GOCACHE = Join-Path $env:TEMP 'maharness-go-cache' }
  & $GoBin vet .
  if ($LASTEXITCODE -ne 0) { throw "go vet failed: $LASTEXITCODE" }
  New-Item -ItemType Directory -Path (Join-Path $here 'bin') -Force | Out-Null
  $out = Join-Path $here 'bin\sandbox-helper.exe'
  & $GoBin build -trimpath -buildvcs=false -ldflags="-s -w -buildid=" -o $out .
  if ($LASTEXITCODE -ne 0) { throw "go build failed: $LASTEXITCODE" }
  $hash = (Get-FileHash -Algorithm SHA256 $out).Hash.ToLowerInvariant()
  Set-Content -LiteralPath (Join-Path $here 'bin\SHA256SUMS') -Value "$hash  sandbox-helper.exe" -Encoding ascii -NoNewline
  Write-Output "Built $out"
  Write-Output "SHA256 $hash"
} finally {
  Pop-Location
}
