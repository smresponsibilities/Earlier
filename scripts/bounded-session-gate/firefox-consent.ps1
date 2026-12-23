[CmdletBinding()]
param(
  [Parameter(Mandatory)][int]$BrowserPid,
  [Parameter(Mandatory)][string]$BrowserExecutable,
  [Parameter(Mandatory)][string]$ProfileDirectory,
  [ValidateSet('allow','deny')][string]$Decision = 'allow'
)
# T-37D Firefox native consent: the WebExtension optional-permission doorhanger
# is browser chrome, so the real grant needs a real OS-level click. The helper
# activates the verified Firefox process, finds the unique enabled Allow/Deny
# button exposed through UI Automation inside Firefox-owned windows, attests
# window ownership and hit-testing, and only then sends one physical input.
$ErrorActionPreference = 'Stop'
if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) {
  throw 'No interactive Windows runner desktop.'
}
Add-Type -AssemblyName System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase,Microsoft.VisualBasic
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class EarlierFirefoxConsent {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  private delegate bool WindowCallback(IntPtr h, IntPtr arg);
  [DllImport("user32.dll")] private static extern bool EnumWindows(WindowCallback callback, IntPtr arg);
  public static bool OwnedBy(IntPtr h, IntPtr main, uint process) {
    uint owner;
    return h != IntPtr.Zero && GetWindowThreadProcessId(h, out owner) != 0 &&
      owner == process && (h == main || GetAncestor(h, 3) == main);
  }
  public static IntPtr[] VisibleOwnedWindows(IntPtr main, uint process) {
    var list = new System.Collections.Generic.List<IntPtr>();
    EnumWindows(delegate(IntPtr h, IntPtr unused) {
      if (IsWindowVisible(h) && OwnedBy(h, main, process)) list.Add(h);
      return true;
    }, IntPtr.Zero);
    return list.ToArray();
  }
}
'@
[void][EarlierFirefoxConsent]::SetProcessDPIAware()
function Wait-Condition([scriptblock]$Test, [string]$Message, [int]$Seconds = 15) {
  $until = [DateTime]::UtcNow.AddSeconds($Seconds)
  do {
    $result = & $Test
    if ($result) { return $result }
    Start-Sleep -Milliseconds 120
  } while ([DateTime]::UtcNow -lt $until)
  throw $Message
}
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
} 'Signed Firefox profile has no owned main window.' 20
$main = (Get-Process -Id $owner).MainWindowHandle
if ($main -eq [IntPtr]::Zero -or -not [EarlierFirefoxConsent]::OwnedBy($main, $main, $owner)) {
  throw 'Verified Firefox main window vanished before activation.'
}
[Microsoft.VisualBasic.Interaction]::AppActivate([int]$owner)
function OwnedForeground {
  $h = [EarlierFirefoxConsent]::GetForegroundWindow()
  if ([EarlierFirefoxConsent]::OwnedBy($h, $main, $owner)) { return $h }
  return [IntPtr]::Zero
}
[void](Wait-Condition { (OwnedForeground) -ne [IntPtr]::Zero } 'Firefox main window did not own the foreground.')
$targetName = if ($Decision -ceq 'allow') { 'Allow' } else { 'Deny' }
$button = Wait-Condition {
  $handles = @((OwnedForeground), $main) + @([EarlierFirefoxConsent]::VisibleOwnedWindows($main, $owner))
  $condition = [System.Windows.Automation.PropertyCondition]::new(
    [System.Windows.Automation.AutomationElement]::NameProperty, $targetName)
  $type = [System.Windows.Automation.PropertyCondition]::new(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Button)
  $and = [System.Windows.Automation.AndCondition]::new($condition, $type)
  $seen = [Collections.Generic.HashSet[string]]::new()
  $found = $null
  foreach ($h in ($handles | Select-Object -Unique)) {
    if ($h -eq [IntPtr]::Zero) { continue }
    try {
      $root = [System.Windows.Automation.AutomationElement]::FromHandle($h)
      if (-not $root) { continue }
      foreach ($element in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $and)) {
        try {
          $state = $element.Current
          if ($state.IsOffscreen -or -not $state.IsEnabled) { continue }
          if ($state.ProcessId -ne $owner) { continue }
          if (-not $seen.Add(($element.GetRuntimeId() -join ':'))) { continue }
          if ($found) { throw "Ambiguous ${targetName} controls in the Firefox consent doorhanger." }
          $found = $element
        } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
      }
    } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
  }
  $found
} ("Firefox consent doorhanger did not expose a unique enabled ${targetName} button.")
$point = $null
try { $point = $button.GetClickablePoint() } catch {
  if ($_.Exception -isnot [System.Windows.Automation.NoClickablePointException] -and
      $_.Exception.InnerException -isnot [System.Windows.Automation.NoClickablePointException]) { throw }
  $bounds = $button.Current.BoundingRectangle
  if ($bounds.IsEmpty) { throw 'Firefox consent button has no clickable point or bounds.' }
  $point = [Windows.Point]::new($bounds.X + $bounds.Width / 2, $bounds.Y + $bounds.Height / 2)
}
$x = [int][Math]::Round($point.X)
$y = [int][Math]::Round($point.Y)
if (-not [EarlierFirefoxConsent]::SetCursorPos($x, $y)) { throw 'Cursor placement failed; no input sent.' }
if ((OwnedForeground) -eq [IntPtr]::Zero) { throw 'Firefox lost the foreground before the consent click; no input sent.' }
[EarlierFirefoxConsent]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
[EarlierFirefoxConsent]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
Write-Output ('firefox-consent-input=mouse x={0} y={1}' -f $x, $y)


