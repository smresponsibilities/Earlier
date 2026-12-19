[CmdletBinding()]
param(
  [Parameter(Mandatory)][int]$BrowserPid,
  [Parameter(Mandatory)][string]$BrowserExecutable,
  [Parameter(Mandatory)][string]$ProfileDirectory,
  [Parameter(Mandatory)][string]$ExpectedStatus,
  [ValidateSet('positive','denial')][string]$Scenario = 'positive'
)
$ErrorActionPreference = 'Stop'
if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) {
  throw 'No interactive Windows runner desktop.'
}
Add-Type -AssemblyName System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase,Microsoft.VisualBasic
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Collections.Generic;
public static class EarlierFirefoxInput {
  private delegate bool WindowCallback(IntPtr h, IntPtr arg);
  [StructLayout(LayoutKind.Sequential)] private struct Point { public int X,Y; }
  [DllImport("user32.dll")] private static extern bool EnumWindows(WindowCallback callback, IntPtr arg);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr h,uint flags);
  [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] private static extern bool GetCursorPos(out Point point);
  public static bool CursorMatches(int x, int y) {
    Point actual;
    return GetCursorPos(out actual) && actual.X==x && actual.Y==y;
  }
  public static bool OwnedBy(IntPtr h, IntPtr main, uint process) {
    uint owner;
    return h != IntPtr.Zero && GetWindowThreadProcessId(h,out owner)!=0 &&
      owner==process && (h==main || GetAncestor(h,3)==main);
  }
  public static IntPtr[] VisibleOwnedWindows(IntPtr main, uint process) {
    var list = new List<IntPtr>();
    EnumWindows(delegate(IntPtr h, IntPtr unused) {
      if (IsWindowVisible(h) && OwnedBy(h, main, process)) list.Add(h);
      return true;
    }, IntPtr.Zero);
    return list.ToArray();
  }
  public static bool OwnsPoint(int x, int y, IntPtr main, uint process) {
    var h = WindowFromPoint(new Point { X=x, Y=y });
    return OwnedBy(h, main, process);
  }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr extra);
}
'@
[void][EarlierFirefoxInput]::SetProcessDPIAware()
function Wait-Condition([scriptblock]$Test,[string]$Message) {
  $until = [DateTime]::UtcNow.AddSeconds(8)
  do {
    $result = & $Test
    if ($result) { return $result }
    Start-Sleep -Milliseconds 100
  } while ([DateTime]::UtcNow -lt $until)
  throw $Message
}
# Firefox's signed Windows launcher may delegate to a different browser PID.
# Do not target another browser or profile: require our exact signed path,
# a main window in the runner session, and the private profile on its command line.
$session = (Get-Process -Id $PID).SessionId
$owner = Wait-Condition {
  $windows = @(Get-CimInstance Win32_Process -Filter "Name='firefox.exe'" | Where-Object {
    $candidate = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
    $null -ne $candidate -and $_.ExecutablePath -ieq $BrowserExecutable -and $_.SessionId -eq $session -and
    ($_.ProcessId -eq $BrowserPid -or ($_.CommandLine -and $_.CommandLine.Contains($ProfileDirectory))) -and
    $candidate.MainWindowHandle -ne [IntPtr]::Zero
  })
  if ($windows.Count -gt 1) { throw 'Multiple matching Firefox windows; refusing to send input.' }
  if ($windows.Count -eq 1) { [uint32]$windows[0].ProcessId }
} 'Signed Firefox profile has no owned main window.'
$main = (Get-Process -Id $owner).MainWindowHandle
if ($main -eq [IntPtr]::Zero -or -not [EarlierFirefoxInput]::OwnedBy($main,$main,$owner)) {
  throw 'Verified Firefox main window vanished before activation.'
}
function OwnedForeground {
  $h = [EarlierFirefoxInput]::GetForegroundWindow()
  if ([EarlierFirefoxInput]::OwnedBy($h,$main,$owner)) { return $h }
  return [IntPtr]::Zero
}
function Find-Visible([string]$Name,[bool]$Button) {
  $foreground = OwnedForeground
  if ($foreground -eq [IntPtr]::Zero) { return }
  $handles = @($foreground,$main) + @([EarlierFirefoxInput]::VisibleOwnedWindows($main,$owner))
  $condition = [System.Windows.Automation.PropertyCondition]::new(
    [System.Windows.Automation.AutomationElement]::NameProperty,$Name)
  $seen = [Collections.Generic.HashSet[string]]::new()
  foreach ($h in ($handles | Select-Object -Unique)) {
    try {
      $root = [System.Windows.Automation.AutomationElement]::FromHandle($h)
      if (-not $root) { continue }
      foreach ($element in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)) {
        try {
          $state = $element.Current
          if (-not $state.IsOffscreen -and (-not $Button -or
              ($state.IsEnabled -and $state.ControlType -eq [System.Windows.Automation.ControlType]::Button)) -and
              $seen.Add(($element.GetRuntimeId() -join ':'))) {
            $element
          }
        } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
      }
    } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
  }
}
[Microsoft.VisualBasic.Interaction]::AppActivate([int]$owner)
[void](Wait-Condition { (OwnedForeground) -eq $main } 'Verified Firefox main window did not own the foreground.')
[Windows.Forms.SendKeys]::SendWait('^+y')
$save = Wait-Condition {
  $found = @(Find-Visible 'Save current tab' $true)
  if ($found.Count -gt 1) { throw 'Ambiguous native Save controls.' }
  if ($found.Count -eq 1) { $found[0] }
} 'Native Firefox action popup Save control was not exposed via UI Automation.'
if ($Scenario -ceq 'denial') {
  [void](Wait-Condition { @(Find-Visible 'Protected page (cannot save)' $false).Count -ge 1 } 'Native popup did not identify the active login page as protected before Save.')
}
function Test-SavePoint([int]$X,[int]$Y,$ExpectedControl) {
  if ((OwnedForeground) -eq [IntPtr]::Zero -or
      -not [EarlierFirefoxInput]::OwnsPoint($X,$Y,$main,$owner)) { return $false }
  try {
    $h = [System.Windows.Automation.AutomationElement]::FromPoint([Windows.Point]::new($X,$Y))
    for ($depth=0; $h -and $depth -lt 6; $depth++) {
      if ($h.Equals($ExpectedControl)) { return $true }
      $h = [System.Windows.Automation.TreeWalker]::RawViewWalker.GetParent($h)
    }
  } catch [System.Windows.Automation.ElementNotAvailableException] { return $false }
  return $false
}
$candidates = [Collections.Generic.List[Windows.Point]]::new()
$providerPointAvailable = $false
try {
  $candidates.Add($save.GetClickablePoint())
  $providerPointAvailable = $true
} catch {
  if ($_.Exception -isnot [System.Windows.Automation.NoClickablePointException] -and
      $_.Exception.InnerException -isnot [System.Windows.Automation.NoClickablePointException]) { throw }
}
# Some Gecko providers do not implement GetClickablePoint. A position from
# the bounds is never trusted until OS HWND ownership and UIA hit-testing
# agree on the exact Save button (or a child of that button).
$bounds = $save.Current.BoundingRectangle
if (-not $bounds.IsEmpty -and $bounds.Width -ge 3 -and $bounds.Height -ge 3) {
  foreach ($u in @(0.5,0.25,0.75)) {
    foreach ($v in @(0.5,0.25,0.75)) {
      $candidates.Add([Windows.Point]::new($bounds.X+$bounds.Width*$u,$bounds.Y+$bounds.Height*$v))
    }
  }
}
$selected = $null
$tried = [Collections.Generic.HashSet[string]]::new()
foreach ($point in $candidates) {
  if ([double]::IsNaN($point.X) -or [double]::IsInfinity($point.X) -or
      [double]::IsNaN($point.Y) -or [double]::IsInfinity($point.Y)) { continue }
  $x = [int][Math]::Round($point.X)
  $y = [int][Math]::Round($point.Y)
  if ($tried.Add("$x,$y") -and (Test-SavePoint $x $y $save)) {
    $selected = [Windows.Point]::new($x,$y)
    break
  }
}
Write-Host ("Firefox native input phase=save-target providerPoint={0} pointsExamined={1} ownedExactHit={2}" -f
  $providerPointAvailable,$tried.Count,($null -ne $selected))
$inputMethod = $null
if ($null -ne $selected) {
  $x = [int]$selected.X
  $y = [int]$selected.Y
  if (-not [EarlierFirefoxInput]::SetCursorPos($x,$y) -or
      -not [EarlierFirefoxInput]::CursorMatches($x,$y) -or
      -not (Test-SavePoint $x $y $save) -or
      (OwnedForeground) -eq [IntPtr]::Zero) {
    throw 'Firefox popup focus or the exact Save hit changed after cursor placement; no mouse input sent.'
  }
  [EarlierFirefoxInput]::mouse_event(0x0002,0,0,0,[UIntPtr]::Zero)
  [EarlierFirefoxInput]::mouse_event(0x0004,0,0,0,[UIntPtr]::Zero)
  $inputMethod = 'mouse'
} else {
  # Provider focus is setup only. Do not invoke the accessibility action, do
  # not Tab blindly, and never send a key unless this exact control owns it.
  function Test-ExactSaveFocus($Control) {
    if ((OwnedForeground) -eq [IntPtr]::Zero) { return $false }
    try {
      $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
      if (-not $focused -or -not $focused.Equals($Control)) { return $false }
      $state = $Control.Current
      return $state.HasKeyboardFocus -and $state.IsKeyboardFocusable -and
        $state.IsEnabled -and -not $state.IsOffscreen -and
        $state.Name -ceq 'Save current tab' -and
        $state.ControlType -eq [System.Windows.Automation.ControlType]::Button
    } catch [System.Windows.Automation.ElementNotAvailableException] { return $false }
  }
  if ((OwnedForeground) -eq [IntPtr]::Zero -or -not $save.Current.IsKeyboardFocusable -or
      -not $save.Current.IsEnabled -or $save.Current.IsOffscreen) {
    Write-Host 'Firefox native input phase=keyboard-focus eligible=False'
    throw 'Owned Save control was not eligible for keyboard focus; no input sent.'
  }
  try {
    $save.SetFocus()
  } catch {
    Write-Host 'Firefox native input phase=keyboard-focus providerFocusAccepted=False'
    throw 'Firefox accessibility provider could not focus the exact Save control; no input sent.'
  }
  Write-Host 'Firefox native input phase=keyboard-focus providerFocusAccepted=True'
  [void](Wait-Condition { Test-ExactSaveFocus $save } 'Exact Firefox Save control never acquired keyboard focus; no input sent.')
  if (-not (Test-ExactSaveFocus $save)) {
    throw 'Firefox lost exact Save keyboard focus before native activation; no input sent.'
  }
  [Windows.Forms.SendKeys]::SendWait(' ')
  $inputMethod = 'keyboard'
}
[void](Wait-Condition { @(Find-Visible $ExpectedStatus $false).Count -ge 1 } 'Native Firefox popup did not expose the expected terminal Save status.')
if ($env:EARLIER_NATIVE_WAIT_INLINE -ne '1' -and (OwnedForeground) -ne [IntPtr]::Zero) { [Windows.Forms.SendKeys]::SendWait('{ESC}') }
Write-Output ('earlier-native-save-input='+$inputMethod)
