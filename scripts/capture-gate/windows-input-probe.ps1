[CmdletBinding()]
param([Parameter(Mandatory)][string]$ArtifactDirectory)
$ErrorActionPreference = 'Stop'
[void](New-Item -ItemType Directory -Path $ArtifactDirectory -Force)
$receipt = [ordered]@{
  kind = 'windows-hosted-interactive-input-probe'
  checkoutSha = (git rev-parse HEAD)
  status = 'FAIL'
  nativeInputCount = 0
  compositorFixture = $false
  brandedBrowserAcceptance = $false
}
$desktop = [IntPtr]::Zero
$form = $null
try {
  Add-Type -AssemblyName System.Windows.Forms,System.Drawing
  Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class EarlierNativeDesktop {
  [DllImport("user32.dll",SetLastError=true)] public static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
  [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@
  if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) { throw 'No interactive user session.' }
  $desktop = [EarlierNativeDesktop]::OpenInputDesktop(0,$false,0x0001)
  if ($desktop -eq [IntPtr]::Zero) { throw 'OpenInputDesktop failed.' }
  $form = [Windows.Forms.Form]::new()
  $form.Text = 'Earlier isolated native-input fixture'
  $form.StartPosition = 'CenterScreen'
  $form.TopMost = $true
  $form.ClientSize = [Drawing.Size]::new(360,200)
  $form.BackColor = [Drawing.Color]::FromArgb(43,101,173)
  $button = [Windows.Forms.Button]::new()
  $button.Text = 'Synthetic fixture'
  $button.Location = [Drawing.Point]::new(24,24)
  $button.Size = [Drawing.Size]::new(150,36)
  $script:inputCount = 0
  $button.Add_Click({ $script:inputCount++ })
  $form.Controls.Add($button)
  $form.Show()
  $form.Activate()
  [void]$button.Focus()
  $deadline = [DateTime]::UtcNow.AddSeconds(5)
  do {
    [Windows.Forms.Application]::DoEvents()
    if ([EarlierNativeDesktop]::GetForegroundWindow() -eq $form.Handle -and $button.Focused) { break }
    Start-Sleep -Milliseconds 50
  } while ([DateTime]::UtcNow -lt $deadline)
  if ([EarlierNativeDesktop]::GetForegroundWindow() -ne $form.Handle -or -not $button.Focused) { throw 'Owned control did not receive foreground focus.' }
  [Windows.Forms.SendKeys]::SendWait(' ')
  $deadline = [DateTime]::UtcNow.AddSeconds(4)
  do { [Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 25 } while ($script:inputCount -eq 0 -and [DateTime]::UtcNow -lt $deadline)
  $receipt.nativeInputCount = $script:inputCount
  if ($script:inputCount -ne 1 -or [EarlierNativeDesktop]::GetForegroundWindow() -ne $form.Handle) { throw 'Owned control did not receive exactly one focused activation.' }
  # Sample only one synthetic window pixel; never upload a desktop screenshot.
  $point = $form.PointToScreen([Drawing.Point]::new(340,180))
  $bitmap = [Drawing.Bitmap]::new(1,1)
  try {
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try { $graphics.CopyFromScreen($point,[Drawing.Point]::Empty,[Drawing.Size]::new(1,1)) } finally { $graphics.Dispose() }
    if ([EarlierNativeDesktop]::GetForegroundWindow() -ne $form.Handle -or $bitmap.GetPixel(0,0).ToArgb() -ne $form.BackColor.ToArgb()) { throw 'Compositor did not expose the owned fixture color.' }
  } finally { $bitmap.Dispose() }
  $receipt.compositorFixture = $true
  $receipt.status = 'PASS'
} catch {
  $receipt.reason = $_.Exception.Message
  throw
} finally {
  if ($form) { $form.Dispose() }
  if ($desktop -ne [IntPtr]::Zero) { [void][EarlierNativeDesktop]::CloseDesktop($desktop) }
  $receipt | ConvertTo-Json -Compress | Set-Content -Encoding utf8 (Join-Path $ArtifactDirectory 'receipt.json')
}
