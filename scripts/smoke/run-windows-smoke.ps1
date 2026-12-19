[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidatePattern('^[0-9a-fA-F]{40}$')][string]$ExpectedSha,
  [switch]$PrepareOnly,
  [ValidateNotNullOrEmpty()][string]$PrepareReceiptDirectory
)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Run this on the physical Windows test machine.' }
function Check-Native([string]$Step) { if ($LASTEXITCODE -ne 0) { throw "$Step failed ($LASTEXITCODE)." } }
function Quote-Argument([string]$Value) { '"' + $Value + '"' }
function Resolve-Browser([string]$RelativePath) {
  foreach ($base in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA)) {
    if (-not $base) { continue }
    $candidate = Join-Path $base $RelativePath
    if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
  }
  return $null
}
function Tree-Hash([string]$Directory) {
  $items = [string[]]@(Get-ChildItem -LiteralPath $Directory -File -Recurse | ForEach-Object {
    $p = $_.FullName.Substring($Directory.Length + 1).Replace('\','/')
    $p + ' ' + (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToLowerInvariant()
  })
  [Array]::Sort($items, [StringComparer]::Ordinal)
  $digest = [Security.Cryptography.SHA256]::Create()
  try {
    return ([BitConverter]::ToString($digest.ComputeHash([Text.Encoding]::UTF8.GetBytes(($items -join "`n") + "`n")))).Replace('-','').ToLowerInvariant()
  } finally { $digest.Dispose() }
}
$repo = ((git -C $PSScriptRoot rev-parse --show-toplevel) | Out-String).Trim()
Check-Native 'Find repository'
$head = ((git -C $repo rev-parse HEAD) | Out-String).Trim()
Check-Native 'Read candidate HEAD'
if ($head -ne $ExpectedSha) { throw "Candidate mismatch. Expected $ExpectedSha, got $head." }
$node = Get-Command node -CommandType Application | Select-Object -First 1 -ExpandProperty Source
$nodeVersion = (& $node --version | Out-String).Trim()
if ($nodeVersion -notmatch '^v(24|26)\.') { throw "Node 24 or 26 is required (found $nodeVersion)." }
$root = Join-Path ([IO.Path]::GetTempPath()) ('earlier-physical-' + [Guid]::NewGuid().ToString('N'))
$tree = Join-Path $root 'candidate'
if ($PrepareReceiptDirectory -and -not $PrepareOnly) { throw '-PrepareReceiptDirectory is only supported with -PrepareOnly.' }
$receiptDirectory = if ($PrepareReceiptDirectory) { $PrepareReceiptDirectory } else { Join-Path $repo 'tests/artifacts/smoke' }
$receipt = Join-Path $receiptDirectory 'windows-smoke-draft.md'
if (Test-Path -LiteralPath $receipt) { throw "A draft receipt already exists at $receipt. Move it aside to preserve evidence before another pass." }
$specs = @(
  @{Name='Chrome'; Path='Google\Chrome\Application\chrome.exe'; Build='chrome-mv3'; Task='build:chrome'},
  @{Name='Edge'; Path='Microsoft\Edge\Application\msedge.exe'; Build='edge-mv3'; Task='build:edge'},
  @{Name='Firefox'; Path='Mozilla Firefox\firefox.exe'; Build='firefox-mv3'; Task='build:firefox'}
)
$records = @()
$server = $null
$profilePaths = @()
$launched = @()
[void](New-Item -ItemType Directory -Path $tree)
try {
  $zip = Join-Path $root 'candidate.zip'
  git -C $repo archive --format=zip --output=$zip $head
  Check-Native 'Archive exact candidate'
  Expand-Archive -LiteralPath $zip -DestinationPath $tree
  $smoke = Join-Path $tree 'scripts/smoke'
  & $node --test (Join-Path $smoke 'fixture-server.test.mjs')
  Check-Native 'Fixture tests'
  Push-Location $tree
  try {
    pnpm install --frozen-lockfile
    Check-Native 'Install pinned dependencies'
    foreach ($spec in $specs) {
      pnpm run $spec.Task
      Check-Native "Build $($spec.Name)"
      $build = Join-Path $tree ("apps/extension/.output/" + $spec.Build)
      $manifest = Join-Path $build 'manifest.json'
      if (-not (Test-Path -LiteralPath $manifest -PathType Leaf)) { throw "Packaged manifest missing: $manifest." }
      $binary = Resolve-Browser $spec.Path
      $productVersion = if ($binary) {(Get-Item -LiteralPath $binary).VersionInfo.ProductVersion} else {'NOT FOUND'}
      $records += [pscustomobject]@{Name=$spec.Name; Build=$build; Manifest=$manifest; Binary=$binary; Version=$productVersion; Hash=(Tree-Hash $build); ManifestHash=(Get-FileHash -Algorithm SHA256 -LiteralPath $manifest).Hash; Result='NOT RUN'}
    }
  } finally { Pop-Location }
  $ready = Join-Path $root 'fixture-port'
  $server = Start-Process -FilePath $node -ArgumentList @((Quote-Argument (Join-Path $smoke 'windows-fixture-server.mjs')), (Quote-Argument $ready)) -PassThru -NoNewWindow
  for ($i=0; $i -lt 100 -and -not (Test-Path -LiteralPath $ready); $i++) { Start-Sleep -Milliseconds 100 }
  if (-not (Test-Path -LiteralPath $ready)) { throw 'Local fixture did not start.' }
  $port = (Get-Content -LiteralPath $ready -Raw).Trim()
  if ($port -notmatch '^\d{1,5}$') { throw 'Invalid fixture port.' }
  $fixture = "http://127.0.0.1:$port/"
  $health = Invoke-RestMethod -Uri ($fixture + 'api/health') -TimeoutSec 5
  if (-not $health.ok -or $health.fixture -ne 'earlier-windows') { throw 'Local fixture health check failed.' }
  if ($PrepareOnly) {
    Write-Host 'Windows exact-SHA build and loopback fixture healthy. Browser launches disabled.'
    return
  }
  foreach ($record in $records) {
    if (-not $record.Binary) { continue }
    $answer = Read-Host "Open disposable $($record.Name) profile? Type OPEN"
    if ($answer -cne 'OPEN') { continue }
    $profile = Join-Path $root ($record.Name.ToLowerInvariant() + '-profile')
    [void](New-Item -ItemType Directory -Path $profile)
    $profilePaths += $profile
    if ($record.Name -eq 'Firefox') {
      $argsForBrowser = @('-no-remote','-new-instance','-profile',(Quote-Argument $profile),$fixture)
      Write-Host "In this profile only: about:debugging -> This Firefox -> Load Temporary Add-on -> $($record.Manifest)"
    } else {
      $argsForBrowser = @((Quote-Argument "--user-data-dir=$profile"),'--no-first-run','--no-default-browser-check',$fixture)
      Write-Host "In this profile only: chrome://extensions or edge://extensions -> Developer mode -> Load unpacked -> $($record.Build)"
    }
    Write-Host "Fixture: $fixture. No browser sign-in; follow docs/v0.1-smoke-receipt.md."
    $launched += Start-Process -FilePath $record.Binary -ArgumentList $argsForBrowser -PassThru
    $record.Result = 'OPENED; OWNER RESULT NOT RECORDED'
    [void](Read-Host 'Close this disposable browser normally before continuing. Press Enter once closed')
  }
} finally {
  if ($server -and -not $server.HasExited) { Stop-Process -InputObject $server -ErrorAction SilentlyContinue }
  if ($records.Count) {
    [void](New-Item -ItemType Directory -Path $receiptDirectory -Force)
    $lines = @('# Earlier Windows physical smoke - DRAFT', '', "- Candidate SHA: $head", "- Node: $nodeVersion",
      "- OS: $([Environment]::OSVersion.VersionString)", "- PrepareOnly: $([bool]$PrepareOnly)", "- Draft timestamp: $([DateTimeOffset]::Now.ToString('o'))",
      '- Browser launch is not a physical acceptance pass. Complete the checklist and attach verified observations.',
      '- Build tree hash: SHA-256 of newline-terminated, ordinal-sorted relative path + SHA-256 lines.', '',
      '| Browser | Installed version | Build tree SHA-256 | Manifest SHA-256 | Status |','|---|---|---|---|---|')
    foreach ($row in $records) { $lines += "| $($row.Name) | $($row.Version) | $($row.Hash) | $($row.ManifestHash) | $($row.Result) |" }
    $lines += @('', '| Check | Chrome | Edge | Firefox |', '|---|---|---|---|')
    foreach ($item in @('Toolbar manual capture and no automatic second capture','Sensitive pages and context deny','Native History grant, synthetic import and revoke','Overview scrub, pin, forget and search','Metadata export/import, unmatched and delayed Save As','WebM plays, originals unchanged','Local-midnight acceptance (separate scheduled physical check)')) {
      $lines += "| $item | NOT RUN | NOT RUN | NOT RUN |"
    }
    $lines += @('', 'Record minimal repro and console errors without personal data. Do not upload this draft or mark PASS automatically.')
    [IO.File]::WriteAllLines($receipt,[string[]]$lines,(New-Object Text.UTF8Encoding($false)))
    Write-Host "Draft receipt: $receipt"
  }
  $safe = $true
  if ($profilePaths.Count) {
    try {
      $live = @(Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe' OR Name='firefox.exe'" -ErrorAction Stop)
      if (@($launched | Where-Object { -not $_.HasExited }).Count -gt 0) { $safe = $false }
      foreach ($profile in $profilePaths) {
        if (@($live | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($profile,[StringComparison]::OrdinalIgnoreCase) -ge 0 }).Count -gt 0) { $safe = $false }
      }
    } catch { $safe = $false }
  }
  if ($safe) { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction Stop }
  else { Write-Warning "Disposable files retained at $root because a fixture profile may still be open. Close only those test windows, then remove that directory manually." }
}
