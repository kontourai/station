# What every scene with the installed Windows app needs. A scene is one script
# beside this file: it dot-sources it, runs its steps with `Step`, and ends
# with `Finish`. The Nightly gives each scene a machine of its own
# (`desktop-app-start` in nightly.yml); its list of names is there.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
# A scene installs Station and ends every process of it.
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Only for a disposable GitHub machine.' }

$install = Join-Path $env:LOCALAPPDATA 'Station Nightly'
$root = Join-Path $env:USERPROFILE '.station'
$logs = Join-Path $env:LOCALAPPDATA 'io.kontourai.station.nightly\logs'
$log = Join-Path $logs 'station.log'
New-Item -ItemType Directory -Force $Out | Out-Null
# For the user, not only this process: the installer may start the app itself.
[Environment]::SetEnvironmentVariable('DO_NOT_TRACK', '1', 'User')
$env:DO_NOT_TRACK = '1'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
Add-Type -IgnoreWarnings -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public class StationWindow {
  public IntPtr Handle; public uint Owner; public string Kind; public string Title; public bool Visible; public int Width; public int Height;
  delegate bool Each(IntPtr window, IntPtr data);
  public struct Box { public int Left, Top, Right, Bottom; }
  [DllImport("user32")] static extern bool EnumWindows(Each each, IntPtr data);
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32")] static extern bool GetWindowRect(IntPtr window, out Box box);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int length);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int length);
  [DllImport("user32")] static extern bool PostMessage(IntPtr window, uint message, IntPtr first, IntPtr second);
  public static StationWindow[] All() {
    var all = new List<StationWindow>();
    EnumWindows((window, data) => {
      uint process; GetWindowThreadProcessId(window, out process);
      Box box; GetWindowRect(window, out box);
      var kind = new StringBuilder(256); GetClassName(window, kind, 256);
      var title = new StringBuilder(256); GetWindowText(window, title, 256);
      all.Add(new StationWindow { Handle = window, Owner = process, Kind = kind.ToString(), Title = title.ToString(), Visible = IsWindowVisible(window), Width = box.Right - box.Left, Height = box.Bottom - box.Top });
      return true;
    }, IntPtr.Zero);
    return all.ToArray();
  }
  // WM_CLOSE, as the window's X sends it.
  public void Close() { PostMessage(Handle, 0x0010, IntPtr.Zero, IntPtr.Zero); }
}
'@

$script:failed = $null

function Ours { @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($install, [StringComparison]::OrdinalIgnoreCase) }) }
function Servers { @(Ours | Where-Object { $_.Name -eq 'station-node.exe' -and $_.CommandLine -match 'dist-server' }) }
function AppFile { Join-Path $install 'station-nightly.exe' }
function Apps { @(Get-Process -Name 'station-nightly' -ErrorAction SilentlyContinue) }
function AllWindows { $ids = @(Apps | ForEach-Object { $_.Id }); @([StationWindow]::All() | Where-Object { $ids -contains $_.Owner }) }
# The window a person sees. The app also has helpers without a title or a size
# that Windows calls visible, and message boxes, which have a class of their own.
function StationWindows { @(AllWindows | Where-Object { $_.Visible -and $_.Title -like 'Station*' -and $_.Width -gt 200 -and $_.Height -gt 200 -and $_.Kind -ne '#32770' }) }

# A hard end, not the Quit a person presses in the tray. The app's server and
# helpers outlive it for a moment.
function StopOurs {
  for ($round = 0; $round -lt 5; $round++) {
    $all = @(Ours)
    if (-not $all.Count) { return }
    foreach ($process in $all) { Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Milliseconds 700
  }
  if (@(Ours).Count) { throw 'Station could not be ended.' }
}

function Until([int]$Seconds, [scriptblock]$There, [string]$What) {
  $clock = [Diagnostics.Stopwatch]::StartNew()
  while ($clock.Elapsed.TotalSeconds -lt $Seconds) {
    if (& $There) { return [math]::Round($clock.Elapsed.TotalSeconds, 1) }
    Start-Sleep -Milliseconds 300
  }
  throw "$What did not happen within $Seconds s."
}

function Picture([string]$Name) {
  try {
    $screen = [Windows.Forms.Screen]::PrimaryScreen.Bounds
    $image = New-Object Drawing.Bitmap $screen.Width, $screen.Height
    $canvas = [Drawing.Graphics]::FromImage($image)
    $canvas.CopyFromScreen(0, 0, 0, 0, $image.Size)
    $image.Save((Join-Path $Out "$Name.png"))
    $canvas.Dispose(); $image.Dispose()
  } catch { Write-Host "No picture: $_" }
}

# The log goes on over all starts, so a start remembers where it began.
function LogLength { if (Test-Path $log) { (Get-Item $log).Length } else { 0 } }
function LogSince([long]$From) {
  if (-not (Test-Path $log)) { return '' }
  $file = [IO.File]::Open($log, 'Open', 'Read', 'ReadWrite, Delete')
  try {
    # A shorter file is a new one.
    if ($file.Length -ge $From) { [void]$file.Seek($From, 'Begin') }
    return ([IO.StreamReader]::new($file)).ReadToEnd()
  } finally { $file.Dispose() }
}

# Whether one of the server's ports gives a Station's public handshake.
function ServerAnswers {
  foreach ($server in Servers) {
    foreach ($listener in @(Get-NetTCPConnection -State Listen -OwningProcess $server.ProcessId -ErrorAction SilentlyContinue)) {
      try {
        $said = Invoke-RestMethod "http://127.0.0.1:$($listener.LocalPort)/.well-known/station/v1" -TimeoutSec 5
        if ($said.PSObject.Properties['environmentId'] -and $said.environmentId) { return $true }
      } catch { }
    }
  }
  return $false
}

# Starts the app as a person does and waits until it is signed in to its own
# Station. The app writes the first line once it has proven the identity of
# the running server with its saved Station, the second when its page is there.
function StartAndSignIn([string]$Name) {
  $from = LogLength
  Start-Process (AppFile) | Out-Null
  $answered = Until 300 { ServerAnswers } "An answer of the app's own server"
  $proven = Until 180 { (LogSince $from) -match 'desktop startup identity proof committed generation' } 'The sign-in to its own Station'
  $shown = Until 120 { (LogSince $from) -match 'desktop startup readiness revealed after identity and renderer mount' } "The app's page"
  Until 30 { @(StationWindows).Count -gt 0 } "The app's window" | Out-Null
  # Time for the page to say that something is wrong after all.
  Start-Sleep 10
  Picture $Name
  Write-Host "  server after $answered s, signed in $proven s and page $shown s after that"
}

# The app's open messages: title, text and buttons. Windows draws them itself,
# so only its accessibility interface can read them.
function Messages {
  @(AllWindows | Where-Object { $_.Visible -and $_.Kind -eq '#32770' } | ForEach-Object {
      try {
        $box = [Windows.Automation.AutomationElement]::FromHandle($_.Handle)
        (@($_.Title) + @($box.FindAll('Descendants', [Windows.Automation.Condition]::TrueCondition) |
              ForEach-Object { $_.Current.Name } | Where-Object { $_ })) -join ' | '
      } catch { "$($_.Exception.Message)" }
    })
}

# What a red step leaves behind: a dialog looks like a start that hangs.
function KeepEvidence {
  Picture 'failed'
  $files = @(Get-ChildItem $env:USERPROFILE -Force -Filter '..station.*' -ErrorAction SilentlyContinue) +
    @(Get-ChildItem $root -Force -File -ErrorAction SilentlyContinue) +
    @(Get-ChildItem (Join-Path $root 'config') -Force -File -ErrorAction SilentlyContinue)
  @("Messages: $(@(Messages) -join ' ## ')",
    "Files: $(@($files | ForEach-Object { "$($_.Name) ($($_.Length))" }) -join ', ')",
    "Processes: $(@(Ours | ForEach-Object { "$($_.Name) $($_.ProcessId)" }) -join ', ')",
    "Windows: $(@(AllWindows | ForEach-Object { "'$($_.Title)' [$($_.Kind)] $($_.Width)x$($_.Height) $(if ($_.Visible) { 'visible' } else { 'hidden' })" }) -join '; ')") |
    Tee-Object -FilePath (Join-Path $Out 'failed.txt') | Write-Host
}

function Step([string]$Name, [scriptblock]$Do) {
  if ($script:failed) { return }
  Write-Host "- $Name"
  try { & $Do } catch {
    $script:failed = $Name
    $why = $_.Exception.Message
    Write-Host "::error title=The installed Windows app, step ${Name}::$why"
    if ($env:GITHUB_STEP_SUMMARY) { "**Red at: ${Name}.** $why" >> $env:GITHUB_STEP_SUMMARY }
    # Whatever goes wrong here must not hide the step's own reason.
    try { KeepEvidence } catch { Write-Host "Evidence incomplete: $_" }
  }
}

function Install {
  $setup = Start-Process $Installer -ArgumentList '/S' -PassThru
  if (-not $setup.WaitForExit(600000)) { throw 'The installer did not end within ten minutes.' }
  if ($setup.ExitCode -ne 0) { throw "The installer ended with $($setup.ExitCode)." }
  if (-not (Test-Path (AppFile))) { throw 'The installed app is not there.' }
  Write-Host "  version $((Get-Item (AppFile)).VersionInfo.ProductVersion)"
}

function Finish {
  try { StopOurs } catch { Write-Host $_ }
  if (Test-Path $logs) { Copy-Item $logs (Join-Path $Out 'logs') -Recurse -Force -ErrorAction SilentlyContinue }
  if ($script:failed) { exit 1 }
  Write-Host 'All steps are green.'
}
