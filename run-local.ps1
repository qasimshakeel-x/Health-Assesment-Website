# AI Longevity Platform - local dev launcher (Docker ke baghair)
# Usage:  powershell -ExecutionPolicy Bypass -File .\run-local.ps1
$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$py = Join-Path $root ".venv\Scripts\python.exe"
$pgdata = Join-Path $root ".pgdata"
$logs = Join-Path $root "logs"
New-Item -ItemType Directory -Force -Path $logs | Out-Null

if (-not (Test-Path $py)) {
    throw "Python venv nahi mila. Pehle: py -3.12 -m venv .venv && .venv\Scripts\pip install -r backend\requirements.txt pgserver"
}

# ---------------------------------------------------------------- PostgreSQL
# pgserver pip package PostgreSQL 16 binaries ke saath aata hai (Docker/admin ki zarurat nahi).
$pgbin = & $py -c "from pgserver._commands import POSTGRES_BIN_PATH; print(POSTGRES_BIN_PATH)"
$env:DATABASE_URL = "postgresql://postgres@127.0.0.1:5432/longevity_platform"
$env:REDIS_HOST = "127.0.0.1"

if (-not (Test-Path (Join-Path $pgdata "PG_VERSION"))) {
    Write-Host "Postgres data dir init ho raha hai..."
    & (Join-Path $pgbin "initdb.exe") -D $pgdata -U postgres -A trust -E UTF8 | Out-Null
}

& (Join-Path $pgbin "pg_isready.exe") -h 127.0.0.1 -p 5432 *> $null
if ($LASTEXITCODE -ne 0) {
    Write-Host "Postgres start ho raha hai (port 5432)..."
    & (Join-Path $pgbin "pg_ctl.exe") -D $pgdata -l (Join-Path $logs "postgres.log") `
        -o "-p 5432 -c listen_addresses=127.0.0.1" start | Out-Null
    Start-Sleep -Seconds 2
}

& (Join-Path $pgbin "psql.exe") -h 127.0.0.1 -p 5432 -U postgres -tAc `
    "SELECT 1 FROM pg_database WHERE datname='longevity_platform'" 2>$null | Out-Null
$dbExists = $LASTEXITCODE -eq 0 -and ((& (Join-Path $pgbin "psql.exe") -h 127.0.0.1 -p 5432 -U postgres -tAc `
    "SELECT 1 FROM pg_database WHERE datname='longevity_platform'") -match "1")
if (-not $dbExists) {
    & (Join-Path $pgbin "createdb.exe") -h 127.0.0.1 -p 5432 -U postgres longevity_platform
}

# Tables + admin/manager accounts (idempotent)
Push-Location $root
& $py "db\seed.py"
Pop-Location

# ---------------------------------------------------------------- Backend + Frontend
Write-Host "Backend  -> http://localhost:8000  (docs: /docs)"
Write-Host "Frontend -> http://localhost:3000"
Start-Process -FilePath $py -ArgumentList "-m", "backend.run" -WorkingDirectory $root
Start-Process -FilePath "npm.cmd" -ArgumentList "run", "dev" `
    -WorkingDirectory (Join-Path $root "frontend")
