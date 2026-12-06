$ErrorActionPreference='Stop'
. "$PSScriptRoot\..\WindowsJob.ps1"
. "$PSScriptRoot\..\Diagnostics.ps1"
$root=Join-Path ([IO.Path]::GetTempPath()) ('jc-muse-diagnostics-'+[guid]::NewGuid().ToString())
Protect-JCMuseDirectory $root
foreach($bad in @('SYNTHETIC_SECRET_CANARY','AUTH_PROBE:UNKNOWN_CODE','AUTH_PROBE:LAYERED_AUTH_PROBE_FAILED extra',"AUTH_PROBE:LAYERED_AUTH_PROBE_FAILED`nSYNTHETIC_SECRET_CANARY",'auth_probe:LAYERED_AUTH_PROBE_FAILED')) {
 if(ConvertTo-JCMuseFailure $bad){throw 'UNSAFE_DIAGNOSTIC_ACCEPTED'}
}
Write-JCMuseFailure $root 'AUTH_PROBE:LAYERED_AUTH_PROBE_FAILED'
Assert-JCMuseProtected (Join-Path $root 'last-failure.json')
if((Get-JCMuseFailureText $root) -cne 'AUTH_PROBE:LAYERED_AUTH_PROBE_FAILED'){throw 'ROUNDTRIP_FAILED'}
[IO.File]::WriteAllText((Join-Path $root 'last-failure.json'),'{"stage":"AUTH_PROBE","code":"SYNTHETIC_SECRET_CANARY"}')
if(Get-JCMuseFailureText $root){throw 'UNSAFE_SAVED_DIAGNOSTIC_ACCEPTED'}
foreach($value in @("AUTH_PROBE:LAYERED_AUTH_PROBE_FAILED`n",('SYNTHETIC_SECRET_CANARY'*10000))) {
 $bytes=[Text.Encoding]::UTF8.GetBytes($value)
 $stream=New-Object IO.MemoryStream(,$bytes)
 $reader=New-Object IO.StreamReader($stream)
 try {
  $task=[JCMuseDiagnosticReader]::ReadAsync($reader);$task.Wait()
  if($value.Length -gt 160 -and $task.Result -ne ''){throw 'UNBOUNDED_CAPTURE'}
  if($value.Length -le 160 -and -not (ConvertTo-JCMuseFailure $task.Result)){throw 'SAFE_CAPTURE_LOST'}
 }finally{$reader.Dispose();$stream.Dispose()}
}
[IO.File]::WriteAllText((Join-Path $root 'last-result.txt'),'ERROR')
Clear-JCMuseFailure $root
if((Test-Path (Join-Path $root 'last-failure.json')) -or (Test-Path (Join-Path $root 'last-result.txt'))){throw 'STALE_FAILURE_RETAINED'}
Write-Host 'PASS: strict diagnostic allowlist, bounded capture, ACL storage, forged-code rejection, stale-state clearing.'
