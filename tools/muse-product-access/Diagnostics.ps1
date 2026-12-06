# Only a complete, bounded, allowlisted stage/code pair may cross the log boundary.
$script:JCMuseDiagnosticCodes = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'diagnostic-codes.json') -Raw | ConvertFrom-Json
function ConvertTo-JCMuseFailure([string]$Text) {
    if (-not $Text -or $Text.Length -gt 160) { return $null }
    $parts = $Text.TrimEnd("`r", "`n").Split(':')
    if ($parts.Count -ne 2) { return $null }
    $entry = $script:JCMuseDiagnosticCodes.PSObject.Properties[$parts[0]]
    if ($entry -and $entry.Value -ccontains $parts[1] -and $entry.Name -ceq $parts[0]) {
        return [pscustomobject]@{ stage=$parts[0]; code=$parts[1] }
    }
    return $null
}
function Write-JCMuseFailure([string]$Root, [string]$Text) {
    $failure = ConvertTo-JCMuseFailure $Text
    if (-not $failure) { throw 'INVALID_DIAGNOSTIC' }
    Assert-JCMuseProtected $Root
    $file = Join-Path $Root 'last-failure.json'
    if (Test-Path -LiteralPath $file) { Assert-JCMuseProtected $file }
    [IO.File]::WriteAllText($file, ($failure | ConvertTo-Json -Compress))
}
function Get-JCMuseFailureText([string]$Root) {
    try {
        Assert-JCMuseProtected $Root
        $file = Join-Path $Root 'last-failure.json'
        Assert-JCMuseProtected $file
        if ((Get-Item -LiteralPath $file).Length -gt 256) { return $null }
        $saved = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
        $failure = ConvertTo-JCMuseFailure ($saved.stage + ':' + $saved.code)
        if ($failure) { return ($failure.stage + ':' + $failure.code) }
    } catch { }
    return $null
}
function Clear-JCMuseFailure([string]$Root) {
    Assert-JCMuseProtected $Root
    foreach ($name in @('last-failure.json','last-result.txt','last-probe.json')) {
        $file = Join-Path $Root $name
        if (Test-Path -LiteralPath $file) { Assert-JCMuseProtected $file; Remove-Item -LiteralPath $file }
    }
}

# An operation is allocated before Start. Only Guardian may bind its session.
# Shared last-* files are compatibility views, never correlation evidence.
function Get-JCMuseOperationDirectory([string]$Root, [string]$OperationId) {
    if ($OperationId -cnotmatch '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') { throw 'INVALID_OPERATION' }
    Assert-JCMuseProtected $Root
    $parent = Join-Path $Root 'operations'; Assert-JCMuseProtected $parent
    $dir = Join-Path $parent $OperationId; Assert-JCMuseProtected $dir
    $file = Join-Path $dir 'operation.json'; Assert-JCMuseProtected $file
    $record = [IO.File]::ReadAllText($file) | ConvertFrom-Json
    if ($record.operationId -cne $OperationId) { throw 'INVALID_OPERATION' }
    return $dir
}
function New-JCMuseOperation([string]$Root, [string]$WrapperHash = '') {
    if (Test-Path -LiteralPath $Root) { Assert-JCMuseProtected $Root } else { Protect-JCMuseDirectory $Root }
    $parent = Join-Path $Root 'operations'
    if (Test-Path -LiteralPath $parent) { Assert-JCMuseProtected $parent } else { Protect-JCMuseDirectory $parent }
    $id = [guid]::NewGuid().ToString(); $dir = Join-Path $parent $id
    Protect-JCMuseDirectory $dir
    $record = @{operationId=$id; createdUtc=[DateTime]::UtcNow.ToString('o'); wrapperSha256=$WrapperHash; powershellVersion=$PSVersionTable.PSVersion.ToString()}
    [IO.File]::WriteAllText((Join-Path $dir 'operation.json'), ($record | ConvertTo-Json -Compress))
    # Preserve previous safe diagnostics before the existing Guardian clears its views.
    $history = Join-Path $dir 'history'; Protect-JCMuseDirectory $history
    foreach ($name in @('last-failure.json','last-probe.json','last-result.txt')) {
        $file = Join-Path $Root $name
        if (Test-Path -LiteralPath $file) { Assert-JCMuseProtected $file; Copy-Item -LiteralPath $file -Destination (Join-Path $history $name) }
    }
    return $id
}
function Write-JCMuseSessionLink([string]$Root, [string]$OperationId, [string]$SessionId) {
    $dir = Get-JCMuseOperationDirectory $Root $OperationId
    if ($SessionId -cnotmatch '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') { throw 'INVALID_SESSION' }
    $self = Get-Process -Id $PID
    $record = @{operationId=$OperationId;sessionId=$SessionId;guardianPid=$PID;guardianStartTicks=$self.StartTime.ToUniversalTime().Ticks.ToString()}
    $temp = Join-Path $dir 'session-link.pending'
    [IO.File]::WriteAllText($temp, ($record | ConvertTo-Json -Compress))
    [IO.File]::Move($temp, (Join-Path $dir 'session-link.json'))
}
function Get-JCMuseSessionLink([string]$Root, [string]$OperationId) {
    $dir = Get-JCMuseOperationDirectory $Root $OperationId
    $file = Join-Path $dir 'session-link.json'
    if (-not (Test-Path -LiteralPath $file)) { return $null }
    Assert-JCMuseProtected $file
    $link = [IO.File]::ReadAllText($file) | ConvertFrom-Json
    if ($link.operationId -cne $OperationId -or $link.sessionId -cnotmatch '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' -or
        $link.guardianPid -isnot [int] -or $link.guardianPid -le 0 -or $link.guardianStartTicks -cnotmatch '^[0-9]+$') { throw 'INVALID_SESSION_LINK' }
    return $link
}
function Write-JCMuseOperationFailure([string]$Root, [string]$OperationId, [string]$SessionId, [string]$Text) {
    $safe = ConvertTo-JCMuseFailure $Text
    $link = Get-JCMuseSessionLink $Root $OperationId
    if (-not $safe -or -not $link -or $link.sessionId -cne $SessionId) { throw 'INVALID_OPERATION_FAILURE' }
    $record = @{operationId=$OperationId;sessionId=$SessionId;stage=$safe.stage;code=$safe.code}
    $dir = Get-JCMuseOperationDirectory $Root $OperationId
    $temp = Join-Path $dir 'failure.pending'
    [IO.File]::WriteAllText($temp, ($record | ConvertTo-Json -Compress))
    [IO.File]::Move($temp, (Join-Path $dir 'failure.json'))
}
function Get-JCMuseOperationFailure([string]$Root, [string]$OperationId) {
    $link = Get-JCMuseSessionLink $Root $OperationId
    if (-not $link) { return $null }
    $dir = Get-JCMuseOperationDirectory $Root $OperationId
    $file = Join-Path $dir 'failure.json'
    if (-not (Test-Path -LiteralPath $file)) { return $null }
    Assert-JCMuseProtected $file
    if ((Get-Item -LiteralPath $file).Length -gt 512) { throw 'INVALID_OPERATION_FAILURE' }
    $saved = [IO.File]::ReadAllText($file) | ConvertFrom-Json
    if ($saved.operationId -cne $OperationId -or $saved.sessionId -cne $link.sessionId) { throw 'INVALID_OPERATION_FAILURE' }
    $safe = ConvertTo-JCMuseFailure ($saved.stage + ':' + $saved.code)
    if (-not $safe) { throw 'INVALID_OPERATION_FAILURE' }
    return $safe
}
if (-not ('JCMuseDiagnosticReader' -as [type])) {
    Add-Type -TypeDefinition @'
using System.IO;
using System.Text;
using System.Threading.Tasks;
public static class JCMuseDiagnosticReader {
    public static async Task<string> ReadAsync(StreamReader reader) {
        var value = new StringBuilder(); var buffer = new char[256]; bool overflow = false; int count;
        while ((count = await reader.ReadAsync(buffer, 0, buffer.Length)) > 0) {
            if (!overflow && value.Length + count <= 160) value.Append(buffer, 0, count);
            else { overflow = true; value.Clear(); }
        }
        return overflow ? "" : value.ToString();
    }
}
'@
}
