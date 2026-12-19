[CmdletBinding()]
param(
  [Parameter(Mandatory)][int]$BrowserPid,
  [Parameter(Mandatory)][string]$BrowserExecutable,
  [Parameter(Mandatory)][string]$ProfileDirectory
)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase,System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class EarlierFirefoxHistoryEvidence {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h,uint flags);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
}
'@
$session=(Get-Process -Id $PID).SessionId
if (-not [Environment]::UserInteractive -or $session -eq 0) { throw 'firefox-history:noninteractive' }
$sig=Get-AuthenticodeSignature -LiteralPath $BrowserExecutable
if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch '(?:^|,\s*)O=Mozilla Corporation(?:,|$)') { throw 'firefox-history:invalid-signature' }
$matchProfile='(?:^|\s)--?profile\s+"?'+[regex]::Escape($ProfileDirectory)+'"?(?=\s|$)'
$owners=@(Get-CimInstance Win32_Process -Filter "Name='firefox.exe'" | Where-Object {
  $p=Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
  $null -ne $p -and $_.ExecutablePath -ieq $BrowserExecutable -and $_.SessionId -eq $session -and
    $_.CommandLine -match $matchProfile -and $p.MainWindowHandle -ne [IntPtr]::Zero
})
if ($owners.Count -ne 1) { throw 'firefox-history:ambiguous-signed-profile' }
$owner=[uint32]$owners[0].ProcessId
$main=(Get-Process -Id $owner).MainWindowHandle
$walker=[System.Windows.Automation.TreeWalker]::ControlViewWalker
$button=[System.Windows.Automation.ControlType]::Button
$exclude=@(
 [System.Windows.Automation.ControlType]::Window,
 [System.Windows.Automation.ControlType]::Document
)
$labelKinds=@{'Earlier requests additional permissions'='title';'Access browsing history'='warning';'Allow'='allow';'Deny'='deny'}
$result=[ordered]@{browserForeground=$false;browserProfileBound=$true;directLauncherOwner=($owner -eq $BrowserPid);
 titleSeen=$false;historyWarningSeen=$false;allowButtonSeen=$false;denyButtonSeen=$false;exactBoundPanel=$false;scanCapped=$false;nativeDecision=$false}
$requestWindow=[EarlierFirefoxHistoryEvidence]::GetForegroundWindow()
[uint32]$requestOwner=0
[void][EarlierFirefoxHistoryEvidence]::GetWindowThreadProcessId($requestWindow,[ref]$requestOwner)
$focus=[System.Windows.Automation.AutomationElement]::FocusedElement
if ($requestWindow -ne $main -or $requestOwner -ne $owner -or $null -eq $focus -or
    $focus.Current.Name -cne 'Allow history and preview' -or $focus.Current.ControlType -ne $button -or
    -not $focus.Current.IsEnabled -or $focus.Current.IsOffscreen -or -not $focus.Current.HasKeyboardFocus) {
  throw 'firefox-history:exact-request-not-focused'
}
$element=$focus
$bound=$false
$raw=[System.Windows.Automation.TreeWalker]::RawViewWalker
for($i=0;$i -lt 40 -and $null -ne $element;$i++){
  if($element.Current.NativeWindowHandle -eq $main.ToInt64() -and $element.Current.ProcessId -eq $owner) { $bound=$true; break }
  $element=$raw.GetParent($element)
}
$focusNow=[System.Windows.Automation.AutomationElement]::FocusedElement
if (-not $bound -or [EarlierFirefoxHistoryEvidence]::GetForegroundWindow() -ne $main -or
    -not [System.Windows.Automation.Automation]::Compare($focus,$focusNow)) {
  throw 'firefox-history:exact-request-not-focused'
}
# Only opens the browser's prompt. It never selects or dismisses consent.
[System.Windows.Forms.SendKeys]::SendWait(' ')
$deadline=[DateTime]::UtcNow.AddSeconds(7)
do {
  $foreground=[EarlierFirefoxHistoryEvidence]::GetForegroundWindow()
  [uint32]$foregroundOwner=0
  [void][EarlierFirefoxHistoryEvidence]::GetWindowThreadProcessId($foreground,[ref]$foregroundOwner)
  if ($foregroundOwner -ne $owner -or ($foreground -ne $main -and [EarlierFirefoxHistoryEvidence]::GetAncestor($foreground,3) -ne $main)) {
    Start-Sleep -Milliseconds 150
    continue
  }
  $result.browserForeground=$true
  try {
    $root=[System.Windows.Automation.AutomationElement]::FromHandle($foreground)
    $regions=@{}
    $todo=[Collections.Generic.Queue[object]]::new()
    $todo.Enqueue($root)
    $visited=0
    while ($todo.Count -gt 0 -and $visited -lt 384 -and [DateTime]::UtcNow -lt $deadline) {
      $node=$todo.Dequeue(); $visited++
      try {
        $state=$node.Current
        if ($state.ProcessId -eq $owner -and -not $state.IsOffscreen -and $labelKinds.ContainsKey($state.Name)) {
          $kind=$labelKinds[$state.Name]
          if (($kind -ne 'allow' -and $kind -ne 'deny') -or ($state.IsEnabled -and $state.ControlType -eq $button)) {
            switch ($kind) {
              'title' {$result.titleSeen=$true}
              'warning' {$result.historyWarningSeen=$true}
              'allow' {$result.allowButtonSeen=$true}
              'deny' {$result.denyButtonSeen=$true}
            }
            $ancestor=$node
            for ($i=0;$i -lt 5;$i++) {
              $ancestor=$walker.GetParent($ancestor)
              if ($null -eq $ancestor -or $ancestor.Current.ProcessId -ne $owner -or $exclude -contains $ancestor.Current.ControlType) { break }
              $key=$ancestor.GetRuntimeId() -join ':'
              if (-not $regions.ContainsKey($key)) { $regions[$key]=@{} }
              if (-not $regions[$key].ContainsKey($kind)) { $regions[$key][$kind]=[Collections.Generic.HashSet[string]]::new() }
              [void]$regions[$key][$kind].Add(($node.GetRuntimeId() -join ':'))
            }
          }
        }
        # Do not traverse web-page content where controls could be imitated.
        if ($state.ControlType -eq [System.Windows.Automation.ControlType]::Document) { continue }
        $child=$walker.GetFirstChild($node); $siblings=0
        while ($null -ne $child -and $todo.Count -lt 384 -and $siblings -lt 96) {
          $todo.Enqueue($child);$siblings++
          $child=$walker.GetNextSibling($child)
        }
        if ($null -ne $child) { $result.scanCapped=$true }
      } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
    }
    if ($todo.Count -gt 0) { $result.scanCapped=$true }
    if ([EarlierFirefoxHistoryEvidence]::GetForegroundWindow() -eq $foreground) {
      foreach ($group in $regions.Values) {
        if ($group.Count -eq 4 -and @($group.Values | Where-Object { $_.Count -ne 1 }).Count -eq 0) {
          $result.exactBoundPanel=$true
          break
        }
      }
    }
    if ($result.exactBoundPanel) { break }
  } catch [System.Windows.Automation.ElementNotAvailableException] {}
  Start-Sleep -Milliseconds 150
} while ([DateTime]::UtcNow -lt $deadline)
$result | ConvertTo-Json -Compress
