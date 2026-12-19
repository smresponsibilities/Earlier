param(
  [Parameter(Mandatory)][int]$ExpectedPid,
  [Parameter(Mandatory)][string]$ExpectedBinary,
  [Parameter(Mandatory)][ValidateSet('deny','grant','toolbar','stop')][string]$Mode
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms,UIAutomationClient,UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class EarlierSpikeInput {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
}
'@
if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) {
  throw 'host-consent:no-interactive-desktop'
}
function Get-ExactForeground {
  $hwnd = [EarlierSpikeInput]::GetForegroundWindow()
  [uint32]$owner = 0
  [void][EarlierSpikeInput]::GetWindowThreadProcessId($hwnd,[ref]$owner)
  if ($hwnd -eq [IntPtr]::Zero -or $owner -ne $ExpectedPid -or
      (Get-Process -Id $ExpectedPid).Path -ne $ExpectedBinary) { return [IntPtr]::Zero }
  return $hwnd
}
$element = [System.Windows.Automation.AutomationElement]
$walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
$buttonType = [System.Windows.Automation.ControlType]::Button
$hwnd = Get-ExactForeground
$script:SeenExactForeground = $false
$script:SeenExactWarning = $false
if ($Mode -in @('toolbar','stop')) {
  if ($hwnd -eq [IntPtr]::Zero) { throw 'host-consent:foreground-not-test-pid' }
  if ((Get-ExactForeground) -ne $hwnd) { throw 'host-consent:foreground-changed-before-toolbar' }
  [Windows.Forms.SendKeys]::SendWait($(if ($Mode -eq 'stop') {'^+u'} else {'^+y'}))
  exit 0
}
function Get-PromptCandidate($root) {
  $warnings = @()
  foreach ($warningLabel in @('Read and change all your data on all websites','Read and change all your data on the websites you visit')) {
    $warningCondition = [System.Windows.Automation.PropertyCondition]::new($element::NameProperty,$warningLabel)
    $warnings += @($root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$warningCondition))
  }
  if ($warnings.Count -ne 1) { return $null }
  $script:SeenExactWarning = $true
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
  $hwnd = Get-ExactForeground
  if ($hwnd -ne [IntPtr]::Zero) {
    $script:SeenExactForeground = $true
    $root = $element::FromHandle($hwnd)
    try { $prompt = Get-PromptCandidate $root } catch [System.Windows.Automation.ElementNotAvailableException] {}
  }
  if ($null -eq $prompt) { Start-Sleep -Milliseconds 120 }
} while ($null -eq $prompt -and [DateTime]::UtcNow -lt $deadline)
if ($null -eq $prompt) {
  $diagnostic = if (-not $script:SeenExactForeground) {'NO_FOREGROUND'} elseif (-not $script:SeenExactWarning) {'NO_WARNING'} else {'NO_ATTESTED_ACTIONS'}
  [Console]::Error.WriteLine('EARLIER_CONSENT_' + $diagnostic)
  throw 'host-consent:unique-native-host-prompt-not-found'
}
$key = if ($Mode -eq 'grant') {'Allow'} else {'Deny'}
$target = $prompt[$key]
$target.SetFocus()
$recheck = Get-PromptCandidate ($element::FromHandle($hwnd))
$focused = $element::FocusedElement
if ((Get-ExactForeground) -ne $hwnd -or $null -eq $recheck -or $null -eq $focused -or
    -not $focused.Current.HasKeyboardFocus -or -not [System.Windows.Automation.Automation]::Compare($target,$focused) -or
    -not [System.Windows.Automation.Automation]::Compare($target,$recheck[$key])) {
      [Console]::Error.WriteLine('EARLIER_CONSENT_FOCUS_CHANGED')
      throw 'host-consent:prompt-action-not-focused'
    }
[Windows.Forms.SendKeys]::SendWait(' ')
'{"nativeWarningAndTwoActions":true,"exactPromptActionFocused":true,"nativeDecisionKey":true}'
