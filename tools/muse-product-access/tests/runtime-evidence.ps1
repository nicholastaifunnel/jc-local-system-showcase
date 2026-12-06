$ErrorActionPreference='Stop'
. "$PSScriptRoot\..\WindowsJob.ps1"
$sandbox=Join-Path ([IO.Path]::GetTempPath()) ('jc-muse-evidence-test-'+[guid]::NewGuid().ToString())
Protect-JCMuseDirectory $sandbox
$tool=Join-Path $sandbox 'tools\muse-product-access'
[void][IO.Directory]::CreateDirectory($tool)
[void][IO.Directory]::CreateDirectory((Join-Path $sandbox 'lib'))
foreach($file in (Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot '..') -File)) {Copy-Item -LiteralPath $file.FullName -Destination $tool}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot '../../../lib/muse-product-policy.mjs') -Destination (Join-Path $sandbox 'lib\muse-product-policy.mjs')
. (Join-Path $tool 'RuntimeEvidence.ps1')
$root=Join-Path $sandbox 'private';Protect-JCMuseDirectory $root
$dir=Start-JCMuseEvidence $root ([guid]::NewGuid().ToString()) (Get-Command node.exe).Source (Get-Command cloudflared.exe).Source
$file=Join-Path $dir 'runtime-evidence.json'
$start=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json
if($start.sourceUnchanged -ne 'UNKNOWN' -or $null -ne $start.endedUtc){throw 'INCOMPLETE_RUN_FABRICATED_COMPLETION'}
[IO.File]::AppendAllText((Join-Path $tool 'fixture.mjs'),"`n// SYNTHETIC source change for offline hash test`n")
Complete-JCMuseEvidence $dir 'STOPPED'
$end=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json
if($end.sourceUnchanged -ne 'NO' -or $null -eq $end.endedUtc){throw 'SOURCE_CHANGE_NOT_DETECTED'}
Assert-JCMuseProtected $file
if(($end|ConvertTo-Json -Depth 6) -match 'SYNTHETIC|cfClientSecret|TunnelSecret|Authorization'){throw 'UNSAFE_EVIDENCE_CONTENT'}
Write-Output 'PASS: pre-launch manifest, UNKNOWN before completion, changed source detected, versions restricted, ACL verified; copied synthetic workspace only.'
