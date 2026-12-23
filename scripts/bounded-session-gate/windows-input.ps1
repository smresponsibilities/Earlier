param(
  [Parameter(Mandatory)][int]$ExpectedPid,
  [Parameter(Mandatory)][string]$ExpectedBinary,
  [Parameter(Mandatory)][ValidateSet('chrome','edge')][string]$Engine,
  [Parameter(Mandatory)][ValidateSet('deny','grant','toolbar','close','popup-enter')][string]$Mode,
  [string]$MeasuredWarningJson = '[]'
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms,UIAutomationClient,UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class EarlierSessionInput {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern uint SendInput(uint n, Input[] inputs, int size);
  [StructLayout(LayoutKind.Sequential)] private struct Keyboard { public ushort vk, scan; public uint flags, time; public UIntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] private struct Mouse { public int x, y; public uint data, flags, time; public UIntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] private struct InputUnion {
    [FieldOffset(0)] public Keyboard keyboard;
    [FieldOffset(0)] public Mouse mouse;
  }
  [StructLayout(LayoutKind.Sequential)] private struct Input { public uint kind; public InputUnion data; }
  public static uint SendEnter(IntPtr hwnd) {
    if (GetForegroundWindow() != hwnd) return 0;
    var events = new Input[2];
    events[0].kind = events[1].kind = 1;
    events[0].data.keyboard = new Keyboard{scan=0x1c,flags=0x0008};
    events[1].data.keyboard = new Keyboard{scan=0x1c,flags=0x0008|0x0002};
    return SendInput(2,events,Marshal.SizeOf(typeof(Input)));
  }
  private delegate bool Callback(IntPtr hwnd, IntPtr param);
  [DllImport("user32.dll")] private static extern bool EnumWindows(Callback fn, IntPtr param);
  [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] private static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static IntPtr[] SameOwnerWindows(uint pid, IntPtr ownerRoot) {
    var found = new System.Collections.Generic.List<IntPtr>();
    EnumWindows((hwnd,_) => {
      if (found.Count >= 8) return false;
      uint p;
      GetWindowThreadProcessId(hwnd,out p);
      if (p == pid && IsWindowVisible(hwnd) && GetAncestor(hwnd,3) == ownerRoot) found.Add(hwnd);
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }
  // Top-level visible window owned by pid (its own root, not a child window).
  public static IntPtr MainWindowOf(uint pid) {
    IntPtr main = IntPtr.Zero;
    EnumWindows((hwnd,_) => {
      uint p;
      GetWindowThreadProcessId(hwnd,out p);
      if (p == pid && IsWindowVisible(hwnd) && GetAncestor(hwnd,3) == hwnd) { main = hwnd; return false; }
      return true;
    }, IntPtr.Zero);
    return main;
  }
  // AttachThreadInput foreground hand-off for shared desktops where the
  // launcher cannot otherwise move the OS foreground to the browser window.
  public static bool ActivateMainWindow(uint pid, string expectedBinary) {
    IntPtr main = IntPtr.Zero;
    string pathNote = "no-process";
    try {
      var candidate = System.Diagnostics.Process.GetProcessById((int)pid);
      if (candidate == null) { Diagnose(pid, "no-process"); return false; }
      pathNote = candidate.MainModule.FileName;
      if (!string.Equals(pathNote, expectedBinary, StringComparison.OrdinalIgnoreCase)) { Diagnose(pid, "path:" + pathNote); return false; }
    } catch (Exception error) { Diagnose(pid, "path-error:" + error.Message); return false; }
    main = MainWindowOf(pid);
    if (main == IntPtr.Zero) { Diagnose(pid, "no-main-window"); return false; }
    ShowWindow(main, 9); // SW_RESTORE
    uint ignoredPid = 0;
    uint foregroundThread = GetWindowThreadProcessId(GetForegroundWindow(), out ignoredPid);
    uint ownThread = GetCurrentThreadId();
    bool attached = foregroundThread != 0 && AttachThreadInput(ownThread, foregroundThread, true);
    try {
      // A synthetic Alt tap lifts the foreground lock so SetForegroundWindow
      // is honored on shared desktops; the key event goes to the current
      // console context and never reaches the browser window itself.
      keybd_event(0x12, 0, 0, UIntPtr.Zero);
      SetForegroundWindow(main);
      keybd_event(0x12, 0, 2, UIntPtr.Zero);
    } finally { if (attached) AttachThreadInput(ownThread, foregroundThread, false); }
    IntPtr after = GetForegroundWindow();
    uint afterPid = 0;
    GetWindowThreadProcessId(after, out afterPid);
    Diagnose(pid, "main=" + main + " after=" + after + " afterPid=" + afterPid);
    return afterPid == pid;
  }
  private static void Diagnose(uint pid, string note) {
    try { Console.Error.WriteLine("EARLIER_ACTIVATE pid=" + pid + " " + note); } catch { }
  }
}
'@
if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) {
  throw 'host-consent:no-interactive-desktop'
}
function Get-ExactForeground {
  $hwnd = [EarlierSessionInput]::GetForegroundWindow()
  [uint32]$owner = 0
  [void][EarlierSessionInput]::GetWindowThreadProcessId($hwnd,[ref]$owner)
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
if ($Mode -in @('toolbar','close','popup-enter')) {
  if ($hwnd -eq [IntPtr]::Zero) { throw 'host-consent:foreground-not-test-pid' }
  if ((Get-ExactForeground) -ne $hwnd) { throw 'host-consent:foreground-changed-before-toolbar' }
  if ($Mode -eq 'popup-enter') {
    # Node has already attested the uniquely focused visible button in the
    # real action popup. This native helper re-attests that its signed browser
    # still owns the foreground before sending one keyboard activation.
    $sent = [EarlierSessionInput]::SendEnter($hwnd)
    if ($sent -ne 2) { throw 'host-consent:popup-enter-not-delivered' }
    [pscustomobject]@{verifiedForegroundNativeEnter=$true;nativeInputEvents=$sent}|ConvertTo-Json -Compress
  } else {
    [Windows.Forms.SendKeys]::SendWait($(if ($Mode -eq 'close') {'{ESC}'} else {'^+y'}))
  }
  exit 0
}
if ($Mode -eq 'grant') {
  # Grant mode runs on shared desktops where the process that launched the
  # signed browser may not own the Windows foreground (the native prompt only
  # lands in the foreground of the browser process). Activate the verified
  # browser main window through the AttachThreadInput workaround; every later
  # check still fails closed on the exact pid + binary attestation, and the
  # helper throws if activation does not hand the foreground to that process.
  $activation = [EarlierSessionInput]::ActivateMainWindow([uint32]$ExpectedPid, $ExpectedBinary)
  if (-not $activation) { throw 'host-consent:browser-window-activation-refused' }
  $hwnd = Get-ExactForeground
  if ($hwnd -eq [IntPtr]::Zero) { throw 'host-consent:foreground-not-test-pid-after-activation' }
}
function Normalize-Warning([string]$label) {
  return (($label -replace '^[\s\u2022\u25cf]+','') -replace '\s+',' ').Trim()
}
$warningLabels=@('Read and change all your data on all websites','Read and change all your data on the websites you visit')
$warningLabels+=@((ConvertFrom-Json $MeasuredWarningJson) | ForEach-Object { Normalize-Warning $_ } | Where-Object { $_ })
$warningLabels=@($warningLabels | Select-Object -Unique)
function Get-PromptFromWarning($root,$cursor) {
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
function Same-Prompt($left,$right) {
  return [System.Windows.Automation.Automation]::Compare($left['Allow'],$right['Allow']) -and
    [System.Windows.Automation.Automation]::Compare($left['Deny'],$right['Deny'])
}
function Get-PromptCandidate($root) {
  $nodes=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
  if ($nodes.Count -gt 400) { return $null }
  $found=@()
  for($i=0;$i -lt $nodes.Count;$i++) {
    $node=$nodes.Item($i)
    if ($node.Current.IsOffscreen -or $node.Current.ProcessId -ne $ExpectedPid) { continue }
    if ($warningLabels -cnotcontains (Normalize-Warning $node.Current.Name)) { continue }
    $script:SeenExactWarning = $true
    $pair=Get-PromptFromWarning $root $node
    if ($null -eq $pair) { continue }
    if (@($found | Where-Object { Same-Prompt $_ $pair }).Count -eq 0) { $found+=,$pair }
    if ($found.Count -gt 1) { return $null }
  }
  if ($found.Count -eq 1) { return $found[0] }
  return $null
}
function Get-SanitizedScope($windowRoot) {
  $known=@{'allow'='allow';'deny'='deny';'cancel'='cancel';'not now'='not-now';'close'='close';'continue'='continue';'add extension'='add-extension';'confirm'='confirm';'save'='save';'never allow'='never-allow'}
  $nodes=$windowRoot.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
  $buckets=[Collections.Generic.List[string]]::new()
  $warning=$false
  $title=$false
  for($i=0;$i -lt [Math]::Min($nodes.Count,160);$i++){
    $node=$nodes.Item($i)
    $name=$node.Current.Name
    if($name -match '(?i)\bearlier\b'){$title=$true}
    if($name -match '(?i)read and change all your data|capture.*(tab|screen)'){$warning=$true}
    if($node.Current.ControlType -eq $buttonType -and -not $node.Current.IsOffscreen){
      $key=[string]$name
      $key=$key.Trim().ToLowerInvariant()
      $bucket=if($known.ContainsKey($key)){$known[$key]}else{'other'}
      if(-not $buckets.Contains($bucket)){$buckets.Add($bucket)}
    }
  }
  [pscustomobject]@{titleToken=$title;warningToken=$warning;buttons=@($buckets.ToArray()|Sort-Object);nodeCapReached=$nodes.Count -gt 160}
}
function Get-ExactEdgeTitle($windowRoot) {
  # No arbitrary labels or pixel bytes enter the receipt. This counts only
  # the literal synthetic extension name in the same browser-owned tree.
  $fixtureTitle=@()
  foreach ($label in @('Earlier','"Earlier" has requested additional permissions.','Earlier has requested additional permissions.')) {
    $condition=[System.Windows.Automation.PropertyCondition]::new($element::NameProperty,$label)
    $fixtureTitle += @($windowRoot.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition))
  }
  foreach ($node in $fixtureTitle) {
    if ($node.Current.IsOffscreen) { continue }
    $child = $node
    for ($d=0;$d -lt 18 -and $null -ne $child;$d++) {
      if ($child.Current.ProcessId -ne $ExpectedPid -or $child.Current.ControlType -eq [System.Windows.Automation.ControlType]::Document) { break }
      if ([System.Windows.Automation.Automation]::Compare($child,$windowRoot)) { return $true }
      $child = $walker.GetParent($child)
    }
  }
  return $false
}
$edgeRoots=0
$edgeTitleSeen=$false
$edgePeerFacts=@()
$edgeCandidates=0
$edgeOwner=[IntPtr]::Zero
if ($Engine -eq 'edge' -and $hwnd -ne [IntPtr]::Zero) { $edgeOwner=[EarlierSessionInput]::GetAncestor($hwnd,3) }
$deadline = [DateTime]::UtcNow.AddSeconds(10)
$prompt = $null
do {
  $hwnd = Get-ExactForeground
  if ($hwnd -ne [IntPtr]::Zero) {
    $script:SeenExactForeground = $true
    if ($Engine -eq 'edge') {
      $foregroundOwner=[EarlierSessionInput]::GetAncestor($hwnd,3)
      if ($edgeOwner -eq [IntPtr]::Zero) { $edgeOwner=$foregroundOwner }
      if ($edgeOwner -ne [IntPtr]::Zero -and $foregroundOwner -eq $edgeOwner) {
        $roots = @([EarlierSessionInput]::SameOwnerWindows([uint32]$ExpectedPid,$edgeOwner))
        $edgeRoots=[Math]::Max($edgeRoots,$roots.Count)
        $candidates=@()
        $edgePeerFacts=@()
        # Exact same-process, same root-owner window only. Fail on ambiguity.
        if ($roots.Count -lt 8) {
          foreach ($peer in $roots) {
            try {
              $peerRoot = $element::FromHandle($peer)
              $edgePeerFacts+=Get-SanitizedScope $peerRoot
              $candidate = Get-PromptCandidate $peerRoot
              $title = Get-ExactEdgeTitle $peerRoot
              if ($title) { $edgeTitleSeen=$true }
              if ($title -and $null -ne $candidate) {
                if (@($candidates | Where-Object { Same-Prompt $_.Prompt $candidate }).Count -eq 0) {
                  $candidates += [PSCustomObject]@{Hwnd=$peer;Prompt=$candidate}
                }
              }
            } catch [System.Windows.Automation.ElementNotAvailableException] {}
          }
        }
        $edgeCandidates=[Math]::Max($edgeCandidates,$candidates.Count)
        if ($candidates.Count -eq 1) {
          $hwnd = $candidates[0].Hwnd
          $prompt = $candidates[0].Prompt
        }
      }
    } else {
      $root = $element::FromHandle($hwnd)
      try { $prompt = Get-PromptCandidate $root } catch [System.Windows.Automation.ElementNotAvailableException] {}
    }
  }
  if ($null -eq $prompt) { Start-Sleep -Milliseconds 120 }
} while ($null -eq $prompt -and [DateTime]::UtcNow -lt $deadline)
if ($null -eq $prompt) {
  $diagnostic = if (-not $script:SeenExactForeground) {'NO_FOREGROUND'} elseif (-not $script:SeenExactWarning) {'NO_WARNING'} else {'NO_ATTESTED_ACTIONS'}
  [Console]::Error.WriteLine('EARLIER_CONSENT_' + $diagnostic)
  if ($Engine -eq 'edge') {
    [Console]::Error.WriteLine('EARLIER_EDGE_ENUM ' + (ConvertTo-Json -Compress -InputObject @($edgePeerFacts) -Depth 4))
    [Console]::Error.WriteLine('EARLIER_EDGE_SCOPE roots=' + $edgeRoots + ' title=' + [int]$edgeTitleSeen + ' candidates=' + $edgeCandidates)
  }
  throw 'host-consent:unique-native-host-prompt-not-found'
}
$key = if ($Mode -eq 'grant') {'Allow'} else {'Deny'}
# Shared desktops can steal focus back between the prompt search, the button
# focus and the recheck. Retry the focus-and-attest sequence a bounded number
# of times before failing closed; every attempt re-derives the prompt from the
# live UIA tree so a re-rendered dialog is re-attested, never assumed.
$clicked = $false
for ($attempt = 0; $attempt -lt 3 -and -not $clicked; $attempt++) {
  if ($attempt -gt 0) {
    if (-not [EarlierSessionInput]::ActivateMainWindow([uint32]$ExpectedPid, $ExpectedBinary)) {
      throw 'host-consent:browser-window-activation-refused'
    }
    Start-Sleep -Milliseconds 300
  }
  $prompt = $null
  $deadline = [DateTime]::UtcNow.AddSeconds(5)
  do {
    $hwnd = Get-ExactForeground
    if ($hwnd -ne [IntPtr]::Zero) {
      if ($Engine -eq 'edge') {
        $roots = @([EarlierSessionInput]::SameOwnerWindows([uint32]$ExpectedPid, [EarlierSessionInput]::GetAncestor($hwnd,3)))
        foreach ($peer in $roots) {
          try {
            $peerRoot = $element::FromHandle($peer)
            $candidate = Get-PromptCandidate $peerRoot
            if ($null -ne $candidate -and (Get-ExactEdgeTitle $peerRoot)) { $prompt = $candidate; break }
          } catch [System.Windows.Automation.ElementNotAvailableException] {}
        }
      } else {
        $root = $element::FromHandle($hwnd)
        try { $prompt = Get-PromptCandidate $root } catch [System.Windows.Automation.ElementNotAvailableException] {}
      }
    }
    if ($null -eq $prompt) { Start-Sleep -Milliseconds 150 }
  } while ($null -eq $prompt -and [DateTime]::UtcNow -lt $deadline)
  if ($null -eq $prompt) { continue }
  $target = $prompt[$key]
  $target.SetFocus()
  $root = $element::FromHandle($hwnd)
  $recheck = Get-PromptCandidate $root
  $focused = $element::FocusedElement
  $actualForeground=Get-ExactForeground
  # Get-ExactForeground already attests that the foreground window is owned by
  # the verified browser process with the exact signed binary. Chrome 159's
  # permission prompt is its own top-level window, so compare owners, not
  # hwnd identity between two reads.
  $foregroundMatches=$actualForeground -ne [IntPtr]::Zero
  if ($Engine -eq 'edge') {
    $foregroundMatches=$actualForeground -ne [IntPtr]::Zero -and
      [EarlierSessionInput]::GetAncestor($actualForeground,3) -eq $edgeOwner -and (Get-ExactEdgeTitle $root)
  }
  if (-not $foregroundMatches -or $null -eq $recheck -or $null -eq $focused -or
      -not $focused.Current.HasKeyboardFocus -or -not [System.Windows.Automation.Automation]::Compare($target,$focused) -or
      -not [System.Windows.Automation.Automation]::Compare($target,$recheck[$key])) {
        $diag = 'fg=' + $foregroundMatches + ' recheck=' + ($null -ne $recheck) + ' focused=' + ($null -ne $focused)
        if ($focused) { $diag += ' focusedName=[' + $focused.Current.Name + '] hasKb=' + $focused.Current.HasKeyboardFocus }
        if ($recheck) { $diag += ' recheckCompare=' + [System.Windows.Automation.Automation]::Compare($target,$recheck[$key]) }
        [Console]::Error.WriteLine('EARLIER_CONSENT_FOCUS_CHANGED attempt=' + $attempt + ' ' + $diag)
        continue
      }
  [Windows.Forms.SendKeys]::SendWait(' ')
  $clicked = $true
}
if (-not $clicked) { throw 'host-consent:prompt-action-not-focused' }
'{"nativeWarningAndTwoActions":true,"exactPromptActionFocused":true,"nativeDecisionKey":true}'


