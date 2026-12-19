param(
  [Parameter(Mandatory)][ValidateSet('open','save','close')][string]$Action,
  [Parameter(Mandatory)][string]$ExpectedBinary
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class EarlierEdgeInput {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
}
'@
if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) { throw 'No interactive Windows desktop.' }
$hwnd = [EarlierEdgeInput]::GetForegroundWindow()
[uint32]$foregroundId = 0
[void][EarlierEdgeInput]::GetWindowThreadProcessId($hwnd,[ref]$foregroundId)
if ($hwnd -eq [IntPtr]::Zero -or $foregroundId -eq 0) { throw 'No foreground browser on the Windows test desktop.' }
$foreground = Get-Process -Id $foregroundId
if ($foreground.Path -ne $ExpectedBinary) { throw 'Foreground does not match the verified browser executable.' }
$sequence = switch ($Action) { open {'^+y'} save {' '} close {'{ESC}'} }
[Windows.Forms.SendKeys]::SendWait($sequence)
