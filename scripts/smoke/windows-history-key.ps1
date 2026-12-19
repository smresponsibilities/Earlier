param(
  [Parameter(Mandatory)][string]$ExpectedBinary,
  [Parameter(Mandatory)][ValidateSet('allow','deny')][string]$Decision
)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class EarlierHistoryInput {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll",SetLastError=true)] public static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags,uint dx,uint dy,uint data,UIntPtr extraInfo);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
}
'@
function Owner([IntPtr]$Handle) {
  [uint32]$windowPid=0
  [void][EarlierHistoryInput]::GetWindowThreadProcessId($Handle,[ref]$windowPid)
  return $windowPid
}
function IsChromeUi($Node,[uint32]$BrowserProcess) {
  $walker=[Windows.Automation.TreeWalker]::RawViewWalker
  for ($depth=0; $Node -and $depth -lt 32; $depth++) {
    if ($Node.Current.ProcessId -ne $BrowserProcess -or $Node.Current.ControlType -eq [Windows.Automation.ControlType]::Document) { return $false }
    if ($Node.Current.ControlType -eq [Windows.Automation.ControlType]::Window) { return $true }
    $Node=$walker.GetParent($Node)
  }
  return $false
}
if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) { throw 'No interactive Windows desktop.' }
$browserWindow=[EarlierHistoryInput]::GetForegroundWindow()
$ownerId=Owner $browserWindow
if ($ownerId -eq 0 -or (Get-Process -Id $ownerId).Path -ne $ExpectedBinary) { throw 'Signed Edge does not own the foreground fixture.' }
# Actual OS key invokes the app's focused, visible History preview button.
[Windows.Forms.SendKeys]::SendWait('{ENTER}')
$historyPattern='(?i)(read|access|view|see).{0,38}(browsing|browser).{0,12}history'
$deadline=[DateTime]::UtcNow.AddSeconds(12)
$match=$null
do {
  $foreground=[EarlierHistoryInput]::GetForegroundWindow()
  if ((Owner $foreground) -ne $ownerId) { throw 'History permission prompt lost signed Edge foreground.' }
  $root=[Windows.Automation.AutomationElement]::FromHandle($foreground)
  $all=$root.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)
  $prompt=@($all | Where-Object { $_.Current.Name -match $historyPattern -and (IsChromeUi $_ $ownerId) })
  $yes=@($all | Where-Object { $_.Current.Name -match '^(Allow|Accept)$' -and $_.Current.ControlType -eq [Windows.Automation.ControlType]::Button -and -not $_.Current.IsOffscreen -and (IsChromeUi $_ $ownerId) })
  $no=@($all | Where-Object { $_.Current.Name -match "^(Block|Cancel|Don't allow|Deny)$" -and $_.Current.ControlType -eq [Windows.Automation.ControlType]::Button -and -not $_.Current.IsOffscreen -and (IsChromeUi $_ $ownerId) })
  if ($prompt.Count -gt 0 -and $yes.Count -eq 1 -and $no.Count -eq 1) {
    $match=if($Decision -eq 'allow') {$yes[0]} else {$no[0]}
    break
  }
  Start-Sleep -Milliseconds 100
} while ([DateTime]::UtcNow -lt $deadline)
if (-not $match) { throw 'Native browser History permission text and unique allow/deny controls were not exposed together.' }
if ((Owner ([EarlierHistoryInput]::GetForegroundWindow())) -ne $ownerId -or -not (IsChromeUi $match $ownerId)) { throw 'Exact signed browser permission context no longer owns the foreground.' }
$keyboardReady=$false
try {
  $match.SetFocus()
  $focused=[Windows.Automation.AutomationElement]::FocusedElement
  $keyboardReady=$match.Equals($focused) -and (IsChromeUi $focused $ownerId)
} catch {
  if ($_.Exception.GetBaseException() -isnot [System.InvalidOperationException]) { throw }
  # Some browser-chrome buttons expose a native pointer target but not UIA focus.
}
if ($keyboardReady) {
  if ((Owner ([EarlierHistoryInput]::GetForegroundWindow())) -ne $ownerId) { throw 'Signed Edge lost foreground before native permission activation.' }
  [Windows.Forms.SendKeys]::SendWait('{ENTER}')
  $activation='OS-keyboard'
} else {
  function Test-PermissionHit([int]$X,[int]$Y) {
    $at=[Windows.Automation.AutomationElement]::FromPoint([Windows.Point]::new($X,$Y))
    $walker=[Windows.Automation.TreeWalker]::RawViewWalker
    if (-not $at -or -not (IsChromeUi $at $ownerId)) { return $false }
    for ($depth=0; $at -and $depth -lt 12; $depth++) {
      if ($match.Equals($at)) { return $true }
      $at=$walker.GetParent($at)
    }
    return $false
  }
  $bounds=$match.Current.BoundingRectangle
  if ($bounds.IsEmpty -or $bounds.Width -lt 2 -or $bounds.Height -lt 2 -or $match.Current.IsOffscreen -or -not $match.Current.IsEnabled) { throw 'Exact permission button has no usable native pointer bounds.' }
  $x=[int][Math]::Floor($bounds.X+$bounds.Width/2)
  $y=[int][Math]::Floor($bounds.Y+$bounds.Height/2)
  if (-not (Test-PermissionHit $x $y) -or -not [EarlierHistoryInput]::SetCursorPos($x,$y)) { throw 'Native pointer hit-test did not resolve to the exact History permission button.' }
  if ((Owner ([EarlierHistoryInput]::GetForegroundWindow())) -ne $ownerId -or -not (Test-PermissionHit $x $y)) { throw 'Browser or exact target moved before native permission click.' }
  [EarlierHistoryInput]::mouse_event(0x0002,0,0,0,[UIntPtr]::Zero)
  [EarlierHistoryInput]::mouse_event(0x0004,0,0,0,[UIntPtr]::Zero)
  $activation='OS-pointer'
}
@{nativePrompt=$true;decision=$Decision;activation=$activation;productionPermissionChanged=$false} | ConvertTo-Json -Compress
