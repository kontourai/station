param([Parameter(Mandatory)][string]$Out)
# Three versions of this source, each as .exe and .msi, signed for the updater with a key made here. Nothing is published.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Only for a disposable GitHub machine' }
$root = (Resolve-Path "$PSScriptRoot/../..").Path; Set-Location $root
New-Item -ItemType Directory -Force $Out | Out-Null
$key = Join-Path $env:RUNNER_TEMP 'trial.key'
function Run([scriptblock]$Do, [string]$What) { & $Do; if ($LASTEXITCODE -ne 0) { throw "$What failed" } }
Run { & "$root/node_modules/.bin/tauri.cmd" signer generate --ci --write-keys $key | Out-Null } 'Making the trial key'
$env:STATION_CHANNEL = 'nightly'
Run { npm.cmd run build:sdk } 'SDK build'; Run { npm.cmd run build:connect } 'Connect build'
try {
  $env:TAURI_SIGNING_PRIVATE_KEY = Get-Content -Raw $key; $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ''
  foreach ($version in '0.2.901', '0.2.902', '0.2.903') {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $config = Join-Path $env:RUNNER_TEMP "trial-$version.json"; $env:STATION_BUILD_VERSION = $version
    Run { node proof/real-update/config.mjs $version "$key.pub" 47811 $config } 'Configuration'
    Run { npm.cmd run build:desktop -- --target x86_64-pc-windows-msvc --config "$root/src-desktop/tauri.nightly.conf.json" --config $config } "Building $version"
    foreach ($kind in 'nsis', 'msi') {
      $made = @(Get-ChildItem "src-desktop/target/x86_64-pc-windows-msvc/release/bundle/$kind" -File | Where-Object { $_.Name.Contains($version) -and $_.Extension -in '.exe', '.msi' })
      if ($made.Count -ne 1) { throw "Expected one $kind installer of $version, found $($made.Count)" }
      $name = Join-Path $Out "$version$($made[0].Extension)"
      Copy-Item $made[0].FullName $name; Copy-Item "$($made[0].FullName).sig" "$name.sig"
      Write-Host "$version $kind built"
    }
    Write-Host "$version took $([int]$clock.Elapsed.TotalMinutes) min"
    if ($version -eq '0.2.901') { ./scripts/verify-windows-installer-space.ps1 -ProofRoot (Join-Path $Out 'installer-cases') }
  }
} finally { $env:TAURI_SIGNING_PRIVATE_KEY = $null; Remove-Item -LiteralPath $key -ErrorAction SilentlyContinue }
