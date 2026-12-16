$ErrorActionPreference = 'SilentlyContinue'
$projectDir = Split-Path -Parent $PSScriptRoot
$port = 3001
$url = "http://localhost:$port"
$expectedVersion = '1.5.0'

function Test-HealthyServer {
  try {
    $resp = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/health" -TimeoutSec 2
    if ($resp -and $resp.ok -eq $true -and $resp.app -eq 'ofoq-qoyod-assets' -and $resp.version -eq $expectedVersion) {
      return $true
    }
  } catch {}
  return $false
}

$isHealthy = Test-HealthyServer

if (-not $isHealthy) {
  try {
    $conn = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($conn -and $conn.OwningProcess) {
      Stop-Process -Id $conn.OwningProcess -Force -ErrorAction SilentlyContinue
      Start-Sleep -Milliseconds 350
    }
  } catch {}

  $nodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $nodeExe) { $nodeExe = 'node.exe' }
  Start-Process -FilePath $nodeExe -ArgumentList 'scripts/local-server.js' -WorkingDirectory $projectDir -WindowStyle Hidden

  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 200
    if (Test-HealthyServer) { break }
  }
}

$chromePaths = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "$env:ProgramFiles(x86)\Google\Chrome\Application\chrome.exe",
  "$env:LocalAppData\Google\Chrome\Application\chrome.exe"
)
$edgePaths = @(
  "$env:ProgramFiles(x86)\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
)

$appBrowser = ($chromePaths + $edgePaths) | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($appBrowser) {
  Start-Process -FilePath $appBrowser -ArgumentList "--app=$url"
} else {
  Start-Process $url
}
