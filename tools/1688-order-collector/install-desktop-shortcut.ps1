[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$title = '"1688 \u5df2\u53d1\u8d27\u8ba2\u5355\u6536\u96c6\u5668"' | ConvertFrom-Json
$shortcutPath = Join-Path 'C:\Users\HP\Desktop' ($title + '.lnk')
$targetPath = 'C:\jc-local-system\tools\1688-order-collector\start-1688-collector.bat'
$workingDirectory = 'C:\jc-local-system\tools\1688-order-collector'
$description = $title

if (-not (Test-Path -LiteralPath $targetPath -PathType Leaf)) {
  throw 'SHORTCUT_TARGET_MISSING'
}
if (-not (Test-Path -LiteralPath $workingDirectory -PathType Container)) {
  throw 'SHORTCUT_WORKING_DIRECTORY_MISSING'
}
if (-not (Test-Path -LiteralPath (Split-Path -Parent $shortcutPath) -PathType Container)) {
  throw 'SHORTCUT_DESKTOP_DIRECTORY_MISSING'
}

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

public static class ShortcutNative
{
    [ComImport]
    [Guid("00021401-0000-0000-C000-000000000046")]
    private class ShellLink
    {
    }

    [ComImport]
    [Guid("000214F9-0000-0000-C000-000000000046")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellLinkW
    {
        void GetPath(IntPtr file, int length, IntPtr findData, uint flags);
        void GetIDList(out IntPtr itemIdList);
        void SetIDList(IntPtr itemIdList);
        void GetDescription(IntPtr name, int length);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string name);
        void GetWorkingDirectory(IntPtr directory, int length);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string directory);
        void GetArguments(IntPtr arguments, int length);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string arguments);
        void GetHotkey(out short hotkey);
        void SetHotkey(short hotkey);
        void GetShowCmd(out int showCommand);
        void SetShowCmd(int showCommand);
        void GetIconLocation(IntPtr iconPath, int length, out int iconIndex);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string iconPath, int iconIndex);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, uint reserved);
        void Resolve(IntPtr window, uint flags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
    }

    public static void Create(
        string shortcutPath,
        string targetPath,
        string workingDirectory,
        string description)
    {
        IShellLinkW link = (IShellLinkW)new ShellLink();
        link.SetPath(targetPath);
        link.SetWorkingDirectory(workingDirectory);
        link.SetDescription(description);
        link.SetShowCmd(1);
        ((IPersistFile)link).Save(shortcutPath, true);
        Marshal.FinalReleaseComObject(link);
    }
}
'@

[ShortcutNative]::Create($shortcutPath, $targetPath, $workingDirectory, $description)

$shell = New-Object -ComObject Shell.Application
$folder = $shell.Namespace((Split-Path -Parent $shortcutPath))
$item = $folder.ParseName((Split-Path -Leaf $shortcutPath))
if ($null -eq $item) {
  throw 'SHORTCUT_VERIFICATION_FAILED'
}
$saved = $item.GetLink
if (
  $saved.Path -ne $targetPath -or
  $saved.WorkingDirectory.TrimEnd('\') -ne $workingDirectory.TrimEnd('\') -or
  $saved.Description -ne $description
) {
  throw 'SHORTCUT_VERIFICATION_FAILED'
}

Write-Output $shortcutPath
