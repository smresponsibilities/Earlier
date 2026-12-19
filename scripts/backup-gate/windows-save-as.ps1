param(
  [Parameter(Mandatory)][string]$ExpectedBinary,
  [Parameter(Mandatory)][string]$ExpectedFile
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms,UIAutomationClient,UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;
public static class EarlierSaveDialog {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h,uint cmd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h,StringBuilder b,int length);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h,StringBuilder b,int length);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  private delegate bool EnumWindowsProc(IntPtr h,IntPtr l);
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc cb,IntPtr l);
  public static IntPtr[] VisibleWindows() {
    var handles=new List<IntPtr>();
    EnumWindows((h,l) => { if(IsWindowVisible(h)) handles.Add(h); return true; },IntPtr.Zero);
    return handles.ToArray();
  }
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
  return $type.ToString() -ceq '#32770' -and $title.ToString().Trim() -ieq 'Save As'
}
function Test-BrowserChrome($Element,[uint32]$BrowserPid) {
  $walker=[Windows.Automation.TreeWalker]::RawViewWalker
  for ($depth=0; $Element -and $depth -lt 32; $depth++) {
    if ($Element.Current.ProcessId -ne $BrowserPid -or $Element.Current.ControlType -eq [Windows.Automation.ControlType]::Document) { return $false }
    if ($Element.Current.ControlType -eq [Windows.Automation.ControlType]::Window) { return $true }
    $Element=$walker.GetParent($Element)
  }
  return $false
}
if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) {
  @{nativeSaveAs=$false;code='native-window-unavailable'} | ConvertTo-Json -Compress
  exit 1
}
if (Test-Path -LiteralPath $ExpectedFile) { throw 'Disposable fixture download already exists before export.' }
$parent=[EarlierSaveDialog]::GetForegroundWindow()
$ownerPid=Get-WindowProcess $parent
if ($ownerPid -eq 0 -or (Get-Process -Id $ownerPid).Path -ne $ExpectedBinary) { throw 'Exact signed Edge browser did not own foreground before export.' }
[Windows.Forms.SendKeys]::SendWait('{ENTER}')
$deadline=[DateTime]::UtcNow.AddSeconds(12)
$usedBrowserFlyout=$false
$filenameSeen=$false
$saveAsButtonSeen=$false
$ownedNativeDialogSeen=$false
do {
  $dialog=[EarlierSaveDialog]::GetForegroundWindow()
  $ownedDialogs=@([EarlierSaveDialog]::VisibleWindows() | Where-Object { Is-ExpectedSaveDialog $_ $ownerPid })
  $ownedNativeDialogSeen=$ownedNativeDialogSeen -or $ownedDialogs.Count -gt 0
  if ($ownedDialogs.Count -eq 1 -and $dialog -eq $ownedDialogs[0] -and (Is-ExpectedSaveDialog $dialog $ownerPid)) { break }
  if (Test-Path -LiteralPath $ExpectedFile) {
    @{nativeSaveAs=$false;code='auto-saved';flyoutFilename=$filenameSeen;flyoutSaveAs=$saveAsButtonSeen;signedForeground=((Get-WindowProcess $dialog) -eq $ownerPid)} | ConvertTo-Json -Compress
    exit 1
  }
  if (-not $usedBrowserFlyout -and (Get-WindowProcess $dialog) -eq $ownerPid) {
    $filename=[IO.Path]::GetFileName($ExpectedFile)
    $candidateControls=[Collections.Generic.List[Windows.Automation.AutomationElement]]::new()
    $browserWindows=@($dialog)+@([EarlierSaveDialog]::VisibleWindows() | Where-Object { $_ -ne $dialog -and (Get-WindowProcess $_) -eq $ownerPid })
    foreach($hwnd in ($browserWindows | Select-Object -First 12)) {
      try {
        $root=[Windows.Automation.AutomationElement]::FromHandle($hwnd)
        $nodes=$root.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)
        $fixture=@($nodes | Where-Object { $_.Current.Name -like "*$filename*" -and -not $_.Current.IsOffscreen -and (Test-BrowserChrome $_ $ownerPid) })
        $saveAs=@($nodes | Where-Object { $_.Current.Name -match '^Save as(?:\.\.\.|…)?$' -and $_.Current.ControlType -in @([Windows.Automation.ControlType]::Button,[Windows.Automation.ControlType]::MenuItem) -and -not $_.Current.IsOffscreen -and $_.Current.IsEnabled -and (Test-BrowserChrome $_ $ownerPid) })
        $filenameSeen=$filenameSeen -or $fixture.Count -gt 0
        $saveAsButtonSeen=$saveAsButtonSeen -or $saveAs.Count -gt 0
        if($fixture.Count -gt 0 -and $saveAs.Count -eq 1 -and -not ($candidateControls | Where-Object {$_.Equals($saveAs[0])})) {
          $candidateControls.Add($saveAs[0])
        }
      } catch [Windows.Automation.ElementNotAvailableException] { continue }
    }
    if ($candidateControls.Count -eq 1) {
      $target=$candidateControls[0]
      $target.SetFocus()
      $focused=[Windows.Automation.AutomationElement]::FocusedElement
      if (-not $target.Equals($focused) -or -not (Test-BrowserChrome $focused $ownerPid) -or (Get-WindowProcess ([EarlierSaveDialog]::GetForegroundWindow())) -ne $ownerPid) { throw 'Could not verify native browser Save as focus.' }
      $usedBrowserFlyout=$true
      [Windows.Forms.SendKeys]::SendWait('{ENTER}')
    }
  }
  Start-Sleep -Milliseconds 80
} while ([DateTime]::UtcNow -lt $deadline)
if ($ownedDialogs.Count -ne 1 -or $dialog -ne $ownedDialogs[0] -or -not (Is-ExpectedSaveDialog $dialog $ownerPid)) {
  $current=Get-WindowProcess ([EarlierSaveDialog]::GetForegroundWindow())
  $foreground=[EarlierSaveDialog]::GetForegroundWindow()
  $foregroundClass=[Text.StringBuilder]::new(128)
  [void][EarlierSaveDialog]::GetClassName($foreground,$foregroundClass,$foregroundClass.Capacity)
  $foregroundKind=if($foreground -eq [IntPtr]::Zero){'none'}elseif(Is-ExpectedSaveDialog $foreground $ownerPid){'dialog-save-as'}elseif($foregroundClass.ToString() -ceq '#32770'){'dialog-other'}elseif($current -eq $ownerPid){'edge-window'}else{'other'}
  $sameProcessDialogCount=0
  foreach($handle in [EarlierSaveDialog]::VisibleWindows()){
    if ((Get-WindowProcess $handle) -ne $ownerPid) { continue }
    $kind=[Text.StringBuilder]::new(128)
    [void][EarlierSaveDialog]::GetClassName($handle,$kind,$kind.Capacity)
    if($kind.ToString() -ceq '#32770'){$sameProcessDialogCount++}
  }
  @{nativeSaveAs=$false;code='dialog-not-observed';sameProcessDialogCount=$sameProcessDialogCount;foregroundKind=$foregroundKind;flyoutFilename=$filenameSeen;flyoutSaveAs=$saveAsButtonSeen;usedBrowserFlyout=$usedBrowserFlyout;ownedNativeDialogSeen=$ownedNativeDialogSeen;signedForeground=($current -eq $ownerPid)} | ConvertTo-Json -Compress
  exit 1
}
$clock=[Diagnostics.Stopwatch]::StartNew()
do {
  if ([EarlierSaveDialog]::GetForegroundWindow() -ne $dialog -or -not (Is-ExpectedSaveDialog $dialog $ownerPid)) { throw 'Native Save As identity or focus changed during the hold.' }
  if (Test-Path -LiteralPath $ExpectedFile) { throw 'Fixture was written before native Save As confirmation.' }
  Start-Sleep -Milliseconds 60
} while ($clock.ElapsedMilliseconds -lt 2350)
if ([EarlierSaveDialog]::GetForegroundWindow() -ne $dialog -or -not (Is-ExpectedSaveDialog $dialog $ownerPid)) { throw 'Native Save As lost focus before confirm.' }
[Windows.Forms.SendKeys]::SendWait('{ENTER}')
@{nativeSaveAs=$true; heldMs=$clock.ElapsedMilliseconds; browserFlyout=$usedBrowserFlyout} | ConvertTo-Json -Compress
