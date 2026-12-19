param(
  [Parameter(Mandatory)][int]$ExpectedPid,
  [Parameter(Mandatory)][string]$ExpectedBinary,
  [Parameter(Mandatory)][ValidateSet('deny','grant')][string]$Mode
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms,UIAutomationClient,UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class EarlierHistoryInput {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumCallback cb, IntPtr ignored);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  delegate bool EnumCallback(IntPtr hwnd, IntPtr ignored);
  public static IntPtr[] VisibleOwned(uint expected) {
    var result=new System.Collections.Generic.List<IntPtr>();
    EnumWindows((hwnd, ignored)=>{
      uint pid; GetWindowThreadProcessId(hwnd,out pid);
      if(pid==expected && IsWindowVisible(hwnd) && result.Count<8) result.Add(hwnd);
      return true;
    },IntPtr.Zero);
    return result.ToArray();
  }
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
$isEdge = [IO.Path]::GetFileName($ExpectedBinary) -ieq 'msedge.exe'
$warningLong = 'Read and change your browsing history on all your signed-in devices'
$warningShort = 'Read and change your browsing history'
$hwnd = Get-ExactForeground
if ($hwnd -eq [IntPtr]::Zero) { throw 'history-input:foreground-not-signed-test-pid' }
function Get-PromptCandidate($root) {
  $warningCondition = [System.Windows.Automation.PropertyCondition]::new($element::NameProperty,$warningLong)
  $warnings = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$warningCondition)
  if ($isEdge) {
    $edgeCondition = [System.Windows.Automation.PropertyCondition]::new($element::NameProperty,$warningShort)
    $shortWarnings = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$edgeCondition)
    if (($warnings.Count + $shortWarnings.Count) -ne 1) { return $null }
    $cursor = if ($warnings.Count -eq 1) { $warnings[0] } else { $shortWarnings[0] }
  } else {
    if ($warnings.Count -ne 1) { return $null }
    $cursor = $warnings[0]
  }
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
  if ($isEdge -and (Get-ExactForeground) -eq $hwnd) {
    try {
      $root = $element::FromHandle($hwnd)
      $labels = @{
        historyLong=$warningLong; historyShort=$warningShort; historyReadOnly='Read your browsing history'
        allow='Allow'; deny='Deny'; cancel='Cancel'; notNow='Not now'; addExtension='Add extension'
      }
      $summary = @{}
      foreach ($entry in $labels.GetEnumerator()) {
        $label = [System.Windows.Automation.PropertyCondition]::new($element::NameProperty,[string]$entry.Value)
        $found = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$label)
        $summary[$entry.Key] = 0
        foreach ($item in $found) {
          if ($item.Current.ProcessId -eq $ExpectedPid -and -not $item.Current.IsOffscreen) { $summary[$entry.Key]++ }
        }
      }
      # Failure-only, no native input: report fixed categories, never raw AX
      # labels, HWND values, URLs, window titles, or machine-specific paths.
      $all = @([EarlierHistoryInput]::VisibleOwned([uint32]$ExpectedPid))
      $summary.ownerWindowCount=$all.Count
      $summary.historyToken=0
      $summary.extensionConsentToken=0
      $summary.signInToken=0
      $summary.syncToken=0
      $summary.confirmToken=0
      $summary.cancelToken=0
      $summary.notNowSecondary=0
      $summary.scanCapped=0
      $ui = [System.Windows.Automation.TreeWalker]::ControlViewWalker
      foreach ($candidateHwnd in $all) {
        $branch = $element::FromHandle($candidateHwnd)
        $stack = [Collections.Generic.Queue[object]]::new()
        $stack.Enqueue($branch)
        $count=0
        while ($stack.Count -gt 0 -and $count -lt 220) {
          $item=$stack.Dequeue();$count++
          try {
            $cur=$item.Current
            if ($cur.ProcessId -ne $ExpectedPid -or $cur.ControlType -eq [System.Windows.Automation.ControlType]::Document) { continue }
            if (-not $cur.IsOffscreen) {
              if ($cur.Name -match '(?i)\b(?:browsing|browser) history\b') {$summary.historyToken++}
              if ($cur.Name -match '(?i)\b(?:additional permissions|extension permissions|earlier wants)\b') {$summary.extensionConsentToken++}
              if ($cur.Name -match '(?i)\b(?:sign[ -]?in|microsoft account)\b') {$summary.signInToken++}
              if ($cur.Name -match '(?i)\b(?:sync|signed-in devices)\b') {$summary.syncToken++}
              if ($cur.ControlType -eq $buttonType -and $cur.IsEnabled) {
                if ($cur.Name -match '^(?:Continue|Confirm|Accept|Allow|Yes|OK)
    } catch {
      [Console]::Error.WriteLine('history-input:edge-diagnostic-read-failed')
    }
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
) {$summary.confirmToken++}
                if ($cur.Name -match '^(?:Cancel|Deny|Decline|No thanks)
    } catch {
      [Console]::Error.WriteLine('history-input:edge-diagnostic-read-failed')
    }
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
) {$summary.cancelToken++}
                if ($cur.Name -ieq 'Not now' -and $candidateHwnd -ne $hwnd) {$summary.notNowSecondary++}
              }
            }
            $child = $ui.GetFirstChild($item); $siblings=0
            while ($null -ne $child -and $stack.Count -lt 220 -and $siblings -lt 64) {
              $stack.Enqueue($child);$siblings++;$child=$ui.GetNextSibling($child)
            }
            if ($null -ne $child) {$summary.scanCapped=1}
          } catch [System.Windows.Automation.ElementNotAvailableException] {continue}
        }
        if ($stack.Count -gt 0) {$summary.scanCapped=1}
      }
      Write-Output ('earlier-history-diagnostic ' + ($summary | ConvertTo-Json -Compress))
    } catch {
      [Console]::Error.WriteLine('history-input:edge-diagnostic-read-failed')
    }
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
