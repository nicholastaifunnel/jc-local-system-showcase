Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\WindowsJob.ps1"
$root = Get-JCMuseRoot
$proc = Get-JCMuseGuardian $root
if ($proc) {
    $state = Get-Content -LiteralPath (Join-Path $root 'guardian.json') -Raw | ConvertFrom-Json
    if ($state.runId -notmatch '^[a-f0-9-]{36}$') { throw 'INVALID_STATE' }
    [IO.File]::WriteAllText((Join-Path $root "$($state.runId)\stop.request"), 'stop')
    # The held process handle + creation time prevents PID-reuse collateral termination.
    if (-not $proc.WaitForExit(2000)) { $proc.Kill(); $proc.WaitForExit() }
    Remove-JCMuseRun $root $state.runId
    $stateFile = Join-Path $root 'guardian.json'
    if (Test-Path -LiteralPath $stateFile) { Remove-Item -LiteralPath $stateFile -Force }
    Write-Host 'STOPPED: dedicated Windows job closed; gateway and tunnel terminated. JC service retained.'
} else {
    $stateFile = Join-Path $root 'guardian.json'
    if (Test-Path -LiteralPath $stateFile) {
        $state = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
        Remove-JCMuseRun $root $state.runId
        Remove-Item -LiteralPath $stateFile -Force
    }
    Write-Host 'STOPPED: no verified active Muse guardian. No process was terminated.'
}
if (Test-Path -LiteralPath $root) { [IO.File]::WriteAllText((Join-Path $root 'last-result.txt'), 'STOPPED') }
