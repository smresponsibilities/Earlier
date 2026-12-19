param(
  [Parameter(Mandatory)][int]$ExpectedPid,
  [Parameter(Mandatory)][string]$ExpectedBinary,
  [Parameter(Mandatory)][ValidateSet('deny','grant')][string]$Mode,
  [string]$FixtureTitle
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms,UIAutomationClient,UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class EarlierHistoryInput {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder message,int size);
  public static string WindowCaption(IntPtr h) {
    var caption = new StringBuilder(256);
    GetWindowText(h,caption,caption.Capacity);
    return caption.ToString();
  }
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h,uint flags);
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
$edgeRoot = $hwnd
$edgeForegroundRetargeted = $false
if ($isEdge) {
  if ($FixtureTitle -cnotmatch '^Earlier CI consent [a-f0-9]{24}$') {
    throw 'history-input:edge-fixture-title-invalid'
  }
  # A hosted first-run/profile popup can own overall foreground and share the
  # signed Edge PID. Bind by the per-run synthetic welcome tab title, then
  # focus that exact same-process browser HWND without dismissing any popup.
  $prefix='^'+[regex]::Escape($FixtureTitle)+'(?:$|[\s,–—])'
  $targetRoots=[Collections.Generic.List[IntPtr]]::new()
  $bindingEvidence=[Collections.Generic.List[object]]::new()
  foreach($candidate in [EarlierHistoryInput]::VisibleOwned([uint32]$ExpectedPid)){
    $captionMatches=[EarlierHistoryInput]::WindowCaption($candidate) -cmatch $prefix
    $nativeRoot=$element::FromHandle($candidate)
    $tabTypes=[System.Windows.Automation.PropertyCondition]::new($element::ControlTypeProperty,[System.Windows.Automation.ControlType]::TabItem)
    $exactSelected=0
    foreach($tab in $nativeRoot.FindAll([System.Windows.Automation.TreeScope]::Descendants,$tabTypes)){
      $state=$tab.Current
      if($state.ProcessId -ne $ExpectedPid -or $state.IsOffscreen -or $state.Name -cnotmatch $prefix){continue}
      $selected=$null
      if(-not $tab.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern,[ref]$selected) -or
          -not $selected.Current.IsSelected){continue}
      $node=$tab
      for($depth=0;$depth -lt 16 -and $null -ne $node;$depth++){
        if($node.Current.ProcessId -ne $ExpectedPid -or $node.Current.ControlType -eq [System.Windows.Automation.ControlType]::Document){break}
        if([System.Windows.Automation.Automation]::Compare($node,$nativeRoot)){$exactSelected++;break}
        $node=$walker.GetParent($node)
      }
    }
    # No raw titles/handles are exported. This is a unique selected native
    # browser tab in the exact expected process, not the renderer's DOM.
    $bindingEvidence.Add(@{foreground=($candidate -eq $hwnd);titleNonceSeen=$captionMatches;exactSelectedNonceTabs=$exactSelected})
    if($exactSelected -eq 1 -and [EarlierHistoryInput]::GetAncestor($candidate,2) -eq $candidate){
      $targetRoots.Add($candidate)
    }
  }
  if ($targetRoots.Count -ne 1) {
    Write-Output ('earlier-history-binding ' + (ConvertTo-Json -InputObject ($bindingEvidence.ToArray()) -Compress))
    throw 'history-input:edge-fixture-window-unattested'
  }
  $edgeRoot=$targetRoots[0]
  if ($hwnd -ne $edgeRoot -and [EarlierHistoryInput]::GetAncestor($hwnd,3) -ne $edgeRoot) {
    [void][EarlierHistoryInput]::SetForegroundWindow($edgeRoot)
    $deadline=[DateTime]::UtcNow.AddSeconds(2)
    do {
      Start-Sleep -Milliseconds 50
      $hwnd=Get-ExactForeground
      if($hwnd -ne [IntPtr]::Zero -and ($hwnd -eq $edgeRoot -or [EarlierHistoryInput]::GetAncestor($hwnd,3) -eq $edgeRoot)){break}
    } while([DateTime]::UtcNow -lt $deadline)
    if ($hwnd -eq [IntPtr]::Zero -or ($hwnd -ne $edgeRoot -and [EarlierHistoryInput]::GetAncestor($hwnd,3) -ne $edgeRoot)) {
      Write-Output ('earlier-history-binding ' + (ConvertTo-Json -InputObject ($bindingEvidence.ToArray()) -Compress))
      throw 'history-input:edge-exact-window-not-foreground'
    }
    $edgeForegroundRetargeted=$true
  }
}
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
function Get-EdgeEvidenceKinds($state) {
  $label = (([string]$state.Name).Replace([char]0x2022,' ') -replace '\s+',' ').Trim()
  if ($state.ControlType -eq $buttonType) {
    if ($state.IsEnabled) {
      if ($label -cin @('Allow','Add extension')) { return 'Allow' }
      if ($label -cin @('Deny','Cancel')) { return 'Deny' }
    }
    return
  }
  $caption = ($label + ' ' + [string]$state.HelpText) -replace '\s+',' '
  # This requires permission-specific wording tied to the fixture name, not
  # merely the extension name in a tab title or action button.
  if ($caption -match '(?i)\bEarlier\b.{0,80}\b(?:additional|new|more) permissions\b' -or
      $caption -match '(?i)\b(?:additional|new|more) permissions\b.{0,80}\bEarlier\b') { 'title' }
  if ($caption -match '(?i)\bRead (?:and change )?your (?:browser|browsing) history\b') { 'warning' }
}
function Find-EdgePanel($main) {
  $hits=[Collections.Generic.List[object]]::new()
  $ui=[System.Windows.Automation.TreeWalker]::ControlViewWalker
  $all=@([EarlierHistoryInput]::VisibleOwned([uint32]$ExpectedPid))
  foreach($h in $all) {
    if (-not $h -or ($h -ne $main -and [EarlierHistoryInput]::GetAncestor($h,3) -ne $main)) { continue }
    $root=$element::FromHandle($h)
    if(-not $root) {continue}
    $seen=[Collections.Generic.Queue[object]]::new()
    $seen.Enqueue($root)
    $regions=@{}
    $n=0
    while($seen.Count -and $n -lt 200) {
      $item=$seen.Dequeue();$n++
      try {
        $state=$item.Current
        if($state.ProcessId -ne $ExpectedPid -or $state.ControlType -eq [System.Windows.Automation.ControlType]::Document){continue}
        if(-not $state.IsOffscreen){
          $kind=@(Get-EdgeEvidenceKinds $state)
          if($kind.Count){
            $a=$item
            for($d=0;$d -lt 10 -and $null -ne $a;$d++){
              if($a.Current.ProcessId -ne $ExpectedPid -or $a.Current.ControlType -eq [System.Windows.Automation.ControlType]::Document -or
                  [System.Windows.Automation.Automation]::Compare($a,$root)){break}
              $id=$a.GetRuntimeId() -join ':'
              if(-not $regions.ContainsKey($id)){$regions[$id]=@{}}
              foreach($k in $kind){
                if(-not $regions[$id].ContainsKey($k)){$regions[$id][$k]=@{}}
                $regions[$id][$k][($item.GetRuntimeId() -join ':')]=$item
              }
              $a=$walker.GetParent($a)
            }
          }
        }
        $child=$ui.GetFirstChild($item);$sibling=0
        while($null -ne $child -and $seen.Count -lt 200 -and $sibling -lt 50){
          $seen.Enqueue($child);$sibling++;$child=$ui.GetNextSibling($child)
        }
      } catch [System.Windows.Automation.ElementNotAvailableException] {continue}
    }
    if($seen.Count){continue}
    foreach($panel in $regions.Values){
      if($panel.Count -ne 4 -or $panel['title'].Count -lt 1 -or $panel['warning'].Count -ne 1 -or
          $panel['Allow'].Count -ne 1 -or $panel['Deny'].Count -ne 1){continue}
      $allow=@($panel['Allow'].Values)[0];$deny=@($panel['Deny'].Values)[0]
      if([System.Windows.Automation.Automation]::Compare($allow,$deny)){continue}
      # Re-attest Raw View ancestry to this exact signed foreground or owned
      # HWND. A node inside a web document can never qualify.
      $bound=$true
      foreach($candidate in (@($allow,$deny,@($panel['warning'].Values)[0])+@($panel['title'].Values))){
        $entry=$candidate;$verified=$false
        for($depth=0;$depth -lt 24 -and $null -ne $entry;$depth++){
          if($entry.Current.ProcessId -ne $ExpectedPid -or $entry.Current.ControlType -eq [System.Windows.Automation.ControlType]::Document){break}
          if([System.Windows.Automation.Automation]::Compare($entry,$root)){$verified=$true;break}
          $entry=$walker.GetParent($entry)
        }
        if(-not $verified){$bound=$false;break}
      }
      if(-not $bound){continue}
      $different=@($hits | Where-Object {
        [System.Windows.Automation.Automation]::Compare($_.Allow,$allow) -and
          [System.Windows.Automation.Automation]::Compare($_.Deny,$deny)
      }).Count -eq 0
      if($different){$hits.Add(@{Allow=$allow;Deny=$deny;Handle=$h;kind='verified-edge-owned-panel'})}
    }
  }
  if($hits.Count -eq 1){return $hits[0]}
  return $null
}
$deadline = [DateTime]::UtcNow.AddSeconds(10)
$prompt = $null
do {
  if ((Get-ExactForeground) -ne $hwnd) { throw 'history-input:prompt-foreground-changed' }
  $root = $element::FromHandle($hwnd)
  try {
    $prompt = Get-PromptCandidate $root
    if ($null -eq $prompt -and $isEdge) { $prompt=Find-EdgePanel $hwnd }
  } catch [System.Windows.Automation.ElementNotAvailableException] {}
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
      $summary.ownedWindowEvidence=[Collections.Generic.List[object]]::new()
      $ui = [System.Windows.Automation.TreeWalker]::ControlViewWalker
      foreach ($candidateHwnd in $all) {
        $row=[ordered]@{foreground=($candidateHwnd -eq $hwnd);bound=($candidateHwnd -eq $hwnd -or [EarlierHistoryInput]::GetAncestor($candidateHwnd,3) -eq $hwnd);
          exactExtensionRequest=0;historyWarning=0;historyMention=0;extensionPermissionMention=0;
          allow=0;deny=0;cancel=0;confirm=0;continue=0;notNow=0;ok=0;addExtension=0;visits=0}
        $branch = $element::FromHandle($candidateHwnd)
        $stack = [Collections.Generic.Queue[object]]::new()
        $stack.Enqueue($branch)
        $count=0
        while ($stack.Count -gt 0 -and $count -lt 220) {
          $item=$stack.Dequeue();$count++;$row.visits=$count
          try {
            $cur=$item.Current
            if ($cur.ProcessId -ne $ExpectedPid -or $cur.ControlType -eq [System.Windows.Automation.ControlType]::Document) { continue }
            if (-not $cur.IsOffscreen) {
              $kinds=@(Get-EdgeEvidenceKinds $cur)
              if($kinds -contains 'title'){$row.exactExtensionRequest++}
              if($kinds -contains 'warning'){$row.historyWarning++}
              if ($cur.Name -match '(?i)\b(?:browsing|browser) history\b') {$summary.historyToken++;$row.historyMention++}
              if ($cur.Name -match '(?i)\b(?:additional permissions|extension permissions|earlier wants)\b') {$summary.extensionConsentToken++;$row.extensionPermissionMention++}
              if ($cur.Name -match '(?i)\b(?:sign[ -]?in|microsoft account)\b') {$summary.signInToken++}
              if ($cur.Name -match '(?i)\b(?:sync|signed-in devices)\b') {$summary.syncToken++}
              if ($cur.ControlType -eq $buttonType -and $cur.IsEnabled) {
                switch -CaseSensitive ($cur.Name) {
                  'Allow' {$row.allow++}; 'Deny' {$row.deny++}; 'Cancel' {$row.cancel++}
                  'Confirm' {$row.confirm++}; 'Continue' {$row.continue++}; 'Not now' {$row.notNow++}
                  'OK' {$row.ok++}; 'Add extension' {$row.addExtension++}
                }
                if ($cur.Name -in @('Continue','Confirm','Accept','Allow','Yes','OK')) {$summary.confirmToken++}
                if ($cur.Name -in @('Cancel','Deny','Decline','No thanks')) {$summary.cancelToken++}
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
        $summary.ownedWindowEvidence.Add($row)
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
$foregroundAfter=Get-ExactForeground
if ($prompt.kind -eq 'verified-edge-owned-panel') {
  if($foregroundAfter -ne $hwnd -and $foregroundAfter -ne $prompt.Handle) { throw 'history-input:prompt-foreground-changed' }
  $recheck=Find-EdgePanel $hwnd
} else {
  $recheck = Get-PromptCandidate ($element::FromHandle($hwnd))
}
$focused = $element::FocusedElement
if ((Get-ExactForeground) -ne $foregroundAfter -or $foregroundAfter -eq [IntPtr]::Zero -or
    ($prompt.kind -ne 'verified-edge-owned-panel' -and $foregroundAfter -ne $hwnd) -or $null -eq $recheck -or $null -eq $focused -or
    -not $focused.Current.HasKeyboardFocus -or -not [System.Windows.Automation.Automation]::Compare($target,$focused) -or
    -not [System.Windows.Automation.Automation]::Compare($target,$recheck[$key])) { throw 'history-input:prompt-action-not-focused' }
[Windows.Forms.SendKeys]::SendWait(' ')
@{nativeWarningAndTwoActions=$true;exactPromptActionFocused=$true;nativeDecisionKey=$true;promptBinding=$(
  if($prompt.kind -eq 'verified-edge-owned-panel'){'verified-edge-owned-panel'}else{'exact-foreground-prompt'}
)} | ConvertTo-Json -Compress
