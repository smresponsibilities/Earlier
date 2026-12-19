[CmdletBinding()]
param(
  [Parameter(Mandatory)][int]$BrowserPid,
  [Parameter(Mandatory)][string]$BrowserExecutable,
  [Parameter(Mandatory)][string]$ProfileDirectory,
  [Parameter(Mandatory)][int]$TestClientX,
  [Parameter(Mandatory)][int]$TestClientY,
  [Parameter(Mandatory)][double]$TestDpr,
  [ValidateSet('observe','deny','grant')][string]$Decision = 'observe'
)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase,System.Windows.Forms,System.Drawing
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
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd,out Rect r);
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
$result=[ordered]@{browserForeground=$false;browserProfileBound=$true;directLauncherOwner=($owner -eq $BrowserPid);
 titleSeen=$false;historyWarningSeen=$false;allowButtonSeen=$false;denyButtonSeen=$false;ownedPanelSeen=$false;titleInAggregatedText=$false;historyInAggregatedText=$false;exactBoundPanel=$false;scanCapped=$false;nativeDecision=$false;ocrAttempted=$false;ocrRead=$false;ocrTitle=$false;ocrWarning=$false;ocrAllow=$false;ocrDeny=$false;splitTitlePanel=$false;compositeCandidates=0}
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
# Firefox may omit the formatted heading and list text from UIA names. Read
# text from a bounded, dedicated same-owner popup as a second observation.
# The bitmap and recognized text never leave RAM. The only output is booleans.
function Get-OwnedPanelText($panel,[uint32]$panelPid,[IntPtr]$foreground) {
  if ($panel -eq $main -or [EarlierFirefoxHistoryEvidence]::GetAncestor($panel,3) -ne $main) { return $null }
  $box=[EarlierFirefoxHistoryEvidence+Rect]::new()
  if(-not [EarlierFirefoxHistoryEvidence]::GetWindowRect($panel,[ref]$box)){return $null}
  $w=$box.R-$box.L; $h=$box.B-$box.T
  if($w -lt 200 -or $w -gt 880 -or $h -lt 84 -or $h -gt 680){return $null}
  $screen=[Windows.Forms.SystemInformation]::VirtualScreen
  if($box.L -lt $screen.Left -or $box.T -lt $screen.Top -or $box.R -gt $screen.Right -or $box.B -gt $screen.Bottom){return $null}
  foreach($nx in @(12,[int]($w/2),($w-12))){
    foreach($ny in @(12,[int]($h/2),($h-12))){
      $xy=[EarlierFirefoxHistoryEvidence+Point]::new()
      $xy.X=$box.L+$nx;$xy.Y=$box.T+$ny
      $hit=[EarlierFirefoxHistoryEvidence]::WindowFromPoint($xy)
      [uint32]$hitPid=0
      [void][EarlierFirefoxHistoryEvidence]::GetWindowThreadProcessId($hit,[ref]$hitPid)
      if($hitPid -ne $panelPid -or ($hit -ne $panel -and [EarlierFirefoxHistoryEvidence]::GetAncestor($hit,2) -ne $panel)){return $null}
    }
  }
  if([EarlierFirefoxHistoryEvidence]::GetForegroundWindow() -ne $foreground){return $null}
  $bmp=$null;$graphics=$null;$memory=$null;$stream=$null;$software=$null
  try{
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
    $null=[Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
    $null=[Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime]
    $null=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
    $null=[Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
    $asTask=@([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetGenericArguments().Length -eq 1 -and
      $_.GetParameters().Length -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq ('IAsyncOperation' + [char]96 + '1')
    })
    if($asTask.Count -ne 1){return $null}
    $await={
      param($operation,[type]$type)
      $task=$asTask[0].MakeGenericMethod($type).Invoke($null,@($operation))
      if(-not $task.Wait(1500)){throw 'firefox-history:ocr-timeout'}
      $task.Result
    }
    $engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US'))
    if($null -eq $engine){return $null}
    $bmp=[Drawing.Bitmap]::new($w,$h)
    $graphics=[Drawing.Graphics]::FromImage($bmp)
    $graphics.CopyFromScreen($box.L,$box.T,0,0,[Drawing.Size]::new($w,$h))
    if([EarlierFirefoxHistoryEvidence]::GetForegroundWindow() -ne $foreground){return $null}
    $memory=[IO.MemoryStream]::new()
    $bmp.Save($memory,[Drawing.Imaging.ImageFormat]::Png)
    $memory.Position=0
    $stream=[System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($memory)
    $decoder=& $await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $software=& $await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $parsed=& $await ($engine.RecognizeAsync($software)) ([Windows.Media.Ocr.OcrResult])
    if([EarlierFirefoxHistoryEvidence]::GetForegroundWindow() -ne $foreground){return $null}
    $text=([string]$parsed.Text -replace '\s+',' ').Trim()
    return [ordered]@{title=($text -match '(?i)\bEarlier requests additional (?:permissions|settings)\b');
      warning=($text -match '(?i)\bAccess browsing history\b');
      allow=($text -match '(?i)\bAllow\b');deny=($text -match '(?i)\bDeny\b')}
  } catch { return $null }
  finally {
    foreach($item in @($software,$stream,$memory,$graphics,$bmp)){
      if($item -is [IDisposable]){$item.Dispose()}
    }
  }
}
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
    $ocrExactPanel=@{}
    if(-not $result.ocrRead){
      foreach($panel in ($handles | Select-Object -Unique)){
        if($panel -eq $main){continue}
        $result.ocrAttempted=$true
        $read=Get-OwnedPanelText $panel $owner $foreground
        if($null -ne $read){
          $result.ocrRead=$true
          $result.ocrTitle=$result.ocrTitle -or $read.title
          $result.ocrWarning=$result.ocrWarning -or $read.warning
          $result.ocrAllow=$result.ocrAllow -or $read.allow
          $result.ocrDeny=$result.ocrDeny -or $read.deny
          if($read.title -and $read.warning -and $read.allow -and $read.deny){
            $ocrExactPanel[$panel.ToInt64()]=$true
          }
        }
      }
    }
    $roots=@()
    $ocrRoots=@{}
    # Visit dedicated owned panels first so main-window chrome cannot exhaust the scan budget.
    foreach($h in ($handles | Select-Object -Unique | Sort-Object @{Expression={if($_ -eq $main){1}else{0}}})){
      if($h -ne [IntPtr]::Zero){
        $root=[System.Windows.Automation.AutomationElement]::FromHandle($h)
        if($root){
          $roots+=@($root)
          if($ocrExactPanel.ContainsKey($h.ToInt64())){$ocrRoots[($root.GetRuntimeId() -join ':')]=$true}
        }
      }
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
          if ($caption -match 'Earlier\s+requests additional (?:permissions|settings)') { $result.titleInAggregatedText=$true }
          if ($caption -match 'Access browsing history') { $result.historyInAggregatedText=$true }
        }
        if ($state.ProcessId -eq $owner -and -not $state.IsOffscreen -and $state.ControlType -ne [System.Windows.Automation.ControlType]::Document) {
          $name=(([string]$state.Name) -replace '\s+',' ').Trim()
          $kinds=@()
          if ($state.ControlType -eq $button) {
            if($state.IsEnabled -and $name -ceq 'Allow'){$kinds+=@('allow');$result.allowButtonSeen=$true}
            if($state.IsEnabled -and $name -ceq 'Deny'){$kinds+=@('deny');$result.denyButtonSeen=$true}
          } else {
            # Mozilla's chrome notification can split the highlighted extension
            # name from the extension permission heading into accessible nodes.
            if ($caption -match '(?i)\bEarlier requests additional (?:permissions|settings)\b') {$kinds+=@('title');$result.titleSeen=$true}
            if ($name -ceq 'Earlier') {$kinds+=@('earlierPart')}
            if ($name -cin @('requests additional permissions','requests additional settings')) {$kinds+=@('titlePart')}
            if ($caption -match '(?i)\bAccess browsing history\b') {$kinds+=@('warning');$result.historyWarningSeen=$true}
          }
          if ($kinds.Count) {
            $ancestor=$node
            for ($i=0;$i -lt 12;$i++) {
              $ancestor=$raw.GetParent($ancestor)
              if ($null -eq $ancestor -or $ancestor.Current.ProcessId -ne $owner -or $exclude -contains $ancestor.Current.ControlType) { break }
              $key=$ancestor.GetRuntimeId() -join ':'
              if (-not $regions.ContainsKey($key)) { $regions[$key]=@{anchor=$ancestor} }
              foreach($kind in $kinds){
                if (-not $regions[$key].ContainsKey($kind)) { $regions[$key][$kind]=@{} }
                $regions[$key][$kind][($node.GetRuntimeId() -join ':')]=$node
              }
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
      foreach($caption in @('Earlier requests additional permissions','Earlier requests additional settings','Access browsing history')){
        $condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$caption)
        foreach($entry in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)){
          if($entry.Current.ProcessId -ne $owner -or $entry.Current.IsOffscreen){continue}
          $parent=$entry; $isChrome=$false
          for($i=0;$i -lt 20 -and $null -ne $parent;$i++){
            if($parent.Current.ProcessId -ne $owner -or $parent.Current.ControlType -eq [System.Windows.Automation.ControlType]::Document){break}
            if([System.Windows.Automation.Automation]::Compare($parent,$root)){$isChrome=$true;break}
            $parent=$raw.GetParent($parent)
          }
          if($isChrome -and $caption -cin @('Earlier requests additional permissions','Earlier requests additional settings')){$result.titleSeen=$true}
          if($isChrome -and $caption -ceq 'Access browsing history'){$result.historyWarningSeen=$true}
        }
      }
    }
    if ([EarlierFirefoxHistoryEvidence]::GetForegroundWindow() -eq $foreground) {
      $candidates=@{}
      foreach ($group in $regions.Values) {
        if ($group.allow.Count -ne 1 -or $group.deny.Count -ne 1) { continue }
        $split=$group.earlierPart.Count -eq 1 -and $group.titlePart.Count -eq 1
        $uiaComplete=($group.title.Count -ge 1 -or $split) -and $group.warning.Count -ge 1
        $bound=$false;$ocrBound=$false;$up=$group.anchor
        for($level=0;$level -lt 24 -and $null -ne $up;$level++){
          if($up.Current.ProcessId -ne $owner -or $up.Current.ControlType -eq [System.Windows.Automation.ControlType]::Document){break}
          foreach($root in $roots){
            if($root -and [System.Windows.Automation.Automation]::Compare($root,$up)){
              $bound=$true;$ocrBound=$ocrRoots.ContainsKey(($root.GetRuntimeId() -join ':'));break
            }
          }
          if($bound){break}
          $up=$raw.GetParent($up)
        }
        if(-not $bound -or (-not $uiaComplete -and -not $ocrBound)){continue}
        $result.splitTitlePanel=$result.splitTitlePanel -or $split
        $pair=(@($group.allow.Keys)[0])+'|'+(@($group.deny.Keys)[0])
        $candidates[$pair]=@{allow=@($group.allow.Values)[0];deny=@($group.deny.Values)[0]}
      }
      $result.compositeCandidates=$candidates.Count
      $result.exactBoundPanel=$candidates.Count -eq 1
    }
    if ($result.exactBoundPanel) {
      if($Decision -ne 'observe'){
        $pair=@($candidates.Values)[0]
        $action=if($Decision -eq 'grant'){'allow'}else{'deny'}
        $target=$pair[$action]
        $target.SetFocus()
        $fresh=[EarlierFirefoxHistoryEvidence]::GetForegroundWindow()
        [uint32]$freshOwner=0
        [void][EarlierFirefoxHistoryEvidence]::GetWindowThreadProcessId($fresh,[ref]$freshOwner)
        $focused=[System.Windows.Automation.AutomationElement]::FocusedElement
        if($freshOwner -ne $owner -or ($fresh -ne $main -and [EarlierFirefoxHistoryEvidence]::GetAncestor($fresh,3) -ne $main) -or
            $null -eq $focused -or $focused.Current.ProcessId -ne $owner -or -not $focused.Current.HasKeyboardFocus -or
            -not $focused.Current.IsEnabled -or $focused.Current.IsOffscreen -or
            -not [System.Windows.Automation.Automation]::Compare($target,$focused) -or
            [EarlierFirefoxHistoryEvidence]::GetForegroundWindow() -ne $fresh){
          throw 'firefox-history:attested-prompt-action-not-focused'
        }
        [Windows.Forms.SendKeys]::SendWait(' ')
        $result.nativeDecision=$true
      }
      break
    }
  } catch [System.Windows.Automation.ElementNotAvailableException] {}
  Start-Sleep -Milliseconds 150
} while ([DateTime]::UtcNow -lt $deadline)
$result | ConvertTo-Json -Compress
