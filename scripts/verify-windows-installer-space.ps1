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
SilentInstall `${LOOK}
AutoCloseWindow true
!include LogicLib.nsh
!include FileFunc.nsh
Var InstallerArgs
!define ESTIMATEDSIZE $($case.size)
!define MAINBINARYNAME "station-space-fixture"
!define PRODUCTNAME "Station space fixture"
!macro CheckIfAppIsRunning binary product
!macroend
!macro StationRunApp arguments
  ; The arguments come in `$0.
  FileOpen `$R9 "`$EXEDIR\started-again.txt" w
  FileWrite `$R9 "`${arguments}"
  FileClose `$R9
!macroend
!include "$hooksRoot\nsis-hooks.nsh"
!ifndef OUT
  !define OUT "$installer"
!endif
OutFile "`${OUT}"
InstallDir "$install"
Section
  SetOutPath `$INSTDIR
  `${GetParameters} `$InstallerArgs
  !ifdef HELD
    ; Station cannot be opened while the hook holds it, and can be afterwards.
    !insertmacro StationWaitForServer
    ClearErrors
    ExecWait '"`$INSTDIR\`${MAINBINARYNAME}.exe" -e 0'
    `${If} `${Errors}
      StrCpy `$2 "refused"
    `${Else}
      StrCpy `$2 "opened"
    `${EndIf}
    !insertmacro StationReleasePrograms
    ClearErrors
    ExecWait '"`$INSTDIR\`${MAINBINARYNAME}.exe" -e 0'
    `${If} `${Errors}
      StrCpy `$2 "`$2,refused"
    `${Else}
      StrCpy `$2 "`$2,opened"
    `${EndIf}
    FileOpen `$0 "`$EXEDIR\held.txt" w
    FileWrite `$0 `$2
    FileClose `$0
  !else
  !insertmacro NSIS_HOOK_PREINSTALL
  File "/oname=station-node.exe" "$node"
  !insertmacro NSIS_HOOK_POSTINSTALL
  FileOpen `$0 "`$INSTDIR\installed.txt" w
  FileWrite `$0 "replacement-build"
  FileClose `$0
  !endif
SectionEnd
"@ | Set-Content -LiteralPath $script -Encoding utf8
  & $MakeNsis /V2 /DLOOK=silent $script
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
# Station's server or the app still runs from the installation. The installer
# waits for it to end by itself, and otherwise stops before it changes anything.
$install = Join-Path $ProofRoot 'sufficient'
$script = Join-Path $ProofRoot 'sufficient.nsi'
$installers = @{ silent = (Join-Path $ProofRoot 'sufficient.exe') }
foreach ($variant in @(@{ name='window'; arguments=@('/DLOOK=normal') }, @{ name='held'; arguments=@('/DLOOK=silent','/DHELD') })) {
  $installers[$variant.name] = Join-Path $ProofRoot ($variant.name + '.exe')
  & $MakeNsis /V2 @($variant.arguments) "/DOUT=$($installers[$variant.name])" $script
  if ($LASTEXITCODE -ne 0) { throw "NSIS compilation failed: $($variant.name)" }
}
$server = Join-Path $install 'station-node.exe'
$app = Join-Path $install 'station-space-fixture.exe'
$serverFile = Join-Path $install 'dist-server/server.txt'
$startedAgain = Join-Path $ProofRoot 'started-again.txt'
$seen = Join-Path $ProofRoot 'seen-at-end.txt'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class StationFixtureDialog {
  delegate bool Each(IntPtr window, IntPtr parameter);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr parameter);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Each each, IntPtr parameter);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder text, int length);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "SendMessageTimeoutW")] static extern IntPtr GetText(IntPtr window, uint message, IntPtr length, StringBuilder text, uint flags, uint milliseconds, out IntPtr result);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool PostMessageW(IntPtr window, uint message, IntPtr first, IntPtr second);
  public IntPtr Window, Retry, Cancel;
  public string Text = "";
  static string Kind(IntPtr window) { var text = new StringBuilder(64); GetClassNameW(window, text, text.Capacity); return text.ToString(); }
  // Another process answers for its own controls: WM_GETTEXT, for at most two seconds.
  static string Read(IntPtr window) {
    var text = new StringBuilder(1000);
    IntPtr length;
    return GetText(window, 0x000D, (IntPtr)text.Capacity, text, 0x0002, 2000, out length) == IntPtr.Zero ? "" : text.ToString();
  }
  // The visible message box of this process with both buttons and a text.
  public static StationFixtureDialog Find(int process) {
    StationFixtureDialog found = null;
    EnumWindows((window, _) => {
      uint owner;
      GetWindowThreadProcessId(window, out owner);
      if (owner != process || !IsWindowVisible(window) || Kind(window) != "#32770") return true;
      var dialog = new StationFixtureDialog { Window = window };
      EnumChildWindows(window, (child, __) => {
        var kind = Kind(child);
        if (kind == "Button" && GetDlgCtrlID(child) == 4) dialog.Retry = child;
        if (kind == "Button" && GetDlgCtrlID(child) == 2) dialog.Cancel = child;
        if (kind == "Static") dialog.Text += Read(child);
        return true;
      }, IntPtr.Zero);
      if (dialog.Retry != IntPtr.Zero && dialog.Cancel != IntPtr.Zero && dialog.Text != "") found = dialog;
      return found == null;
    }, IntPtr.Zero);
    return found;
  }
  public bool Press(IntPtr button) { return PostMessageW(button, 0x00F5, IntPtr.Zero, IntPtr.Zero); }
  public bool Open { get { return IsWindow(Window); } }
}
'@
function Get-Tree {
  @(Get-ChildItem -LiteralPath $install -Recurse -Force | Sort-Object FullName | ForEach-Object {
    if ($_.PSIsContainer) { "$($_.FullName) $($_.Attributes)" } else { "$($_.FullName) $($_.Length) $($_.LastWriteTimeUtc.Ticks) $($_.Attributes) $((Get-FileHash -LiteralPath $_.FullName).Hash)" }
  }) -join "`n"
}
function Start-Fixture([string]$program, [int]$seconds) {
  # Says at its end whether the installer had already deleted something.
  $code = "setTimeout(()=>require('fs').writeFileSync(process.argv[1],String(require('fs').existsSync(process.argv[2]))),$($seconds * 1000))"
  Start-Process -FilePath $program -ArgumentList '-e',"`"$code`"","`"$seen`"","`"$serverFile`"" -PassThru -WindowStyle Hidden
}
$updater = @('/UPDATE','/R','/ARGS','--tray-only')
$cases = @(
  @{ name='server-ends'; program=$server; seconds=5; code=0; from=4; to=30 }
  @{ name='server-stays'; program=$server; seconds=300; code=5; from=40; to=75; again='--tray-only'; readOnly=$true }
  @{ name='app-ends'; program=$app; seconds=2; code=0; from=1; to=30 }
  @{ name='app-stays'; program=$app; seconds=300; code=5; from=5; to=30 }
  @{ name='read-only-goes-on'; code=0; from=0; to=30; readOnly=$true }
  @{ name='files-denied'; code=5; from=0; to=30; again='--tray-only'; readOnly=$true }
  @{ name='files-denied-no-arguments'; code=5; from=0; to=30; arguments=@('/UPDATE','/R'); again='' }
  @{ name='files-denied-by-hand'; code=5; from=0; to=30; arguments=@('/UPDATE') }
  @{ name='app-stays-cancel'; look='window'; program=$app; seconds=300; code=5; from=5; to=30; button='Cancel'; text='Station is open again. Close it, then press Retry. Nothing was changed.' }
  @{ name='app-closed-retry'; look='window'; program=$app; seconds=300; code=0; from=5; to=30; button='Retry'; text='Station is open again. Close it, then press Retry. Nothing was changed.'; end=$true }
  @{ name='files-denied-cancel'; look='window'; code=5; from=0; to=30; button='Cancel'; text="Windows couldn't replace Station's files. Check that you can write to $install, then choose Retry."; again='--tray-only' }
)
foreach ($case in $cases) {
  New-Item -ItemType Directory -Force -Path (Split-Path $serverFile) | Out-Null
  Set-Content -LiteralPath $serverFile -Value 'previous-server'
  Copy-Item -LiteralPath $node -Destination $app -Force
  foreach ($file in $startedAgain,$seen) { if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file } }
  $denied = $case.name.StartsWith('files-denied')
  $running = $null
  $process = $null
  try {
    if ($case['readOnly']) { foreach ($program in $app,$server) { [IO.File]::SetAttributes($program, 'ReadOnly, Archive') } }
    if ($denied) {
      icacls.exe $server /deny "*$([Security.Principal.WindowsIdentity]::GetCurrent().User.Value):(WD,AD,WA,WEA)" | Out-Null
      if ($LASTEXITCODE -ne 0) { throw 'Could not deny writing to the fixture' }
    }
    if ($case['program']) {
      $running = Start-Fixture $case.program $case.seconds
      Start-Sleep -Milliseconds 500
    }
    $before = Get-Tree
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $installer = $installers[$(if ($case['look']) { $case.look } else { 'silent' })]
    $process = Start-Process -FilePath $installer -ArgumentList $(if ($case['arguments']) { $case.arguments } else { $updater }) -PassThru
    if ($case['button']) {
      $dialog = $null
      while (!$dialog -and $clock.Elapsed.TotalSeconds -lt 60) {
        Start-Sleep -Milliseconds 200
        $dialog = [StationFixtureDialog]::Find($process.Id)
      }
      if (!$dialog) { throw "No question with Retry and Cancel was shown: $($case.name)" }
      if ($dialog.Text -ne $case.text) { throw "Unexpected question in $($case.name): $($dialog.Text)" }
      if ((Get-Tree) -ne $before) { throw "Something was changed before the question: $($case.name)" }
      if ($case['end']) { $running.Kill(); $running.WaitForExit() }
      if (!$dialog.Press($dialog.($case.button))) { throw "Could not press $($case.button): $($case.name)" }
      for ($i = 0; $i -lt 50 -and $dialog.Open; $i++) { Start-Sleep -Milliseconds 200 }
      if ($dialog.Open) { throw "The question stayed after $($case.button): $($case.name)" }
    }
    if (!$process.WaitForExit(90000)) { throw "Fixture installer did not settle: $($case.name); inspect before continuing" }
    $took = $clock.Elapsed.TotalSeconds
    if ($process.ExitCode -ne $case.code) { throw "Expected exit $($case.code), received $($process.ExitCode): $($case.name)" }
    if ($took -lt $case.from -or $took -gt $case.to) { throw "Took $took seconds, expected $($case.from) to $($case.to): $($case.name)" }
    if ($case.code -eq 0) {
      if (Test-Path -LiteralPath $serverFile) { throw "The installer kept the previous server: $($case.name)" }
      if ($case['program'] -and !$case['end'] -and (Get-Content -Raw -LiteralPath $seen) -ne 'true') { throw "Files went before the program had ended: $($case.name)" }
    } else {
      if ($running -and $running.HasExited) { throw "The installer ended the running program: $($case.name)" }
      if ((Get-Tree) -ne $before) { throw "The refusal changed the installation: $($case.name)" }
    }
    $again = if (Test-Path -LiteralPath $startedAgain) { [IO.File]::ReadAllText($startedAgain) } else { $null }
    if ($again -ne $case['again']) { throw "Expected to open the app again with '$($case['again'])', received '$again': $($case.name)" }
    $results += @{ name=$case.name; exitCode=$process.ExitCode; seconds=[Math]::Round($took, 1); result='PASSED' }
  } finally {
    if ($process -and !$process.HasExited) { $process.Kill(); $process.WaitForExit() }
    if ($running -and !$running.HasExited) { $running.Kill(); $running.WaitForExit() }
    if ($denied) { icacls.exe $server /remove:d "*$([Security.Principal.WindowsIdentity]::GetCurrent().User.Value)" | Out-Null }
    foreach ($program in $app,$server) { [IO.File]::SetAttributes($program, 'Normal') }
  }
}
Copy-Item -LiteralPath $node -Destination $app -Force
$process = Start-Process -FilePath $installers.held -PassThru
if (!$process.WaitForExit(30000)) { throw 'The fixture that holds both programs did not settle' }
if ($process.ExitCode -ne 0) { throw "The fixture that holds both programs ended with $($process.ExitCode)" }
$held = Get-Content -Raw -LiteralPath (Join-Path $ProofRoot 'held.txt')
if ($held -ne 'refused,opened') { throw "The app must stay closed while the old folders go, and only then: $held" }
$results += @{ name='held-while-replacing'; exitCode=$process.ExitCode; result='PASSED' }
@{ kind='station.windows-installer-space-proof/v1'; hooksSha256=$hooksHash; cases=$results; inAppUpdateState='NOT_VERIFIED'; installedArtifactState='NOT_VERIFIED' } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $ProofRoot 'receipt.json') -Encoding utf8
Write-Output "Native NSIS space preflight passed; evidence: $ProofRoot"
