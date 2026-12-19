param(
  [Parameter(Mandatory)][int]$ExpectedPid,
  [Parameter(Mandatory)][string]$ExpectedBinary,
  [Parameter(Mandatory)][ValidateSet('deny','grant')][string]$Mode,
  [ValidateSet('chrome','edge')][string]$Browser = 'chrome'
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms,UIAutomationClient,UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class EarlierHistoryInput {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
}
'@
if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) {
  throw 'history-input:no-interactive-desktop'
}
function Get-ExactForeground {
  $hwnd = [EarlierHistoryInput]::GetForegroundWindow()
  [uint32]$owner = 0
  [void][EarlierHistoryInput]::GetWindowThreadProcessId($hwnd,[ref]$owner)
  if ($hwnd -eq [IntPtr]::Zero -or $owner -ne $ExpectedPid -or
      (Get-Process -Id $ExpectedPid).Path -ne $ExpectedBinary) { return [IntPtr]::Zero }
  return $hwnd
}
$element = [System.Windows.Automation.AutomationElement]
$walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
$buttonType = [System.Windows.Automation.ControlType]::Button
$hwnd = Get-ExactForeground
if ($hwnd -eq [IntPtr]::Zero) { throw 'history-input:foreground-not-signed-test-pid' }
$longWarning = 'Read and change your browsing history on all your signed-in devices'
$shortWarning = 'Read and change your browsing history'
function Find-Label($root,[string]$label) {
  $condition = [System.Windows.Automation.PropertyCondition]::new($element::NameProperty,$label)
  $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition) | ForEach-Object { $_ }
}
function Get-PromptCandidate($root) {
  $warnings = @(Find-Label $root $longWarning)
  if ($Browser -ceq 'edge') { $warnings += @(Find-Label $root $shortWarning) }
  if ($warnings.Count -ne 1) { return $null }
  $cursor = $warnings[0]
  for ($depth = 0; $depth -lt 8 -and $null -ne $cursor; $depth++) {
    if ($cursor.Current.ProcessId -ne $ExpectedPid -or $cursor.Current.ControlType -eq [System.Windows.Automation.ControlType]::Document) { return $null }
    $parent = $walker.GetParent($cursor)
    if ($null -eq $parent -or [System.Windows.Automation.Automation]::Compare($parent,$root) -or
        $parent.Current.ProcessId -ne $ExpectedPid -or $parent.Current.ControlType -eq [System.Windows.Automation.ControlType]::Document) { return $null }
    $cursor = $parent
    $buttons = @{}
    foreach ($label in @('Allow','Deny')) {
      $name = [System.Windows.Automation.PropertyCondition]::new($element::NameProperty,$label)
      $type = [System.Windows.Automation.PropertyCondition]::new($element::ControlTypeProperty,$buttonType)
      $c = [System.Windows.Automation.AndCondition]::new($name,$type)
      $matches = $cursor.FindAll([System.Windows.Automation.TreeScope]::Descendants,$c)
      $valid = @($matches | Where-Object { $_.Current.ProcessId -eq $ExpectedPid -and $_.Current.IsEnabled -and -not $_.Current.IsOffscreen })
      if ($valid.Count -ne 1 -or $matches.Count -ne 1) { break }
      # Reject actions below a web Document, even if they appear inside a wider chrome ancestor.
      $a = $valid[0]
      for ($i=0; $i -lt 12 -and $null -ne $a; $i++) {
        if ($a.Current.ProcessId -ne $ExpectedPid -or $a.Current.ControlType -eq [System.Windows.Automation.ControlType]::Document) { break }
        if ([System.Windows.Automation.Automation]::Compare($a,$cursor)) { $buttons[$label] = $valid[0]; break }
        $a = $walker.GetParent($a)
      }
    }
    if ($buttons.Count -eq 2) {
      $remaining = $cursor
      for ($i=0; $i -lt 18 -and $null -ne $remaining; $i++) {
        if ($remaining.Current.ProcessId -ne $ExpectedPid -or $remaining.Current.ControlType -eq [System.Windows.Automation.ControlType]::Document) { return $null }
        if ([System.Windows.Automation.Automation]::Compare($remaining,$root)) { return $buttons }
        $remaining = $walker.GetParent($remaining)
      }
      return $null
    }
  }
  return $null
}
$deadline = [DateTime]::UtcNow.AddSeconds(10)
$prompt = $null
do {
  if ((Get-ExactForeground) -ne $hwnd) { throw 'history-input:prompt-foreground-changed' }
  $root = $element::FromHandle($hwnd)
  try { $prompt = Get-PromptCandidate $root } catch [System.Windows.Automation.ElementNotAvailableException] {}
  if ($null -eq $prompt) { Start-Sleep -Milliseconds 120 }
} while ($null -eq $prompt -and [DateTime]::UtcNow -lt $deadline)
if ($null -eq $prompt) {
  if ($Browser -ceq 'edge' -and (Get-ExactForeground) -eq $hwnd) {
    $root = $element::FromHandle($hwnd)
    $summary = [ordered]@{}
    foreach ($entry in [ordered]@{historyLong=$longWarning;historyShort=$shortWarning;historyReadOnly='Read your browsing history';allow='Allow';deny='Deny';cancel='Cancel';notNow='Not now';addExtension='Add extension'}.GetEnumerator()) {
      $summary[$entry.Key] = @((Find-Label $root $entry.Value) | Where-Object { $_.Current.ProcessId -eq $ExpectedPid -and -not $_.Current.IsOffscreen }).Count
    }
    Write-Output ('earlier-history-diagnostic ' + ($summary | ConvertTo-Json -Compress))
  }
  throw 'history-input:unique-native-history-prompt-not-found'
}
$key = if ($Mode -eq 'grant') {'Allow'} else {'Deny'}
$target = $prompt[$key]
$target.SetFocus()
$recheck = Get-PromptCandidate ($element::FromHandle($hwnd))
$focused = $element::FocusedElement
if ((Get-ExactForeground) -ne $hwnd -or $null -eq $recheck -or $null -eq $focused -or
    -not $focused.Current.HasKeyboardFocus -or -not [System.Windows.Automation.Automation]::Compare($target,$focused) -or
    -not [System.Windows.Automation.Automation]::Compare($target,$recheck[$key])) { throw 'history-input:prompt-action-not-focused' }
[Windows.Forms.SendKeys]::SendWait(' ')
'{"nativeWarningAndTwoActions":true,"exactPromptActionFocused":true,"nativeDecisionKey":true}'
