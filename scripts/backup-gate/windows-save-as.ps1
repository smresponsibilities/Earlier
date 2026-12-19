param(
  [Parameter(Mandatory)][string]$ExpectedBinary,
  [Parameter(Mandatory)][string]$ExpectedFile
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class EarlierSaveDialog {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h,uint cmd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h,StringBuilder b,int length);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h,StringBuilder b,int length);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
}
'@
function Get-WindowProcess([IntPtr]$Handle) {
  [uint32]$idValue=0
  [void][EarlierSaveDialog]::GetWindowThreadProcessId($Handle,[ref]$idValue)
  return $idValue
}
function Is-ExpectedSaveDialog([IntPtr]$Handle,[uint32]$OwnerPid) {
  if ($Handle -eq [IntPtr]::Zero -or -not [EarlierSaveDialog]::IsWindowVisible($Handle)) { return $false }
  $owner=[EarlierSaveDialog]::GetWindow($Handle,4)
  if ($owner -eq [IntPtr]::Zero -or (Get-WindowProcess $owner) -ne $OwnerPid -or (Get-WindowProcess $Handle) -ne $OwnerPid) { return $false }
  $title=[Text.StringBuilder]::new(256)
  $type=[Text.StringBuilder]::new(128)
  [void][EarlierSaveDialog]::GetWindowText($Handle,$title,$title.Capacity)
  [void][EarlierSaveDialog]::GetClassName($Handle,$type,$type.Capacity)
  return $type.ToString() -ceq '#32770' -and $title.ToString() -ceq 'Save As'
}
if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) { throw 'No interactive Windows desktop.' }
if (Test-Path -LiteralPath $ExpectedFile) { throw 'Disposable fixture download already exists before export.' }
$parent=[EarlierSaveDialog]::GetForegroundWindow()
$ownerPid=Get-WindowProcess $parent
if ($ownerPid -eq 0 -or (Get-Process -Id $ownerPid).Path -ne $ExpectedBinary) { throw 'Exact signed Edge browser did not own foreground before export.' }
[Windows.Forms.SendKeys]::SendWait('{ENTER}')
$deadline=[DateTime]::UtcNow.AddSeconds(9)
do {
  $dialog=[EarlierSaveDialog]::GetForegroundWindow()
  if (Is-ExpectedSaveDialog $dialog $ownerPid) { break }
  Start-Sleep -Milliseconds 50
} while ([DateTime]::UtcNow -lt $deadline)
if (-not (Is-ExpectedSaveDialog $dialog $ownerPid)) { throw 'No visible native Save As dialog owned by the original signed Edge process.' }
$clock=[Diagnostics.Stopwatch]::StartNew()
do {
  if ([EarlierSaveDialog]::GetForegroundWindow() -ne $dialog -or -not (Is-ExpectedSaveDialog $dialog $ownerPid)) { throw 'Native Save As identity or focus changed during the hold.' }
  if (Test-Path -LiteralPath $ExpectedFile) { throw 'Fixture was written before native Save As confirmation.' }
  Start-Sleep -Milliseconds 60
} while ($clock.ElapsedMilliseconds -lt 2350)
if ([EarlierSaveDialog]::GetForegroundWindow() -ne $dialog -or -not (Is-ExpectedSaveDialog $dialog $ownerPid)) { throw 'Native Save As lost focus before confirm.' }
[Windows.Forms.SendKeys]::SendWait('{ENTER}')
@{nativeSaveAs=$true; heldMs=$clock.ElapsedMilliseconds} | ConvertTo-Json -Compress
