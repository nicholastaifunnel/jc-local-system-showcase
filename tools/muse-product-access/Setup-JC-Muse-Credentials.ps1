param([Parameter(Mandatory=$true)][string]$SettingsFile)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\WindowsJob.ps1"
$root = Get-JCMuseRoot
if (Get-JCMuseGuardian $root) { throw 'STOP_SESSION_BEFORE_SETUP' }
$settings = Get-Content -LiteralPath $SettingsFile -Raw | ConvertFrom-Json
if ($settings.mode -notin @('fixture','production')) { throw 'INVALID_MODE' }
$approval = if ($settings.mode -eq 'fixture') { 'APPROVED_SYNTHETIC_EXTERNAL_CONNECTION' } else { 'APPROVED_FIRST_EXTERNAL_CONNECTION' }
if ((Read-Host "Only after explicit approval for mode $($settings.mode): type $approval") -cne $approval) { throw 'APPROVAL_REQUIRED' }
$values = @{ approval=$approval; mode=$settings.mode }
$values.serviceTokenHeader = $settings.serviceTokenHeader
foreach ($name in @('accountId','zoneId','appId','audience','teamName','tunnelId','serviceTokenId')) { $values[$name] = $settings.$name }
foreach ($name in @('gatewayKey','internalToken','cfApiToken','cfClientId','cfClientSecret','tunnelCredentials')) {
    if ($name -eq 'internalToken' -and $settings.mode -eq 'fixture') {
        $bytes = New-Object byte[] 32; $rng = [Security.Cryptography.RandomNumberGenerator]::Create(); $rng.GetBytes($bytes); $rng.Dispose()
        $values[$name] = [Convert]::ToBase64String($bytes); continue
    }
    $secure = Read-Host "$name (hidden; tunnelCredentials is the complete dedicated Named Tunnel JSON)" -AsSecureString
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try {
        $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
        if ($name -eq 'tunnelCredentials') { $values[$name] = $plain | ConvertFrom-Json } else { $values[$name] = $plain }
    } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr); $secure.Dispose(); $plain = $null }
}
Protect-JCMuseDirectory $root
$file = Join-Path $root 'credentials.xml'
if (Test-Path -LiteralPath $file) { Assert-JCMuseProtected $file }
$protected = ConvertTo-SecureString ($values | ConvertTo-Json -Depth 10 -Compress) -AsPlainText -Force
$protected | Export-Clixml -LiteralPath $file
$protected.Dispose(); $values.Clear()
Write-Host 'Saved using current-user Windows DPAPI and restrictive ACL. No connection started.'
