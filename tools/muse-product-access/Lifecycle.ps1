# Shared by the real guardian and isolated Windows process tests.
function Wait-JCMuseSession([Diagnostics.Process]$Child, [string]$RunDir, [ref]$Failure = ([ref]$null)) {
    $fresh = [Diagnostics.Stopwatch]::StartNew()
    $lastChecked = 0L
    while (-not $Child.WaitForExit(100)) {
        if (Test-Path -LiteralPath (Join-Path $RunDir 'stop.request')) { return 'STOPPED' }
        try {
            $session = Get-Content -LiteralPath (Join-Path $RunDir 'session.json') -Raw | ConvertFrom-Json
            if ($session.checkedAt -gt $lastChecked) { $lastChecked = $session.checkedAt; $fresh.Restart() }
            $age = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $lastChecked
            if ($age -lt 0 -or $age -ge 60000) { $Failure.Value = 'SUPERVISION:SESSION_HEARTBEAT_EXPIRED'; return 'ERROR' }
        } catch { } # A short partial state write is tolerated, never indefinitely.
        if ($fresh.ElapsedMilliseconds -ge 60000) { $Failure.Value = 'SUPERVISION:SESSION_HEARTBEAT_EXPIRED'; return 'ERROR' }
    }
    $Failure.Value = 'SUPERVISION:SESSION_PROCESS_EXITED'; return 'ERROR'
}
