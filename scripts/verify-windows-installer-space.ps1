param(
  [Parameter(Mandatory=$true)][string]$ProofRoot,
  [string]$MakeNsis
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (!$MakeNsis) {
  # Tauri caches NSIS under a versioned directory (NSIS-3.13 since Tauri 2.13; NSIS before). Use the newest one present.
  $tauriTools = Join-Path $env:LOCALAPPDATA 'tauri'
  $compilers = @(Get-ChildItem -LiteralPath $tauriTools -Directory -Filter 'NSIS*' -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^NSIS(-\d+(\.\d+){0,2})?$' -and (Test-Path -LiteralPath (Join-Path $_.FullName 'makensis.exe') -PathType Leaf) } |
    Sort-Object { if ($_.Name -match '^NSIS-(.+)$') { [version]($Matches[1] + '.0') } else { [version]'0.0' } } -Descending)
  if ($compilers.Count -gt 0) { $MakeNsis = Join-Path $compilers[0].FullName 'makensis.exe' }
}
if (!$MakeNsis -or !(Test-Path -LiteralPath $MakeNsis -PathType Leaf)) { throw "The native NSIS compiler is required (searched $env:LOCALAPPDATA\tauri\NSIS*\makensis.exe)" }
Write-Host "Using NSIS compiler $MakeNsis"
$ProofRoot = [IO.Path]::GetFullPath($ProofRoot)
if ($ProofRoot.Contains('$')) { throw 'ProofRoot must not contain NSIS variable syntax' }
if (Test-Path -LiteralPath $ProofRoot) { throw 'Use a new proof directory; existing evidence must be preserved' }
$sourceHooks = Join-Path $PSScriptRoot '../src-desktop/nsis-hooks.nsh'
New-Item -ItemType Directory -Path $ProofRoot | Out-Null
$hooksRoot = Join-Path $ProofRoot 'src-desktop'
$resources = Join-Path $ProofRoot 'dist-desktop-wix-resources'
New-Item -ItemType Directory -Path $hooksRoot,$resources | Out-Null
Copy-Item -LiteralPath $sourceHooks -Destination (Join-Path $hooksRoot 'nsis-hooks.nsh')
$hooksHash = (Get-FileHash -LiteralPath $sourceHooks -Algorithm SHA256).Hash
$drive = Get-Volume -FilePath $ProofRoot
$refusedKiB = [long][Math]::Ceiling($drive.Size / 1024) + 1048576
$results = @()
# Exercise the same generated package mapping and hooks as the Nightly job.
$fixturePackage = Join-Path $ProofRoot 'node_modules/fixture'
New-Item -ItemType Directory -Path $fixturePackage | Out-Null
Set-Content -LiteralPath (Join-Path $fixturePackage 'package.json') -Value '{"name":"fixture","version":"1.0.0"}'
Set-Content -LiteralPath (Join-Path $fixturePackage 'index.js') -Value 'module.exports = 42'
$stager = Join-Path $PSScriptRoot 'lib/desktop-server-runtime.mjs'
$installerModule = Join-Path $PSScriptRoot 'lib/windows-runtime-installer.mjs'
@"
import { pathToFileURL } from 'node:url';
const [projectRoot,windowsWixResourceRoot,stage,installer]=process.argv.slice(2);
const {stageDesktopServerRuntime}=await import(pathToFileURL(stage));
const {stageWindowsRuntimeInstaller}=await import(pathToFileURL(installer));
const runtime=stageDesktopServerRuntime({projectRoot,windowsWixResourceRoot,packages:['fixture']});
await stageWindowsRuntimeInstaller(projectRoot,runtime,windowsWixResourceRoot);
"@ | node --input-type=module - $ProofRoot $resources $stager $installerModule
if ($LASTEXITCODE -ne 0) { throw 'Could not generate NSIS runtime fixture' }
$node = (Get-Command node.exe).Source
foreach ($case in @(@{ name='insufficient'; size=$refusedKiB; code=3 }, @{ name='sufficient'; size=1; code=0 })) {
  $install = Join-Path $ProofRoot $case.name
  $oldRuntime = Join-Path $install 'node_modules'
  New-Item -ItemType Directory -Path $oldRuntime | Out-Null
  $sentinel = Join-Path $oldRuntime 'previous-build.txt'
  Set-Content -LiteralPath $sentinel -Value 'previous-build'
  $sentinelHash = (Get-FileHash -LiteralPath $sentinel -Algorithm SHA256).Hash
  $installer = Join-Path $ProofRoot ($case.name + '.exe')
  $script = Join-Path $ProofRoot ($case.name + '.nsi')
  @"
Unicode true
RequestExecutionLevel user
SilentInstall silent
!include LogicLib.nsh
!define ESTIMATEDSIZE $($case.size)
!define MAINBINARYNAME "station-space-fixture"
!define PRODUCTNAME "Station space fixture"
!macro CheckIfAppIsRunning binary product
!macroend
!macro StationStartAgain
  FileOpen `$0 "`$INSTDIR\started-again.txt" w
  FileClose `$0
!macroend
!include "$hooksRoot\nsis-hooks.nsh"
OutFile "$installer"
InstallDir "$install"
Section
  SetOutPath `$INSTDIR
  !insertmacro NSIS_HOOK_PREINSTALL
  File "/oname=station-node.exe" "$node"
  !insertmacro NSIS_HOOK_POSTINSTALL
  FileOpen `$0 "`$INSTDIR\installed.txt" w
  FileWrite `$0 "replacement-build"
  FileClose `$0
SectionEnd
"@ | Set-Content -LiteralPath $script -Encoding utf8
  & $MakeNsis /V2 $script
  if ($LASTEXITCODE -ne 0) { throw "NSIS compilation failed: $($case.name)" }
  $process = Start-Process -FilePath $installer -PassThru -WindowStyle Hidden
  if (!$process.WaitForExit(30000)) { throw "Fixture installer did not settle: $($case.name); inspect before continuing" }
  if ($process.ExitCode -ne $case.code) { throw "Expected exit $($case.code), received $($process.ExitCode): $($case.name)" }
  $replacement = Join-Path $install 'installed.txt'
  if ($case.name -eq 'insufficient') {
    if (!(Test-Path -LiteralPath $sentinel) -or (Get-FileHash -LiteralPath $sentinel -Algorithm SHA256).Hash -ne $sentinelHash) { throw 'Low-space refusal changed the previous runtime' }
    if (Test-Path -LiteralPath $replacement) { throw 'Low-space refusal wrote a replacement' }
  } else {
    if (Test-Path -LiteralPath $sentinel) { throw 'Successful preflight retained an obsolete runtime file' }
    $installedFile = Join-Path $oldRuntime 'fixture/index.js'
    $stamp = [datetime]::new(2020, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
    [IO.File]::SetLastWriteTimeUtc($installedFile, $stamp)
    foreach ($scenario in @('unchanged','changed-digest','modified','extra','missing','fresh')) {
      if ($scenario -eq 'changed-digest') { Set-Content -LiteralPath (Join-Path $install '.station-runtime-sha256') -Value 'old' }
      if ($scenario -eq 'fresh') {
        # Remove only the two files and empty directories created by the fixture.
        Remove-Item -LiteralPath $installedFile,(Join-Path $oldRuntime 'fixture/package.json')
        [IO.Directory]::Delete((Join-Path $oldRuntime 'fixture'))
        [IO.Directory]::Delete($oldRuntime)
      }
      if ($scenario -eq 'modified') { Set-Content -LiteralPath $installedFile -Value 'module.exports = 43' }
      if ($scenario -eq 'extra') { Set-Content -LiteralPath $sentinel -Value 'obsolete' }
      if ($scenario -eq 'missing') { Remove-Item -LiteralPath $installedFile }
      $update = Start-Process -FilePath $installer -ArgumentList '/UPDATE','/P' -PassThru -WindowStyle Hidden
      if (!$update.WaitForExit(30000) -or $update.ExitCode -ne 0) { throw "NSIS update failed: $scenario" }
      if ((Get-FileHash $installedFile).Hash -ne (Get-FileHash (Join-Path $fixturePackage 'index.js')).Hash -or (Test-Path -LiteralPath $sentinel)) { throw "Runtime mismatch after $scenario update" }
      if ($scenario -eq 'unchanged' -and [IO.File]::GetLastWriteTimeUtc($installedFile) -ne $stamp) { throw 'An identical runtime was rewritten' }
      if ($scenario -eq 'changed-digest' -and [IO.File]::GetLastWriteTimeUtc($installedFile) -eq $stamp) { throw 'Changed dependency digest did not replace the runtime' }
      $results += @{ name=$scenario; exitCode=$update.ExitCode; result='PASSED' }
    }
    if ((Get-Content -LiteralPath $replacement -Raw) -ne 'replacement-build') { throw 'Successful preflight did not install the replacement' }
  }
  $results += @{ name=$case.name; exitCode=$process.ExitCode; result='PASSED' }
}
# Station's server still runs from the installation. The installer waits for it
# to end by itself, and otherwise stops with the installation as it was.
$installer = Join-Path $ProofRoot 'sufficient.exe'
$install = Join-Path $ProofRoot 'sufficient'
$program = Join-Path $install 'station-node.exe'
$serverFile = Join-Path $install 'dist-server/server.txt'
$startedAgain = Join-Path $install 'started-again.txt'
foreach ($case in @(@{ name='server-ends'; seconds=5; code=0 }, @{ name='server-stays'; seconds=120; code=5 })) {
  New-Item -ItemType Directory -Force -Path (Split-Path $serverFile) | Out-Null
  Set-Content -LiteralPath $serverFile -Value 'previous-server'
  $server = Start-Process -FilePath $program -ArgumentList '-e',"`"setTimeout(()=>{},$($case.seconds * 1000))`"" -PassThru -WindowStyle Hidden
  try {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $process = Start-Process -FilePath $installer -ArgumentList '/UPDATE' -PassThru -WindowStyle Hidden
    if (!$process.WaitForExit(90000)) { throw "Fixture installer did not settle: $($case.name); inspect before continuing" }
    if ($process.ExitCode -ne $case.code) { throw "Expected exit $($case.code), received $($process.ExitCode): $($case.name)" }
    if ($case.name -eq 'server-ends') {
      if ($clock.Elapsed.TotalSeconds -lt 3) { throw 'The installer did not wait for the running server' }
      if (Test-Path -LiteralPath $serverFile) { throw 'The installer kept the previous server' }
    } else {
      if ($server.HasExited) { throw 'The installer ended the running server' }
      if (!(Test-Path -LiteralPath $serverFile)) { throw 'The installer deleted files before it could replace them' }
      if (!(Test-Path -LiteralPath $startedAgain)) { throw 'The installer did not start the previous version again' }
    }
  } finally {
    if (!$server.HasExited) { $server.Kill(); $server.WaitForExit() }
  }
  $results += @{ name=$case.name; exitCode=$process.ExitCode; result='PASSED' }
}
@{ kind='station.windows-installer-space-proof/v1'; hooksSha256=$hooksHash; cases=$results; inAppUpdateState='NOT_VERIFIED'; installedArtifactState='NOT_VERIFIED' } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $ProofRoot 'receipt.json') -Encoding utf8
Write-Output "Native NSIS space preflight passed; evidence: $ProofRoot"
