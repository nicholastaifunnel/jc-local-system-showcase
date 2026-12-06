param([ValidateRange(1,90)][int]$TimeoutSeconds = 75)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\WindowsJob.ps1"
. "$PSScriptRoot\Diagnostics.ps1"

# ASCII source; no cmd.exe, encoded command, policy override or credential argument.
$root = Get-JCMuseRoot
$operationId = $null; $operationDir = $null; $link = $null; $entry = $null
$secure = $null; $config = $null; $passed = $false; $timedOut = $false
$code = 'WRAPPER_INITIALIZATION_FAILED'
$summary = [ordered]@{state='BLOCKED';operationId=$null;sessionId=$null;gatewaySessionEvidence='NOT_CREATED';
    entryInvocations=0;entryExitCode=$null;failureStage='LOCAL_LAUNCH_WRAPPER';failureCode=$code;
    jwtVerification='NOT_REACHED';jwtFirstRejectionCode='NOT_REACHED';signatureResult='NOT_REACHED';
    cleanup='NOT_REQUIRED';wrapperSha256=$null;powershellVersion=$PSVersionTable.PSVersion.ToString()}

function Read-LinkedProbe {
    if (-not $link) { return }
    $evidence = Join-Path $root ('evidence\' + $link.sessionId)
    $identityFile = Join-Path $evidence 'operation-link.json'
    if (-not (Test-Path -LiteralPath $identityFile)) { return }
    Assert-JCMuseProtected $evidence; Assert-JCMuseProtected $identityFile
    $identity = [IO.File]::ReadAllText($identityFile) | ConvertFrom-Json
    if ($identity.operationId -cne $operationId -or $identity.sessionId -cne $link.sessionId) { throw 'UNLINKED_EVIDENCE' }
    $file = Join-Path $evidence 'probe-events.jsonl'
    if (-not (Test-Path -LiteralPath $file)) { return }
    Assert-JCMuseProtected $file
    # Startup only: bounded evidence projection, never expose raw JSON or exceptions.
    if ((Get-Item -LiteralPath $file).Length -gt 262144) { throw 'EVIDENCE_LIMIT' }
    $last = $null
    foreach ($line in [IO.File]::ReadAllLines($file)) {
        if (-not $line) { continue }
        $row = $line | ConvertFrom-Json
        if ($row.sessionId -cne $link.sessionId) { throw 'UNLINKED_EVIDENCE' }
        if ($row.attempt -gt 0 -and $row.probeCompletedUtc -and $null -ne $row.httpStatus) { $last = $row }
    }
    if ($last) {
        $states = @('PASS','FAIL','NOT_REACHED','UNKNOWN')
        $reasons = @('PASS','NOT_REACHED','UNKNOWN','JWT_MISSING','JWT_FORMAT_INVALID','JWT_PARSE_FAILED',
            'JWT_ALGORITHM_REJECTED','JWT_KID_NOT_FOUND','JWT_KEY_IMPORT_FAILED','JWT_ISSUER_MISMATCH',
            'JWT_AUDIENCE_MISMATCH','JWT_CLIENT_ID_MISMATCH','JWT_EXPIRED','JWT_NOT_YET_VALID','JWT_SIGNATURE_INVALID','JWT_CHECK_EXCEPTION')
        if ($last.jwtVerification -cnotin $states -or $last.jwtDiagnostic.reason -cnotin $reasons -or
            $last.jwtDiagnostic.checks.signature -cnotin $states) { throw 'INVALID_PROBE_EVIDENCE' }
        $summary.jwtVerification = $last.jwtVerification
        $summary.jwtFirstRejectionCode = $last.jwtDiagnostic.reason
        $summary.signatureResult = $last.jwtDiagnostic.checks.signature
    }
}

try {
    if ($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1) { throw 'PS51_REQUIRED' }
    $summary.wrapperSha256 = (Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $operationId = New-JCMuseOperation $root $summary.wrapperSha256
    $operationDir = Get-JCMuseOperationDirectory $root $operationId
    $summary.operationId = $operationId
    $code = 'START_ENTRY_NOT_FOUND'
    $startFile = Join-Path $PSScriptRoot 'Start-JC-Muse-Access.ps1'
    if (-not (Test-Path -LiteralPath $startFile -PathType Leaf)) { throw 'BLOCKED' }
    if ((Get-Item -LiteralPath $startFile).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'BLOCKED' }
    $code = 'FIXTURE_CONFIG_REQUIRED'
    $credentialFile = Join-Path $root 'credentials.xml'; Assert-JCMuseProtected $credentialFile
    $secure = Import-Clixml -LiteralPath $credentialFile
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $config = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) | ConvertFrom-Json }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
    if ($config.mode -cne 'fixture' -or $config.approval -cne 'APPROVED_SYNTHETIC_EXTERNAL_CONNECTION') { throw 'BLOCKED' }
    $config = $null; $secure.Dispose(); $secure = $null
    $code = 'START_ENTRY_PROCESS_FAILED'
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = Join-Path $PSHOME 'powershell.exe'
    $info.Arguments = '-NoProfile -NonInteractive -File "' + $startFile + '" -OperationId ' + $operationId
    $info.WorkingDirectory = $PSScriptRoot
    $info.UseShellExecute = $false; $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true; $info.RedirectStandardError = $true
    $entry = [Diagnostics.Process]::Start($info); $summary.entryInvocations = 1
    $out = $entry.StandardOutput.BaseStream.CopyToAsync([IO.Stream]::Null)
    $err = $entry.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null)
    if (-not $entry.WaitForExit($TimeoutSeconds * 1000)) {
        $timedOut = $true; $code = 'START_ENTRY_TIMEOUT'; throw 'BLOCKED'
    }
    $summary.entryExitCode = $entry.ExitCode
    $code = 'START_ENTRY_EXIT_FAILED'
    $link = Get-JCMuseSessionLink $root $operationId
    if ($link) { $summary.sessionId = $link.sessionId; $summary.gatewaySessionEvidence = 'CREATED'; Read-LinkedProbe }
    $failure = Get-JCMuseOperationFailure $root $operationId
    if ($failure) { $summary.failureStage = $failure.stage; $summary.failureCode = $failure.code; throw 'BLOCKED' }
    if ($entry.ExitCode -ne 0) { throw 'BLOCKED' }
    $code = 'SESSION_ASSOCIATION_REQUIRED'
    if (-not $link) { throw 'BLOCKED' }
    $guardian = Get-JCMuseGuardian $root
    $state = [IO.File]::ReadAllText((Join-Path $root 'guardian.json')) | ConvertFrom-Json
    if (-not $guardian -or $guardian.Id -ne $link.guardianPid -or $state.runId -cne $link.sessionId -or
        $state.startTicks -cne $link.guardianStartTicks) { throw 'BLOCKED' }
    $session = [IO.File]::ReadAllText((Join-Path $root ($link.sessionId + '\session.json'))) | ConvertFrom-Json
    $age = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $session.checkedAt
    $code = 'READY_EVIDENCE_REQUIRED'
    if ($session.status -cne 'READY' -or $age -lt 0 -or $age -ge 60000 -or
        $summary.jwtVerification -cne 'PASS' -or $summary.signatureResult -cne 'PASS') { throw 'BLOCKED' }
    $passed = $true; $summary.state = 'READY'; $summary.failureStage = $null; $summary.failureCode = $null
} catch {
    if ($summary.failureStage -ceq 'LOCAL_LAUNCH_WRAPPER') { $summary.failureCode = $code }
} finally {
    $config = $null; if ($secure) { $secure.Dispose() }
    if (-not $passed -and $operationDir) {
        try {
            # Cancellation is scoped to this operation, including late Guardian creation.
            [IO.File]::WriteAllText((Join-Path $operationDir 'cancel.request'), 'cancel')
            if ($entry -and -not $entry.HasExited) {
                if (-not $entry.WaitForExit(5000)) { $entry.Kill(); $entry.WaitForExit() }
            }
            if ($entry) { $summary.entryExitCode = $entry.ExitCode }
            $link = Get-JCMuseSessionLink $root $operationId
            if ($link) {
                $summary.sessionId = $link.sessionId; $summary.gatewaySessionEvidence = 'CREATED'
                $proc = Get-Process -Id $link.guardianPid -ErrorAction SilentlyContinue
                if ($proc) {
                    [void]$proc.Handle
                    if ($proc.ProcessName -cne 'powershell' -or $proc.StartTime.ToUniversalTime().Ticks.ToString() -cne $link.guardianStartTicks) { throw 'OWNERSHIP_MISMATCH' }
                    $runDir = Join-Path $root $link.sessionId
                    if (Test-Path -LiteralPath $runDir) { Assert-JCMuseProtected $runDir; [IO.File]::WriteAllText((Join-Path $runDir 'stop.request'), 'stop') }
                    if (-not $proc.WaitForExit(2000)) { $proc.Kill(); $proc.WaitForExit() }
                }
                Remove-JCMuseRun $root $link.sessionId
                $stateFile = Join-Path $root 'guardian.json'
                if (Test-Path -LiteralPath $stateFile) {
                    Assert-JCMuseProtected $stateFile
                    $state = [IO.File]::ReadAllText($stateFile) | ConvertFrom-Json
                    if ($state.runId -ceq $link.sessionId -and $state.pid -eq $link.guardianPid -and $state.startTicks -ceq $link.guardianStartTicks) { Remove-Item -LiteralPath $stateFile }
                }
                Read-LinkedProbe
            }
            $summary.cleanup = 'PASS'
        } catch { $summary.cleanup = 'NOT_VERIFIED' }
    }
    if (-not $link) {
        $summary.sessionId = $null; $summary.gatewaySessionEvidence = 'NOT_CREATED'
        $summary.jwtVerification = 'NOT_REACHED'; $summary.jwtFirstRejectionCode = 'NOT_REACHED'; $summary.signatureResult = 'NOT_REACHED'
        $summary.failureStage = 'LOCAL_LAUNCH_WRAPPER'
    }
    if ($timedOut) { $summary.failureStage = 'LOCAL_LAUNCH_WRAPPER'; $summary.failureCode = 'START_ENTRY_TIMEOUT' }
    if ($entry) { $entry.Dispose() }
    $json = $summary | ConvertTo-Json -Compress
    if ($operationDir) { [IO.File]::WriteAllText((Join-Path $operationDir 'result.json'), $json) }
    Write-Output $json
}
if (-not $passed) { exit 1 }
