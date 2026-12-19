#Requires -Version 5.1
<#
  Adds Carswell-OEI (CARGR) to the hourly Unit History sync.
  1. Finds the Sync-UnitHistory.ps1 that the "LWH Unit History" scheduled task runs
     (or C:\LWHCompanion\UnitHistory if there is no task yet).
  2. Keeps a dated backup of the old script, puts the new one (CFMOTO + CARGR) in its place.
  3. Sends all Carswell history now (backfill), so the Serial History tab has data right away.
  Safe to run again.
#>
$ErrorActionPreference = "Stop"
$new = Join-Path $PSScriptRoot "Sync-UnitHistory.ps1"
if (-not (Test-Path $new)) { throw "Sync-UnitHistory.ps1 must be in the same folder as this installer." }

$target = $null
$task = Get-ScheduledTask -TaskName "LWH Unit History" -ErrorAction SilentlyContinue
if ($task) {
    $taskArgs = ($task.Actions | Select-Object -First 1).Arguments
    if ($taskArgs -match '-File\s+"([^"]+)"' -or $taskArgs -match '-File\s+(\S+)') { $target = $Matches[1] }
}
if (-not $target) { $target = "C:\LWHCompanion\UnitHistory\Sync-UnitHistory.ps1" }
$dir = Split-Path $target -Parent
if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }

if ((Resolve-Path $new).Path -ne $target) {
    if (Test-Path $target) {
        $bak = "$target.bak-" + (Get-Date -Format "yyyyMMdd-HHmm")
        Copy-Item $target $bak -Force
        Write-Host " Old script backed up to $bak"
    }
    Copy-Item $new $target -Force
}
Write-Host " Unit History sync now covers CFMOTO and CARGR: $target"
if (-not $task) { Write-Host " NOTE: no 'LWH Unit History' scheduled task found. Run Schedule-UnitHistory-Hourly.cmd from that folder to make it hourly." }

Write-Host ""
Write-Host " Sending all Carswell-OEI history now..."
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $target -Customers "CARGR" -Backfill
if ($LASTEXITCODE -ne 0) { throw "The Carswell backfill failed. See the ERROR line above (log is next to the script)." }
