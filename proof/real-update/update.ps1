param([Parameter(Mandatory)][ValidateSet('exe','msi')][string]$Kind, [Parameter(Mandatory)][ValidateSet('controls','twice','broken')][string]$Case, [Parameter(Mandatory)][string]$Built, [Parameter(Mandatory)][string]$Result)
# Updates the installed app from inside the app, by pressing its own buttons. Disposable GitHub machine only (helpers.ps1 refuses others).
# Leaves the rights of every existing folder alone. What leaves the machine is one file of fixed words and numbers, and the same in the
# run's text: no logs, pictures, names from the page, paths or identities.
$Installer = Join-Path $Built "0.2.901.$Kind"
$Out = Join-Path $env:RUNNER_TEMP 'stays-here'
. "$PSScriptRoot/../../scripts/desktop-scenes/windows/helpers.ps1"
if ($Kind -eq 'msi') { $install = Join-Path $env:ProgramFiles 'Station Nightly' }
$data = Join-Path $env:LOCALAPPDATA 'io.kontourai.station.nightly'
$offers = Join-Path $env:RUNNER_TEMP 'offers'; New-Item -ItemType Directory -Force $offers | Out-Null
$work = Join-Path $env:RUNNER_TEMP 'work'
$script:otherMade = $false
$port = 47811
$facts = [ordered]@{ kind = $Kind; case = $Case; steps = [ordered]@{}; data = [ordered]@{}; updates = @() }

# helpers.ps1 keeps pictures, logs and messages as evidence. Not here.
function Picture([string]$Name) { }
function KeepEvidence { }
# A failure says one of our own words. Anything else says only its kind and the line, because its text may hold anything.
function Number([Exception]$Of) { $text = 'result 0x{0:X8}' -f $Of.HResult; if ($Of -is [ComponentModel.Win32Exception]) { $text += ", Windows error $($Of.NativeErrorCode)" }; $text }
function Fail([string]$Word) { throw "own:$Word" }
function Step([string]$Name, [scriptblock]$Do) {
  if ($script:failed) { $facts.steps[$Name] = 'not reached'; return }
  $clock = [Diagnostics.Stopwatch]::StartNew()
  try { & $Do | Out-Null; $facts.steps[$Name] = "ok, $([int]$clock.Elapsed.TotalSeconds) s" } catch {
    $script:failed = $Name; $said = $_.Exception.Message
    $why = if ($said.StartsWith('own:')) { $said.Substring(4) } elseif ($said -match '^[A-Za-z'' .]{1,60} did not happen within \d+ s\.$') { $said } else { "$($_.Exception.GetType().Name), $(Number $_.Exception.GetBaseException()), at line $($_.InvocationInfo.ScriptLineNumber)" }
    $facts.steps[$Name] = "FAILED: $why"
    try { $facts.labels = Labels } catch { $facts.labels = 'not readable' }
  }
  Write-Host "$Name - $($facts.steps[$Name])"
}

function Version { (Get-Item (AppFile)).VersionInfo.ProductVersion }
function Is([string]$Wanted) { $there = Version; $there -eq $Wanted -or $there -eq "$Wanted.0" }
function Offer([string]$Version) {
  @{ version = $Version; file = (Join-Path $Built "$Version.$Kind"); signature = (Get-Content -Raw (Join-Path $Built "$Version.$Kind.sig")).Trim() } | ConvertTo-Json | Set-Content (Join-Path $offers 'offer.json')
}
function InstallFirst {
  if ($Kind -eq 'exe') { $setup = Start-Process $Installer -ArgumentList '/S' -PassThru }
  else { $setup = Start-Process msiexec.exe -ArgumentList '/i', "`"$Installer`"", '/qn', '/norestart' -PassThru }
  if (-not $setup.WaitForExit(600000)) { Fail 'the installer did not end' }
  if ($setup.ExitCode -ne 0) { Fail "the installer ended with $($setup.ExitCode)" }
  if (-not (Test-Path (AppFile))) { Fail 'the app is not where it should be' }
  if (-not (Is '0.2.901')) { Fail 'wrong first version' }
}

# What the page offers to a screen reader.
function Named {
  foreach ($window in @(StationWindows)) {
    try { [Windows.Automation.AutomationElement]::FromHandle($window.Handle).FindAll('Descendants', [Windows.Automation.Condition]::TrueCondition) } catch { }
  }
}
function Names { @(Named | ForEach-Object { try { $_.Current.Name } catch { } } | Where-Object { $_ } | Select-Object -Unique) }
$updatesButton = '^Updates($|: )'
$known = [ordered]@{
  updates = $updatesButton; checkNow = '^Check now$'; download = '^Download$'; retryDownload = '^Retry download$'; restart = '^Restart to update…$'
  dialog = '^Restart Station to update\?$'; restartNow = '^Restart now$'; retryInstall = '^Retry install$'; oneTurn = 'Restarting will interrupt 1 running agent turn\.'
  nothingRuns = '^Nothing is running right now\.$'; whatsNew = '^Close what.s new$'; closeUpdates = '^Close Updates$'; closeDialog = '^Close update dialog$'
}
# Which of the names above are there: yes or no for each, nothing else from the page.
function Labels { $names = Names; $said = [ordered]@{}; foreach ($key in $known.Keys) { $said[$key] = [bool]@($names | Where-Object { $_ -match $known[$key] }).Count }; $said }
function Has([string]$Key) { @(Names | Where-Object { $_ -match $known[$Key] }).Count -gt 0 }
function Shows([string]$Key, [int]$Seconds = 60) { $clock = [Diagnostics.Stopwatch]::StartNew(); while ($clock.Elapsed.TotalSeconds -lt $Seconds) { if (Has $Key) { return }; Start-Sleep -Milliseconds 500 }; Fail "never showed: $Key" }
function TryPress([string]$Key) {
  foreach ($element in @(Named | Where-Object { try { $_.Current.Name -match $known[$Key] -and $_.Current.IsEnabled } catch { $false } })) {
    $pattern = $null
    if ($element.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) { $pattern.Invoke(); Start-Sleep 1; return $true }
    if ($element.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern)) { $pattern.Expand(); Start-Sleep 1; return $true }
  }
  return $false
}
function Press([string]$Key, [int]$Seconds = 60) { $clock = [Diagnostics.Stopwatch]::StartNew(); while ($clock.Elapsed.TotalSeconds -lt $Seconds) { if (TryPress $Key) { return }; Start-Sleep -Milliseconds 500 }; Fail "nothing to press: $Key" }

# Opens Updates and goes on from whatever it offers, also when the update was found or downloaded before.
function UntilReady {
  if (Has 'whatsNew') { TryPress 'whatsNew' | Out-Null }
  if (-not (Has 'closeUpdates')) { Press 'updates' 120 }
  $clock = [Diagnostics.Stopwatch]::StartNew(); $checked = $false
  while ($clock.Elapsed.TotalSeconds -lt 420) {
    if (Has 'restart') { return }
    if (TryPress 'download') { Start-Sleep 5 } elseif (TryPress 'retryDownload') { Fail 'the download failed' }
    elseif (-not $checked -or $clock.Elapsed.TotalSeconds -gt 90) { if (TryPress 'checkNow') { $checked = $true; Start-Sleep 5 } }
    Start-Sleep 1
  }
  Fail 'the update never became ready'
}

# A place that cannot be read is a failure, not an empty place. One that is not there yet is empty.
function Folders { @(@((Join-Path $data 'desktop-update'), $env:USERPROFILE) | Where-Object { Test-Path -LiteralPath $_ } | ForEach-Object { Get-ChildItem -LiteralPath $_ -Directory -Filter 'station-update.*' -ErrorAction Stop }) }
function SetupPrograms { @(Get-CimInstance Win32_Process | Where-Object { ($_.ExecutablePath -match 'station-update\.') -or ($_.Name -eq 'msiexec.exe' -and $_.CommandLine -match 'station-update\.') }) }
# An ordinary second account of this machine, only for this try. It must not be able to write into the update's folder or to move it.
function MakeOther {
  $script:word = [Security.SecureString]::new()
  foreach ($c in ([guid]::NewGuid().ToString('N') + 'Aa1!').ToCharArray()) { $script:word.AppendChar($c) }
  if (Get-LocalUser 'trialother' -ErrorAction SilentlyContinue) { Fail 'the second account is there already' }
  New-LocalUser 'trialother' -Password $script:word -AccountNeverExpires | Out-Null; $script:otherMade = $true; Add-LocalGroupMember -Group 'Users' -Member 'trialother'
}
# Asks Windows itself, as that account and inside this program: may it write into this folder, and may it move it? Needs no second program.
Add-Type -TypeDefinition @'
using System; using System.ComponentModel; using System.IO; using System.Runtime.InteropServices; using System.Security.Principal; using Microsoft.Win32.SafeHandles;
public static class TrialOther {
  [DllImport("advapi32", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool LogonUserW(string name, string domain, IntPtr word, int type, int provider, out SafeAccessTokenHandle token);
  static string Failed(Action act) { try { act(); return null; } catch (Exception e) { return Number(e.GetBaseException().HResult); } }
  // Only Windows' own "access denied" counts as denied. Everything else stays a number, in full.
  static string Number(int result) { return result == unchecked((int)0x80070005) ? "denied" : "failed 0x" + result.ToString("X8"); }
  // The answer belongs to the act alone. Undoing it is a second question: when that fails, the act was still allowed, and it says so.
  static string Said(Action act, Action undo) {
    var denied = Failed(act); if (denied != null) return denied;
    var left = Failed(undo); return left == null ? "allowed and undone" : "allowed, NOT undone: " + left;
  }
  // Two answers, for writing and for moving: "allowed ...", "denied", or the number of another failure of the act.
  public static string[] Ask(string name, System.Security.SecureString word, string folder) {
    var text = Marshal.SecureStringToGlobalAllocUnicode(word); SafeAccessTokenHandle token;
    try { if (!LogonUserW(name, ".", text, 3, 0, out token)) throw new Win32Exception(Marshal.GetLastWin32Error()); } finally { Marshal.ZeroFreeGlobalAllocUnicode(text); }
    using (token) {
      var said = new string[2]; var file = Path.Combine(folder, "other.txt"); var away = folder + ".away";
      WindowsIdentity.RunImpersonated(token, () => {
        said[0] = Said(() => File.WriteAllText(file, "x"), () => File.Delete(file));
        said[1] = Said(() => Directory.Move(folder, away), () => Directory.Move(away, folder));
      });
      return said;
    }
  }
}
'@
# Only the account that this try has made.
function RemoveOther { if ($script:otherMade) { try { Remove-LocalUser 'trialother'; $script:otherMade = $false } catch { Write-Host 'The second account could not be removed.' } } }
function OtherSays([string]$Folder) { [TrialOther]::Ask('trialother', $script:word, $Folder) -join '; ' }
# Before it counts, on new folders of this try alone: one where this account may do both, one closed like the update's, and one where it may
# write but not delete. There the writing has to be said as allowed although undoing it is denied.
function OtherControls {
  $base = Join-Path $env:PUBLIC ([guid]::NewGuid().ToString('N')); $me = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $users = [Security.Principal.SecurityIdentifier]'S-1-5-32-545'
  $make = { param($path, $forUsers)
    $rights = [Security.AccessControl.DirectorySecurity]::new(); $rights.SetAccessRuleProtection($true, $false)
    foreach ($one in $me, [Security.Principal.SecurityIdentifier]'S-1-5-18', [Security.Principal.SecurityIdentifier]'S-1-5-32-544') { $rights.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($one, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow')) }
    if ($forUsers) { $rights.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($users, $forUsers, 'ContainerInherit, ObjectInherit', 'None', 'Allow')) }
    New-Item -ItemType Directory $path | Out-Null; [IO.FileSystemAclExtensions]::SetAccessControl([IO.DirectoryInfo]$path, $rights) }
  try {
    # Each in a parent of its own, because whoever may change the parent may move what lies in it.
    & $make $base $null; & $make "$base\a" 'FullControl'; & $make "$base\a\open" 'FullControl'; & $make "$base\b" $null; & $make "$base\b\closed" $null; & $make "$base\b\writable" 'ReadAndExecute, Write'
    $said = [ordered]@{ open = OtherSays "$base\a\open"; closed = OtherSays "$base\b\closed"; writable = OtherSays "$base\b\writable" }
    if ($said.open -ne 'allowed and undone; allowed and undone') { Fail "control, open folder: $($said.open)" }
    if ($said.closed -ne 'denied; denied') { Fail "control, closed folder: $($said.closed)" }
    if ($said.writable -ne 'allowed, NOT undone: denied; denied') { Fail "control, folder to write but not delete in: $($said.writable)" }
    if (-not (AsBefore "$base\a\open") -or -not (AsBefore "$base\b\closed")) { Fail 'control: a folder is not as it was' }
    if (AsBefore "$base\b\writable") { Fail 'control: what was left behind was not noticed' }
  } finally { if (Test-Path -LiteralPath $base) { Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue } }
  if (Test-Path -LiteralPath $base) { Fail 'control: the folders could not be removed' }
}
# The folder is there, was not moved, and nothing of the second account is left in it.
function AsBefore([string]$Folder) { (Test-Path -LiteralPath $Folder) -and -not (Test-Path -LiteralPath "$Folder.away") -and -not (Test-Path -LiteralPath (Join-Path $Folder 'other.txt')) }
function OnlyTrusted([string]$Folder) {
  $trusted = @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-18', 'S-1-5-32-544')
  $rules = @((Get-Acl $Folder).GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
  $rules.Count -eq 3 -and -not @($rules | Where-Object { $trusted -notcontains $_.IdentityReference.Value }).Count
}

# The installer's and the app's own messages, as one of these words.
$messages = [ordered]@{ stillWorking = 'Station is still finishing its work'; openAgain = 'Station is open again'; couldNotReplace = 'couldn.t replace Station.s files'; errorOpening = 'Error opening file for writing'; filesInUse = 'files? (that need|in use)|being used'; restartComputer = 'restart (your|the) (system|computer)' }
# Windows' own messages: PowerShell can read their buttons but not always press them, so Cancel goes to the message itself, as when a
# person presses it: only to a visible message of the named process that has a Cancel button (number 2).
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class TrialMessage {
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32")] static extern IntPtr GetDlgItem(IntPtr window, int number);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32")] static extern bool PostMessage(IntPtr window, uint message, IntPtr first, IntPtr second);
  public static bool Cancel(IntPtr window, uint process) {
    uint owner; GetWindowThreadProcessId(window, out owner);
    var button = GetDlgItem(window, 2);
    return owner == process && IsWindowVisible(window) && button != IntPtr.Zero && PostMessage(window, 0x0111, (IntPtr)2, button);
  }
}
'@
# With process numbers: only messages of those processes.
function Message([int[]]$From) {
  foreach ($box in @([StationWindow]::All() | Where-Object { $_.Visible -and $_.Kind -eq '#32770' -and (-not $From -or $From -contains $_.Owner) })) {
    try { $all = [Windows.Automation.AutomationElement]::FromHandle($box.Handle).FindAll('Descendants', [Windows.Automation.Condition]::TrueCondition) } catch { continue }
    $text = @($all | ForEach-Object { $_.Current.Name }) -join ' '
    foreach ($word in $messages.Keys) { if ($text -match $messages[$word]) { return @{ word = $word; box = $box } } }
    if (@($all | Where-Object { $_.Current.Name -in 'Retry', 'Abort', 'Ignore' }).Count) { return @{ word = 'another question'; box = $box } }
  }
}

# Follows one installer that cannot go on. It has to start, say with an expected sentence of its own that it cannot go on, be cancelled in
# that message, and end. Messages of other programs are never touched; an unknown one of its own is a failure and is left as it is.
function WatchRefusal([scriptblock]$Setups, [string[]]$Expected, [int]$Seconds) {
  $clock = [Diagnostics.Stopwatch]::StartNew(); $ids = @(); $told = $null; $cancelled = $false
  $end = { param($verdict) [ordered]@{ verdict = $verdict; told = $told; cancelled = $cancelled; seconds = [int]$clock.Elapsed.TotalSeconds } }
  while ($clock.Elapsed.TotalSeconds -lt $Seconds) {
    $setup = @(& $Setups)
    $ids = @($ids + @($setup | ForEach-Object { [int]$_.ProcessId }) | Select-Object -Unique)
    if ($ids.Count -and -not $setup.Count) {
      if (-not $told) { return & $end 'FINDING: the installer ended without a word' }
      if (-not $cancelled) { return & $end 'the installer ended before it was cancelled' }
      return & $end 'refused, cancelled and ended'
    }
    $message = if ($ids.Count) { Message $ids }
    if ($message) {
      if ($Expected -notcontains $message.word) { return & $end 'an unexpected message of the installer' }
      $told = $message.word
      if ([TrialMessage]::Cancel($message.box.Handle, $message.box.Owner)) { $cancelled = $true; Start-Sleep 1 }
    }
    Start-Sleep -Milliseconds 500
  }
  if (-not $ids.Count) { return & $end 'the installer never started' }
  & $end 'the installer did not end in time'
}
# Shows a message with Retry and Cancel in a program of its own.
function Ask([string]$Text) {
  $code = "Add-Type -AssemblyName System.Windows.Forms; [void][Windows.Forms.MessageBox]::Show('$Text', 'Control', 'RetryCancel')"
  $asked = Start-Process powershell.exe -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile', '-EncodedCommand', ([Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($code)))
  $script:asked += $asked
  Until 40 { [bool](Message $asked.Id) } 'A control message' | Out-Null
  $asked
}
# What must not pass as a failed update. Each message has to stand untouched afterwards.
function Controls {
  $sentence = 'Station is still finishing its work.'
  $stranger = Ask $sentence
  $none = WatchRefusal { @() } @('stillWorking') 6
  if ($none.verdict -ne 'the installer never started') { Fail "control, never started: $($none.verdict)" }
  $quiet = Start-Process powershell.exe -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile', '-Command', 'Start-Sleep 120'; $script:asked += $quiet
  $other = WatchRefusal { [pscustomobject]@{ ProcessId = $quiet.Id } } @('stillWorking') 6
  if ($other.verdict -ne 'the installer did not end in time' -or $other.told -or $other.cancelled) { Fail "control, message of another program: $($other.verdict)" }
  $strange = Ask 'Something else entirely.'
  $unknown = WatchRefusal { [pscustomobject]@{ ProcessId = $strange.Id } } @('stillWorking') 6
  if ($unknown.verdict -ne 'an unexpected message of the installer' -or $unknown.cancelled) { Fail "control, unknown message: $($unknown.verdict)" }
  foreach ($one in $stranger, $strange) { if ($one.HasExited -or -not (Message $one.Id)) { Fail 'control: a message of another program was touched' } }
  $script:good = Ask $sentence
  $right = WatchRefusal { if (-not $script:good.HasExited) { [pscustomobject]@{ ProcessId = $script:good.Id } } } @('stillWorking') 20
  if ($right.verdict -ne 'refused, cancelled and ended') { Fail "control, the right message: $($right.verdict), told $([bool]$right.told), cancelled $($right.cancelled)" }
}

function HomeFolder { (Get-ChildItem $root -Recurse -Filter local-grant.secret | Select-Object -First 1).Directory.Parent.FullName }
function Ports { @(Get-NetTCPConnection -State Listen -OwningProcess (Servers | Select-Object -First 1).ProcessId | Select-Object -ExpandProperty LocalPort -Unique) -join ',' }
# data.mjs prints one line of fixed words, numbers and yes or no; the ids it compares stay in its file here.
function Kept([string]$What, [string]$When, [string]$WithChat = '') {
  $line = & node "$PSScriptRoot/data.mjs" $What (HomeFolder) (Ports) $work $WithChat 2>$null | Select-Object -Last 1; $code = $LASTEXITCODE
  # Without a proof that can be read nothing counts, whatever the exit says.
  $said = try { $line | ConvertFrom-Json -ErrorAction Stop } catch { $null }
  if ($null -eq $said -or $said.PSObject.Properties.Name -notcontains 'all' -or $said.what -ne $What) { $facts.data[$When] = 'nothing readable'; Fail "no readable answer about the data, exit $code" }
  $facts.data[$When] = $said
  if ($code -eq 3) { Fail 'something of the data is missing or different' }
  if ($code -ne 0 -or $said.all -isnot [bool] -or -not $said.all) { Fail "the question about the data was not answered, exit $code" }
}

# Presses the app's own way through an update and follows it until the new version is signed in to its Station.
function Update([string]$To, [switch]$Busy) {
  $seen = [ordered]@{ to = $To; toldRunning = $false; place = 'none'; onlyTrusted = $null; otherAccountCan = $null; ranFromFolder = $false; folderThereAfterTry = $null; pauseMilliseconds = $null; pathLength = 0; installerSeconds = $null; backAfterSeconds = $null; folderGoneAfterSeconds = $null; messages = @() }
  $facts.updates += $seen
  $before = @(Servers | ForEach-Object { $_.ProcessId }); $from = LogLength
  Press 'restart'; Shows 'dialog'
  if ($Busy) { Shows 'oneTurn' 90; $seen.toldRunning = $true } else { Shows 'nothingRuns' 90 }
  Press 'restartNow'
  $clock = [Diagnostics.Stopwatch]::StartNew(); $started = $null; $ended = $null; $mine = $null
  while ($clock.Elapsed.TotalMinutes -lt 10) {
    $folder = Folders | Select-Object -First 1
    if ($folder -and -not $mine) {
      $mine = $folder.FullName
      $seen.place = if ($folder.Parent.FullName -eq (Join-Path $data 'desktop-update')) { 'app data' } elseif ($folder.Parent.FullName -eq $env:USERPROFILE) { 'user folder' } else { 'elsewhere' }
      $seen.onlyTrusted = OnlyTrusted $mine; $pause = [Diagnostics.Stopwatch]::StartNew(); $seen.otherAccountCan = OtherSays $mine; $seen.folderThereAfterTry = AsBefore $mine
      # Nothing else was looked at meanwhile.
      $seen.pauseMilliseconds = [int]$pause.ElapsedMilliseconds
    }
    $setup = @(SetupPrograms)
    if ($setup.Count -and $null -eq $started) {
      $started = $clock.Elapsed.TotalSeconds
      $path = if ($Kind -eq 'exe') { $setup[0].ExecutablePath } elseif ($setup[0].CommandLine -match '"([^"]*station-update\.[^"]*)"') { $Matches[1] } else { '' }
      # As long as it would be for a user name of 20 letters.
      $seen.ranFromFolder = [bool]($mine -and $path.StartsWith("$mine\", [StringComparison]::OrdinalIgnoreCase))
      if ($path) { $seen.pathLength = $path.Length + 20 - (Split-Path $env:USERPROFILE -Leaf).Length }
    }
    if ($null -ne $started -and -not $setup.Count -and $null -eq $ended) { $ended = $clock.Elapsed.TotalSeconds; $seen.installerSeconds = [int]($ended - $started) }
    $message = Message; if ($message -and $seen.messages -notcontains $message.word) { $seen.messages += $message.word }
    if ($null -ne $ended -and (LogSince $from) -match 'desktop startup readiness revealed after identity and renderer mount') { break }
    Start-Sleep -Milliseconds 300
  }
  if ($null -eq $started) { Fail 'incomplete: the installer was not seen' }
  if ($null -eq $ended) { Fail 'the installer never ended' }
  if (-not (Is $To)) { Fail 'not the new version' }
  if (-not ((LogSince $from) -match 'desktop startup readiness revealed after identity and renderer mount')) { Fail 'the app did not come back' }
  if (-not ((LogSince $from) -match 'desktop startup identity proof committed generation')) { Fail 'the app is not signed in to its own Station' }
  $seen.backAfterSeconds = [int]$clock.Elapsed.TotalSeconds
  Until 30 { @(StationWindows).Count -gt 0 } 'The window of the app' | Out-Null
  if (-not $seen.ranFromFolder) { Fail 'the installer did not run from the folder that was looked at' }
  if (-not $seen.onlyTrusted) { Fail 'the folder lets others in' }
  if ($seen.otherAccountCan -ne 'denied; denied' -or -not $seen.folderThereAfterTry) { Fail 'it is not shown that another account was denied' }
  if ($seen.pathLength -ge 260) { Fail 'the path is too long for a name of 20 letters' }
  Until 60 { @(Servers).Count -eq 1 } 'One server only' | Out-Null
  if (@(Servers | Where-Object { $before -contains $_.ProcessId }).Count) { Fail 'the old server still runs' }
  Until 60 { ServerAnswers } 'An answer of the new server' | Out-Null
  $gone = [Diagnostics.Stopwatch]::StartNew(); Until 300 { -not @(Folders).Count } 'The end of the update folder' | Out-Null
  $seen.folderGoneAfterSeconds = [int]$gone.Elapsed.TotalSeconds
}

# Only the controls: a minute at the start of the run, before anything is built.
if ($Case -eq 'controls') {
  $script:asked = @()
  try { Step 'controls, messages' { Controls }; Step 'controls, second account' { MakeOther; OtherControls } } finally { RemoveOther; foreach ($left in $script:asked) { if (-not $left.HasExited) { try { $left.Kill() } catch { } } } }
  $facts.failed = $script:failed; $facts | ConvertTo-Json -Depth 6 | Set-Content $Result
  exit [int][bool]$script:failed
}
$feed = Start-Process node -ArgumentList "`"$PSScriptRoot/feed.mjs`"", $port, "`"$offers`"" -PassThru -WindowStyle Hidden
$script:asked = @(); $script:holder = $null
try {
  Step 'second account' { MakeOther; OtherControls }
  Step 'install the first version' { InstallFirst }
  Step 'first start' { StartAndSignIn 'first' }
  Step 'make a Project' { Kept 'make' 'made' }
  Step 'offer and download' { Offer '0.2.902'; UntilReady }
  if ($Case -eq 'twice') {
    Step 'a chat is answering' { & node "$PSScriptRoot/make-busy.mjs" (HomeFolder) (Ports) $work *> $null; if ($LASTEXITCODE -ne 0) { Fail 'no agent at work' }; Kept 'remember' 'before' 'chat' }
    Step 'first update' { Update '0.2.902' -Busy }
    Step 'Project, chat and identity are kept' { Kept 'compare' 'after the first update' 'chat' }
    Step 'offer the next' { Offer '0.2.903'; UntilReady }
    Step 'second update' { Update '0.2.903' }
    Step 'still kept' { Kept 'compare' 'after the second update' 'chat' }
  } else {
    # A program keeps Station's files in use, so the installer starts and then gives up.
    Step 'remember what is there' { Kept 'remember' 'before' }
    Step 'an update that cannot finish' {
      $script:holder = Start-Process (Join-Path $install 'station-node.exe') -ArgumentList '-e', '"setInterval(()=>{},1000)"' -PassThru -WindowStyle Hidden
      Press 'restart'; Press 'restartNow' 90
      $expected = if ($Kind -eq 'exe') { @('stillWorking') } else { @('filesInUse', 'errorOpening', 'restartComputer') }
      $refusal = WatchRefusal { SetupPrograms } $expected 180
      $facts.refusal = $refusal; $facts.holderLived = -not $script:holder.HasExited; $facts.oldVersionStays = Is '0.2.901'
      Start-Sleep 10; $facts.appCameBack = [bool]@(Apps).Count
      if (-not $facts.holderLived) { Fail 'the program that held the files had ended' }
      if ($refusal.verdict -ne 'refused, cancelled and ended') { Fail $refusal.verdict }
      $script:holder.Kill(); $script:holder.WaitForExit()
      if (-not $facts.oldVersionStays) { Fail 'the old version is not there any more' }
    }
    Step 'the old version works again' { StopOurs; StartAndSignIn 'again'; if (-not (Is '0.2.901')) { Fail 'wrong version' } }
    Step 'Project and identity are kept' { Kept 'compare' 'after the failed update' }
    Step 'a second try works' { UntilReady; Update '0.2.902' }
    Step 'still kept' { Kept 'compare' 'after the second try' }
  }
} finally {
  foreach ($left in @($script:asked) + @($script:holder, $feed)) { if ($left -and -not $left.HasExited) { try { $left.Kill() } catch { } } }
  # An installer that still stands there belongs to this try.
  foreach ($left in @(SetupPrograms)) { try { Stop-Process -Id $left.ProcessId -Force } catch { } }
  try { StopOurs } catch { }
  RemoveOther
  $facts.failed = $script:failed
  $facts | ConvertTo-Json -Depth 6 | Tee-Object $Result
}
if ($script:failed) { exit 1 }
exit 0
