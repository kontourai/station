param([Parameter(Mandatory)][string]$InstallerA,[Parameter(Mandatory)][string]$InstallerB,[Parameter(Mandatory)][string]$Out,[Parameter(Mandatory)][int]$Attempt)
# Does the new installer wait for Station's own server, and leave everything alone when it can't go on? Disposable machine only: it removes
# every Station Nightly file of this user between attempts.
$ErrorActionPreference='Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Only for a disposable GitHub machine' }
New-Item -ItemType Directory -Force $Out | Out-Null
# The installer starts the updated app itself, outside this process's environment.
[Environment]::SetEnvironmentVariable('DO_NOT_TRACK','1','User')
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class Win {
  delegate bool Each(IntPtr h, IntPtr p);
  [DllImport("user32")] static extern bool EnumWindows(Each e, IntPtr p);
  [DllImport("user32")] static extern bool EnumChildWindows(IntPtr h, Each e, IntPtr p);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  static string Text(IntPtr h){var s=new StringBuilder(2048);GetWindowText(h,s,2048);return s.ToString();}
  static string Class(IntPtr h){var s=new StringBuilder(128);GetClassName(h,s,128);return s.ToString();}
  public class Box { public IntPtr Handle; public uint Pid; public string Title; public string Text; public string Buttons; }
  [DllImport("user32")] static extern bool IsHungAppWindow(IntPtr h);
  // What the installer's own window says, and whether it still answers.
  public static string Shown(uint owner, ref bool hung){ string all=""; bool h2=false; EnumWindows((h,p)=>{ uint pid; GetWindowThreadProcessId(h,out pid); if(pid!=owner||!IsWindowVisible(h)) return true; if(IsHungAppWindow(h)) h2=true;
      EnumChildWindows(h,(c,q)=>{ if(Class(c)=="Static"){ var t=Text(c); if(t!="") all+=t+" | "; } return true;},IntPtr.Zero); return true;},IntPtr.Zero); hung=h2; return all; }
  // Message boxes only: a dialog with buttons and no progress bar.
  public static List<Box> Boxes(){ var all=new List<Box>(); EnumWindows((h,p)=>{ if(!IsWindowVisible(h)||Class(h)!="#32770") return true;
      uint pid; GetWindowThreadProcessId(h,out pid); var text=new List<string>(); var buttons=new List<string>(); bool bar=false;
      EnumChildWindows(h,(c,q)=>{ var k=Class(c); var t=Text(c); if(k=="msctls_progress32") bar=true; else if(k=="Button"){ if(t!="") buttons.Add(t);} else if(t!="") text.Add(t); return true;},IntPtr.Zero);
      if(!bar&&buttons.Count>0) all.Add(new Box{Handle=h,Pid=pid,Title=Text(h),Text=string.Join(" | ",text),Buttons=string.Join(",",buttons)}); return true;},IntPtr.Zero); return all; }
}
'@
$install=Join-Path $env:LOCALAPPDATA 'Station Nightly'
$roots=@((Join-Path $env:USERPROFILE '.station'),(Join-Path $env:LOCALAPPDATA 'io.kontourai.station.nightly'),(Join-Path $env:APPDATA 'io.kontourai.station.nightly'))
function Ours { @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($install,[StringComparison]::OrdinalIgnoreCase) }) }
function Servers { @(Ours | Where-Object { $_.Name -eq 'station-node.exe' -and $_.CommandLine -match 'dist-server' }) }
function StopOurs { foreach($p in Ours){ Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }; Start-Sleep 2 }
function Shot([string]$name) { try { $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($i); $g.CopyFromScreen(0,0,0,0,$i.Size); $i.Save((Join-Path $Out "$name.png")); $g.Dispose(); $i.Dispose() } catch { Write-Host "no picture: $_" } }
function AppExe { @(Get-ChildItem $install -Filter *.exe -ErrorAction SilentlyContinue | Where-Object { $_.Name -notin 'station-node.exe','uninstall.exe' })[0] }
# The installer may be writing the file at this very moment; that is an answer too.
function NodeState { $p="$install\station-node.exe"; if(-not (Test-Path $p)){ return 'gone' }; try { (Get-FileHash $p -ErrorAction Stop).Hash.Substring(0,8) } catch { 'in use' } }
function Disk {
  $app=AppExe; $count={ param($d) $p=Join-Path $install $d; if(Test-Path $p){ @(Get-ChildItem $p -Recurse -File -ErrorAction SilentlyContinue).Count } else { 'gone' } }
  [ordered]@{ app=$(if($app){$app.VersionInfo.ProductVersion}else{'gone'}); node=(NodeState); distServer=(& $count 'dist-server'); nodeModules=(& $count 'node_modules'); schemas=(& $count 'schemas') }
}
# Starts the app and waits until its server listens. Returns the listening ports, or $null.
function StartStation([int]$seconds=150) {
  $app=AppExe; if(-not $app){ return $null }
  $script:appProcess=Start-Process $app.FullName -PassThru
  $end=(Get-Date).AddSeconds($seconds)
  while((Get-Date) -lt $end){ $s=Servers; if($s.Count){ $ports=@(Get-NetTCPConnection -State Listen -OwningProcess $s[0].ProcessId -ErrorAction SilentlyContinue | Select-Object -ExpandProperty LocalPort -Unique); if($ports.Count -and (Get-ChildItem $roots[0] -Recurse -Filter local-grant.secret -ErrorAction SilentlyContinue)){ return $ports } }; Start-Sleep -Milliseconds 500 }
  return $null
}
function RunQuiet([string]$installer,[string]$arguments){ $p=Start-Process $installer -ArgumentList $arguments -PassThru; if(-not $p.WaitForExit(600000)){ $p.Kill(); return 'did not end' }; $p.ExitCode }
function Clean { StopOurs; if(Test-Path "$install\uninstall.exe"){ RunQuiet "$install\uninstall.exe" '/S' | Out-Null; Start-Sleep 8 }; StopOurs; foreach($d in @($install)+$roots){ for($i=0;$i -lt 10 -and (Test-Path $d);$i++){ Remove-Item $d -Recurse -Force -ErrorAction SilentlyContinue; Start-Sleep 1 } } }

# Every installed file with size and date. Equal lists mean nothing was touched.
function Tree { @(Get-ChildItem $install -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object { "$($_.FullName.Substring($install.Length)) $($_.Length) $($_.LastWriteTimeUtc.Ticks)" }) }
function Changed($before) { @(Compare-Object $before (Tree)).Count }
$problems=[Collections.Generic.List[string]]::new()
function Expect([bool]$ok,[string]$what) { Write-Host "$(if($ok){'ok  '}else{'FAIL'}) $what"; if(-not $ok){ $script:problems.Add($what) } }
$waiting='Waiting for Station to close'; $sentence='Station is still finishing its work. Wait a moment, then press Retry. Nothing was changed.'
$sentenceOpen='Station is open again. Close it, then press Retry. Nothing was changed.'
# A program that keeps station-node.exe in use for as long as the try needs it.
function HoldServer { Start-Process "$install\station-node.exe" -ArgumentList '-e','"setInterval(()=>{},1000)"' -PassThru -WindowStyle Hidden }
$script:shown=@{}; $script:hungFor=0
# Runs the installer until it ends or a message of ours stands; returns that message or $null.
function Follow($setup,[int]$seconds=240) {
  $clock=[Diagnostics.Stopwatch]::StartNew()
  while(-not $setup.HasExited -and $clock.Elapsed.TotalSeconds -lt $seconds){
    $hung=$false; $text=[Win]::Shown($setup.Id,[ref]$hung); if($hung){ $script:hungFor++ }
    if($text -match $waiting -and -not $script:shown.waiting){ $script:shown.waiting=$text; Shot "$Attempt-waiting" }
    $box=@([Win]::Boxes() | Where-Object { $_.Pid -eq $setup.Id })[0]
    # The installer's own window has a button and, while it closes, no progress bar any more. A message stands.
    if($box){ Start-Sleep -Milliseconds 700; $box=@([Win]::Boxes() | Where-Object { $_.Handle -eq $box.Handle -and $_.Pid -eq $setup.Id })[0] }
    if($box){ Shot "$Attempt-message-$([int]$clock.Elapsed.TotalSeconds)"; return $box }
    Start-Sleep -Milliseconds 200
  }
  if(-not $setup.HasExited){ throw 'the installer did not end' }
  return $null
}
function Press($box,[int]$id){ [void][Win]::PostMessage($box.Handle,0x0111,[IntPtr]$id,[IntPtr]::Zero); Start-Sleep 1 }
$retry=4; $cancel=2
$newVersion=(Get-Item $InstallerB).VersionInfo.ProductVersion
function IsNew { $app=AppExe; $app -and $app.VersionInfo.ProductVersion -eq $newVersion }

Clean
Expect ((RunQuiet $InstallerA '/S') -eq 0) 'the older version installs'
$oldVersion=(AppExe).VersionInfo.ProductVersion
Expect ($oldVersion -and $oldVersion -ne $newVersion) "two different versions: $oldVersion, $newVersion"
$ports=StartStation; Expect ([bool]$ports) 'the older version starts and listens'
$holder=$null
try {
  switch ($Attempt) {
    0 { # control: nothing runs, so nothing may be waited for
      StopOurs; $setup=Start-Process $InstallerB -ArgumentList '/P /UPDATE /R /ARGS' -PassThru
      Expect ($null -eq (Follow $setup)) 'no message'; Expect ($setup.ExitCode -eq 0) 'the update succeeds'
      Expect (-not $script:shown.waiting) 'and did not wait'; Expect (IsNew) 'the new version is there'
      Start-Sleep 8; Expect ([bool](Get-Process -Name (AppExe).BaseName -ErrorAction SilentlyContinue)) 'the app comes back'
    }
    1 { # the real thing: the server at work, the app gone at once
      $server=(Servers)[0]; $home1=(Get-ChildItem $roots[0] -Recurse -Filter local-grant.secret | Select-Object -First 1).Directory.Parent.FullName
      $busy=(& node "$PSScriptRoot\make-busy.mjs" $home1 ($ports -join ',') (Join-Path $env:RUNNER_TEMP 'work') 2>&1 | Select-Object -Last 1 | Out-String).Trim(); Expect ($LASTEXITCODE -eq 0) "an agent is at work: $busy"
      $setup=Start-Process $InstallerB -ArgumentList '/P /UPDATE /R /ARGS' -PassThru; Stop-Process -Id $script:appProcess.Id -Force
      Expect ($null -eq (Follow $setup)) 'no message'; Expect ([bool]$script:shown.waiting) "it says it waits: $($script:shown.waiting)"
      Expect ($setup.ExitCode -eq 0) 'the update succeeds'; Expect (IsNew) 'the new version is there'
      Expect (-not (Get-Process -Id $server.ProcessId -ErrorAction SilentlyContinue)) 'the old server is gone'
      Start-Sleep 8; Expect ([bool](Get-Process -Name (AppExe).BaseName -ErrorAction SilentlyContinue)) 'the app comes back'
    }
    2 { # Retry
      StopOurs; $holder=HoldServer; $before=Tree; $setup=Start-Process $InstallerB -ArgumentList '/P /UPDATE /R /ARGS' -PassThru
      $box=Follow $setup; Expect ($box -and $box.Text.Contains($sentence)) "the message: $($box.Text) [$($box.Buttons)]"
      Expect ($box.Buttons -match 'Retry' -and $box.Buttons -match 'Cancel' -and $box.Buttons -notmatch 'Ignore') 'Retry and Cancel, no Ignore'
      Expect ((Changed $before) -eq 0) 'nothing was changed'; Expect ($script:hungFor -eq 0) 'the window answered all the time'
      $holder.Kill(); $holder.WaitForExit(); Press $box $retry
      Expect ($null -eq (Follow $setup)) 'Retry goes on'; Expect ($setup.ExitCode -eq 0) 'the update succeeds'; Expect (IsNew) 'the new version is there'
    }
    3 { # Cancel
      StopOurs; $holder=HoldServer; $before=Tree; $setup=Start-Process $InstallerB -ArgumentList '/P /UPDATE /R /ARGS' -PassThru
      $box=Follow $setup; Expect ([bool]$box) 'the message'; Press $box $cancel; [void]$setup.WaitForExit(20000)
      Expect ($setup.HasExited -and $setup.ExitCode -eq 5) "Cancel ends with 5, got $($setup.ExitCode)"; Expect ((Changed $before) -eq 0) 'nothing was changed'
      Expect (-not $holder.HasExited) 'the server was not ended'; Start-Sleep 8
      Expect ([bool](Get-Process -Name (AppExe).BaseName -ErrorAction SilentlyContinue)) 'the older version comes back'
    }
    4 { # silent
      StopOurs; $holder=HoldServer; $before=Tree; $setup=Start-Process $InstallerB -ArgumentList '/S /UPDATE /R /ARGS' -PassThru
      Expect ($null -eq (Follow $setup)) 'no message'; Expect ($setup.ExitCode -eq 5) "silent ends with 5, got $($setup.ExitCode)"
      Expect ((Changed $before) -eq 0) 'nothing was changed'; Start-Sleep 8
      Expect ([bool](Get-Process -Name (AppExe).BaseName -ErrorAction SilentlyContinue)) 'the older version comes back'
    }
    5 { # somebody opens the older version again while the message stands
      StopOurs; $holder=HoldServer; $before=Tree; $setup=Start-Process $InstallerB -ArgumentList '/P /UPDATE /R /ARGS' -PassThru
      $box=Follow $setup; Expect ($box -and $box.Text.Contains($sentence)) "first the server's message: $($box.Text)"
      $app=Start-Process (AppExe).FullName -PassThru; Start-Sleep -Milliseconds 300; $holder.Kill(); $holder.WaitForExit(); Press $box $retry
      $clock=[Diagnostics.Stopwatch]::StartNew(); $box=Follow $setup; Expect ($box -and $box.Text.Contains($sentenceOpen)) "Retry does not go on, and says why: $($box.Text)"
      Expect ($clock.Elapsed.TotalSeconds -lt 20) "and says it soon: $([int]$clock.Elapsed.TotalSeconds) s"; Expect ((Changed $before) -eq 0) 'nothing was changed'
      Expect (-not $app.HasExited) 'the opened app was not ended'
      StopOurs; Press $box $retry; Expect ($null -eq (Follow $setup)) 'then it goes on'; Expect ($setup.ExitCode -eq 0) 'the update succeeds'; Expect (IsNew) 'the new version is there'
    }
  }
} catch { Expect $false "the try could not finish: $_ (line $($_.InvocationInfo.ScriptLineNumber))"; Shot "$Attempt-broken" }
finally { if($holder -and -not $holder.HasExited){ $holder.Kill() } }
# The lists' files with size, age and beginning: who holds them, or who left them.
function Held { @(@(Get-ChildItem $env:USERPROFILE -Force -File -Filter '..station.*' -ErrorAction SilentlyContinue)+@(Get-ChildItem (Join-Path $roots[0] 'config') -Force -File -Filter 'profiles*' -ErrorAction SilentlyContinue) | ForEach-Object { $text=try { ([IO.File]::ReadAllText($_.FullName) -replace '\s+',' ') } catch { 'in use' }; "$($_.Name):$($_.Length) bytes, $([int]((Get-Date)-$_.LastWriteTime).TotalSeconds) s old, $($text.Substring(0,[math]::Min(110,$text.Length)))" }) -join ' ## ' }
if ($Attempt -notin 3,4) { StopOurs; Write-Host "before the start by hand: $(Held)"; $c=[Diagnostics.Stopwatch]::StartNew(); $soon=StartStation 100; Shot "$Attempt-after"
  # An empty lock that the older version left when it was ended is free after five minutes, and the app then goes on by itself.
  if(-not $soon){ Write-Host "not ready yet: $(Held)"; $c2=[Diagnostics.Stopwatch]::StartNew(); while($c2.Elapsed.TotalSeconds -lt 330 -and -not $soon){ $s=Servers; $soon=$s.Count -and @(Get-NetTCPConnection -State Listen -OwningProcess $s[0].ProcessId -ErrorAction SilentlyContinue).Count; Start-Sleep 1 }; Shot "$Attempt-after-waiting" }
  Expect ([bool]$soon) "the new version starts, after $([int]$c.Elapsed.TotalSeconds) s $(if(-not $soon){Held})"; Expect (@(Get-Process -Name (AppExe).BaseName -ErrorAction SilentlyContinue).Count -eq 1) 'and is there once' }
$logs=Join-Path $env:LOCALAPPDATA 'io.kontourai.station.nightly\logs'; if(Test-Path $logs){ Copy-Item $logs (Join-Path $Out 'app-logs') -Recurse }
Clean
[ordered]@{ attempt=$Attempt; from=$oldVersion; to=$newVersion; waitingLine=$script:shown.waiting; windowHungLooks=$script:hungFor; failed=$problems } | ConvertTo-Json | Tee-Object (Join-Path $Out "result-$Attempt.json")
if ($problems.Count) { exit 1 }
# Not the result of the last program this script happened to call.
exit 0
