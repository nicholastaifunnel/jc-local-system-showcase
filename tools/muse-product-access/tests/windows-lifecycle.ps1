Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\..\WindowsJob.ps1"
$oldAppData = $env:LOCALAPPDATA
$testRoot = Join-Path ([IO.Path]::GetTempPath()) ('jc-muse-test-' + [guid]::NewGuid().ToString())
[void][IO.Directory]::CreateDirectory($testRoot)
$env:LOCALAPPDATA = $testRoot
$guardian = $null; $sentinel = $null
try {
    # A separate process stands in for JC/other cloudflared and must survive all stops.
    $sentinel = Start-Process node.exe -ArgumentList @('-e','"setInterval(()=>{},1000)"') -WindowStyle Hidden -PassThru
    & powershell.exe -NoProfile -File "$PSScriptRoot\..\Start-JC-Muse-Access.ps1"
    if ($LASTEXITCODE -ne 1) { throw 'Unconfigured Start did not fail closed' }
    & powershell.exe -NoProfile -File "$PSScriptRoot\..\Status-JC-Muse-Access.ps1"
    if ($LASTEXITCODE -ne 0) { throw 'Status failed' }
    & powershell.exe -NoProfile -File "$PSScriptRoot\..\Stop-JC-Muse-Access.ps1"
    if ($LASTEXITCODE -ne 0) { throw 'Idempotent Stop failed' }
    foreach ($mode in @('manual','supervisor-fault','stale-heartbeat','crash')) {
        $root = Get-JCMuseRoot
        $pidFile = Join-Path $root 'fixture-pids.json'
        if (Test-Path -LiteralPath $pidFile) { Remove-Item -LiteralPath $pidFile }
        $guardian = Start-Process powershell.exe -ArgumentList @('-NoProfile','-File',('"' + (Join-Path $PSScriptRoot 'job-guardian.ps1') + '"'),'-Scenario', $mode) -WindowStyle Hidden -PassThru -RedirectStandardError (Join-Path $testRoot "$mode-error.txt")
        $ready = $false
        for ($i=0; $i -lt 100; $i++) {
            if ((Test-Path -LiteralPath $pidFile) -and (Test-Path -LiteralPath (Join-Path $root 'guardian.json'))) { $ready=$true; break }
            if ($guardian.HasExited) { throw ("Fixture guardian exited: $mode " + (Get-Content -LiteralPath (Join-Path $testRoot "$mode-error.txt") -Raw)) }
            Start-Sleep -Milliseconds 100
        }
        if (-not $ready) { throw 'Fixture guardian not ready' }
        $ids = Get-Content -LiteralPath $pidFile -Raw | ConvertFrom-Json
        foreach ($id in @($ids.parent,$ids.child)) { if (-not (Get-Process -Id $id -ErrorAction SilentlyContinue)) { throw 'Fixture child not alive' } }
        if ($mode -eq 'manual') {
            & powershell.exe -NoProfile -File "$PSScriptRoot\..\Status-JC-Muse-Access.ps1"
            if ($LASTEXITCODE -ne 0) { throw 'Session older than 3 hours was not READY' }
            & powershell.exe -NoProfile -File "$PSScriptRoot\..\Stop-JC-Muse-Access.ps1"
            if ($LASTEXITCODE -ne 0) { throw 'Manual Stop failed' }
        } elseif ($mode -eq 'crash') { $guardian.Kill() }
        if (-not $guardian.WaitForExit(10000)) { throw "Guardian failed to stop: $mode" }
        Start-Sleep -Milliseconds 200
        foreach ($id in @($ids.parent,$ids.child)) { if (Get-Process -Id $id -ErrorAction SilentlyContinue) { throw "Owned process survived: $mode" } }
        if ($sentinel.HasExited) { throw 'Unrelated process was terminated' }
        $expected = if ($mode -eq 'manual') { 0 } else { 1 }
        & powershell.exe -NoProfile -File "$PSScriptRoot\..\Status-JC-Muse-Access.ps1"
        if ($LASTEXITCODE -ne $expected) { throw "Incorrect terminal status: $mode" }
        & powershell.exe -NoProfile -File "$PSScriptRoot\..\Stop-JC-Muse-Access.ps1"
        Write-Host "PASS: $mode terminates owned descendants only; cleanup and no restart verified."
    }
    # DPAPI round-trip and restrictive ACL use only synthetic data.
    $root = Get-JCMuseRoot; Assert-JCMuseProtected $root
    $file = Join-Path $root 'fixture-secret.xml'
    (ConvertTo-SecureString 'SYNTHETIC_ONLY' -AsPlainText -Force) | Export-Clixml -LiteralPath $file
    Assert-JCMuseProtected $file
    if ((Get-Content -LiteralPath $file -Raw).Contains('SYNTHETIC_ONLY')) { throw 'Plaintext credential leaked' }
    $secure = Import-Clixml -LiteralPath $file
    if ($secure -isnot [Security.SecureString]) { throw 'DPAPI read failed' }
    Write-Host 'PASS: DPAPI storage, restricted ACL, Start/Stop/Status, Windows Job lifecycle.'
    # A fresh process (as after login/reboot) only reports STOPPED, never launches anything.
    & powershell.exe -NoProfile -File "$PSScriptRoot\..\Status-JC-Muse-Access.ps1"
    if ($LASTEXITCODE -ne 0 -or (Get-JCMuseGuardian $root)) { throw 'Unexpected automatic restart' }
    $runtimeFiles = Get-ChildItem -LiteralPath "$PSScriptRoot\.." -File | Where-Object { $_.Extension -in '.ps1','.mjs' }
    foreach ($file in $runtimeFiles) {
        if ((Get-Content -LiteralPath $file.FullName -Raw) -match '(?i)Register-ScheduledTask|schtasks\s+/create|New-Service|service\s+install|CurrentVersion\\Run') { throw 'Autostart registration found' }
    }
    Write-Host 'PASS: no startup registration or recovery launch; reboot itself was not performed.'
} finally {
    if ($guardian -and -not $guardian.HasExited) { $guardian.Kill() }
    if ($sentinel -and -not $sentinel.HasExited) { $sentinel.Kill() }
    $env:LOCALAPPDATA = $oldAppData
    # Test evidence stays in its unique TEMP directory; no recursive cleanup.
}
