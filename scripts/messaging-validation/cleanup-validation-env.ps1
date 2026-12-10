# Safe cleanup and session-unlink helper after the manual Messaging validation session.
#
# Usage:
#   .\scripts\messaging-validation\cleanup-validation-env.ps1
#   .\scripts\messaging-validation\cleanup-validation-env.ps1 -PurgeWahaVolume

[CmdletBinding()]
param(
  [switch]$PurgeWahaVolume
)

$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$RuntimeDir = Join-Path $PSScriptRoot '.runtime'
Set-Location $RepoRoot

Write-Host '=== Limpieza Segura del Entorno de Validación de Mensajería ===' -ForegroundColor Cyan

# 1. Stop API + Worker + Harness started by start-validation-env.ps1
foreach ($procEntry in @(@('api.pid', 'API/Worker'), @('harness.pid', 'Harness'))) {
  $pidFile = Join-Path $RuntimeDir $procEntry[0]
  if (Test-Path $pidFile) {
    $targetPid = Get-Content $pidFile | Select-Object -First 1
    if ($targetPid) {
      Stop-Process -Id ([int]$targetPid) -Force -ErrorAction SilentlyContinue
      Write-Host "[1/4] $($procEntry[1]) detenido (PID $targetPid)."
    }
    Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
  }
}

# 2. Remove local runtime session cookie file while keeping sanitized evidence reports
$sessionFile = Join-Path $RuntimeDir 'session.json'
if (Test-Path $sessionFile) {
  Remove-Item $sessionFile -Force
  Write-Host '[2/4] Eliminado .runtime/session.json (tokens de sesión locales).'
}
if (Test-Path (Join-Path $RuntimeDir 'evidence-sanitized.jsonl')) {
  Write-Host "  Evidencia sanitizada preservada en: $RuntimeDir\evidence-sanitized.jsonl y evidence-report.md" -ForegroundColor Green
}

# 3. Stop WAHA qualification container (optionally purging session volume)
if ($PurgeWahaVolume) {
  Write-Host '[3/4] Deteniendo WAHA y purgando volumen de sesiones (waha_qual_sessions)...'
  docker compose -f infra/docker-compose.waha-qual.yml --profile waha-qual down -v
} else {
  Write-Host '[3/4] Deteniendo WAHA (preservando volumen; usá -PurgeWahaVolume para borrar la sesión)...'
  docker compose -f infra/docker-compose.waha-qual.yml --profile waha-qual down
}

# 4. Mandatory physical device unlink reminder
Write-Host ''
Write-Host '[4/4] Desvinculación obligatoria en el teléfono de prueba:' -ForegroundColor Yellow
Write-Host '  1. Abrí WhatsApp en el teléfono de pruebas.'
Write-Host '  2. Ingresá en Dispositivos vinculados (Linked Devices).'
Write-Host '  3. Seleccioná la sesión de prueba WAHA/GOWS y tocá Cerrar sesión.'
Write-Host '  4. Verificá que no quede ningún dispositivo de pruebas vinculado.'
