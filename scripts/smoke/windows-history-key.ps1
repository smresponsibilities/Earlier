param(
  [Parameter(Mandatory)][string]$ExpectedBinary,
  [Parameter(Mandatory)][ValidateSet('allow','deny')][string]$Decision
)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms,UIAutomationClient,UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class EarlierHistoryInput {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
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
$match.SetFocus()
$focused=[Windows.Automation.AutomationElement]::FocusedElement
if ((Owner ([EarlierHistoryInput]::GetForegroundWindow())) -ne $ownerId -or -not $match.Equals($focused) -or -not (IsChromeUi $focused $ownerId)) { throw 'Could not verify focus on the exact browser permission button.' }
[Windows.Forms.SendKeys]::SendWait('{ENTER}')
@{nativePrompt=$true;decision=$Decision;productionPermissionChanged=$false} | ConvertTo-Json -Compress
