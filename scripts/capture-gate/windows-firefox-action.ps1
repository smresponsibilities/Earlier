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
$point = $save.GetClickablePoint()
if ((OwnedForeground) -eq [IntPtr]::Zero -or
    -not [EarlierFirefoxInput]::OwnsPoint([int]$point.X,[int]$point.Y,$main,$owner) -or
    -not [EarlierFirefoxInput]::SetCursorPos([int]$point.X,[int]$point.Y)) {
  throw 'Lost the signed Firefox foreground before native Save.'
}
$hit = [System.Windows.Automation.AutomationElement]::FromPoint($point)
$matchesSave=$false
for ($depth=0; $hit -and $depth -lt 4; $depth++) {
  if ($hit.Equals($save)) { $matchesSave=$true; break }
  $hit = [System.Windows.Automation.TreeWalker]::RawViewWalker.GetParent($hit)
}
if (-not $matchesSave) { throw 'Native Save hit-test did not confirm the exact same control.' }
if ((OwnedForeground) -eq [IntPtr]::Zero) { throw 'Firefox foreground changed during hit-test.' }
[EarlierFirefoxInput]::mouse_event(0x0002,0,0,0,[UIntPtr]::Zero)
[EarlierFirefoxInput]::mouse_event(0x0004,0,0,0,[UIntPtr]::Zero)
[void](Wait-Condition { @(Find-Visible $ExpectedStatus $false).Count -ge 1 } 'Native Firefox popup did not expose the expected terminal Save status.')
if ((OwnedForeground) -ne [IntPtr]::Zero) { [Windows.Forms.SendKeys]::SendWait('{ESC}') }
