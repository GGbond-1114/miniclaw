$ErrorActionPreference = "SilentlyContinue"

$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$runDir = Join-Path $projectRoot ".codex-run"

function Write-Step {
    param([string]$Message)
    Write-Host "[mini-openclaw] $Message"
}

function Stop-RecordedProcess {
    param([string]$Name)

    $pidFile = Join-Path $runDir "$Name.pid"
    if (-not (Test-Path $pidFile)) {
        return
    }

    $pidValue = Get-Content $pidFile | Select-Object -First 1
    if (-not $pidValue) {
        Remove-Item $pidFile -Force
        return
    }

    $process = Get-Process -Id ([int]$pidValue) -ErrorAction SilentlyContinue
    if ($process) {
        Write-Step "Stopping $Name process PID $pidValue"
        taskkill /PID $process.Id /T /F | Out-Null
    }

    Remove-Item $pidFile -Force
}

function Stop-PortOwner {
    param([int]$Port)

    $pattern = "^\s*TCP\s+\S+:$Port\s+\S+\s+LISTENING\s+(\d+)\s*$"
    $lines = netstat -ano -p tcp
    $portPid = $null
    foreach ($line in $lines) {
        if ($line -match $pattern) {
            $portPid = [int]$matches[1]
            break
        }
    }

    if ($null -eq $portPid) {
        return
    }

    Write-Step "Stopping process on port $Port (PID $portPid)"
    taskkill /PID $portPid /T /F | Out-Null
}

Stop-RecordedProcess -Name "frontend"
Stop-RecordedProcess -Name "backend"

Start-Sleep -Seconds 1

Stop-PortOwner -Port 3000
Stop-PortOwner -Port 8002

Write-Step "Mini-OpenClaw services stopped."
