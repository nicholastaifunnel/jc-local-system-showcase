param([string]$OperationId = '')
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\WindowsJob.ps1"
. "$PSScriptRoot\Diagnostics.ps1"
$root = Get-JCMuseRoot
if (-not $OperationId) { $OperationId = New-JCMuseOperation $root }
$operationDir = Get-JCMuseOperationDirectory $root $OperationId
# One operation cannot be replayed to create a second Guardian.
$claim = [IO.File]::Open((Join-Path $operationDir 'entry.claim'), 'CreateNew', 'Write', 'None'); $claim.Dispose()
if (Test-Path -LiteralPath (Join-Path $operationDir 'cancel.request')) { Write-Host 'BLOCKED: LOCAL_LAUNCH_WRAPPER:ENTRY_CANCELLED'; exit 1 }
if (-not (Test-Path -LiteralPath (Join-Path $root 'credentials.xml'))) {
    Write-Host 'BLOCKED: complete the approved Cloudflare/Muse setup and protected local credential setup first.'
    exit 1
}
Assert-JCMuseProtected $root
if (Get-JCMuseGuardian $root) { Write-Host 'A session is already running. Use Status or Stop.'; exit 1 }
if (Test-Path -LiteralPath (Join-Path $root 'guardian.json')) { Write-Host 'BLOCKED: stale session state. Run Stop once to clean this owned session, then Start.'; exit 1 }
if (Get-NetTCPConnection -State Listen -LocalPort 3851 -ErrorAction SilentlyContinue) { Write-Host 'BLOCKED: port 3851 is occupied. No process was stopped.'; exit 1 }
# Guardian loads the DPAPI/ACL-protected mode. The Node supervisor checks 3847
# authentication and the v2 policy only for production, before starting any child.
$guardian = Join-Path $PSScriptRoot 'Guardian.ps1'
$proc = Start-Process powershell.exe -ArgumentList @('-NoProfile','-NonInteractive','-File',('"' + $guardian + '"'),'-OperationId',$OperationId) -WindowStyle Hidden -PassThru
for ($attempt = 0; $attempt -lt 150; $attempt++) {
    Start-Sleep -Milliseconds 200
    if (Test-Path -LiteralPath (Join-Path $operationDir 'cancel.request')) {
        if (-not $proc.WaitForExit(2000)) { $proc.Kill(); $proc.WaitForExit() }
        Write-Host 'BLOCKED: LOCAL_LAUNCH_WRAPPER:ENTRY_CANCELLED'; exit 1
    }
    if ($proc.HasExited) {
        $safe = Get-JCMuseOperationFailure $root $OperationId
        $failure = if ($safe) { $safe.stage + ':' + $safe.code } else { 'GUARDIAN_INIT:GUARDIAN_INITIALIZATION_FAILED' }
        Write-Host "BLOCKED: $failure; connection closed."
        exit 1
    }
    $stateFile = Join-Path $root 'guardian.json'
    if (Test-Path -LiteralPath $stateFile) {
        try {
            $state = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
            $link = Get-JCMuseSessionLink $root $OperationId
            if (-not $link -or $state.runId -cne $link.sessionId -or $state.pid -ne $proc.Id -or $state.startTicks -cne $link.guardianStartTicks) { throw 'INVALID_STATE' }
            $session = Get-Content -LiteralPath (Join-Path $root "$($state.runId)\session.json") -Raw | ConvertFrom-Json
            if ($session.status -eq 'READY') { Write-Host 'READY: last 180 minutes of verified uploads; connection stays open until manual Stop or a safety failure.'; exit 0 }
        } catch { }
    }
}
Write-Host 'Connection checks are still pending. Run Status; do not start a second session.'
exit 1
