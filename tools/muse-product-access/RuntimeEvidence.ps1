# This fixed source allowlist must never include settings, DPAPI files or credentials.
$script:JCMuseSourceNames = @('Guardian.ps1','Lifecycle.ps1','WindowsJob.ps1','Diagnostics.ps1','RuntimeEvidence.ps1',
    'Start-JC-Muse-Access.ps1','Stop-JC-Muse-Access.ps1','Status-JC-Muse-Access.ps1','Invoke-JC-Muse-Fixture.ps1',
    'session.mjs','worker.mjs','gateway.mjs','cloudflare.mjs','product-preflight.mjs','fixture.mjs',
    'jwt-verifier.mjs','jwt-diagnostics.mjs','probe-diagnostics.mjs','trust-snapshot.mjs',
    'tunnel-readiness.mjs','diagnostics.mjs','diagnostic-codes.json','../../lib/muse-product-policy.mjs')
function Get-JCMuseSourceManifest {
    @($script:JCMuseSourceNames | ForEach-Object {
        $file=Join-Path $PSScriptRoot $_
        $item=Get-Item -LiteralPath $file
        if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'UNSAFE_SOURCE_PATH'}
        [pscustomobject]@{name=$_;bytes=$item.Length;sha256=(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()}
    })
}
function Get-JCMuseSafeVersion([string]$Executable,[string]$Pattern) {
    $info=New-Object Diagnostics.ProcessStartInfo
    $info.FileName=$Executable; $info.Arguments='--version'
    $info.UseShellExecute=$false; $info.CreateNoWindow=$true
    $info.RedirectStandardOutput=$true; $info.RedirectStandardError=$true
    $p=[Diagnostics.Process]::Start($info)
    try {
        $output=$p.StandardOutput.ReadToEndAsync()
        $discard=$p.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null)
        if(-not $p.WaitForExit(5000)){ $p.Kill(); throw 'VERSION_CHECK_FAILED' }
        if($p.ExitCode -ne 0 -or -not $output.Wait(1000) -or $output.Result.Length -gt 256){throw 'VERSION_CHECK_FAILED'}
        $match=[regex]::Match($output.Result.Trim(),$Pattern)
        if(-not $match.Success){throw 'VERSION_CHECK_FAILED'}
        return $match.Groups[1].Value
    }finally{$p.Dispose()}
}
function Start-JCMuseEvidence([string]$Root,[string]$SessionId,[string]$Node,[string]$Cloudflared) {
    if($SessionId -notmatch '^[a-f0-9-]{36}$'){throw 'INVALID_SESSION_ID'}
    $parent=Join-Path $Root 'evidence'; Protect-JCMuseDirectory $parent
    $dir=Join-Path $parent $SessionId; Protect-JCMuseDirectory $dir
    $head='UNKNOWN'
    try { $value=(& git -C (Join-Path $PSScriptRoot '../..') rev-parse HEAD 2>$null | Out-String).Trim(); if($value -cmatch '^[a-f0-9]{40}$'){$head=$value} }catch{}
    $state=[pscustomobject]@{sessionId=$SessionId;capturedBeforeSessionLaunch=$true;startedUtc=[DateTime]::UtcNow.ToString('o');
        gitHead=$head;nodeVersion=(Get-JCMuseSafeVersion $Node '^(v[0-9]+\.[0-9]+\.[0-9]+)$');
        cloudflaredVersion=(Get-JCMuseSafeVersion $Cloudflared '^cloudflared version ([0-9]+\.[0-9]+\.[0-9]+)(?: .*)?$');
        sourceBefore=@(Get-JCMuseSourceManifest);endedUtc=$null;sourceUnchanged='UNKNOWN';sourceAfter=@();termination='UNKNOWN'}
    [IO.File]::WriteAllText((Join-Path $dir 'runtime-evidence.json'),($state|ConvertTo-Json -Depth 6))
    return $dir
}
function Complete-JCMuseEvidence([string]$Directory,[string]$Result) {
    Assert-JCMuseProtected $Directory
    $file=Join-Path $Directory 'runtime-evidence.json'; Assert-JCMuseProtected $file
    $state=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json
    $state.endedUtc=[DateTime]::UtcNow.ToString('o')
    $state.termination=if($Result -cin @('ERROR','STOPPED')){$Result}else{'UNKNOWN'}
    try {
        $after=@(Get-JCMuseSourceManifest)
        $state.sourceAfter=$after
        $same=($state.sourceBefore.Count -eq $after.Count)
        for($i=0;$i -lt $after.Count -and $same;$i++){
            $same=($state.sourceBefore[$i].name -ceq $after[$i].name -and $state.sourceBefore[$i].sha256 -ceq $after[$i].sha256 -and $state.sourceBefore[$i].bytes -eq $after[$i].bytes)
        }
        $state.sourceUnchanged=if($same){'YES'}else{'NO'}
    }catch{$state.sourceUnchanged='UNKNOWN'}
    [IO.File]::WriteAllText($file,($state|ConvertTo-Json -Depth 6))
}
