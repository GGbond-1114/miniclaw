$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$runDir = Join-Path $projectRoot ".codex-run"

New-Item -ItemType Directory -Path $runDir -Force | Out-Null

function Write-Step {
    param([string]$Message)
    Write-Host "[mini-openclaw] $Message"
}

function Require-Path {
    param(
        [string]$Path,
        [string]$Message
    )

    if (-not (Test-Path $Path)) {
        throw $Message
    }
}

function Get-ListenProcessId {
    param([int]$Port)

    $pattern = "^\s*TCP\s+\S+:$Port\s+\S+\s+LISTENING\s+(\d+)\s*$"
    $lines = netstat -ano -p tcp
    foreach ($line in $lines) {
        if ($line -match $pattern) {
            return [int]$matches[1]
        }
    }

    return $null
}

function Test-BackendReady {
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:8002/" -TimeoutSec 2
        return $response.Content -match "Mini-OpenClaw Backend is running"
    } catch {
        return $false
    }
}

function Test-FrontendReady {
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:3000/" -TimeoutSec 2
        return $response.StatusCode -ge 200 -and $response.StatusCode -lt 500
    } catch {
        return $false
    }
}

function Wait-ForService {
    param(
        [scriptblock]$HealthCheck,
        [string]$Name,
        [int]$TimeoutSeconds,
        [System.Diagnostics.Process]$Process,
        [string]$StdErrPath
    )

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        if (& $HealthCheck) {
            return
        }

        if ($Process.HasExited) {
            $logTail = ""
            if (Test-Path $StdErrPath) {
                $logTail = (Get-Content $StdErrPath -Tail 20) -join [Environment]::NewLine
            }
            throw "$Name exited early.$([Environment]::NewLine)$logTail"
        }

        Start-Sleep -Seconds 1
    }

    throw "$Name did not become ready within $TimeoutSeconds seconds."
}

function Start-Backend {
    $backendPython = Join-Path $projectRoot "backend\.venv\Scripts\python.exe"
    $stdoutPath = Join-Path $runDir "backend.out.log"
    $stderrPath = Join-Path $runDir "backend.err.log"
    $pidPath = Join-Path $runDir "backend.pid"

    Require-Path $backendPython "Missing backend virtual environment. Expected: backend\.venv\Scripts\python.exe"
    Require-Path (Join-Path $projectRoot "backend\.env") "Missing backend\.env. Please configure the backend first."

    if (Test-BackendReady) {
        $runningPid = Get-ListenProcessId -Port 8002
        if ($runningPid) {
            $runningPid | Set-Content -Path $pidPath -Encoding ascii
        }
        Write-Step "Backend already running on http://127.0.0.1:8002"
        return
    }

    $occupiedPid = Get-ListenProcessId -Port 8002
    if ($occupiedPid) {
        throw "Port 8002 is already in use by PID $occupiedPid, but it does not look like the Mini-OpenClaw backend."
    }

    Write-Step "Starting backend..."
    $process = Start-Process `
        -FilePath $backendPython `
        -ArgumentList "-m", "backend.app" `
        -WorkingDirectory $projectRoot `
        -RedirectStandardOutput $stdoutPath `
        -RedirectStandardError $stderrPath `
        -PassThru

    $process.Id | Set-Content -Path $pidPath -Encoding ascii
    Wait-ForService -HealthCheck ${function:Test-BackendReady} -Name "Backend" -TimeoutSeconds 30 -Process $process -StdErrPath $stderrPath
    Write-Step "Backend ready on http://127.0.0.1:8002"
}

function Start-Frontend {
    $packageJson = Join-Path $projectRoot "frontend\package.json"
    $nodeModules = Join-Path $projectRoot "frontend\node_modules"
    $stdoutPath = Join-Path $runDir "frontend.out.log"
    $stderrPath = Join-Path $runDir "frontend.err.log"
    $pidPath = Join-Path $runDir "frontend.pid"

    Require-Path $packageJson "Missing frontend\package.json."
    Require-Path $nodeModules "Missing frontend\node_modules. Run npm install in the frontend first."

    if (Test-FrontendReady) {
        $runningPid = Get-ListenProcessId -Port 3000
        if ($runningPid) {
            $runningPid | Set-Content -Path $pidPath -Encoding ascii
        }
        Write-Step "Frontend already running on http://127.0.0.1:3000"
        return
    }

    $occupiedPid = Get-ListenProcessId -Port 3000
    if ($occupiedPid) {
        throw "Port 3000 is already in use by PID $occupiedPid, but it does not look like the Mini-OpenClaw frontend."
    }

    Write-Step "Starting frontend..."
    $process = Start-Process `
        -FilePath "npm.cmd" `
        -ArgumentList "run", "dev" `
        -WorkingDirectory (Join-Path $projectRoot "frontend") `
        -RedirectStandardOutput $stdoutPath `
        -RedirectStandardError $stderrPath `
        -PassThru

    $process.Id | Set-Content -Path $pidPath -Encoding ascii
    Wait-ForService -HealthCheck ${function:Test-FrontendReady} -Name "Frontend" -TimeoutSeconds 60 -Process $process -StdErrPath $stderrPath
    Write-Step "Frontend ready on http://127.0.0.1:3000"
}

Start-Backend
Start-Frontend

Write-Host ""
Write-Host "Mini-OpenClaw is ready."
Write-Host "Frontend: http://127.0.0.1:3000"
Write-Host "Backend : http://127.0.0.1:8002"
Write-Host "Logs    : .codex-run\\backend.out.log, .codex-run\\frontend.out.log"
