# Reproducible one-command bootstrap for the final manual Messaging validation session
# (MSG-03..MSG-07). Starts PostgreSQL 18, applies Drizzle + pg-boss migrations,
# verifies/starts WAHA 2026.11.1/GOWS, seeds authorized non-commercial test data,
# starts API + durable worker (`JOBS_ENABLED=true`), verifies service health, and
# opens the local Validation Harness UI at http://127.0.0.1:3200.
#
# Usage (from repository root):
#   .\scripts\messaging-validation\start-validation-env.ps1

[CmdletBinding()]
param(
  [string]$WahaApiKey = $env:WAHA_QUAL_API_KEY,
  [int]$WahaPort = 3100,
  [int]$ApiPort = 3001,
  [int]$HarnessPort = 3200,
  [switch]$NoBuild,
  [switch]$Detached
)

$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $RepoRoot

Write-Host '=== Agendoxa Messaging · Bootstrap de Entorno de Validación Manual ===' -ForegroundColor Cyan

# 1. Ensure local `.env` exists (without touching customer/commercial settings)
if (-not (Test-Path '.env')) {
  Copy-Item '.env.example' '.env'
  Write-Host '[1/7] Copiado .env desde .env.example'
}

# Reuse running WAHA container API key in-memory (never echoed or written to disk) if not supplied
if (-not $WahaApiKey) {
  $runningWaha = docker ps --filter 'name=^agendoxa-waha-qual-waha-qual-1$' --format '{{.Names}}' 2>$null
  if ($runningWaha -eq 'agendoxa-waha-qual-waha-qual-1') {
    $detected = docker exec agendoxa-waha-qual-waha-qual-1 node -e "process.stdout.write(process.env.WAHA_API_KEY || '')" 2>$null
    if ($detected) {
      $WahaApiKey = $detected.Trim()
      Write-Host '[1/7] Reutilizada WAHA_API_KEY en memoria del contenedor WAHA activo (sin imprimir ni persistir).'
    }
  }
}

# Generate ephemeral local keys if not already supplied in environment
if (-not $WahaApiKey) {
  $bytes = New-Object byte[] 24
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $WahaApiKey = ([System.BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()
  Write-Host '[1/7] Generada WAHA_QUAL_API_KEY efímera local (solo en memoria de esta sesión).'
}
$runtimeDir = Join-Path $PSScriptRoot '.runtime'
New-Item -ItemType Directory -Force -Path $runtimeDir | Out-Null

if (-not $env:MESSAGING_CREDENTIALS_KEY) {
  $credKeyFile = Join-Path $runtimeDir 'credentials.key'
  if (Test-Path $credKeyFile) {
    $env:MESSAGING_CREDENTIALS_KEY = (Get-Content $credKeyFile -Raw).Trim()
    Write-Host '[1/7] Reutilizada MESSAGING_CREDENTIALS_KEY local desde .runtime/credentials.key.'
  } else {
    $kbytes = New-Object byte[] 32
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($kbytes)
    $env:MESSAGING_CREDENTIALS_KEY = ([System.BitConverter]::ToString($kbytes)).Replace('-', '').ToLowerInvariant()
    Set-Content -Path $credKeyFile -Value $env:MESSAGING_CREDENTIALS_KEY -NoNewline
    Write-Host '[1/7] Generada MESSAGING_CREDENTIALS_KEY local en .runtime/credentials.key (ignorado por Git).'
  }
}

$env:NODE_ENV = 'development'
$env:PORT = "$ApiPort"
$env:DATABASE_URL = if ($env:DATABASE_URL) { $env:DATABASE_URL } else { 'postgres://agendoxa:agendoxa_local@127.0.0.1:5432/agendoxa' }
$env:JOBS_ENABLED = 'true'
$env:PGBOSS_DATABASE_URL = $env:DATABASE_URL
$env:PGBOSS_POLLING_INTERVAL_SECONDS = '1'
$env:CRM_ALLOWED_ORIGIN = "http://127.0.0.1:$HarnessPort"
$env:SESSION_COOKIE_NAME = 'agendoxa_session'
$env:WAHA_QUAL_API_KEY = $WahaApiKey
$env:WAHA_QUAL_PORT = "$WahaPort"
$env:WAHA_BASE_URL = "http://127.0.0.1:$WahaPort"
$env:WAHA_API_KEY = $WahaApiKey
$env:WAHA_WEBHOOK_CALLBACK_URL = "http://host.docker.internal:$ApiPort/api/v1/webhooks/waha"
$env:WAHA_ENABLE_MESSAGE_STORAGE = 'true'
$env:VALIDATION_API_URL = "http://127.0.0.1:$ApiPort"
$env:VALIDATION_HARNESS_PORT = "$HarnessPort"

# 2. Start PostgreSQL 18 & wait for readiness
Write-Host '[2/7] Levantando PostgreSQL 18 (pnpm db:up)...'
pnpm db:up
if ($LASTEXITCODE -ne 0) { throw 'Falló pnpm db:up' }

# 3. Build workspace & apply Drizzle + pg-boss migrations
if (-not $NoBuild) {
  Write-Host '[3/7] Compilando paquetes y aplicando migraciones Drizzle + pg-boss...'
  pnpm build
  if ($LASTEXITCODE -ne 0) { throw 'Falló pnpm build' }
} else {
  Write-Host '[3/7] Omitiendo build (-NoBuild) y aplicando migraciones Drizzle + pg-boss...'
}
pnpm db:migrate
if ($LASTEXITCODE -ne 0) { throw 'Falló pnpm db:migrate' }
pnpm --filter @agendoxa/api jobs:migrate
if ($LASTEXITCODE -ne 0) { throw 'Falló jobs:migrate' }

# 4. Verify or start pinned WAHA 2026.11.1 / GOWS container
Write-Host "[4/7] Verificando WAHA 2026.11.1/GOWS en 127.0.0.1:$WahaPort..."
$wahaHealthy = $false
try {
  $v = Invoke-RestMethod -Uri "http://127.0.0.1:$WahaPort/api/version" -Headers @{ 'X-Api-Key' = $WahaApiKey } -TimeoutSec 3
  if ($v.version) { $wahaHealthy = $true; Write-Host "  WAHA activo: $($v.version) / $($v.engine)" -ForegroundColor Green }
} catch {
  Write-Host '  Iniciando contenedor aislado infra/docker-compose.waha-qual.yml...'
  docker compose -f infra/docker-compose.waha-qual.yml --profile waha-qual up -d
  if ($LASTEXITCODE -ne 0) { throw 'No se pudo iniciar el contenedor WAHA' }
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Seconds 2
    try {
      $v = Invoke-RestMethod -Uri "http://127.0.0.1:$WahaPort/api/version" -Headers @{ 'X-Api-Key' = $WahaApiKey } -TimeoutSec 3
      if ($v.version) { $wahaHealthy = $true; Write-Host "  WAHA listo: $($v.version) / $($v.engine)" -ForegroundColor Green; break }
    } catch {}
  }
}
if (-not $wahaHealthy) {
  throw "WAHA no respondió en http://127.0.0.1:$WahaPort/api/version (verificá WAHA_QUAL_API_KEY si el contenedor ya existía con otra clave)."
}

# 5. Seed authorized non-commercial test fixtures & local CRM session
Write-Host '[5/7] Sembrando tenant/usuarios/recursos autorizados de prueba...'
node scripts/messaging-validation/seed-validation-data.mjs
if ($LASTEXITCODE -ne 0) { throw 'Falló seed-validation-data.mjs' }

# 6. Start NestJS API + pg-boss worker in background & wait for /health
Write-Host "[6/7] Iniciando API + Worker pg-boss en 127.0.0.1:$ApiPort (JOBS_ENABLED=true)..."
$runtimeDir = Join-Path $PSScriptRoot '.runtime'
New-Item -ItemType Directory -Force -Path $runtimeDir | Out-Null
$existingApiPidFile = Join-Path $runtimeDir 'api.pid'
if (Test-Path $existingApiPidFile) {
  $oldPid = Get-Content $existingApiPidFile | Select-Object -First 1
  if ($oldPid) { Stop-Process -Id ([int]$oldPid) -Force -ErrorAction SilentlyContinue }
}
$apiLogOut = Join-Path $runtimeDir 'api-stdout.log'
$apiLogErr = Join-Path $runtimeDir 'api-stderr.log'
$apiProc = Start-Process -FilePath 'node' -ArgumentList 'apps/api/dist/main.js' -WorkingDirectory $RepoRoot -RedirectStandardOutput $apiLogOut -RedirectStandardError $apiLogErr -PassThru
$apiProc.Id | Set-Content $existingApiPidFile

$apiReady = $false
for ($i = 0; $i -lt 25; $i++) {
  Start-Sleep -Seconds 1
  try {
    $h = Invoke-RestMethod -Uri "http://127.0.0.1:$ApiPort/health" -TimeoutSec 2
    if ($h.status -eq 'ok') { $apiReady = $true; break }
  } catch {}
}
if (-not $apiReady) {
  Stop-Process -Id $apiProc.Id -Force -ErrorAction SilentlyContinue
  throw "La API no respondió en /health. Revisá $apiLogErr"
}
Write-Host "  API + Worker saludables (PID $($apiProc.Id))" -ForegroundColor Green

# 7. Launch local Validation Harness UI
Write-Host "[7/7] Abriendo Harness Local en http://127.0.0.1:$HarnessPort" -ForegroundColor Green
Write-Host '  Seguí el checklist paso a paso en: scripts/messaging-validation/CHECKLIST.md' -ForegroundColor Yellow
Write-Host '  Al terminar, ejecutá: .\scripts\messaging-validation\cleanup-validation-env.ps1' -ForegroundColor Yellow
if ($Detached) {
  $existingHarnessPidFile = Join-Path $runtimeDir 'harness.pid'
  if (Test-Path $existingHarnessPidFile) {
    $oldHPid = Get-Content $existingHarnessPidFile | Select-Object -First 1
    if ($oldHPid) { Stop-Process -Id ([int]$oldHPid) -Force -ErrorAction SilentlyContinue }
  }
  $harnessOut = Join-Path $runtimeDir 'harness-stdout.log'
  $harnessErr = Join-Path $runtimeDir 'harness-stderr.log'
  $hProc = Start-Process -FilePath 'node' -ArgumentList 'scripts/messaging-validation/validation-harness.mjs' -WorkingDirectory $RepoRoot -RedirectStandardOutput $harnessOut -RedirectStandardError $harnessErr -PassThru
  $hProc.Id | Set-Content $existingHarnessPidFile
  $harnessReady = $false
  for ($i = 0; $i -lt 15; $i++) {
    Start-Sleep -Milliseconds 500
    try {
      $hh = Invoke-RestMethod -Uri "http://127.0.0.1:$HarnessPort/_harness/health" -TimeoutSec 2
      if ($hh.api.ok -and $hh.waha.ok) { $harnessReady = $true; break }
    } catch {}
  }
  if (-not $harnessReady) {
    throw "El Harness no respondió en http://127.0.0.1:$HarnessPort/_harness/health. Revisá $harnessErr"
  }
  Write-Host "  Harness activo en segundo plano (PID $($hProc.Id)) -> http://127.0.0.1:$HarnessPort" -ForegroundColor Green
} else {
  node scripts/messaging-validation/validation-harness.mjs
}
