<#
.SYNOPSIS
  Launches Pano dev server + Electron app directly onto the user's physical interactive desktop (WinSta0\Default).

.DESCRIPTION
  When an AI coding agent executes commands via background tools, Windows places the process tree on
  an isolated sandbox desktop (e.g. `exebox-...`). While headless tools and CDP work fine there, GUI
  windows created on that desktop are completely invisible on the user's physical monitor.

  This script uses Windows Task Scheduler (running as the logged-in user) to spawn the dev process
  on the interactive desktop (`WinSta0\Default`), making the window immediately visible to the user.
#>

param(
  [switch]$DebugPort
)

$ErrorActionPreference = 'Stop'
$repoDir = Split-Path -Parent $PSScriptRoot

# Locate npm.cmd (prefer active PATH or nvm4w)
$cmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
$npmCmd = if ($cmd) { $cmd.Source } else { $null }
if (-not $npmCmd -or -not (Test-Path $npmCmd)) {
  if (Test-Path "C:\nvm4w\nodejs\npm.cmd") {
    $npmCmd = "C:\nvm4w\nodejs\npm.cmd"
  } else {
    $npmCmd = "npm.cmd"
  }
}

$fixedToken = "pano-dev-control-token-fixed-at-least-32-chars"
$argStr = '/c cd /d "' + $repoDir + '" && set "PANO_CONTROL_TOKEN=' + $fixedToken + '" && "' + $npmCmd + '" run dev'
if ($DebugPort) {
  $argStr = '/c cd /d "' + $repoDir + '" && set "PANO_CONTROL_TOKEN=' + $fixedToken + '" && npx electron-vite dev -- --remote-debugging-port=9222'
}

$taskName = "PanoInteractiveLaunch"
$action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument $argStr -WorkingDirectory $repoDir
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive

try {
  Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Force | Out-Null
  Start-ScheduledTask -TaskName $taskName
  Start-Sleep -Seconds 3
} finally {
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue | Out-Null
}

Write-Host "[launch-interactive] Pano launched onto user interactive desktop (WinSta0\Default)."
