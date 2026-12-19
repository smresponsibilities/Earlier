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
public static class EarlierFirefoxInput {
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
function OwnedForeground {
  $h = [EarlierFirefoxInput]::GetForegroundWindow()
  [uint32]$foregroundPid = 0
  [void][EarlierFirefoxInput]::GetWindowThreadProcessId($h,[ref]$foregroundPid)
  if ($foregroundPid -eq $owner) { return $h }
  return [IntPtr]::Zero
}
function Find-Visible([string]$Name,[bool]$Button) {
  $h = OwnedForeground
  if ($h -eq [IntPtr]::Zero) { return }
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($h)
  $condition = [System.Windows.Automation.PropertyCondition]::new(
    [System.Windows.Automation.AutomationElement]::NameProperty,$Name)
  foreach ($element in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)) {
    if (-not $element.Current.IsOffscreen -and (-not $Button -or
        ($element.Current.IsEnabled -and $element.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button))) {
      $element
    }
  }
}
[Microsoft.VisualBasic.Interaction]::AppActivate([int]$owner)
[void](Wait-Condition { (OwnedForeground) -ne [IntPtr]::Zero } 'Signed Firefox did not own the foreground.')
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
if ((OwnedForeground) -eq [IntPtr]::Zero -or -not [EarlierFirefoxInput]::SetCursorPos([int]$point.X,[int]$point.Y)) {
  throw 'Lost the signed Firefox foreground before native Save.'
}
$hit = [System.Windows.Automation.AutomationElement]::FromPoint($point)
if (-not $hit -or -not $hit.Equals($save)) { throw 'Native Save hit-test did not confirm the exact same control.' }
if ((OwnedForeground) -eq [IntPtr]::Zero) { throw 'Firefox foreground changed during hit-test.' }
[EarlierFirefoxInput]::mouse_event(0x0002,0,0,0,[UIntPtr]::Zero)
[EarlierFirefoxInput]::mouse_event(0x0004,0,0,0,[UIntPtr]::Zero)
[void](Wait-Condition { @(Find-Visible $ExpectedStatus $false).Count -ge 1 } 'Native Firefox popup did not expose the expected terminal Save status.')
if ((OwnedForeground) -ne [IntPtr]::Zero) { [Windows.Forms.SendKeys]::SendWait('{ESC}') }
