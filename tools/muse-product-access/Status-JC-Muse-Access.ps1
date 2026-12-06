Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\WindowsJob.ps1"
$root = Get-JCMuseRoot
try {
    $proc = Get-JCMuseGuardian $root
    if (-not $proc) {
        $last = Join-Path $root 'last-result.txt'
        if ((Test-Path -LiteralPath (Join-Path $root 'guardian.json')) -or
            ((Test-Path -LiteralPath $last) -and ([IO.File]::ReadAllText($last) -eq 'ERROR'))) {
            Write-Host 'ERROR: previous connection failed; no verified active guardian. Run Stop to clear owned state.'; exit 1
        }
        Write-Host 'STOPPED: no active Muse session.'; exit 0
    }
    $state = Get-Content -LiteralPath (Join-Path $root 'guardian.json') -Raw | ConvertFrom-Json
    if ($state.runId -notmatch '^[a-f0-9-]{36}$') { throw 'INVALID_STATE' }
    $session = Get-Content -LiteralPath (Join-Path $root "$($state.runId)\session.json") -Raw | ConvertFrom-Json
    $age = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $session.checkedAt
    if ($session.status -ne 'READY' -or $age -lt 0 -or $age -ge 60000) { throw 'NOT_READY' }
    foreach ($childId in @($session.gatewayPid, $session.tunnelPid)) {
        $child = Get-Process -Id $childId -ErrorAction Stop
        if ($child.StartTime.ToUniversalTime() -lt $proc.StartTime.ToUniversalTime() -or $child.HasExited) { throw 'STALE_CHILD' }
    }
    Write-Host 'READY: 180-minute rolling upload window; no connection time limit; manual Stop required.'
} catch { Write-Host 'ERROR: connection is starting, unavailable, or supervision failed; not READY.'; exit 1 }
