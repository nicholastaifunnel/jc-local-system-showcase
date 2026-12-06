param([string]$Scenario = 'manual')
. "$PSScriptRoot\..\WindowsJob.ps1"
. "$PSScriptRoot\..\Lifecycle.ps1"
$root = Get-JCMuseRoot
Protect-JCMuseDirectory $root
$runId = [guid]::NewGuid().ToString(); $runDir = Join-Path $root $runId
Protect-JCMuseDirectory $runDir
$job = New-Object JCMuseJob
$child = $null
$result = 'ERROR'
try {
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = (Get-Command node.exe).Source
    $info.Arguments = '"' + (Join-Path $PSScriptRoot 'job-child.mjs') + '"'
    $info.UseShellExecute = $false; $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true; $info.RedirectStandardOutput = $true
    $child = [Diagnostics.Process]::Start($info)
    $job.Assign($child); $child.StandardInput.Close()
    $ids = $child.StandardOutput.ReadLine() | ConvertFrom-Json
    $ids | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $root 'fixture-pids.json')
    $self = Get-Process -Id $PID
    @{ pid=$PID; startTicks=$self.StartTime.ToUniversalTime().Ticks.ToString(); runId=$runId } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $root 'guardian.json')
    @{ status='READY'; startedAt=([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-10800001);
        checkedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); gatewayPid=$ids.parent; tunnelPid=$ids.child } |
        ConvertTo-Json | Set-Content -LiteralPath (Join-Path $runDir 'session.json')
    if ($Scenario -eq 'supervisor-fault') { Start-Sleep -Seconds 2; $child.Kill() }
    if ($Scenario -eq 'stale-heartbeat') {
        Start-Sleep -Seconds 2
        @{ status='READY'; checkedAt=([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-60001) } |
            ConvertTo-Json | Set-Content -LiteralPath (Join-Path $runDir 'session.json')
    }
    $result = Wait-JCMuseSession $child $runDir
} finally {
    $job.Dispose()
    [IO.File]::WriteAllText((Join-Path $root 'last-result.txt'), $result)
    Remove-JCMuseRun $root $runId
    Remove-Item -LiteralPath (Join-Path $root 'guardian.json') -ErrorAction SilentlyContinue
}
