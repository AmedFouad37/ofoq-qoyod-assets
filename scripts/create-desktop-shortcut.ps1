$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

[ComImport]
[Guid("00021401-0000-0000-C000-000000000046")]
public class ShellLink {}

[ComImport]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
[Guid("000214F9-0000-0000-C000-000000000046")]
public interface IShellLinkW {
    void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszFile, int cchMaxPath, out IntPtr pfd, int fFlags);
    void GetIDList(out IntPtr ppidl);
    void SetIDList(IntPtr pidl);
    void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszName, int cchMaxName);
    void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);
    void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszDir, int cchMaxPath);
    void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);
    void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszArgs, int cchMaxPath);
    void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);
    void GetHotkey(out short pwHotkey);
    void SetHotkey(short wHotkey);
    void GetShowCmd(out int piShowCmd);
    void SetShowCmd(int iShowCmd);
    void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszIconPath, int cchIconPath, out int piIcon);
    void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);
    void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, int dwReserved);
    void Resolve(IntPtr hwnd, int fFlags);
    void SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);
}

public static class UnicodeShortcut {
    public static void Create(string shortcutPath, string targetPath, string arguments, string workingDir, string iconPath, string description) {
        IShellLinkW link = (IShellLinkW)new ShellLink();
        link.SetPath(targetPath);
        link.SetArguments(arguments);
        link.SetWorkingDirectory(workingDir);
        link.SetIconLocation(iconPath, 0);
        link.SetDescription(description);
        IPersistFile file = (IPersistFile)link;
        file.Save(shortcutPath, false);
    }
}
"@

$shortcutName = [string]([char]0x0623) + [char]0x0641 + [char]0x0642 + ' ' + [char]0x0627 + [char]0x0644 + [char]0x0628 + [char]0x0646 + [char]0x0627 + [char]0x0621 + ' - ' + [char]0x0627 + [char]0x0644 + [char]0x0623 + [char]0x0635 + [char]0x0648 + [char]0x0644 + ' ' + [char]0x0648 + [char]0x0627 + [char]0x0644 + [char]0x0625 + [char]0x0647 + [char]0x0644 + [char]0x0627 + [char]0x0643 + '.lnk'
$shortcutDesc = 'Ofoq Al-Binaa & Al-Emar - Fixed Assets & Depreciation (Qoyod API)'

$projectDir = Split-Path -Parent $PSScriptRoot
$desktopDir = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktopDir $shortcutName
$vbsPath = Join-Path $projectDir 'start-app.vbs'
$icoPath = Join-Path $projectDir 'public\icons\qoyod-app.ico'
$wscriptExe = "$env:SystemRoot\System32\wscript.exe"

[UnicodeShortcut]::Create($shortcutPath, $wscriptExe, "`"$vbsPath`"", $projectDir, $icoPath, $shortcutDesc)

if (Test-Path -LiteralPath $shortcutPath) {
  Write-Output "SHORTCUT_VERIFIED: $shortcutPath"
} else {
  throw "Shortcut was not created at $shortcutPath"
}
