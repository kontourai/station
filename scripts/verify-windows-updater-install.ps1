# Only the clean-checkout job owns this disposable Windows account and registry.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (!$IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:STATION_UPDATER_RUNNER -notin @('github-hosted', 'blacksmith')) {
  throw 'Use a disposable GitHub-hosted or Blacksmith Windows runner'
}
Set-Location (Split-Path $PSScriptRoot -Parent)
function Get-NightlyRegistration {
  $uninstall = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
  if (!(Test-Path $uninstall)) { return }
  Get-ItemProperty (Join-Path $uninstall '*') |
    Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -eq 'Station Nightly' }
}
if (@(Get-NightlyRegistration).Count -or (Test-Path (Join-Path $env:LOCALAPPDATA 'Station Nightly'))) {
  throw 'Expected a clean Nightly identity'
}
$bundle = Join-Path $PWD 'dist-windows-nightly'
$receipt = Get-Content -Raw (Join-Path $bundle 'windows-build-receipt.json') | ConvertFrom-Json
$installer = Join-Path $bundle $receipt.installer
if ($receipt.bundleVersion -ne 244399 -or $receipt.sourceSha -ne (git rev-parse HEAD) -or
    $receipt.updaterPayloadState -ne 'NOT_VERIFIED' -or (Get-FileHash $installer).Hash -ne $receipt.installerSha256) {
  throw 'Expected the unsigned diagnostic installer from this checkout'
}
$proof = Join-Path $env:RUNNER_TEMP ('upd-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $proof | Out-Null
$install = Join-Path $proof 'app'
$stale = Join-Path $install 'node_modules/previous.txt'
New-Item -ItemType Directory -Path (Split-Path $stale -Parent) | Out-Null
Set-Content -LiteralPath $stale -Value 'previous runtime'
$env:STATION_HOME = Join-Path $proof 'home'
$env:STATION_UPDATER_PROOF = $proof
$env:STATION_UPDATER_VERSION = $receipt.version
$package = Join-Path $proof 'setup.exe'
Copy-Item -LiteralPath $installer -Destination $package
$key = Join-Path $proof 'key'
$tauri = Join-Path $PWD 'node_modules/.bin/tauri.cmd'
try {
  & $tauri signer generate --ci --write-keys $key | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Test key generation failed' }
  & $tauri signer sign --private-key-path $key --app-version $receipt.version $package | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Diagnostic package signing failed' }
} finally {
  if (Test-Path -LiteralPath $key) { Remove-Item -LiteralPath $key }
}

# Tauri exits its caller on launch. Wait for the whole process tree and reject
# empty test selection, premature exit during a negative control, or a no-op.
$test = 'desktop_update::tauri_glue::tests::install_signed_diagnostic_nsis'
$process = Start-Process cargo.exe -NoNewWindow -Wait -PassThru -ArgumentList @(
  'test', '--locked', '--manifest-path', 'src-desktop/Cargo.toml', '--lib', $test, '--', '--exact', '--ignored', '--nocapture'
)
if ($process.ExitCode -ne 0 -or (Get-Content -Raw (Join-Path $proof 'refusals.txt')) -ne 'wrong-key,changed-bytes') {
  throw 'The updater must refuse both the unrelated signature and the changed package before installation'
}
$entries = @(Get-NightlyRegistration)
if ($entries.Count -ne 1 -or $entries[0].InstallLocation.Trim('"').TrimEnd('\') -ne $install -or
    $entries[0].DisplayVersion -ne $receipt.version -or (Test-Path -LiteralPath $stale)) {
  throw 'NSIS did not replace the seeded runtime and register the expected Nightly build'
}
function Get-RuntimeDigest([string]$directory, [string]$name) {
  $output = Join-Path $proof $name
  node scripts/windows-installed-tree.mjs $directory $output | Out-Host
  if ($LASTEXITCODE -ne 0) { throw "Runtime inventory failed for $name" }
  return (Get-Content -Raw ($output + '.summary.json') | ConvertFrom-Json).runtimeSha256
}
$payload = @(Get-ChildItem (Join-Path $bundle 'installer-extracted') -Depth 2 -File -Filter station-node.exe)
if ($payload.Count -ne 1) { throw 'Expected one extracted runtime root' }
$expected = Get-RuntimeDigest $payload[0].DirectoryName 'packaged.json'
if ((Get-RuntimeDigest $install 'installed.json') -ne $expected) { throw 'Installed runtime differs from the diagnostic package' }
Write-Host "Verified both signature refusals and signed NSIS installation of $($receipt.version) from $($receipt.sourceSha), runtime $expected"
