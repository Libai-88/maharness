#requires -Version 5.1
<#
.SYNOPSIS
  预览或注册 Maharness 的 Windows 每日数据库维护任务。
.DESCRIPTION
  默认只打印将要注册的任务和等价命令，不修改系统。
  只有显式传入 -Apply 才会调用 Register-ScheduledTask。
  任务以当前用户身份、仅在登录时运行，避免保存密码。
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-db-maintenance.ps1
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-db-maintenance.ps1 -Apply -At 03:30
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [string]$TaskName = 'Maharness DB Maintenance',
  [string]$DbPath = '',
  [ValidatePattern('^\d{2}:\d{2}$')]
  [string]$At = '03:30',
  [ValidateRange(0, 3650)]
  [int]$RetentionDays = 30,
  [ValidateRange(0, 1000)]
  [int]$KeepRuns = 20,
  [string]$NodePath = '',
  [switch]$Vacuum,
  [switch]$Apply
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (-not $DbPath) { $DbPath = Join-Path $ProjectRoot 'data\agent.db' }
$DbPath = [System.IO.Path]::GetFullPath($DbPath)
if (-not (Test-Path -LiteralPath $DbPath)) { throw "数据库不存在: $DbPath" }

if ($NodePath) {
  $node = (Resolve-Path -LiteralPath $NodePath).Path
} else {
  $nodeCommand = Get-Command node -All | Where-Object { $_.Source -notmatch '[\\/]sandbox_runtime[\\/]' } | Select-Object -First 1
  if (-not $nodeCommand) { throw '未找到稳定的 node.exe，请用 -NodePath 指定' }
  $node = $nodeCommand.Source
}
if (-not (Test-Path -LiteralPath $node)) { throw "node.exe 不存在: $node" }
$reportPath = Join-Path $ProjectRoot 'data\backups\maintain-latest.json'
$arguments = @(
  '--import', 'tsx', 'scripts/db-maintain.ts',
  '--db', ('"' + $DbPath + '"'),
  '--apply',
  '--retention-days', $RetentionDays,
  '--keep-runs', $KeepRuns,
  '--report', ('"' + $reportPath + '"'),
  '--quiet'
)
if ($Vacuum) { $arguments += '--vacuum' }
$argumentLine = $arguments -join ' '

$time = [datetime]::ParseExact($At, 'HH:mm', [System.Globalization.CultureInfo]::InvariantCulture)
$trigger = New-ScheduledTaskTrigger -Daily -At $time
$action = New-ScheduledTaskAction -Execute $node -Argument $argumentLine -WorkingDirectory $ProjectRoot
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

Write-Host 'Maharness 数据库维护任务'
Write-Host "  任务名   : $TaskName"
Write-Host "  执行时间 : 每天 $At（仅当前用户登录时）"
Write-Host "  工作目录 : $ProjectRoot"
Write-Host "  数据库   : $DbPath"
Write-Host "  保留策略 : retentionDays=$RetentionDays keepRuns=$KeepRuns vacuum=$([bool]$Vacuum)"
Write-Host "  报告     : $reportPath"
Write-Host "  动作     : `"$node`" $argumentLine"

if (-not $Apply) {
  Write-Host ''
  Write-Host '当前为预览，未注册任何系统任务。确认无误后执行：'
  Write-Host "  powershell -NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Apply"
  return
}

if (-not $PSCmdlet.ShouldProcess($TaskName, '注册 Windows 每日计划任务')) { return }
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Maharness SQLite 每日维护：备份、运行明细保留与 VACUUM。' -Force | Out-Null
Write-Host "已注册计划任务: $TaskName"
