param(
  [string]$PfxPath = $env:MAHARNESS_CODE_SIGN_PFX,
  [string]$Thumbprint = $env:MAHARNESS_CODE_SIGN_THUMBPRINT,
  [string]$TimestampServer = $env:MAHARNESS_CODE_SIGN_TIMESTAMP,
  [switch]$GenerateDevCert
)

# sandbox-helper.exe Authenticode 签名脚本（Windows PowerShell 5.1 / pwsh 7 均可运行）。
# 生产签名：设置 MAHARNESS_CODE_SIGN_PFX（密码用 MAHARNESS_CODE_SIGN_PFX_PASSWORD）或 MAHARNESS_CODE_SIGN_THUMBPRINT；
# 开发自签名：-GenerateDevCert（生成/复用 CurrentUser\My 下自签代码签名证书，仅证明签名有效，不被公共信任根信任）。
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$binDir = Join-Path $here 'bin'
$exe = Join-Path $binDir 'sandbox-helper.exe'
if (-not (Test-Path -LiteralPath $exe)) { throw "找不到待签名二进制：$exe" }

function Resolve-SigningCertificate {
  if ($Thumbprint) {
    $cert = Get-ChildItem Cert:\CurrentUser\My | Where-Object { $_.Thumbprint -eq $Thumbprint -and $_.HasPrivateKey } | Select-Object -First 1
    if (-not $cert) { throw "CurrentUser\My 中找不到带私钥的证书：$Thumbprint" }
    return $cert
  }
  if ($PfxPath) {
    if (-not (Test-Path -LiteralPath $PfxPath)) { throw "找不到 PFX 证书：$PfxPath" }
    $passwordPlain = $env:MAHARNESS_CODE_SIGN_PFX_PASSWORD
    if (-not $passwordPlain) { throw '使用 PFX 签名时必须设置环境变量 MAHARNESS_CODE_SIGN_PFX_PASSWORD' }
    $secure = ConvertTo-SecureString -String $passwordPlain -AsPlainText -Force
    $imported = Import-PfxCertificate -FilePath $PfxPath -CertStoreLocation Cert:\CurrentUser\My -Password $secure
    return $imported
  }
  if ($GenerateDevCert) {
    $subject = 'CN=Libai Maharness Dev Code Signing'
    $cert = Get-ChildItem Cert:\CurrentUser\My | Where-Object {
      $_.Subject -eq $subject -and $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date).AddDays(1)
    } | Sort-Object NotAfter -Descending | Select-Object -First 1
    if (-not $cert) {
      $cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject $subject -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddYears(3) -KeyAlgorithm RSA -KeyLength 3072 -HashAlgorithm SHA256
    }
    $cerPath = Join-Path $binDir 'sandbox-helper-dev.cer'
    Export-Certificate -Cert $cert -FilePath $cerPath -Type CERT | Out-Null
    return $cert
  }
  throw '未提供签名证书：请设置 -PfxPath / -Thumbprint，或显式使用 -GenerateDevCert（仅开发自签名）。'
}

$cert = Resolve-SigningCertificate
$params = @{
  FilePath = $exe
  Certificate = $cert
  HashAlgorithm = 'SHA256'
}
if ($TimestampServer) { $params.TimestampServer = $TimestampServer }
$signature = Set-AuthenticodeSignature @params
if (-not $signature.SignerCertificate) {
  throw "签名失败：$($signature.StatusMessage)"
}
$hash = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant()
Set-Content -LiteralPath (Join-Path $binDir 'SHA256SUMS') -Value "$hash  sandbox-helper.exe" -Encoding ascii -NoNewline

$verify = Get-AuthenticodeSignature -FilePath $exe
Write-Output "已签名：$exe"
Write-Output "SHA-256：$hash"
Write-Output "Signer：$($verify.SignerCertificate.Subject)"
Write-Output "Thumbprint：$($verify.SignerCertificate.Thumbprint)"
Write-Output "NotAfter：$($verify.SignerCertificate.NotAfter.ToString('yyyy-MM-dd'))"
Write-Output "Verification：$($verify.Status)（$($verify.StatusMessage)）"
