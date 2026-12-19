[CmdletBinding()]
param(
  [Parameter(Mandatory)][int]$BrowserPid,
  [Parameter(Mandatory)][string]$BrowserExecutable,
  [Parameter(Mandatory)][string]$ProfileDirectory,
  [Parameter(Mandatory)][int]$TestClientX,
  [Parameter(Mandatory)][int]$TestClientY,
  [Parameter(Mandatory)][double]$TestDpr
)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase,System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class EarlierFirefoxHistoryEvidence {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h,uint flags);
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int L,T,R,B; }
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h,out Rect r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h,ref Point p);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr mode);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumCallback cb, IntPtr ignored);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  delegate bool EnumCallback(IntPtr hwnd, IntPtr ignored);
  public static IntPtr[] VisibleOwned(IntPtr main,uint expected) {
    var result=new System.Collections.Generic.List<IntPtr>();
    EnumWindows((hwnd, ignored)=>{
      uint pid; GetWindowThreadProcessId(hwnd,out pid);
      if(pid==expected && (hwnd==main || GetAncestor(hwnd,3)==main) && IsWindowVisible(hwnd) && result.Count<8) result.Add(hwnd);
      return true;
    },IntPtr.Zero);
    return result.ToArray();
  }
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr extra);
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
$raw=[System.Windows.Automation.TreeWalker]::RawViewWalker
$button=[System.Windows.Automation.ControlType]::Button
$exclude=@(
 [System.Windows.Automation.ControlType]::Window,
 [System.Windows.Automation.ControlType]::Document
)
$labelKinds=@{'Earlier requests additional permissions'='title';'Access browsing history'='warning';'Allow'='allow';'Deny'='deny'}
$result=[ordered]@{browserForeground=$false;browserProfileBound=$true;directLauncherOwner=($owner -eq $BrowserPid);
 titleSeen=$false;historyWarningSeen=$false;allowButtonSeen=$false;denyButtonSeen=$false;ownedPanelSeen=$false;titleInAggregatedText=$false;historyInAggregatedText=$false;exactBoundPanel=$false;scanCapped=$false;nativeDecision=$false}
# Fixture-only request gesture. BiDi cannot send pointer input to the
# privileged extension renderer, and Firefox UIA did not expose its focused
# renderer control. Obtain a Chromium-independent real mouse gesture using
# the test tab's measured inner-screen coordinates. The renderer independently
# asserts exactly one trusted active request. No mouse choice is used in a
# permissions dialog.
$null=[EarlierFirefoxHistoryEvidence]::SetThreadDpiAwarenessContext([IntPtr](-4))
$requestWindow=[EarlierFirefoxHistoryEvidence]::GetForegroundWindow()
[uint32]$requestOwner=0
[void][EarlierFirefoxHistoryEvidence]::GetWindowThreadProcessId($requestWindow,[ref]$requestOwner)
$dpi=[EarlierFirefoxHistoryEvidence]::GetDpiForWindow($main)
$point=[EarlierFirefoxHistoryEvidence+Point]::new()
$point.X=$TestClientX; $point.Y=$TestClientY
$hit=[EarlierFirefoxHistoryEvidence]::WindowFromPoint($point)
$a=[EarlierFirefoxHistoryEvidence+Point]::new()
$r=[EarlierFirefoxHistoryEvidence+Rect]::new()
if ($requestWindow -ne $main -or $requestOwner -ne $owner -or
    $dpi -lt 96 -or [math]::Abs(($dpi/96.0)-$TestDpr) -gt 0.015 -or
    -not [EarlierFirefoxHistoryEvidence]::GetClientRect($main,[ref]$r) -or
    -not [EarlierFirefoxHistoryEvidence]::ClientToScreen($main,[ref]$a) -or
    $point.X -le $a.X+1 -or $point.X -ge $a.X+$r.R-1 -or 
    $point.Y -le $a.Y+1 -or $point.Y -ge $a.Y+$r.B-1 -or
    [EarlierFirefoxHistoryEvidence]::GetAncestor($hit,2) -ne $main -or
    -not [EarlierFirefoxHistoryEvidence]::SetCursorPos($point.X,$point.Y)) { 
  throw 'firefox-history:exact-request-not-focused'
}
if ([EarlierFirefoxHistoryEvidence]::GetForegroundWindow() -ne $main -or
    [EarlierFirefoxHistoryEvidence]::GetAncestor([EarlierFirefoxHistoryEvidence]::WindowFromPoint($point),2) -ne $main) {
  throw 'firefox-history:exact-request-not-focused'
}
[EarlierFirefoxHistoryEvidence]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
[EarlierFirefoxHistoryEvidence]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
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
    $handles=@($foreground,$main)+@([EarlierFirefoxHistoryEvidence]::VisibleOwned($main,$owner))
    $result.ownedPanelSeen=(@($handles | Select-Object -Unique).Count -gt 1)
    $roots=@()
    # Visit dedicated owned panels first so main-window chrome cannot exhaust the scan budget.
    foreach($h in ($handles | Select-Object -Unique | Sort-Object @{Expression={if($_ -eq $main){1}else{0}}})){
      if($h -ne [IntPtr]::Zero){$roots+=@([System.Windows.Automation.AutomationElement]::FromHandle($h))}
    }
    $regions=@{}
    $todo=[Collections.Generic.Queue[object]]::new()
    foreach($root in $roots){if($root){$todo.Enqueue($root)}}
    $visited=0
    while ($todo.Count -gt 0 -and $visited -lt 768 -and [DateTime]::UtcNow -lt $deadline) {
      $node=$todo.Dequeue(); $visited++
      try {
        $state=$node.Current
        if ($state.ProcessId -eq $owner -and -not $state.IsOffscreen -and $state.ControlType -ne [System.Windows.Automation.ControlType]::Document) {
          $caption=((([string]$state.Name)+' '+([string]$state.HelpText)+' '+([string]$state.LabeledBy.Current.Name)) -replace '\s+',' ').Trim()
          if ($caption -match 'Earlier\s+requests additional permissions') { $result.titleInAggregatedText=$true }
          if ($caption -match 'Access browsing history') { $result.historyInAggregatedText=$true }
        }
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
        while ($null -ne $child -and $todo.Count -lt 768 -and $siblings -lt 96) {
          $todo.Enqueue($child);$siblings++
          $child=$walker.GetNextSibling($child)
        }
        if ($null -ne $child) { $result.scanCapped=$true }
      } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
    }
    if ($todo.Count -gt 0) { $result.scanCapped=$true }
    # Exact Name lookups can expose UIA virtual nodes omitted by ControlView.
    # Count them for diagnosis only; a disconnected hit cannot satisfy attestation.
    foreach($root in $roots){
      if(-not $root){continue}
      foreach($caption in @('Earlier requests additional permissions','Access browsing history')){
        $condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$caption)
        foreach($entry in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)){
          if($entry.Current.ProcessId -ne $owner -or $entry.Current.IsOffscreen){continue}
          $parent=$entry; $isChrome=$false
          for($i=0;$i -lt 20 -and $null -ne $parent;$i++){
            if($parent.Current.ProcessId -ne $owner -or $parent.Current.ControlType -eq [System.Windows.Automation.ControlType]::Document){break}
            if([System.Windows.Automation.Automation]::Compare($parent,$root)){$isChrome=$true;break}
            $parent=$raw.GetParent($parent)
          }
          if($isChrome -and $caption -ceq 'Earlier requests additional permissions'){$result.titleSeen=$true}
          if($isChrome -and $caption -ceq 'Access browsing history'){$result.historyWarningSeen=$true}
        }
      }
    }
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
