Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not ('JCMuseJob' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public sealed class JCMuseJob : IDisposable {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attrs, string name);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int cls, ref Limits info, uint size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
    [StructLayout(LayoutKind.Sequential)] struct Basic { public long PerProcess, PerJob; public uint Flags; public UIntPtr Min, Max; public uint Active; public UIntPtr Affinity; public uint Priority, Scheduling; }
    [StructLayout(LayoutKind.Sequential)] struct IO { public ulong ReadOp, WriteOp, OtherOp, ReadBytes, WriteBytes, OtherBytes; }
    [StructLayout(LayoutKind.Sequential)] struct Limits { public Basic Basic; public IO IO; public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob; }
    IntPtr handle;
    public JCMuseJob() {
        handle = CreateJobObject(IntPtr.Zero, null);
        if (handle == IntPtr.Zero) throw new Win32Exception();
        var limits = new Limits(); limits.Basic.Flags = 0x2000; // KILL_ON_JOB_CLOSE; no breakaway
        if (!SetInformationJobObject(handle, 9, ref limits, (uint)Marshal.SizeOf(typeof(Limits)))) { Dispose(); throw new Win32Exception(); }
    }
    public void Assign(System.Diagnostics.Process process) { if (!AssignProcessToJobObject(handle, process.Handle)) throw new Win32Exception(); }
    public void Dispose() { if (handle != IntPtr.Zero) { CloseHandle(handle); handle = IntPtr.Zero; } }
}
'@
}

function Get-JCMuseRoot { Join-Path $env:LOCALAPPDATA 'JC Local System\muse-product-access' }
function Protect-JCMuseDirectory([string]$Path) {
    if (Test-Path -LiteralPath $Path) {
        if ((Get-Item -LiteralPath $Path).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'REPARSE_DIRECTORY_REJECTED' }
    } else { [void][IO.Directory]::CreateDirectory($Path) }
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = New-Object Security.AccessControl.DirectorySecurity
    $acl.SetOwner($sid)
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($identity in @($sid, (New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))) {
        $rule = New-Object Security.AccessControl.FileSystemAccessRule($identity, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
        $acl.AddAccessRule($rule)
    }
    # Persist only this DACL/owner, not a PowerShell provider's audit/SACL sections.
    [IO.Directory]::SetAccessControl($Path, $acl)
}
function Assert-JCMuseProtected([string]$Path) {
    $item = Get-Item -LiteralPath $Path
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'REPARSE_PATH_REJECTED' }
    $allowed = @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-18')
    $acl = Get-Acl -LiteralPath $Path
    foreach ($rule in $acl.Access) {
        if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -notin $allowed) { throw 'INSECURE_LOCAL_PERMISSIONS' }
    }
}
function Get-JCMuseGuardian([string]$Root) {
    $stateFile = Join-Path $Root 'guardian.json'
    if (-not (Test-Path -LiteralPath $stateFile)) { return $null }
    Assert-JCMuseProtected $Root
    Assert-JCMuseProtected $stateFile
    $state = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
    $proc = Get-Process -Id $state.pid -ErrorAction SilentlyContinue
    if ($proc) {
        try {
            [void]$proc.Handle
            if ($proc.StartTime.ToUniversalTime().Ticks.ToString() -eq $state.startTicks -and $proc.ProcessName -eq 'powershell') { return $proc }
        } catch { return $null }
    }
    return $null
}
function Remove-JCMuseRun([string]$Root, [string]$RunId) {
    if ($RunId -notmatch '^[a-f0-9-]{36}$') { throw 'INVALID_STATE' }
    $runDir = Join-Path $Root $RunId
    if (Test-Path -LiteralPath $runDir) {
        Assert-JCMuseProtected $runDir
        foreach ($name in @('tunnel-credentials.json', 'tunnel-config.json', 'session.json', 'stop.request')) {
            $file = Join-Path $runDir $name
            if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
        }
        [IO.Directory]::Delete($runDir, $false)
    }
}
