param(
  [Parameter(Mandatory)][string]$ExpectedBinary,
  [Parameter(Mandatory)][string]$ExpectedFile,
  [Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$ExpectedPid,
  [Parameter(Mandatory)][ValidateSet('Edge','Chrome')][string]$Browser,
  [switch]$WaitForReadySignal
)
$ErrorActionPreference = 'Stop'
trap {
  # Never print titles, process paths, filenames, exception fragments or UIA names.
  @{nativeSaveAs=$false;code='native-helper-error';browser=$Browser} | ConvertTo-Json -Compress
  exit 1
}
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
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
  [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr h,uint flags);
  [DllImport("user32.dll")] private static extern bool GetGUIThreadInfo(uint id,ref GuiThreadInfo info);
  [DllImport("user32.dll")] private static extern uint SendInput(uint n,Input[] inputs,int cbSize);
  [StructLayout(LayoutKind.Sequential)] private struct Rect { public int left,top,right,bottom; }
  [StructLayout(LayoutKind.Sequential)] private struct GuiThreadInfo {
    public uint cbSize,flags;
    public IntPtr active,focus,capture,menuOwner,moveSize,caret;
    public Rect caretRect;
  }
  [StructLayout(LayoutKind.Sequential)] private struct Keyboard { public ushort vk,scan; public uint flags,time; public UIntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] private struct Mouse { public int dx,dy; public uint data,flags,time; public UIntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] private struct InputUnion {
    [FieldOffset(0)] public Keyboard keyboard;
    [FieldOffset(0)] public Mouse mouse;
  }
  [StructLayout(LayoutKind.Sequential)] private struct Input { public uint kind; public InputUnion value; }
  public static bool HasGuiFocus(IntPtr window) {
    if (window==IntPtr.Zero || GetForegroundWindow()!=window) return false;
    uint ignored;
    uint id=GetWindowThreadProcessId(window,out ignored);
    var info=new GuiThreadInfo{cbSize=(uint)Marshal.SizeOf(typeof(GuiThreadInfo))};
    return id!=0 && GetGUIThreadInfo(id,ref info) && info.focus!=IntPtr.Zero
      && GetAncestor(info.focus,2)==window && GetAncestor(info.active,2)==window;
  }
  public static bool OwnsHwndRoot(IntPtr window,IntPtr child) {
    return window!=IntPtr.Zero && child!=IntPtr.Zero && GetAncestor(child,2)==window;
  }
  public static bool SendEnter(IntPtr window) {
    if (!HasGuiFocus(window)) return false;
    var events=new Input[2];
    events[0].kind=events[1].kind=1;
    events[0].value.keyboard=new Keyboard{scan=0x1c,flags=0x0008};
    events[1].value.keyboard=new Keyboard{scan=0x1c,flags=0x0008|0x0002};
    return SendInput(2,events,Marshal.SizeOf(typeof(Input)))==2;
  }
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
function Test-OwnerChain([IntPtr]$Handle,[uint32]$BrowserPid) {
  $visit=[Collections.Generic.HashSet[IntPtr]]::new()
  for ($i=0;$i -lt 16;$i++){
    $Handle=[EarlierSaveDialog]::GetWindow($Handle,4)
    if($Handle -eq [IntPtr]::Zero -or -not $visit.Add($Handle)){return $false}
    if((Get-WindowProcess $Handle) -eq $BrowserPid){return $true}
  }
  return $false
}
function Get-NativeWindowFacts([uint32]$BrowserPid) {
  $dialogCount=0
  $sameProcessDialogCount=0
  $nativeDialogs=[Collections.Generic.List[object]]::new()
  $classes=[Collections.Generic.List[string]]::new()
  foreach($handle in [EarlierSaveDialog]::VisibleWindows()){
    $kind=[Text.StringBuilder]::new(128)
    [void][EarlierSaveDialog]::GetClassName($handle,$kind,$kind.Capacity)
    $class=$kind.ToString()
    if($class -ceq '#32770'){
      $dialogCount++
      if($nativeDialogs.Count -lt 8){
        $dialogPid=Get-WindowProcess $handle
        $process=Get-Process -Id $dialogPid -ErrorAction SilentlyContinue
        $processClass=if($dialogPid -eq $BrowserPid){'expected-browser'}elseif($process.ProcessName -ieq 'explorer'){'explorer'}elseif($process.ProcessName -in @('msedge','chrome')){'other-browser'}else{'other'}
        $title=[Text.StringBuilder]::new(256)
        [void][EarlierSaveDialog]::GetWindowText($handle,$title,$title.Capacity)
        $titleClass=if($title.ToString().Trim() -ieq 'Save As'){'save-as'}else{'other'}
        $nativeDialogs.Add(@{titleClass=$titleClass;ownerChainReachesExpectedBrowser=(Test-OwnerChain $handle $BrowserPid);processClass=$processClass})
      }
    }
    if((Get-WindowProcess $handle) -ne $BrowserPid){continue}
    if($class -ceq '#32770'){$sameProcessDialogCount++}
    if($classes.Count -lt 8){
      $classLabel=if($class -ceq '#32770'){'dialog'}elseif($class -cmatch '^Chrome_WidgetWin_[0-9]+$'){'chromium-window'}else{'other'}
      $classes.Add($classLabel)
    }
  }
  return @{anySessionDialogCount=$dialogCount;sameProcessDialogCount=$sameProcessDialogCount;sameProcessWindowClasses=@($classes.ToArray());nativeDialogs=@($nativeDialogs.ToArray())}
}
function Write-NativeResult([hashtable]$Result) {
  $Result.browser=$Browser
  foreach($entry in (Get-NativeWindowFacts $ExpectedPid).GetEnumerator()){
    $Result[$entry.Key]=$entry.Value
  }
  $Result | ConvertTo-Json -Compress
}
function Test-ExactExportFocus([IntPtr]$Window) {
  if (-not [EarlierSaveDialog]::HasGuiFocus($Window)) { return $false }
  try {
    $node=[Windows.Automation.AutomationElement]::FocusedElement
    if(-not $node -or $node.Current.ControlType -ne [Windows.Automation.ControlType]::Button -or
       $node.Current.Name -cne 'Export metadata backup' -or $node.Current.IsOffscreen -or -not $node.Current.IsEnabled){
      return $false
    }
    $document=$false
    $walker=[Windows.Automation.TreeWalker]::RawViewWalker
    for ($depth=0;$node -and $depth -lt 32;$depth++){
      if($node.Current.ControlType -eq [Windows.Automation.ControlType]::Document){$document=$true}
      if($document -and [EarlierSaveDialog]::OwnsHwndRoot($Window,[IntPtr]$node.Current.NativeWindowHandle)){return $true}
      $node=$walker.GetParent($node)
    }
  } catch [Windows.Automation.ElementNotAvailableException] {}
  return $false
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
  Write-NativeResult @{nativeSaveAs=$false;code='native-window-unavailable'}
  exit 1
}
if ($WaitForReadySignal) {
  # Parent restores and verifies app focus only after compilation is complete.
  [Console]::Out.WriteLine('EARLIER_NATIVE_SAVE_AS_READY')
  [Console]::Out.Flush()
  $signal=[Console]::In.ReadLine()
  if ($signal -cne 'ARM_EARLIER_EXPORT') {
    @{nativeSaveAs=$false;code='invalid-native-arm-signal';browser=$Browser} | ConvertTo-Json -Compress
    exit 1
  }
}
if (Test-Path -LiteralPath $ExpectedFile) { throw 'Disposable fixture download already exists before export.' }
$parent=[EarlierSaveDialog]::GetForegroundWindow()
$ownerPid=Get-WindowProcess $parent
$expectedName=if($Browser -eq 'Edge'){'msedge.exe'}else{'chrome.exe'}
$owner=Get-Process -Id $ExpectedPid -ErrorAction SilentlyContinue
if ($ownerPid -ne $ExpectedPid -or -not $owner -or
    $owner.SessionId -ne (Get-Process -Id $PID).SessionId -or
    $owner.Path -ne $ExpectedBinary -or [IO.Path]::GetFileName($owner.Path) -ne $expectedName) {
  Write-NativeResult @{nativeSaveAs=$false;code='foreground-owner-mismatch'}
  exit 1
}
if (@([EarlierSaveDialog]::VisibleWindows() | Where-Object { Is-ExpectedSaveDialog $_ $ownerPid }).Count -ne 0) {
  Write-NativeResult @{nativeSaveAs=$false;code='native-dialog-already-present'}
  exit 1
}
if ([EarlierSaveDialog]::GetForegroundWindow() -ne $parent) {
  Write-NativeResult @{nativeSaveAs=$false;code='foreground-changed-before-export'}
  exit 1
}
$focusDeadline=[Diagnostics.Stopwatch]::StartNew()
while(-not (Test-ExactExportFocus $parent) -and $focusDeadline.ElapsedMilliseconds -lt 2500) { Start-Sleep -Milliseconds 80 }
if(-not (Test-ExactExportFocus $parent)){
  Write-NativeResult @{nativeSaveAs=$false;code='export-gui-focus-not-verified';guiFocus=[EarlierSaveDialog]::HasGuiFocus($parent)}
  exit 1
}
if(-not [EarlierSaveDialog]::SendEnter($parent)){
  Write-NativeResult @{nativeSaveAs=$false;code='export-scancode-not-sent'}
  exit 1
}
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
    Write-NativeResult @{nativeSaveAs=$false;code='auto-saved';flyoutFilename=$filenameSeen;flyoutSaveAs=$saveAsButtonSeen;signedForeground=((Get-WindowProcess $dialog) -eq $ownerPid)}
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
        $fixture=@($nodes | Where-Object { $_.Current.Name.IndexOf($filename,[StringComparison]::OrdinalIgnoreCase) -ge 0 -and -not $_.Current.IsOffscreen -and (Test-BrowserChrome $_ $ownerPid) })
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
      $flyoutWindow=[EarlierSaveDialog]::GetForegroundWindow()
      if((Get-WindowProcess $flyoutWindow) -ne $ownerPid -or -not [EarlierSaveDialog]::SendEnter($flyoutWindow)){
        Write-NativeResult @{nativeSaveAs=$false;code='flyout-scancode-not-sent'}
        exit 1
      }
    }
  }
  Start-Sleep -Milliseconds 80
} while ([DateTime]::UtcNow -lt $deadline)
if ($ownedDialogs.Count -ne 1 -or $dialog -ne $ownedDialogs[0] -or -not (Is-ExpectedSaveDialog $dialog $ownerPid)) {
  $foreground=[EarlierSaveDialog]::GetForegroundWindow()
  $current=Get-WindowProcess $foreground
  $foregroundClass=[Text.StringBuilder]::new(128)
  [void][EarlierSaveDialog]::GetClassName($foreground,$foregroundClass,$foregroundClass.Capacity)
  $foregroundKind=if($foreground -eq [IntPtr]::Zero){'none'}elseif(Is-ExpectedSaveDialog $foreground $ownerPid){'dialog-save-as'}elseif($foregroundClass.ToString() -ceq '#32770'){'dialog-other'}elseif($current -eq $ownerPid){'browser-window'}else{'other'}
  Write-NativeResult @{nativeSaveAs=$false;code='dialog-not-observed';foregroundKind=$foregroundKind;flyoutFilename=$filenameSeen;flyoutSaveAs=$saveAsButtonSeen;usedBrowserFlyout=$usedBrowserFlyout;ownedNativeDialogSeen=$ownedNativeDialogSeen;signedForeground=($current -eq $ownerPid)}
  exit 1
}
$clock=[Diagnostics.Stopwatch]::StartNew()
do {
  $visibleOwned=@([EarlierSaveDialog]::VisibleWindows() | Where-Object { Is-ExpectedSaveDialog $_ $ownerPid })
  if ($visibleOwned.Count -ne 1 -or $visibleOwned[0] -ne $dialog -or [EarlierSaveDialog]::GetForegroundWindow() -ne $dialog) {
    Write-NativeResult @{nativeSaveAs=$false;code='native-dialog-changed-during-hold'}
    exit 1
  }
  if (Test-Path -LiteralPath $ExpectedFile) { Write-NativeResult @{nativeSaveAs=$false;code='auto-saved-during-hold'}; exit 1 }
  Start-Sleep -Milliseconds 60
} while ($clock.ElapsedMilliseconds -lt 2350)
$visibleOwned=@([EarlierSaveDialog]::VisibleWindows() | Where-Object { Is-ExpectedSaveDialog $_ $ownerPid })
if ($visibleOwned.Count -ne 1 -or $visibleOwned[0] -ne $dialog -or [EarlierSaveDialog]::GetForegroundWindow() -ne $dialog) {
  Write-NativeResult @{nativeSaveAs=$false;code='native-dialog-changed-before-confirm'}
  exit 1
}
if (Test-Path -LiteralPath $ExpectedFile) { Write-NativeResult @{nativeSaveAs=$false;code='auto-saved-before-confirm'}; exit 1 }
if(-not [EarlierSaveDialog]::SendEnter($dialog)){
  Write-NativeResult @{nativeSaveAs=$false;code='dialog-scancode-not-sent'}
  exit 1
}
Write-NativeResult @{nativeSaveAs=$true; heldMs=$clock.ElapsedMilliseconds; browserFlyout=$usedBrowserFlyout}
