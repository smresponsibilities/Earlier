param(
  [Parameter(Mandatory)][string]$ExpectedBinary,
  [Parameter(Mandatory)][string]$ExpectedFile,
  [Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$ExpectedPid,
  [Parameter(Mandatory)][ValidateSet('Edge','Chrome')][string]$Browser,
  [switch]$WaitForReadySignal,
  [switch]$ObserveOnlyEdgeBrowserFlyout
)
$ErrorActionPreference = 'Stop'
trap {
  # Never print titles, process paths, filenames, exception fragments or UIA names.
  @{nativeSaveAs=$false;code='native-helper-error';browser=$Browser} | ConvertTo-Json -Compress
  exit 1
}
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;
public static class EarlierSaveDialog {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h,uint cmd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h,StringBuilder b,int length);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h,StringBuilder b,int length);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr h,uint flags);
  [DllImport("user32.dll")] private static extern bool GetGUIThreadInfo(uint id,ref GuiThreadInfo info);
  [DllImport("user32.dll")] private static extern uint SendInput(uint n,Input[] inputs,int cbSize);
  [StructLayout(LayoutKind.Sequential)] private struct Rect { public int left,top,right,bottom; }
  [StructLayout(LayoutKind.Sequential)] private struct GuiThreadInfo {
    public uint cbSize,flags;
    public IntPtr active,focus,capture,menuOwner,moveSize,caret;
    public Rect caretRect;
  }
  [StructLayout(LayoutKind.Sequential)] private struct Keyboard { public ushort vk,scan; public uint flags,time; public UIntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] private struct Mouse { public int dx,dy; public uint data,flags,time; public UIntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] private struct InputUnion {
    [FieldOffset(0)] public Keyboard keyboard;
    [FieldOffset(0)] public Mouse mouse;
  }
  [StructLayout(LayoutKind.Sequential)] private struct Input { public uint kind; public InputUnion value; }
  public static bool HasGuiFocus(IntPtr window) {
    if (window==IntPtr.Zero || GetForegroundWindow()!=window) return false;
    uint ignored;
    uint id=GetWindowThreadProcessId(window,out ignored);
    var info=new GuiThreadInfo{cbSize=(uint)Marshal.SizeOf(typeof(GuiThreadInfo))};
    return id!=0 && GetGUIThreadInfo(id,ref info) && info.focus!=IntPtr.Zero
      && GetAncestor(info.focus,2)==window && GetAncestor(info.active,2)==window;
  }
  public static bool OwnsHwndRoot(IntPtr window,IntPtr child) {
    return window!=IntPtr.Zero && child!=IntPtr.Zero && GetAncestor(child,2)==window;
  }
  public static bool SendEnter(IntPtr window) {
    if (!HasGuiFocus(window)) return false;
    var events=new Input[2];
    events[0].kind=events[1].kind=1;
    events[0].value.keyboard=new Keyboard{scan=0x1c,flags=0x0008};
    events[1].value.keyboard=new Keyboard{scan=0x1c,flags=0x0008|0x0002};
    return SendInput(2,events,Marshal.SizeOf(typeof(Input)))==2;
  }
  private delegate bool EnumWindowsProc(IntPtr h,IntPtr l);
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc cb,IntPtr l);
  public static IntPtr[] VisibleWindows() {
    var handles=new List<IntPtr>();
    EnumWindows((h,l) => { if(IsWindowVisible(h)) handles.Add(h); return true; },IntPtr.Zero);
    return handles.ToArray();
  }
}
'@
function Get-WindowProcess([IntPtr]$Handle) {
  [uint32]$idValue=0
  [void][EarlierSaveDialog]::GetWindowThreadProcessId($Handle,[ref]$idValue)
  return $idValue
}
function Is-ExpectedSaveDialog([IntPtr]$Handle,[uint32]$OwnerPid) {
  if ($Handle -eq [IntPtr]::Zero -or -not [EarlierSaveDialog]::IsWindowVisible($Handle)) { return $false }
  $owner=[EarlierSaveDialog]::GetWindow($Handle,4)
  if ($owner -eq [IntPtr]::Zero -or (Get-WindowProcess $owner) -ne $OwnerPid -or (Get-WindowProcess $Handle) -ne $OwnerPid) { return $false }
  $title=[Text.StringBuilder]::new(256)
  $type=[Text.StringBuilder]::new(128)
  [void][EarlierSaveDialog]::GetWindowText($Handle,$title,$title.Capacity)
  [void][EarlierSaveDialog]::GetClassName($Handle,$type,$type.Capacity)
  return $type.ToString() -ceq '#32770' -and $title.ToString().Trim() -ieq 'Save As'
}
function Test-OwnerChain([IntPtr]$Handle,[uint32]$BrowserPid) {
  $visit=[Collections.Generic.HashSet[IntPtr]]::new()
  for ($i=0;$i -lt 16;$i++){
    $Handle=[EarlierSaveDialog]::GetWindow($Handle,4)
    if($Handle -eq [IntPtr]::Zero -or -not $visit.Add($Handle)){return $false}
    if((Get-WindowProcess $Handle) -eq $BrowserPid){return $true}
  }
  return $false
}
function Test-ExactRootOwner([IntPtr]$Handle,[IntPtr]$RootWindow,[uint32]$RootPid) {
  $visited=[Collections.Generic.HashSet[IntPtr]]::new()
  for($i=0;$i -lt 16;$i++){
    $Handle=[EarlierSaveDialog]::GetWindow($Handle,4)
    if($Handle -eq [IntPtr]::Zero -or -not $visited.Add($Handle)){return $false}
    if($Handle -eq $RootWindow){return (Get-WindowProcess $Handle) -eq $RootPid}
  }
  return $false
}
function Test-SaveDialogShape([IntPtr]$Handle) {
  if($Handle -eq [IntPtr]::Zero -or -not [EarlierSaveDialog]::IsWindowVisible($Handle)){return $false}
  $title=[Text.StringBuilder]::new(256)
  $class=[Text.StringBuilder]::new(128)
  [void][EarlierSaveDialog]::GetWindowText($Handle,$title,$title.Capacity)
  [void][EarlierSaveDialog]::GetClassName($Handle,$class,$class.Capacity)
  return $class.ToString() -ceq '#32770' -and $title.ToString().Trim() -ieq 'Save As'
}
function Test-FixtureFilename([IntPtr]$Window) {
  try {
    $element=[Windows.Automation.AutomationElement]::FromHandle($Window)
    $editCondition=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Edit)
    $matches=0
    foreach($edit in ($element.FindAll([Windows.Automation.TreeScope]::Descendants,$editCondition) | Select-Object -First 16)){
      if($edit.Current.IsOffscreen){continue}
      $value=$null
      if($edit.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern,[ref]$value)){
        $actual=$value.Current.Value
        $name=[IO.Path]::GetFileName($ExpectedFile)
        if($actual -ieq $name -or $actual -ieq [IO.Path]::GetFileNameWithoutExtension($name) -or $actual -ieq $ExpectedFile){$matches++}
      }
    }
    return $matches -eq 1
  } catch {return $false}
}
function Get-VerifiedBroker([IntPtr]$Window,[uint32]$RootPid,[IntPtr]$RootWindow,[datetime]$RootStart) {
  $script:brokerProof.attempted=$true
  try {
    $brokerPid=Get-WindowProcess $Window
    if($brokerPid -eq 0 -or $brokerPid -eq $RootPid -or -not (Test-ExactRootOwner $Window $RootWindow $RootPid)){return $null}
    $script:brokerProof.exactRootOwner=$true
    $broker=Get-Process -Id $brokerPid -ErrorAction Stop
    $script:brokerProof.sameSession=($broker.SessionId -eq (Get-Process -Id $RootPid).SessionId)
    $script:brokerProof.sameExecutablePath=($broker.Path -ieq $ExpectedBinary)
    if(-not $script:brokerProof.sameSession -or -not $script:brokerProof.sameExecutablePath){return $null}
    $born=$broker.StartTime.ToUniversalTime()
    if($born -le $RootStart){return $null}
    $signature=Get-AuthenticodeSignature -LiteralPath $broker.Path
    $publisher=if($Browser -eq 'Edge'){'Microsoft Corporation'}else{'Google LLC'}
    if($signature.Status -ne 'Valid' -or -not $signature.SignerCertificate -or
       $signature.SignerCertificate.Subject -notmatch ('(?:^|,\s*)O='+[regex]::Escape($publisher)+'(?:,|$)')){return $null}
    $script:brokerProof.expectedPublisherSignature=$true
    $walkPid=$brokerPid
    $childBorn=[datetime]::MaxValue
    $visited=[Collections.Generic.HashSet[uint32]]::new()
    for($depth=0;$depth -lt 8;$depth++){
      if($walkPid -eq 0 -or -not $visited.Add($walkPid)){return $null}
      $record=Get-CimInstance Win32_Process -Filter "ProcessId = $walkPid" -ErrorAction Stop
      if(-not $record -or -not $record.CreationDate -or $record.ExecutablePath -ine $ExpectedBinary -or $record.SessionId -ne $broker.SessionId){return $null}
      $creation=$record.CreationDate.ToUniversalTime()
      if($creation -ge $childBorn){return $null}
      if($depth -eq 0){
        if([math]::Abs(($creation - $born).TotalMilliseconds) -gt 500){return $null}
        # This exact Chromium service is allowlisted; unknown Edge subtypes fail closed.
        $command=$record.CommandLine
        if(-not $command -or [regex]::Matches($command,'(?:^|\s)--type=utility(?:\s|$)').Count -ne 1 -or
           [regex]::Matches($command,'(?:^|\s)--utility-sub-type=chrome\.mojom\.UtilWin(?:\s|$)').Count -ne 1){return $null}
        $script:brokerProof.expectedServiceRole=$true
      }
      if($walkPid -eq $RootPid){
        if([math]::Abs(($creation - $RootStart).TotalMilliseconds) -gt 500){return $null}
        if(-not (Test-ExactRootOwner $Window $RootWindow $RootPid) -or (Get-WindowProcess $Window) -ne $brokerPid){return $null}
        $script:brokerProof.exactTimestampedLineage=$true
        return @{handle=$Window;pid=$brokerPid;born=$born}
      }
      $childBorn=$creation
      $walkPid=[uint32]$record.ParentProcessId
    }
  } catch {}
  return $null
}
function Test-BrokerIdentity($Attestation,[IntPtr]$Handle,[IntPtr]$RootWindow,[uint32]$RootPid,[datetime]$RootStart) {
  if(-not $Attestation -or $Attestation.handle -ne $Handle -or (Get-WindowProcess $Handle) -ne $Attestation.pid -or
     -not (Test-SaveDialogShape $Handle) -or -not (Test-ExactRootOwner $Handle $RootWindow $RootPid)){return $false}
  try {
    $process=Get-Process -Id $Attestation.pid -ErrorAction Stop
    $root=Get-Process -Id $RootPid -ErrorAction Stop
    return $process.StartTime.ToUniversalTime() -eq $Attestation.born -and $root.StartTime.ToUniversalTime() -eq $RootStart
  } catch {return $false}
}
function Get-NativeWindowFacts([uint32]$BrowserPid) {
  $dialogCount=0
  $sameProcessDialogCount=0
  $nativeDialogs=[Collections.Generic.List[object]]::new()
  $classes=[Collections.Generic.List[string]]::new()
  foreach($handle in [EarlierSaveDialog]::VisibleWindows()){
    $kind=[Text.StringBuilder]::new(128)
    [void][EarlierSaveDialog]::GetClassName($handle,$kind,$kind.Capacity)
    $class=$kind.ToString()
    if($class -ceq '#32770'){
      $dialogCount++
      if($nativeDialogs.Count -lt 8){
        $dialogPid=Get-WindowProcess $handle
        $process=Get-Process -Id $dialogPid -ErrorAction SilentlyContinue
        $processClass=if($dialogPid -eq $BrowserPid){'expected-browser'}elseif($process.ProcessName -ieq 'explorer'){'explorer'}elseif($process.ProcessName -in @('msedge','chrome')){'other-browser'}else{'other'}
        $title=[Text.StringBuilder]::new(256)
        [void][EarlierSaveDialog]::GetWindowText($handle,$title,$title.Capacity)
        $titleClass=if($title.ToString().Trim() -ieq 'Save As'){'save-as'}else{'other'}
        $nativeDialogs.Add(@{titleClass=$titleClass;ownerChainReachesExpectedBrowser=(Test-OwnerChain $handle $BrowserPid);processClass=$processClass})
      }
    }
    if((Get-WindowProcess $handle) -ne $BrowserPid){continue}
    if($class -ceq '#32770'){$sameProcessDialogCount++}
    if($classes.Count -lt 8){
      $classLabel=if($class -ceq '#32770'){'dialog'}elseif($class -cmatch '^Chrome_WidgetWin_[0-9]+$'){'chromium-window'}else{'other'}
      $classes.Add($classLabel)
    }
  }
  return @{anySessionDialogCount=$dialogCount;sameProcessDialogCount=$sameProcessDialogCount;sameProcessWindowClasses=@($classes.ToArray());nativeDialogs=@($nativeDialogs.ToArray())}
}
$script:brokerProof=@{candidateShape=$false;exactRootOwner=$false;fixtureFilename=$false;attempted=$false;sameSession=$false;sameExecutablePath=$false;expectedPublisherSignature=$false;expectedServiceRole=$false;exactTimestampedLineage=$false}
function Get-EdgeDocumentBoundaryClass($Node) {
  $known=@('edge://downloads','edge://downloads/','edge://downloads/all','edge://downloads/all/')
  try{
    $pattern=$null
    if($Node.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern,[ref]$pattern) -and
       ([string]$pattern.Current.Value).Trim() -in $known){return 'edge-downloads-value'}
    $pattern=$null
    if($Node.TryGetCurrentPattern([Windows.Automation.LegacyIAccessiblePattern]::Pattern,[ref]$pattern) -and
       ([string]$pattern.Current.Value).Trim() -in $known){return 'edge-downloads-legacy-value'}
  }catch{}
  return 'unidentified'
}
function Get-EdgeUiPathFacts($Node,$Root,[IntPtr]$Window,[uint32]$BrowserPid) {
  $state=@{rootReached=$false;rootHwndMatches=$false;differentPid=$false;documentSeen=$false;
    documentClass='none';multipleDocuments=$false;depthCapped=$false;depth='not-seen'}
  $walker=[Windows.Automation.TreeWalker]::RawViewWalker
  $documents=0
  try{
    for($i=0; $Node -and $i -lt 96; $i++){
      $s=$Node.Current
      if($s.ProcessId -ne $BrowserPid){$state.differentPid=$true}
      if($s.ControlType -eq [Windows.Automation.ControlType]::Document){
        $documents++
        $state.documentSeen=$true
        $state.multipleDocuments=$documents -gt 1
        $kind=Get-EdgeDocumentBoundaryClass $Node
        if($documents -eq 1){$state.documentClass=$kind}
        elseif($state.documentClass -ne $kind){$state.documentClass='mixed'}
      }
      if($Node.Equals($Root)){
        $state.rootReached=$true
        $state.rootHwndMatches=[IntPtr]$s.NativeWindowHandle -eq $Window
        $state.depth=if($i -le 10){'through-10'}elseif($i -le 32){'through-32'}else{'over-32'}
        return $state
      }
      $Node=$walker.GetParent($Node)
    }
    $state.depthCapped=$null -ne $Node
  }catch [Windows.Automation.ElementNotAvailableException]{}
  return $state
}

# Read-only diagnostics around the exact fixture node, not the complete desktop.
function Get-EdgeFixtureDiagnosticNeighborhood($Item,$Root,[IntPtr]$Window,[uint32]$BrowserPid,$Clock) {
  $walker=[Windows.Automation.TreeWalker]::RawViewWalker
  $buttons=[Collections.Generic.HashSet[string]]::new()
  $roles=[Collections.Generic.HashSet[string]]::new()
  $saveAsPath=$null
  $queue=[Collections.Generic.Queue[object]]::new()
  $visited=0
  try{
    $parent=$walker.GetParent($Item)
    if($parent){$queue.Enqueue(@{Element=$parent;Depth=0})}
    while($queue.Count -gt 0 -and $visited -lt 20 -and $Clock.ElapsedMilliseconds -lt 650){
      $node=$queue.Dequeue()
      $visited++
      $state=$node.Element.Current
      if($state.ProcessId -ne $BrowserPid -or $state.ControlType -eq [Windows.Automation.ControlType]::Document -or
         $state.ControlType -eq [Windows.Automation.ControlType]::Window){continue}
      if(-not $state.IsOffscreen){
        $role=switch ($state.ControlType) {
          ([Windows.Automation.ControlType]::Button) {'button';break}
          ([Windows.Automation.ControlType]::SplitButton) {'split-button';break}
          ([Windows.Automation.ControlType]::MenuItem) {'menu-item';break}
          ([Windows.Automation.ControlType]::Pane) {'pane';break}
          ([Windows.Automation.ControlType]::Group) {'group';break}
          ([Windows.Automation.ControlType]::Text) {'text';break}
          ([Windows.Automation.ControlType]::ListItem) {'list-item';break}
          default {'other'}
        }
        [void]$roles.Add($role)
        if($role -in @('button','split-button','menu-item')){
          $name=([string]$state.Name).Trim()
          $label=switch -Regex ($name) {
            '^More actions(?:\b|$)' {'more-actions';break}
            '^More options(?:\b|$)' {'more-options';break}
            '^(?:…|\.\.\.)$' {'ellipsis';break}
            '^Save as(?:\b|$)' {'save-as';break}
            '^Save$' {'save';break}
            '^Open(?: file)?$' {'open';break}
            '^Keep$' {'keep';break}
            '^Discard$' {'discard';break}
            '^Cancel$' {'cancel';break}
            '^Show in folder$' {'show-in-folder';break}
            default {'other'}
          }
          [void]$buttons.Add($label)
          if($label -ceq 'save-as' -and $null -eq $saveAsPath){$saveAsPath=Get-EdgeUiPathFacts $node.Element $Root $Window $BrowserPid}
        }
      }
      if($node.Depth -ge 3){continue}
      $child=$walker.GetFirstChild($node.Element)
      while($child -and ($visited+$queue.Count) -lt 20 -and $Clock.ElapsedMilliseconds -lt 650){
        $queue.Enqueue(@{Element=$child;Depth=$node.Depth+1})
        $child=$walker.GetNextSibling($child)
      }
    }
  }catch [Windows.Automation.ElementNotAvailableException]{}
  return @{buttons=@($buttons | Sort-Object);roles=@($roles | Sort-Object);visited=$visited;saveAsPath=$saveAsPath}
}

function Get-EdgeSecondaryWindowFacts([int]$BrowserPid,[IntPtr]$Primary,[string]$FixtureFile) {
  if ($Primary -eq [IntPtr]::Zero -or (Get-WindowProcess $Primary) -ne $BrowserPid) {
    return @{probeAvailable=$false;windowScanCapped=$false;windows=@()}
  }
  $windows=@([EarlierSaveDialog]::VisibleWindows() | Where-Object {
    $_ -ne $Primary -and (Get-WindowProcess $_) -eq $BrowserPid
  })
  $filename=[IO.Path]::GetFileName($FixtureFile)
  $stem=[IO.Path]::GetFileNameWithoutExtension($FixtureFile)
  $facts=[Collections.Generic.List[object]]::new()
  $budget=[Diagnostics.Stopwatch]::StartNew()
  $limit=128
  $walker=[Windows.Automation.TreeWalker]::RawViewWalker
  foreach($hwnd in ($windows | Select-Object -First 8)){
    if ($budget.ElapsedMilliseconds -ge 650) { break }
    $fact=@{
      rootAvailable=$false;scanCapped=$false;fixturePrefixSeen=$false;fixturePrefixVisible=$false
      fixtureVisibleWithoutHwnd=$false;saveAsPrefixVisible=$false;saveAsVisibleEnabled=$false
      saveAsVisibleWithoutHwnd=$false;relevantDepth='not-seen';fixtureNeighborhoodButtons=@();fixtureNeighborhoodRoles=@();fixtureNeighborhoodVisited=0;fixturePath=$null;fixtureSaveAsPath=$null
    }
    $buttons=[Collections.Generic.HashSet[string]]::new()
    $queue=[Collections.Generic.Queue[object]]::new()
    $visited=0
    try {
      $root=[Windows.Automation.AutomationElement]::FromHandle($hwnd)
      if($root){$fact.rootAvailable=$true;$queue.Enqueue(@{node=$root;depth=0})}
      while($queue.Count -gt 0 -and $visited -lt $limit -and $budget.ElapsedMilliseconds -lt 650){
        $item=$queue.Dequeue()
        $visited++
        try{
          $attributes=$item.node.Current
          if($attributes.ProcessId -ne $BrowserPid){continue}
          $name=([string]$attributes.Name).Trim()
          $visible=-not $attributes.IsOffscreen
          $zeroHandle=$attributes.NativeWindowHandle -eq 0
          $fileMatch=$stem.Length -gt 0 -and ($name.StartsWith($stem,[StringComparison]::OrdinalIgnoreCase) -or
            $name.IndexOf($filename,[StringComparison]::OrdinalIgnoreCase) -ge 0)
          $isButton=$attributes.ControlType -in @([Windows.Automation.ControlType]::Button,[Windows.Automation.ControlType]::MenuItem,[Windows.Automation.ControlType]::SplitButton)
          $isSaveAs=$isButton -and $name -match '^Save as(?:\b|…)'
          if($fileMatch){
            $fact.fixturePrefixSeen=$true
            if($visible){
              $fact.fixturePrefixVisible=$true
              if($zeroHandle){$fact.fixtureVisibleWithoutHwnd=$true}
              if($fact.fixtureNeighborhoodVisited -eq 0 -and $name.IndexOf($filename,[StringComparison]::OrdinalIgnoreCase) -ge 0){
                $fact.fixturePath=Get-EdgeUiPathFacts $item.node $root $hwnd $BrowserPid
                $factsNear=Get-EdgeFixtureDiagnosticNeighborhood $item.node $root $hwnd $BrowserPid $budget
                $fact.fixtureNeighborhoodButtons=$factsNear.buttons
                $fact.fixtureNeighborhoodRoles=$factsNear.roles
                $fact.fixtureNeighborhoodVisited=$factsNear.visited
                $fact.fixtureSaveAsPath=$factsNear.saveAsPath
              }
            }
          }
          if($visible -and $isButton){
            $tag=switch -Regex ($name) {
              '^Save as(?:\b|…)' {'save-as';break}
              '^Save$' {'save';break}
              '^More actions(?:\b|$)' {'more-actions';break}
              '^More options(?:\b|$)' {'more-options';break}
              '^(?:…|\.\.\.)$' {'ellipsis';break}
              '^Open(?: file)?$' {'open';break}
              '^Keep$' {'keep';break}
              '^Discard$' {'discard';break}
              '^Cancel$' {'cancel';break}
              '^Show in folder$' {'show-in-folder';break}
              default {'other'}
            }
            [void]$buttons.Add($tag)
          }
          if($visible -and $isSaveAs) {
            $fact.saveAsPrefixVisible=$true
            $fact.saveAsVisibleEnabled=$fact.saveAsVisibleEnabled -or $attributes.IsEnabled
            if($zeroHandle){$fact.saveAsVisibleWithoutHwnd=$true}
          }
          if($visible -and ($fileMatch -or $isSaveAs) -and $fact.relevantDepth -ceq 'not-seen'){
            $fact.relevantDepth=if($item.depth -le 2){'near-root'}elseif($item.depth -le 6){'nested'}else{'deep'}
          }
          if($item.depth -ge 10){$fact.scanCapped=$true;continue}
          $child=$walker.GetFirstChild($item.node)
          while($child -and $visited+$queue.Count -lt $limit -and $budget.ElapsedMilliseconds -lt 650){
            $queue.Enqueue(@{node=$child;depth=$item.depth+1})
            $child=$walker.GetNextSibling($child)
          }
          if($child){$fact.scanCapped=$true}
        }catch [Windows.Automation.ElementNotAvailableException]{continue}
      }
    }catch [Windows.Automation.ElementNotAvailableException]{}
    if($queue.Count -gt 0){$fact.scanCapped=$true}
    $fact.buttonKinds=@($buttons | Sort-Object)
    $facts.Add($fact)
  }
  return @{probeAvailable=$true;windowScanCapped=$facts.Count -lt $windows.Count;windows=@($facts.ToArray())}
}

# Edge's download UI can be in a deep secondary native widget. Search by
# exact action name, then prove the same fixture in its local neighborhood.
$script:edgeHandoff=@{fixtureMatched=$false;saveAsMatched=$false;ambiguous=$false;invoked=$false;verifiedSecondaryRoot=$false;directScanComplete=$false;moreMatched=$false;moreInvoked=$false;menuOpened=$false;menuSaveAsMatched=$false;neighborhoodFixtureMatched=$false;neighborhoodSaveAsMatched=$false;neighborhoodFocusVerified=$false;neighborhoodScanCapped=$false;liveDocumentPruned=$false;liveDocumentClass='none';route='none'}
function Test-OwnedEdgeSecondary([IntPtr]$Window,[IntPtr]$Primary,[uint32]$RootPid) {
  if($Window -eq [IntPtr]::Zero -or $Window -eq $Primary -or
     -not [EarlierSaveDialog]::IsWindowVisible($Window) -or (Get-WindowProcess $Window) -ne $RootPid -or
     -not (Test-ExactRootOwner $Window $Primary $RootPid)){return $false}
  $kind=[Text.StringBuilder]::new(128)
  [void][EarlierSaveDialog]::GetClassName($Window,$kind,$kind.Capacity)
  return $kind.ToString() -cmatch '^Chrome_WidgetWin_[0-9]+$'
}
function Get-EdgeChromeLineage($Element,$Root,[IntPtr]$Window,[uint32]$RootPid) {
  $ancestors=[Collections.Generic.List[Windows.Automation.AutomationElement]]::new()
  $walker=[Windows.Automation.TreeWalker]::RawViewWalker
  for($depth=0; $Element -and $depth -lt 96; $depth++){
    $state=$Element.Current
    if($state.ProcessId -ne $RootPid -or $state.ControlType -eq [Windows.Automation.ControlType]::Document){return $null}
    if($Element.Equals($Root)){
      if([IntPtr]$state.NativeWindowHandle -eq $Window){return ,$ancestors.ToArray()}
      return $null
    }
    $ancestors.Add($Element)
    $Element=$walker.GetParent($Element)
  }
  return $null
}
function Test-EdgeFixtureNode($Node,[uint32]$RootPid,[string]$FixtureToken) {
  $state=$Node.Current
  if($state.ProcessId -ne $RootPid -or $state.IsOffscreen -or
     $state.ControlType -eq [Windows.Automation.ControlType]::Document){return $false}
  foreach($text in @($state.Name,$state.HelpText)){
    if($text -and [regex]::IsMatch($text,$FixtureToken,[Text.RegularExpressions.RegexOptions]::IgnoreCase)){return $true}
  }
  if($state.ControlType -in @([Windows.Automation.ControlType]::Edit,[Windows.Automation.ControlType]::Text,[Windows.Automation.ControlType]::ListItem)){
    $value=$null
    if($Node.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern,[ref]$value) -and
       $value.Current.Value -and [regex]::IsMatch($value.Current.Value,$FixtureToken,[Text.RegularExpressions.RegexOptions]::IgnoreCase)){return $true}
  }
  return $false
}
function Test-EdgeFixtureNeighborhood($Lineage,[uint32]$RootPid,[string]$FixtureToken,$Clock) {
  $target=$Lineage[0]
  if(Test-EdgeFixtureNode $target $RootPid $FixtureToken){return $true}
  $walker=[Windows.Automation.TreeWalker]::RawViewWalker
  for($up=1; $up -lt $Lineage.Count -and $up -le 4 -and $Clock.ElapsedMilliseconds -lt 900; $up++){
    $group=$Lineage[$up]
    if($group.Current.ControlType -notin @([Windows.Automation.ControlType]::Group,[Windows.Automation.ControlType]::ListItem,
        [Windows.Automation.ControlType]::Pane,[Windows.Automation.ControlType]::Menu)){continue}
    $queue=[Collections.Generic.Queue[object]]::new()
    $queue.Enqueue(@{Element=$group;Depth=0})
    $visited=0
    while($queue.Count -gt 0 -and $visited -lt 48 -and $Clock.ElapsedMilliseconds -lt 900){
      $item=$queue.Dequeue()
      $visited++
      $state=$item.Element.Current
      if($state.ProcessId -ne $RootPid -or $state.ControlType -eq [Windows.Automation.ControlType]::Document -or
         $state.ControlType -eq [Windows.Automation.ControlType]::Window){continue}
      if(-not $item.Element.Equals($target) -and (Test-EdgeFixtureNode $item.Element $RootPid $FixtureToken)){return $true}
      if($item.Depth -ge 4){continue}
      $child=$walker.GetFirstChild($item.Element)
      while($child -and ($visited+$queue.Count) -lt 48 -and $Clock.ElapsedMilliseconds -lt 900){
        $queue.Enqueue(@{Element=$child;Depth=$item.Depth+1})
        $child=$walker.GetNextSibling($child)
      }
    }
  }
  return $false
}
function Get-EdgeSecondarySaveAction([IntPtr]$Primary,[uint32]$RootPid,[string]$FixtureFile,[switch]$More) {
  $filename=[IO.Path]::GetFileName($FixtureFile)
  if(-not $More){$script:edgeHandoff.directScanComplete=$false}
  if([string]::IsNullOrEmpty($filename)){return $null}
  # Explicit names only, including contextual names that contain this exact filename.
  $names=@('Save as','Save as...','Save as…',("Save as "+$filename),("Save as: "+$filename),("Save as "+[char]34+$filename+[char]34))
  if($More){
    $names=@('More actions','More options','…','...',("More actions for "+$filename),("More options for "+$filename),
      ("More actions: "+$filename),("More options: "+$filename))
  }
  $token='(?<![\p{L}\p{N}._-])'+[regex]::Escape($filename)+'(?![\p{L}\p{N}._-])'
  $ae=[Windows.Automation.AutomationElement]
  [Windows.Automation.Condition[]]$conditions=@($names | ForEach-Object{
    [Windows.Automation.PropertyCondition]::new($ae::NameProperty,$_ ,[Windows.Automation.PropertyConditionFlags]::IgnoreCase)
  })
  $nameFilter=[Windows.Automation.OrCondition]::new($conditions)
  $windows=@([EarlierSaveDialog]::VisibleWindows() | Where-Object {Test-OwnedEdgeSecondary $_ $Primary $RootPid})
  if($windows.Count -gt 8){$script:edgeHandoff.ambiguous=$true;return $null}
  $clock=[Diagnostics.Stopwatch]::StartNew()
  $targets=[Collections.Generic.List[object]]::new()
  foreach($hwnd in $windows){
    if($clock.ElapsedMilliseconds -ge 900){return $null}
    try{
      $root=[Windows.Automation.AutomationElement]::FromHandle($hwnd)
      if(-not $root -or [IntPtr]$root.Current.NativeWindowHandle -ne $hwnd -or $root.Current.ProcessId -ne $RootPid){continue}
      $script:edgeHandoff.verifiedSecondaryRoot=$true
      $nodes=$root.FindAll([Windows.Automation.TreeScope]::Descendants,$nameFilter)
      if($nodes.Count -gt 16){$script:edgeHandoff.ambiguous=$true;return $null}
      foreach($node in $nodes){
        if($clock.ElapsedMilliseconds -ge 900){return $null}
        $s=$node.Current
        if($s.Name -notin $names -or $s.IsOffscreen -or -not $s.IsEnabled -or
           $s.ControlType -notin @([Windows.Automation.ControlType]::Button,[Windows.Automation.ControlType]::MenuItem,
             [Windows.Automation.ControlType]::SplitButton)){continue}
        $lineage=Get-EdgeChromeLineage $node $root $hwnd $RootPid
        if($null -eq $lineage -or $lineage.Count -lt 1){continue}
        if(-not $More){$script:edgeHandoff.saveAsMatched=$true}
        if(-not (Test-EdgeFixtureNeighborhood $lineage $RootPid $token $clock)){continue}
        $script:edgeHandoff.fixtureMatched=$true
        if($More){$script:edgeHandoff.moreMatched=$true}
        if(-not ($targets | Where-Object {$_.Control.Equals($node)})){
          $targets.Add(@{Control=$node;Root=$root;Hwnd=$hwnd;Name=$s.Name;Token=$token})
        }
      }
    }catch [Windows.Automation.ElementNotAvailableException]{return $null}
  }
  if(-not $More){$script:edgeHandoff.directScanComplete=$true}
  if($targets.Count -gt 1){$script:edgeHandoff.ambiguous=$true;return $null}
  if($targets.Count -eq 1){return $targets[0]}
  return $null
}
function Test-EdgeFocusedSaveAction($Action,[IntPtr]$Primary,[uint32]$RootPid) {
  try{
    if(-not (Test-OwnedEdgeSecondary $Action.Hwnd $Primary $RootPid)){return $false}
    $focus=[Windows.Automation.AutomationElement]::FocusedElement
    if(-not $focus -or -not $focus.Equals($Action.Control)){return $false}
    $state=$focus.Current
    if($state.Name -cne $Action.Name -or -not $state.IsEnabled -or $state.IsOffscreen -or -not $state.HasKeyboardFocus){return $false}
    $lineage=Get-EdgeChromeLineage $focus $Action.Root $Action.Hwnd $RootPid
    if($null -eq $lineage -or $lineage.Count -lt 1){return $false}
    return (Test-EdgeFixtureNeighborhood $lineage $RootPid $Action.Token ([Diagnostics.Stopwatch]::StartNew()))
  }catch [Windows.Automation.ElementNotAvailableException]{return $false}
}

function Get-EdgeRelatedMenuRoots($More,[IntPtr]$Primary,[uint32]$RootPid) {
  if(-not (Test-OwnedEdgeSecondary $More.Hwnd $Primary $RootPid)){return @()}
  $other=@([EarlierSaveDialog]::VisibleWindows() | Where-Object {
    $_ -ne $More.Hwnd -and (Get-WindowProcess $_) -eq $RootPid -and
      (Test-ExactRootOwner $_ $More.Hwnd $RootPid)
  })
  if($other.Count -gt 7){return @()}
  return @($More.Hwnd)+$other
}
function Get-EdgeVisibleMenuSnapshot($More,[IntPtr]$Primary,[uint32]$RootPid) {
  $roots=@(Get-EdgeRelatedMenuRoots $More $Primary $RootPid)
  if($roots.Count -lt 1){return $null}
  $menus=[Collections.Generic.List[object]]::new()
  $clock=[Diagnostics.Stopwatch]::StartNew()
  $filter=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,
    [Windows.Automation.ControlType]::Menu)
  $seen=[Collections.Generic.HashSet[string]]::new()
  foreach($hwnd in $roots) {
    if($clock.ElapsedMilliseconds -ge 850){return $null}
    try{
      $root=[Windows.Automation.AutomationElement]::FromHandle($hwnd)
      if(-not $root -or [IntPtr]$root.Current.NativeWindowHandle -ne $hwnd -or $root.Current.ProcessId -ne $RootPid){return $null}
      $found=$root.FindAll([Windows.Automation.TreeScope]::Subtree,$filter)
      if($found.Count -gt 24){return $null}
      foreach($menu in $found){
        if($clock.ElapsedMilliseconds -ge 850){return $null}
        $s=$menu.Current
        if($s.IsOffscreen -or $s.ProcessId -ne $RootPid){continue}
        if(-not $menu.Equals($root)){
          $chain=Get-EdgeChromeLineage $menu $root $hwnd $RootPid
          if($null -eq $chain -or $chain.Count -lt 1){continue}
        }
        $key=$menu.GetRuntimeId() -join ':'
        if($key -and $seen.Add($key)){$menus.Add(@{Menu=$menu;Key=$key;Root=$root;Hwnd=$hwnd})}
      }
    }catch [Windows.Automation.ElementNotAvailableException]{return $null}
  }
  return @{Menus=$menus.ToArray()}
}
function Get-EdgeMenuSaveAction($More,$Before,[IntPtr]$Primary,[uint32]$RootPid,[string]$FixtureFile) {
  $after=Get-EdgeVisibleMenuSnapshot $More $Primary $RootPid
  if($null -eq $after){return $null}
  $prior=@($Before.Menus | ForEach-Object{$_.Key})
  $new=@($after.Menus | Where-Object {$_.Key -notin $prior})
  if($new.Count -ne 1){return $null}
  $scope=$new[0]
  $script:edgeHandoff.menuOpened=$true
  $filename=[IO.Path]::GetFileName($FixtureFile)
  $names=@('Save as','Save as...','Save as…',("Save as "+$filename),("Save as: "+$filename),("Save as "+[char]34+$filename+[char]34))
  [Windows.Automation.Condition[]]$conditions=@($names | ForEach-Object{
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,$_ ,
      [Windows.Automation.PropertyConditionFlags]::IgnoreCase)
  })
  $valid=[Collections.Generic.List[object]]::new()
  try{
    $nodes=$scope.Menu.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.OrCondition]::new($conditions))
    if($nodes.Count -gt 12){return $null}
    foreach($node in $nodes){
      $state=$node.Current
      if($state.Name -notin $names -or $state.IsOffscreen -or -not $state.IsEnabled -or
         $state.ControlType -notin @([Windows.Automation.ControlType]::Button,[Windows.Automation.ControlType]::MenuItem)){continue}
      $lineage=Get-EdgeChromeLineage $node $scope.Root $scope.Hwnd $RootPid
      if($null -eq $lineage -or $lineage.Count -lt 1){continue}
      if(-not $scope.Menu.Equals($scope.Root) -and -not ($lineage | Where-Object{$_.Equals($scope.Menu)})){continue}
      $valid.Add(@{Control=$node;Name=$state.Name;Root=$scope.Root;Hwnd=$scope.Hwnd;Menu=$scope.Menu;MenuKey=$scope.Key})
    }
  }catch [Windows.Automation.ElementNotAvailableException]{return $null}
  if($valid.Count -gt 1){$script:edgeHandoff.ambiguous=$true;return $null}
  if($valid.Count -eq 1){$script:edgeHandoff.menuSaveAsMatched=$true;return $valid[0]}
  return $null
}
function Test-EdgeMenuSaveFocus($Action,$More,[IntPtr]$Primary,[uint32]$RootPid) {
  try {
    if($Action.Hwnd -notin @(Get-EdgeRelatedMenuRoots $More $Primary $RootPid) -or $Action.Menu.Current.IsOffscreen -or
         ($Action.Menu.GetRuntimeId() -join ':') -ne $Action.MenuKey){return $false}
    $focus=[Windows.Automation.AutomationElement]::FocusedElement
    if(-not $focus -or -not $focus.Equals($Action.Control)){return $false}
    $state=$focus.Current
    if($state.Name -cne $Action.Name -or -not $state.IsEnabled -or $state.IsOffscreen -or -not $state.HasKeyboardFocus){return $false}
    $lineage=Get-EdgeChromeLineage $focus $Action.Root $Action.Hwnd $RootPid
    if($null -eq $lineage -or $lineage.Count -lt 1){return $false}
    return $Action.Menu.Equals($Action.Root) -or [bool]($lineage | Where-Object{$_.Equals($Action.Menu)})
  }catch [Windows.Automation.ElementNotAvailableException]{return $false}
}

# In Edge the browser-rendered native button's accessible Name may append
# presentation text. Start from the exact filename row rather than searching
# the whole tree for an exact string. This is separate from menu handling.
function Get-EdgeRawFixtureRowSaveButton($Anchor,$Root,[IntPtr]$Window,[uint32]$RootPid,[string]$FileToken,$Clock) {
  $attributes=$Anchor.Current
  if($attributes.IsOffscreen -or $attributes.ProcessId -ne $RootPid -or
     -not [regex]::IsMatch(([string]$attributes.Name),$FileToken,[Text.RegularExpressions.RegexOptions]::IgnoreCase)){return $null}
  $chain=Get-EdgeChromeLineage $Anchor $Root $Window $RootPid
  if($null -eq $chain -or $chain.Count -lt 2){return $null}
  $row=$chain[1]
  $state=$row.Current
  if($state.IsOffscreen -or $state.ControlType -eq [Windows.Automation.ControlType]::Window){return $null}
  $script:edgeHandoff.neighborhoodFixtureMatched=$true
  $buttons=[Collections.Generic.List[object]]::new()
  $queue=[Collections.Generic.Queue[object]]::new()
  $queue.Enqueue(@{Element=$row;Depth=0})
  $walker=[Windows.Automation.TreeWalker]::RawViewWalker
  $visited=0
  $complete=$true
  while($queue.Count -gt 0 -and $visited -lt 24 -and $Clock.ElapsedMilliseconds -lt 1200){
    $item=$queue.Dequeue()
    $visited++
    $node=$item.Element
    $s=$node.Current
    if($s.ProcessId -ne $RootPid -or $s.ControlType -in @([Windows.Automation.ControlType]::Document,[Windows.Automation.ControlType]::Window,[Windows.Automation.ControlType]::Menu)){continue}
    $name=([string]$s.Name).Trim()
    if(-not $s.IsOffscreen -and $s.IsEnabled -and $s.ControlType -eq [Windows.Automation.ControlType]::Button -and
       $name -match '^Save as(?![\p{L}\p{N}_])'){
      $buttonChain=Get-EdgeChromeLineage $node $Root $Window $RootPid
      if($null -ne $buttonChain -and $buttonChain.Count -gt 1 -and
         ($buttonChain | Select-Object -Skip 1 -First 3 | Where-Object {$_.Equals($row)}) -and
         -not ($buttons | Where-Object{$_.Control.Equals($node)})){
        $script:edgeHandoff.neighborhoodSaveAsMatched=$true
        $buttons.Add(@{Control=$node;Name=$s.Name;Root=$Root;Hwnd=$Window;Anchor=$Anchor;Row=$row;Token=$FileToken;Neighborhood=$true})
      }
    }
    if($item.Depth -ge 3){continue}
    $child=$walker.GetFirstChild($node)
    while($child -and ($visited+$queue.Count) -lt 24 -and $Clock.ElapsedMilliseconds -lt 1200){
      $queue.Enqueue(@{Element=$child;Depth=$item.Depth+1})
      $child=$walker.GetNextSibling($child)
    }
    if($child){$complete=$false}
  }
  if($queue.Count -gt 0 -or -not $complete){$script:edgeHandoff.neighborhoodScanCapped=$true;return $null}
  if($buttons.Count -gt 1){$script:edgeHandoff.ambiguous=$true;return $null}
  if($buttons.Count -eq 1){return $buttons[0]}
  return $null
}
function Get-EdgeRawFixtureSaveAction([IntPtr]$Primary,[uint32]$RootPid,[string]$FixtureFile) {
  $filename=[IO.Path]::GetFileName($FixtureFile)
  if([string]::IsNullOrEmpty($filename)){return $null}
  $token='(?<![\p{L}\p{N}._-])'+[regex]::Escape($filename)+'(?![\p{L}\p{N}._-])'
  $wins=@([EarlierSaveDialog]::VisibleWindows() | Where-Object {Test-OwnedEdgeSecondary $_ $Primary $RootPid})
  if($wins.Count -gt 8){$script:edgeHandoff.ambiguous=$true;return $null}
  $clock=[Diagnostics.Stopwatch]::StartNew()
  $walker=[Windows.Automation.TreeWalker]::RawViewWalker
  $eligible=[Collections.Generic.List[object]]::new()
  foreach($window in $wins){
    if($clock.ElapsedMilliseconds -ge 1200){$script:edgeHandoff.neighborhoodScanCapped=$true;return $null}
    try{
      $root=[Windows.Automation.AutomationElement]::FromHandle($window)
      if(-not $root -or [IntPtr]$root.Current.NativeWindowHandle -ne $window -or $root.Current.ProcessId -ne $RootPid){continue}
      $script:edgeHandoff.verifiedSecondaryRoot=$true
      $queue=[Collections.Generic.Queue[object]]::new()
      $queue.Enqueue(@{Element=$root;Depth=0})
      $seen=0
      while($queue.Count -gt 0 -and $seen -lt 128 -and $clock.ElapsedMilliseconds -lt 1200){
        $next=$queue.Dequeue()
        $seen++
        $node=$next.Element
        $s=$node.Current
        if($s.ProcessId -ne $RootPid){continue}
        if($s.ControlType -eq [Windows.Automation.ControlType]::Document){
          if(-not $script:edgeHandoff.liveDocumentPruned){
            $script:edgeHandoff.liveDocumentPruned=$true
            $script:edgeHandoff.liveDocumentClass=Get-EdgeDocumentBoundaryClass $node
          }
          continue
        }
        if(-not $s.IsOffscreen -and [regex]::IsMatch(([string]$s.Name),$token,[Text.RegularExpressions.RegexOptions]::IgnoreCase)){
          $action=Get-EdgeRawFixtureRowSaveButton $node $root $window $RootPid $token $clock
          if($script:edgeHandoff.ambiguous){return $null}
          if($action -and -not ($eligible | Where-Object{$_.Control.Equals($action.Control)})){$eligible.Add($action)}
        }
        if($next.Depth -ge 10){continue}
        $child=$walker.GetFirstChild($node)
        while($child -and ($seen+$queue.Count) -lt 128 -and $clock.ElapsedMilliseconds -lt 1200){
          $queue.Enqueue(@{Element=$child;Depth=$next.Depth+1})
          $child=$walker.GetNextSibling($child)
        }
        if($child){$script:edgeHandoff.neighborhoodScanCapped=$true}
      }
      if($queue.Count -gt 0){$script:edgeHandoff.neighborhoodScanCapped=$true}
    }catch [Windows.Automation.ElementNotAvailableException]{return $null}
  }
  if($clock.ElapsedMilliseconds -ge 1200){$script:edgeHandoff.neighborhoodScanCapped=$true;return $null}
  if($eligible.Count -gt 1){$script:edgeHandoff.ambiguous=$true;return $null}
  if($eligible.Count -eq 1){return $eligible[0]}
  return $null
}
function Test-EdgeRawFixtureSaveFocus($Action,[IntPtr]$Primary,[uint32]$RootPid) {
  try {
    if(-not (Test-OwnedEdgeSecondary $Action.Hwnd $Primary $RootPid)){return $false}
    $focus=[Windows.Automation.AutomationElement]::FocusedElement
    if(-not $focus -or -not $focus.Equals($Action.Control) -or -not $focus.Current.HasKeyboardFocus){return $false}
    $clock=[Diagnostics.Stopwatch]::StartNew()
    $check=Get-EdgeRawFixtureRowSaveButton $Action.Anchor $Action.Root $Action.Hwnd $RootPid $Action.Token $clock
    if(-not $check -or -not $check.Control.Equals($Action.Control) -or -not $check.Row.Equals($Action.Row) -or
       $check.Name -cne $Action.Name){return $false}
    $again=[Windows.Automation.AutomationElement]::FocusedElement
    return $again -and $again.Equals($Action.Control) -and $again.Current.HasKeyboardFocus
  }catch [Windows.Automation.ElementNotAvailableException]{return $false}
}

function Write-NativeResult([hashtable]$Result) {
  $Result.brokerProof=$script:brokerProof
  $Result.browser=$Browser
  foreach($entry in (Get-NativeWindowFacts $ExpectedPid).GetEnumerator()){
    $Result[$entry.Key]=$entry.Value
  }
  if($Browser -ceq 'Edge'){
    $Result.edgeHandoff=$script:edgeHandoff
    try {
      $Result.edgeSecondaryUia=Get-EdgeSecondaryWindowFacts $ExpectedPid ([IntPtr]$parent) $ExpectedFile
    }catch{
      $Result.edgeSecondaryUia=@{probeAvailable=$false;windowScanCapped=$false;windows=@()}
    }
  }
  $Result | ConvertTo-Json -Compress -Depth 6
}
function Test-ExactExportFocus([IntPtr]$Window) {
  if (-not [EarlierSaveDialog]::HasGuiFocus($Window)) { return $false }
  try {
    $node=[Windows.Automation.AutomationElement]::FocusedElement
    if(-not $node -or $node.Current.ControlType -ne [Windows.Automation.ControlType]::Button -or
       $node.Current.Name -cne 'Export metadata backup' -or $node.Current.IsOffscreen -or -not $node.Current.IsEnabled){
      return $false
    }
    $document=$false
    $walker=[Windows.Automation.TreeWalker]::RawViewWalker
    for ($depth=0;$node -and $depth -lt 32;$depth++){
      if($node.Current.ControlType -eq [Windows.Automation.ControlType]::Document){$document=$true}
      if($document -and [EarlierSaveDialog]::OwnsHwndRoot($Window,[IntPtr]$node.Current.NativeWindowHandle)){return $true}
      $node=$walker.GetParent($node)
    }
  } catch [Windows.Automation.ElementNotAvailableException] {}
  return $false
}
function Test-BrowserChrome($Element,[uint32]$BrowserPid) {
  $walker=[Windows.Automation.TreeWalker]::RawViewWalker
  for ($depth=0; $Element -and $depth -lt 32; $depth++) {
    if ($Element.Current.ProcessId -ne $BrowserPid -or $Element.Current.ControlType -eq [Windows.Automation.ControlType]::Document) { return $false }
    if ($Element.Current.ControlType -eq [Windows.Automation.ControlType]::Window) { return $true }
    $Element=$walker.GetParent($Element)
  }
  return $false
}
if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) {
  Write-NativeResult @{nativeSaveAs=$false;code='native-window-unavailable'}
  exit 1
}
if ($WaitForReadySignal) {
  # Parent restores and verifies app focus only after compilation is complete.
  [Console]::Out.WriteLine('EARLIER_NATIVE_SAVE_AS_READY')
  [Console]::Out.Flush()
  $signal=[Console]::In.ReadLine()
  if ($signal -cne 'ARM_EARLIER_EXPORT') {
    @{nativeSaveAs=$false;code='invalid-native-arm-signal';browser=$Browser} | ConvertTo-Json -Compress
    exit 1
  }
}
if (Test-Path -LiteralPath $ExpectedFile) { throw 'Disposable fixture download already exists before export.' }
$parent=[EarlierSaveDialog]::GetForegroundWindow()
$ownerPid=Get-WindowProcess $parent
$expectedName=if($Browser -eq 'Edge'){'msedge.exe'}else{'chrome.exe'}
$owner=Get-Process -Id $ExpectedPid -ErrorAction SilentlyContinue
if ($ownerPid -ne $ExpectedPid -or -not $owner -or
    $owner.SessionId -ne (Get-Process -Id $PID).SessionId -or
    $owner.Path -ne $ExpectedBinary -or [IO.Path]::GetFileName($owner.Path) -ne $expectedName) {
  Write-NativeResult @{nativeSaveAs=$false;code='foreground-owner-mismatch'}
  exit 1
}
if (@([EarlierSaveDialog]::VisibleWindows() | Where-Object { Is-ExpectedSaveDialog $_ $ownerPid }).Count -ne 0) {
  Write-NativeResult @{nativeSaveAs=$false;code='native-dialog-already-present'}
  exit 1
}
if ([EarlierSaveDialog]::GetForegroundWindow() -ne $parent) {
  Write-NativeResult @{nativeSaveAs=$false;code='foreground-changed-before-export'}
  exit 1
}
$focusDeadline=[Diagnostics.Stopwatch]::StartNew()
while(-not (Test-ExactExportFocus $parent) -and $focusDeadline.ElapsedMilliseconds -lt 2500) { Start-Sleep -Milliseconds 80 }
if(-not (Test-ExactExportFocus $parent)){
  Write-NativeResult @{nativeSaveAs=$false;code='export-gui-focus-not-verified';guiFocus=[EarlierSaveDialog]::HasGuiFocus($parent)}
  exit 1
}
if(-not [EarlierSaveDialog]::SendEnter($parent)){
  Write-NativeResult @{nativeSaveAs=$false;code='export-scancode-not-sent'}
  exit 1
}
$deadline=[DateTime]::UtcNow.AddSeconds(12)
$usedBrowserFlyout=$false
$edgeScan=[Diagnostics.Stopwatch]::StartNew()
$edgeMore=$null
$edgeMenuBefore=$null
$edgeMenuActionAttempted=$false
$rootStart=$owner.StartTime.ToUniversalTime()
$verifiedBroker=$null
$brokerAttestationAttempted=$false
$filenameSeen=$false
$saveAsButtonSeen=$false
$ownedNativeDialogSeen=$false
do {
  $dialog=[EarlierSaveDialog]::GetForegroundWindow()
  $ownedDialogs=@([EarlierSaveDialog]::VisibleWindows() | Where-Object { Is-ExpectedSaveDialog $_ $ownerPid })
  $ownedNativeDialogSeen=$ownedNativeDialogSeen -or $ownedDialogs.Count -gt 0
  if ($ownedDialogs.Count -eq 1 -and $dialog -eq $ownedDialogs[0] -and (Is-ExpectedSaveDialog $dialog $ownerPid)) { break }
  $brokerCandidate=$false
  if ($ownedDialogs.Count -eq 0 -and -not $brokerAttestationAttempted -and (Get-WindowProcess $dialog) -ne $ownerPid -and (Test-SaveDialogShape $dialog)) {
    $script:brokerProof.candidateShape=$true
    if(Test-ExactRootOwner $dialog $parent $ownerPid){
      $script:brokerProof.exactRootOwner=$true
      if(Test-FixtureFilename $dialog){
        $script:brokerProof.fixtureFilename=$true
        $brokerCandidate=$true
      }
    }
  }
  if ($brokerCandidate) {
    $brokerAttestationAttempted=$true
    $verifiedBroker=Get-VerifiedBroker $dialog $ownerPid $parent $rootStart
    if ($verifiedBroker -and [EarlierSaveDialog]::GetForegroundWindow() -eq $dialog) { break }
    $verifiedBroker=$null
  }
  if (Test-Path -LiteralPath $ExpectedFile) {
    Write-NativeResult @{nativeSaveAs=$false;code='auto-saved';flyoutFilename=$filenameSeen;flyoutSaveAs=$saveAsButtonSeen;signedForeground=((Get-WindowProcess $dialog) -eq $ownerPid)}
    exit 1
  }
  if (-not $ObserveOnlyEdgeBrowserFlyout -and -not $usedBrowserFlyout -and $Browser -ceq 'Edge' -and (Get-WindowProcess $dialog) -eq $ownerPid -and
      $edgeScan.ElapsedMilliseconds -ge 250 -and -not $script:edgeHandoff.ambiguous) {
    $edgeScan.Restart()
    $action=if($edgeMore){Get-EdgeMenuSaveAction $edgeMore $edgeMenuBefore $parent $ownerPid $ExpectedFile}
      else {Get-EdgeRawFixtureSaveAction $parent $ownerPid $ExpectedFile}
    if(-not $action -and -not $edgeMore -and -not $script:edgeHandoff.ambiguous -and -not $script:edgeHandoff.neighborhoodSaveAsMatched){
      $action=Get-EdgeSecondarySaveAction $parent $ownerPid $ExpectedFile
    }
    $filenameSeen=$filenameSeen -or $script:edgeHandoff.fixtureMatched -or $script:edgeHandoff.neighborhoodFixtureMatched
    $saveAsButtonSeen=$saveAsButtonSeen -or $script:edgeHandoff.saveAsMatched -or $script:edgeHandoff.neighborhoodSaveAsMatched
    if($action){
      try{$action.Control.SetFocus()}catch{
        Write-NativeResult @{nativeSaveAs=$false;code='edge-save-as-focus-not-verified'}
        exit 1
      }
      $edgeActionVerified=if($edgeMore){Test-EdgeMenuSaveFocus $action $edgeMore $parent $ownerPid}
        elseif($action.Neighborhood){Test-EdgeRawFixtureSaveFocus $action $parent $ownerPid}
        else {Test-EdgeFocusedSaveAction $action $parent $ownerPid}
      if($action.Neighborhood){$script:edgeHandoff.neighborhoodFocusVerified=$edgeActionVerified -eq $true}
      if(-not $edgeActionVerified){
        Write-NativeResult @{nativeSaveAs=$false;code='edge-save-as-focus-not-verified'}
        exit 1
      }
      $flyoutWindow=[EarlierSaveDialog]::GetForegroundWindow()
      if($flyoutWindow -ne $action.Hwnd -and $flyoutWindow -ne $parent){
        Write-NativeResult @{nativeSaveAs=$false;code='edge-save-as-foreground-not-owned'}
        exit 1
      }
      if(-not [EarlierSaveDialog]::SendEnter($flyoutWindow)){
        Write-NativeResult @{nativeSaveAs=$false;code='flyout-scancode-not-sent'}
        exit 1
      }
      $script:edgeHandoff.invoked=$true
      $script:edgeHandoff.route=if($edgeMore){'fixture-menu'}elseif($action.Neighborhood){'fixture-neighborhood'}else{'direct'}
      $usedBrowserFlyout=$true
    } elseif(-not $edgeMenuActionAttempted -and $script:edgeHandoff.directScanComplete -and -not $script:edgeHandoff.ambiguous -and
        -not $script:edgeHandoff.neighborhoodSaveAsMatched) {
      $more=Get-EdgeSecondarySaveAction $parent $ownerPid $ExpectedFile -More
      if($more){
        $before=Get-EdgeVisibleMenuSnapshot $more $parent $ownerPid
        if($null -ne $before){
          $edgeMenuActionAttempted=$true
          try{$more.Control.SetFocus()}catch{
            Write-NativeResult @{nativeSaveAs=$false;code='edge-exact-more-focus-not-verified'}
            exit 1
          }
          if(-not (Test-EdgeFocusedSaveAction $more $parent $ownerPid)){
            Write-NativeResult @{nativeSaveAs=$false;code='edge-exact-more-focus-not-verified'}
            exit 1
          }
          $menuWindow=[EarlierSaveDialog]::GetForegroundWindow()
          if(($menuWindow -ne $more.Hwnd -and $menuWindow -ne $parent) -or -not [EarlierSaveDialog]::SendEnter($menuWindow)){
            Write-NativeResult @{nativeSaveAs=$false;code='edge-exact-more-scancode-not-sent'}
            exit 1
          }
          $script:edgeHandoff.moreInvoked=$true
          $edgeMenuBefore=$before
          $edgeMore=$more
        }
      }
    }
  } elseif (-not $usedBrowserFlyout -and $Browser -ceq 'Chrome' -and (Get-WindowProcess $dialog) -eq $ownerPid) {
    $filename=[IO.Path]::GetFileName($ExpectedFile)
    $candidateControls=[Collections.Generic.List[Windows.Automation.AutomationElement]]::new()
    $browserWindows=@($dialog)+@([EarlierSaveDialog]::VisibleWindows() | Where-Object { $_ -ne $dialog -and (Get-WindowProcess $_) -eq $ownerPid })
    foreach($hwnd in ($browserWindows | Select-Object -First 12)) {
      try {
        $root=[Windows.Automation.AutomationElement]::FromHandle($hwnd)
        $nodes=$root.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)
        $fixture=@($nodes | Where-Object { $_.Current.Name.IndexOf($filename,[StringComparison]::OrdinalIgnoreCase) -ge 0 -and -not $_.Current.IsOffscreen -and (Test-BrowserChrome $_ $ownerPid) })
        $saveAs=@($nodes | Where-Object { $_.Current.Name -match '^Save as(?:\.\.\.|…)?$' -and $_.Current.ControlType -in @([Windows.Automation.ControlType]::Button,[Windows.Automation.ControlType]::MenuItem) -and -not $_.Current.IsOffscreen -and $_.Current.IsEnabled -and (Test-BrowserChrome $_ $ownerPid) })
        $filenameSeen=$filenameSeen -or $fixture.Count -gt 0
        $saveAsButtonSeen=$saveAsButtonSeen -or $saveAs.Count -gt 0
        if($fixture.Count -gt 0 -and $saveAs.Count -eq 1 -and -not ($candidateControls | Where-Object {$_.Equals($saveAs[0])})) {
          $candidateControls.Add($saveAs[0])
        }
      } catch [Windows.Automation.ElementNotAvailableException] { continue }
    }
    if ($candidateControls.Count -eq 1) {
      $target=$candidateControls[0]
      $target.SetFocus()
      $focused=[Windows.Automation.AutomationElement]::FocusedElement
      if (-not $target.Equals($focused) -or -not (Test-BrowserChrome $focused $ownerPid) -or (Get-WindowProcess ([EarlierSaveDialog]::GetForegroundWindow())) -ne $ownerPid) { throw 'Could not verify native browser Save as focus.' }
      $usedBrowserFlyout=$true
      $flyoutWindow=[EarlierSaveDialog]::GetForegroundWindow()
      if((Get-WindowProcess $flyoutWindow) -ne $ownerPid -or -not [EarlierSaveDialog]::SendEnter($flyoutWindow)){
        Write-NativeResult @{nativeSaveAs=$false;code='flyout-scancode-not-sent'}
        exit 1
      }
    }
  }
  Start-Sleep -Milliseconds 80
} while ([DateTime]::UtcNow -lt $deadline)
if (-not $verifiedBroker -and ($ownedDialogs.Count -ne 1 -or $dialog -ne $ownedDialogs[0] -or -not (Is-ExpectedSaveDialog $dialog $ownerPid))) {
  $foreground=[EarlierSaveDialog]::GetForegroundWindow()
  $current=Get-WindowProcess $foreground
  $foregroundClass=[Text.StringBuilder]::new(128)
  [void][EarlierSaveDialog]::GetClassName($foreground,$foregroundClass,$foregroundClass.Capacity)
  $foregroundKind=if($foreground -eq [IntPtr]::Zero){'none'}elseif(Is-ExpectedSaveDialog $foreground $ownerPid){'dialog-save-as'}elseif($foregroundClass.ToString() -ceq '#32770'){'dialog-other'}elseif($current -eq $ownerPid){'browser-window'}else{'other'}
  Write-NativeResult @{nativeSaveAs=$false;code='dialog-not-observed';brokerAttestationAttempted=$brokerAttestationAttempted;foregroundKind=$foregroundKind;flyoutFilename=$filenameSeen;flyoutSaveAs=$saveAsButtonSeen;usedBrowserFlyout=$usedBrowserFlyout;ownedNativeDialogSeen=$ownedNativeDialogSeen;signedForeground=($current -eq $ownerPid)}
  exit 1
}
function Test-UniqueHeldDialog {
  if([EarlierSaveDialog]::GetForegroundWindow() -ne $dialog){return $false}
  $visibleOwned=@([EarlierSaveDialog]::VisibleWindows() | Where-Object {
    (Is-ExpectedSaveDialog $_ $ownerPid) -or ($verifiedBroker -and (Test-SaveDialogShape $_) -and (Test-ExactRootOwner $_ $parent $ownerPid))
  })
  if($visibleOwned.Count -ne 1 -or $visibleOwned[0] -ne $dialog){return $false}
  if($verifiedBroker){return (Test-BrokerIdentity $verifiedBroker $dialog $parent $ownerPid $rootStart)}
  return $true
}
$clock=[Diagnostics.Stopwatch]::StartNew()
do {
  if (-not (Test-UniqueHeldDialog)) {
    Write-NativeResult @{nativeSaveAs=$false;code='native-dialog-changed-during-hold'}
    exit 1
  }
  if (Test-Path -LiteralPath $ExpectedFile) { Write-NativeResult @{nativeSaveAs=$false;code='auto-saved-during-hold'}; exit 1 }
  Start-Sleep -Milliseconds 60
} while ($clock.ElapsedMilliseconds -lt 2350)
if (-not (Test-UniqueHeldDialog) -or ($verifiedBroker -and -not (Test-FixtureFilename $dialog))) {
  Write-NativeResult @{nativeSaveAs=$false;code='native-dialog-changed-before-confirm'}
  exit 1
}
if (Test-Path -LiteralPath $ExpectedFile) { Write-NativeResult @{nativeSaveAs=$false;code='auto-saved-before-confirm'}; exit 1 }
if(-not [EarlierSaveDialog]::SendEnter($dialog)){
  Write-NativeResult @{nativeSaveAs=$false;code='dialog-scancode-not-sent'}
  exit 1
}
$ownership=if($verifiedBroker){'verified-broker'}else{'same-process'}
$role=if($verifiedBroker){'browser-utility'}else{'browser-root'}
$subtype=if($verifiedBroker){'util-win'}else{'none'}
Write-NativeResult @{nativeSaveAs=$true;heldMs=$clock.ElapsedMilliseconds;browserFlyout=$usedBrowserFlyout;dialogOwnership=$ownership;dialogPidRole=$role;dialogSubType=$subtype;brokerValidated=[bool]$verifiedBroker}
