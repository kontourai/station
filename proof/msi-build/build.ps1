# See README.md. Prints the facts first and is red when anything on the way did not work.
$ErrorActionPreference = 'Stop'; $PSNativeCommandUseErrorActionPreference = $false
Set-StrictMode -Version Latest
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Only for a disposable GitHub machine' }
$root = (Resolve-Path "$PSScriptRoot/../..").Path; Set-Location $root
$work = Join-Path $env:RUNNER_TEMP 'msi-build'; New-Item -ItemType Directory -Force $work | Out-Null
$sha = git rev-parse HEAD
$version = (Get-Content -Raw package.json | ConvertFrom-Json).version
$tag = "v$version"
$wrong = [Collections.Generic.List[string]]::new()
$system = Get-CimInstance Win32_OperatingSystem
function State { "$((Get-Service msiserver -ErrorAction SilentlyContinue).Status)" }
$facts = [ordered]@{
  source = $sha; version = $version; system = $system.Caption; systemBuild = $system.Version; image = "$env:ImageOS $env:ImageVersion"
  node = node --version; rust = (rustc --version); installerProgram = (Get-Item "$env:SystemRoot\System32\msiexec.exe").VersionInfo.ProductVersion
  serviceBefore = State; phases = @()
}
$key = Join-Path $work 'trial.key'; $samples = Join-Path $work 'samples.txt'; $sampler = $null
function Now { [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - $script:start }
# Ends the reading beside the build and says whether it can be used: alive until it was asked to stop, ended well, from the build's start to
# its end without a long gap, and no question unanswered. A build that failed keeps its own entry beside this.
function Reading {
  $alive = -not $sampler.HasExited; New-Item "$samples.stop" -Force | Out-Null
  $ended = $sampler.WaitForExit(20000); if (-not $ended) { $sampler.Kill() }
  $lines = @(if (Test-Path $samples) { Get-Content $samples })
  $at = @($lines | ForEach-Object { [long]($_ -split ';')[0] - $script:start })
  $gap = 0; for ($i = 1; $i -lt $at.Count; $i++) { $gap = [Math]::Max($gap, $at[$i] - $at[$i - 1]) }
  $unread = @($lines | Where-Object { $_ -match 'not readable' }).Count
  $facts.reading = [ordered]@{ samples = $lines.Count; first = $(if ($at.Count) { $at[0] }); last = $(if ($at.Count) { $at[-1] }); largestGap = $gap; notReadable = $unread; aliveUntilStop = $alive; exit = $(if ($ended) { $sampler.ExitCode } else { 'did not end' }) }
  # Each change of the service or of the running programs once, with the second at which it was first seen.
  $facts.service = @(); $last = ''
  foreach ($line in $lines) { $when, $rest = $line -split ';', 2; if ($rest -ne $last) { $facts.service += "$([long]$when - $script:start) s: $($rest -replace ';', ', ')"; $last = $rest } }
  $to = if ($facts.Contains('buildEnd')) { $facts.buildEnd } else { Now }
  if (-not $alive -or -not $ended -or $sampler.ExitCode -ne 0 -or $lines.Count -lt 2 -or $unread -or $gap -gt 30 -or $at[0] -gt $facts.buildStart + 30 -or $at[-1] -lt $to) { $wrong.Add('the reading of the service is not usable') }
}
function Done {
  if ($sampler) { Reading }
  foreach ($file in $key, "$key.pub") { if (Test-Path $file) { Remove-Item -LiteralPath $file } }
  # Numbers of Windows' own records about the service since the start, without their text.
  $since = [DateTimeOffset]::FromUnixTimeSeconds($script:start).LocalDateTime
  $facts.records = @(
    foreach ($where in @(@('System', 'Service Control Manager'), @('Application', 'MsiInstaller'), @('Application', 'Application Error'))) {
      Get-WinEvent -FilterHashtable @{ LogName = $where[0]; ProviderName = $where[1]; StartTime = $since } -ErrorAction SilentlyContinue |
        Where-Object { $where[1] -eq 'MsiInstaller' -or $_.Message -match 'Windows Installer|msiserver|msiexec|light\.exe' } |
        Group-Object Id | ForEach-Object { "$($where[1]) $($_.Name): $($_.Count) times, after $(@($_.Group | Sort-Object TimeCreated | Select-Object -First 20 | ForEach-Object { [int]($_.TimeCreated - $since).TotalSeconds }) -join ', ') s" }
    })
  $facts.serviceAtTheEnd = State; $facts.wrong = @($wrong)
  $facts | ConvertTo-Json -Depth 5
  exit [int]($wrong.Count -gt 0)
}
$script:start = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
# Whatever else goes wrong: the key goes, the sampler ends, the facts so far come out.
trap { $wrong.Add("stopped by $($_.Exception.GetType().Name) at line $($_.InvocationInfo.ScriptLineNumber)"); Done }
# Runs one step of the release. Its output stays in a file here; what comes out is its exit code and lines that carry an error number.
function Run([string]$What, [scriptblock]$Do) {
  $log = Join-Path $work "$($What -replace '[^a-z]', '-').log"; $clock = [Diagnostics.Stopwatch]::StartNew()
  $global:LASTEXITCODE = 0
  & $Do 2>&1 | ForEach-Object {
    $line = "$_" -replace '\x1b\[[0-9;]*m', ''; $line | Add-Content $log
    foreach ($phase in 'Finished `release`', 'Running makensis', 'Verifying wix', 'Running candle', 'Running light', 'failed to bundle', 'Finished 2 bundles', 'Finished 1 updater') {
      if ($line -match 'LGHT\d{4}|CNDL\d{4}' -and -not $facts.Contains('firstWixErrorSeen')) { $facts.firstWixErrorSeen = Now }
      if ($line.Contains($phase)) { $facts.phases += "$(Now) s: $phase" }
    }
  }
  $code = $LASTEXITCODE; Write-Host "$What ended with $code after $([int]$clock.Elapsed.TotalSeconds) s"
  if ($code -ne 0) {
    $wrong.Add("$What ended with $code")
    $text = Get-Content -Raw $log
    $facts.errors = @([regex]::Matches($text, '\b(LGHT|CNDL|MSB|TS|E)\d{4}\b|0x[0-9A-Fa-f]{3,8}\b') | ForEach-Object { $_.Value } | Group-Object | ForEach-Object { "$($_.Name) x$($_.Count)" })
    $facts.serviceNotReached = $text -match 'Installer Service could not be accessed'
    $facts.failedChecks = @([regex]::Matches($text, "'(ICE\d{2,3})'") | ForEach-Object { $_.Groups[1].Value } | Select-Object -Unique)
  }
  $code
}
function Must([string]$What, [scriptblock]$Do) { if ((Run $What $Do) -ne 0) { Done } }

# The build's inputs, in the release's order.
$env:STATION_CHANNEL = 'stable'; $env:STATION_BUILD_VERSION = $version; $env:STATION_AUTHOR_TELEMETRY_ENDPOINT = ''
$original = Join-Path $work 'station-client-build.json'
Must 'build identity' { node scripts/release-client-build-provenance.mjs create --source-sha $sha --source-ref $env:GITHUB_REF_NAME }
Copy-Item 'src-desktop/station-client-build.json' $original
Must 'product version' { node scripts/lib/native-release-config.mjs --tag $tag --check-package-json package.json }
Must 'build sdk' { npm.cmd run build:sdk }
Must 'build connect' { npm.cmd run build:connect }
Must 'stage identity' { node scripts/release-client-build-provenance.mjs stage --source-sha $sha --artifact $original }
Must 'trial key' { & "$root/node_modules/.bin/tauri.cmd" signer generate --ci --write-keys $key }
$release = Join-Path $work 'tauri.release.conf.json'; $windows = Join-Path $work 'tauri.windows.release.conf.json'
'{}' | Set-Content $windows
# The release writes its signing mode for later steps and into the run's summary. Both stay in files here: this is a trial, not a release.
$output = $env:GITHUB_OUTPUT; $summary = $env:GITHUB_STEP_SUMMARY; $mode = Join-Path $work 'mode.txt'; New-Item $mode -Force | Out-Null
$env:GITHUB_OUTPUT = $mode; $env:GITHUB_STEP_SUMMARY = Join-Path $work 'summary.txt'
$chosen = Run 'signing mode' { node scripts/lib/windows-release-signing.mjs mode }
$env:GITHUB_OUTPUT = $output; $env:GITHUB_STEP_SUMMARY = $summary
if ($chosen -ne 0) { Done }
$facts.signingMode = "$(Get-Content $mode)"
if ($facts.signingMode -ne 'mode=unsigned') { $wrong.Add('the signing mode is not unsigned'); Done }
$updaterTag = node scripts/lib/native-release-config.mjs --tag $tag --print-desktop-updater-tag
Must 'release configuration' { node scripts/lib/native-release-config.mjs --tag $tag --channel-identity --output $release --updater-public-key-file "$key.pub" --updater-endpoint "https://github.com/kontourai/station/releases/download/$updaterTag/latest.json" }

$facts.buildStart = Now
$sampler = Start-Process pwsh -ArgumentList '-NoProfile', '-File', "$PSScriptRoot/sample.ps1", '-File', $samples -PassThru -WindowStyle Hidden; $null = $sampler.Handle
# The build does not begin before the first reading is there.
for ($i = 0; $i -lt 60 -and -not (Test-Path $samples) -and -not $sampler.HasExited; $i++) { Start-Sleep -Milliseconds 500 }
if (-not (Test-Path $samples)) { $wrong.Add('the reading of the service did not start'); Done }
$env:STATION_CLIENT_BUILD_REUSE = '1'; $env:TAURI_SIGNING_PRIVATE_KEY = Get-Content -Raw $key; $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ''
$built = Run 'build desktop' { npm.cmd run build:desktop -- --target x86_64-pc-windows-msvc --config $windows --config $release }
$env:TAURI_SIGNING_PRIVATE_KEY = $null
$facts.buildExit = $built; $facts.buildEnd = Now; $facts.serviceAtBuildEnd = State

$bundle = 'src-desktop/target/x86_64-pc-windows-msvc/release/bundle'
$tools = @(Get-ChildItem (Join-Path $env:LOCALAPPDATA 'tauri') -Directory -Filter 'WixTools*' -ErrorAction SilentlyContinue)
$facts.wixFolders = @($tools | ForEach-Object { $_.Name })
$facts.wixOfTauri = @($tools | ForEach-Object { (Get-Item (Join-Path $_.FullName 'light.exe')).VersionInfo.FileVersion })
$source = 'src-desktop/target/x86_64-pc-windows-msvc/release/wix/x64/main.wxs'
if (Test-Path $source) { $facts.fileRowsForWix = [regex]::Matches((Get-Content -Raw $source), '<File\s').Count }
$staged = @(Get-ChildItem dist-desktop-runtime -Recurse -File -ErrorAction SilentlyContinue)
$budget = 'dist-desktop-wix-resources/installer-path-budget.nsh'
if ((Test-Path $budget) -and (Get-Content -Raw $budget) -match 'STATION_WINDOWS_MAX_INSTALL_ROOT\s+(\d+)') { $facts.longestInstallFolder = [int]$Matches[1] }
$facts.stagedRuntimeFiles = $staged.Count; $facts.stagedRuntimeMiB = [int](($staged | Measure-Object Length -Sum).Sum / 1MB)
$made = @(Get-ChildItem "$bundle/msi" -File -Filter '*.msi' -ErrorAction SilentlyContinue)
$facts.packages = $made.Count; $facts.finalPackageMiB = @($made | ForEach-Object { [int]($_.Length / 1MB) })
$facts.exeMade = [bool](Get-ChildItem "$bundle/nsis" -File -Filter '*.exe' -ErrorAction SilentlyContinue)

if ($built -ne 0) {
  # The same WiX right after, with a package of one file. If it works, the service was not lost for good; it says nothing about size or time.
  # The probe starts no service itself; WiX may.
  $after = [ordered]@{ toolFolders = $tools.Count }; $facts.smallPackageAfterwards = $after
  if ($tools.Count -eq 1) {
    $small = Join-Path $work 'small'; New-Item -ItemType Directory -Force $small | Out-Null; Push-Location $small
    'a test file' | Set-Content only.txt
    '<Wix xmlns="http://schemas.microsoft.com/wix/2006/wi"><Product Id="*" Name="Trial check only" Language="1033" Version="1.0.0" Manufacturer="Test only" UpgradeCode="6f1d5c0e-6a0b-4a5b-9a52-7a3c1f6f2d11"><Package InstallerVersion="450" Compressed="yes" InstallScope="perMachine" /><MediaTemplate EmbedCab="yes" /><Directory Id="TARGETDIR" Name="SourceDir"><Directory Id="ProgramFilesFolder"><Directory Id="D" Name="Trial check only"><Component Id="C" Guid="0b0f3a52-6f0d-4c47-8b0c-3f0a5c1d9e21"><File Id="F" Source="only.txt" KeyPath="yes" /></Component></Directory></Directory></Directory><Feature Id="All" Level="1"><ComponentRef Id="C" /></Feature></Product></Wix>' | Set-Content small.wxs
    $after.start = Now; $after.serviceBefore = State
    & (Join-Path $tools[0].FullName 'candle.exe') -nologo small.wxs | Out-Null; $after.candleExit = $LASTEXITCODE
    if ($after.candleExit -eq 0) {
      $clock = [Diagnostics.Stopwatch]::StartNew()
      $said = & (Join-Path $tools[0].FullName 'light.exe') -nologo -out small.msi small.wixobj 2>&1 | Out-String
      $after.lightExit = $LASTEXITCODE; $after.lightSeconds = [Math]::Round($clock.Elapsed.TotalSeconds, 1)
      $after.serviceNotReached = $said -match 'Installer Service could not be accessed'
    }
    $after.made = Test-Path small.msi; $after.end = Now; $after.serviceAfter = State
    Pop-Location
  } else { $after.note = 'not tried: not exactly one WiX folder' }
  Done
}
if ($made.Count -ne 1 -or -not $made[0].Name.Contains($version)) { $wrong.Add('not exactly one .msi of this version'); Done }
# The archive has to hold exactly this package. Whether its signature is right is not checked here, only that there is one.
$archive = "$($made[0].FullName).zip"; $signature = "$archive.sig"
$facts.updaterSignatureThere = (Test-Path $signature) -and (Get-Item $signature).Length -gt 0
$facts.updaterArchiveSame = $false
if ((Test-Path $archive) -and (Get-Item $archive).Length -gt 0) {
  Expand-Archive -LiteralPath $archive -DestinationPath (Join-Path $work 'archive')
  $inside = @(Get-ChildItem (Join-Path $work 'archive') -Recurse -File)
  $facts.updaterArchiveSame = $inside.Count -eq 1 -and $inside[0].Extension -eq '.msi' -and (Get-FileHash $inside[0].FullName).Hash -eq (Get-FileHash $made[0].FullName).Hash
}
if (-not $facts.updaterArchiveSame -or -not $facts.updaterSignatureThere) { $wrong.Add('the updater archive does not hold this package, or its signature is missing') }

$unpacked = Join-Path $work 'unpacked'
$run = Start-Process msiexec.exe -ArgumentList '/a', "`"$($made[0].FullName)`"", '/qn', "TARGETDIR=`"$unpacked`"" -PassThru; $null = $run.Handle
if (-not $run.WaitForExit(600000)) { $facts.unpack = 'did not end in ten minutes'; $wrong.Add('unpacking did not end'); Done }
$facts.unpack = "ended with $($run.ExitCode)"
if ($run.ExitCode -ne 0) { $wrong.Add('unpacking failed'); Done }
$facts.filesUnpacked = @(Get-ChildItem $unpacked -Recurse -File).Count
# Both the packed identity and the one in the tree against the bytes kept since the start, not only against each other.
$manifests = @(Get-ChildItem $unpacked -Recurse -File -Filter station-build.json)
$hash = (Get-FileHash $original).Hash
$facts.identities = $manifests.Count
$facts.packedIdentitySame = $manifests.Count -eq 1 -and (Get-FileHash $manifests[0].FullName).Hash -eq $hash
$facts.stagedIdentitySame = (Get-FileHash 'src-desktop/station-client-build.json').Hash -eq $hash
if (-not $facts.packedIdentitySame -or -not $facts.stagedIdentitySame) { $wrong.Add('the build identity is not the original') }
Done
