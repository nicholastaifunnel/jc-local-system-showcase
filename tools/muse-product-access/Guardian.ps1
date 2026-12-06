param([string]$OperationId)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\WindowsJob.ps1"
. "$PSScriptRoot\Lifecycle.ps1"
. "$PSScriptRoot\Diagnostics.ps1"
. "$PSScriptRoot\RuntimeEvidence.ps1"
$root = Get-JCMuseRoot
$job = $null; $child = $null; $lease = $null; $runDir = $null
$result = 'ERROR'
$failure = 'GUARDIAN_INIT:GUARDIAN_INITIALIZATION_FAILED'; $errTask = $null
$evidenceDir = $null
$sessionLinked = $false
try {
    Assert-JCMuseProtected $root
    $operationDir = Get-JCMuseOperationDirectory $root $OperationId
    $lease = [IO.File]::Open((Join-Path $root 'session.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    if (Test-Path -LiteralPath (Join-Path $operationDir 'cancel.request')) { throw 'OPERATION_CANCELLED' }
    Clear-JCMuseFailure $root
    $secretFile = Join-Path $root 'credentials.xml'
    Assert-JCMuseProtected $secretFile
    $secure = Import-Clixml -LiteralPath $secretFile
    if ($secure -isnot [Security.SecureString]) { throw 'INVALID_LOCAL_CREDENTIALS' }
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $config = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) | ConvertFrom-Json }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
    $runDir = Join-Path $root ([guid]::NewGuid().ToString())
    Protect-JCMuseDirectory $runDir
    Write-JCMuseSessionLink $root $OperationId (Split-Path $runDir -Leaf)
    $sessionLinked = $true
    $node = (Get-Command node.exe -ErrorAction Stop).Source
    $cloudflared = (Get-Command cloudflared.exe -ErrorAction Stop).Source
    $evidenceDir = Start-JCMuseEvidence $root (Split-Path $runDir -Leaf) $node $cloudflared
    [IO.File]::WriteAllText((Join-Path $evidenceDir 'operation-link.json'), (@{operationId=$OperationId;sessionId=(Split-Path $runDir -Leaf)} | ConvertTo-Json -Compress))
    if (Test-Path -LiteralPath (Join-Path $operationDir 'cancel.request')) { throw 'OPERATION_CANCELLED' }
    $job = New-Object JCMuseJob
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = $node
    $info.Arguments = '"' + (Join-Path $PSScriptRoot 'session.mjs') + '"'
    $info.UseShellExecute = $false; $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true; $info.RedirectStandardOutput = $true; $info.RedirectStandardError = $true
    $child = [Diagnostics.Process]::Start($info)
    # No child work can occur until stdin EOF, after membership is secured.
    $job.Assign($child)
    $outTask = $child.StandardOutput.BaseStream.CopyToAsync([IO.Stream]::Null)
    $errTask = [JCMuseDiagnosticReader]::ReadAsync($child.StandardError)
    $self = Get-Process -Id $PID
    @{ pid=$PID; startTicks=$self.StartTime.ToUniversalTime().Ticks.ToString(); runId=(Split-Path $runDir -Leaf) } |
        ConvertTo-Json | Set-Content -LiteralPath (Join-Path $root 'guardian.json') -Encoding UTF8
    $child.StandardInput.Write((@{ config=$config; runtimeDir=$runDir; cloudflared=$cloudflared; evidenceDir=$evidenceDir } | ConvertTo-Json -Depth 12 -Compress))
    $child.StandardInput.Close(); $config = $null; $secure.Dispose()
    $failure = 'SUPERVISION:SESSION_SUPERVISION_FAILED'
    $result = Wait-JCMuseSession $child $runDir ([ref]$failure)
    if ($result -eq 'ERROR' -and $child.HasExited -and $errTask.Wait(1000)) {
        $safe = ConvertTo-JCMuseFailure $errTask.Result
        if ($safe) { $failure = $safe.stage + ':' + $safe.code }
    }
} catch {
    # Never print exceptions: they can contain credential JSON.
} finally {
    try {
        if ($job) { $job.Dispose() }
        if ($child -and -not $child.HasExited) { $child.Kill() }
        if ($runDir) { Remove-JCMuseRun $root (Split-Path $runDir -Leaf) }
    } catch {
        if ($result -ne 'ERROR') { $failure = 'GUARDIAN_CLEANUP:GUARDIAN_CLEANUP_FAILED' }
        $result = 'ERROR'
    } finally {
        try {
            if ($lease) {
                if ($evidenceDir) { Complete-JCMuseEvidence $evidenceDir $result }
                if ($result -eq 'ERROR' -and $sessionLinked) { Write-JCMuseOperationFailure $root $OperationId (Split-Path $runDir -Leaf) $failure }
                if ($result -eq 'ERROR') { Write-JCMuseFailure $root $failure }
                [IO.File]::WriteAllText((Join-Path $root 'last-result.txt'), $result)
                $state = Join-Path $root 'guardian.json'
                if (Test-Path -LiteralPath $state) { Remove-Item -LiteralPath $state -Force }
            }
        } catch { } # Never emit raw exceptions, including diagnostic I/O errors.
        finally { if ($lease) { $lease.Dispose() } }
    }
}
