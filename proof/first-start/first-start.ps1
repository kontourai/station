param([Parameter(Mandatory)][string]$Installer,[Parameter(Mandatory)][string]$Out,[Parameter(Mandatory)][ValidateSet('private','count','locks','cuts-1','cuts-2','cuts-3','race','history','twice','both','orphan','look')][string]$Part,[switch]$Before,[switch]$NoScan)
# Does Station's very first start survive a hard end at any moment, and how often does it start PowerShell? Disposable machine only: it removes
# every Station Nightly file of this user between tries.
$ErrorActionPreference='Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Only for a disposable GitHub machine' }
New-Item -ItemType Directory -Force $Out | Out-Null
[Environment]::SetEnvironmentVariable('DO_NOT_TRACK','1','User')
Add-Type -AssemblyName System.Windows.Forms,System.Drawing,UIAutomationClient,UIAutomationTypes
Add-Type @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class Win {
  delegate bool Each(IntPtr h, IntPtr p);
  [DllImport("user32")] static extern bool EnumWindows(Each e, IntPtr p);
  [DllImport("user32")] static extern bool EnumChildWindows(IntPtr h, Each e, IntPtr p);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int L,T,R,B; }
  [DllImport("user32")] static extern bool GetWindowRect(IntPtr h, out Rect r);
  public static List<string> Large(uint owner){ var all=new List<string>(); EnumWindows((h,p)=>{ uint pid; GetWindowThreadProcessId(h,out pid); if(pid!=owner||!IsWindowVisible(h)) return true; Rect r; GetWindowRect(h,out r); var s=new StringBuilder(512); GetWindowText(h,s,512); if(s.Length>0&&r.R-r.L>200&&r.B-r.T>90) all.Add(s+" "+(r.R-r.L)+"x"+(r.B-r.T)); return true;},IntPtr.Zero); return all; }
  // Every visible window of these processes with all its text.
  public static List<string> Texts(uint[] owners){ var all=new List<string>(); EnumWindows((h,p)=>{ uint pid; GetWindowThreadProcessId(h,out pid); if(Array.IndexOf(owners,pid)<0||!IsWindowVisible(h)) return true;
      var s=new StringBuilder(4096); GetWindowText(h,s,4096); var line=s.ToString(); EnumChildWindows(h,(c,q)=>{ var t=new StringBuilder(4096); GetWindowText(c,t,4096); if(t.Length>0) line+=" | "+t; return true;},IntPtr.Zero); if(line!="") all.Add(line); return true;},IntPtr.Zero); return all; }
}
'@
$install=Join-Path $env:LOCALAPPDATA 'Station Nightly'; $root=Join-Path $env:USERPROFILE '.station'
$genesisLock=Join-Path $env:USERPROFILE '..station.station-profile-store-genesis.json.lock'; $listLock=Join-Path $root 'config\profiles.json.lock'
$places=@($root,(Join-Path $env:LOCALAPPDATA 'io.kontourai.station.nightly'),(Join-Path $env:APPDATA 'io.kontourai.station.nightly'))
$logs=Join-Path $env:LOCALAPPDATA 'io.kontourai.station.nightly\logs'
function Ours { @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($install,[StringComparison]::OrdinalIgnoreCase) }) }
function Servers { @(Ours | Where-Object { $_.Name -eq 'station-node.exe' -and $_.CommandLine -match 'dist-server' }) }
function AppExe { @(Get-ChildItem $install -Filter *.exe -ErrorAction SilentlyContinue | Where-Object { $_.Name -notin 'station-node.exe','uninstall.exe' })[0] }
function Apps { $n=(AppExe).BaseName; @(Get-Process -Name $n -ErrorAction SilentlyContinue) }
function StopOurs { for($i=0;$i -lt 5;$i++){ $all=Ours; if(-not $all.Count){ break }; foreach($p in $all){ Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }; Start-Sleep -Milliseconds 700 } }
function Fresh { StopOurs; foreach($d in $places){ for($i=0;$i -lt 10 -and (Test-Path $d);$i++){ Remove-Item $d -Recurse -Force -ErrorAction SilentlyContinue; if(Test-Path $d){ Start-Sleep 1 } } }; Get-ChildItem $env:USERPROFILE -Force -Filter '..station.*' | Remove-Item -Force -ErrorAction SilentlyContinue; if(Test-Path $root){ throw 'the old folder could not be removed' } }
function Shot([string]$name) { try { $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($i); $g.CopyFromScreen(0,0,0,0,$i.Size); $i.Save((Join-Path $Out "$name.png")); $g.Dispose(); $i.Dispose() } catch { Write-Host "no picture: $_" } }
function Names { $all=@(Get-ChildItem $env:USERPROFILE -Force -Filter '..station.*' -ErrorAction SilentlyContinue)+@(Get-ChildItem $root -Force -File -ErrorAction SilentlyContinue)+@(Get-ChildItem (Join-Path $root 'config') -Force -File -ErrorAction SilentlyContinue); @($all | ForEach-Object { "$($_.Name):$($_.Length)" }) -join ' ' }
# Windows draws these messages itself; only its accessibility interface can read their text.
function Said { $all=@(); foreach($a in Apps){ try {
    $c=New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ProcessIdProperty,$a.Id)
    foreach($w in [Windows.Automation.AutomationElement]::RootElement.FindAll('Children',$c)){ if($w.Current.ClassName -ne '#32770'){ continue }
      $all+=(@($w.Current.Name)+@($w.FindAll('Descendants',[Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name } | Where-Object { $_ })) -join ' | ' } } catch {} }; @($all) }
# Ready: the server listens and has written its own grant.
function Ready { $s=Servers; $s.Count -and @(Get-NetTCPConnection -State Listen -OwningProcess $s[0].ProcessId -ErrorAction SilentlyContinue).Count -and [bool](Get-ChildItem $root -Recurse -Filter local-grant.secret -ErrorAction SilentlyContinue | Select-Object -First 1) }
function WaitReady([int]$seconds=300) { $c=[Diagnostics.Stopwatch]::StartNew(); while($c.Elapsed.TotalSeconds -lt $seconds){ if(Ready){ return [math]::Round($c.Elapsed.TotalSeconds,1) }; if(-not (Apps).Count -and $c.Elapsed.TotalSeconds -gt 20){ return $null }; Start-Sleep -Milliseconds 300 }; return $null }
$problems=[Collections.Generic.List[string]]::new(); $rows=[Collections.Generic.List[object]]::new()
function Expect([bool]$ok,[string]$what) { Write-Host "$(if($ok){'ok  '}else{'FAIL'}) $what"; if(-not $ok){ $script:problems.Add($what) } }
# The app's real windows: visible, with a title, and large enough to be more than a helper.
function Said2([int]$id) { @([Win]::Large([uint32]$id)) }
# What stands in the way when a start does not get ready.
function Why { "files [$(Names)] said [$((Said) -join ' ## ')]" }
function Marker { Test-Path (Join-Path $root '.station-profile-store-v1') }

$p=Start-Process $Installer -ArgumentList '/S' -PassThru; if(-not $p.WaitForExit(600000)){ throw 'the installer did not end' }; Expect ($p.ExitCode -eq 0) 'it installs'
$app=AppExe; Expect ([bool]$app) "the app: $($app.VersionInfo.ProductVersion)"
try {
  if ($Part -eq 'count') {
    # Windows itself notes every new process with its whole command line.
    auditpol /set /subcategory:"{0CCE922B-69AE-11D9-BED3-505054503030}" /success:enable | Out-Null
    New-Item 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System\Audit' -Force | Out-Null
    Set-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System\Audit' ProcessCreationIncludeCmdLine_Enabled 1 -Type DWord
    wevtutil sl Security /ms:1073741824
    foreach($what in 'first','second'){
      if($what -eq 'first'){ Fresh } else { StopOurs }
      $from=Get-Date; Start-Process $app.FullName | Out-Null; $sec=WaitReady; Expect ([bool]$sec) "the $what start: ready after $sec s"
      Start-Sleep 60; Shot "count-$what"
      $list=@(Get-WinEvent -FilterHashtable @{LogName='Security';Id=4688;StartTime=$from} -ErrorAction SilentlyContinue | Sort-Object TimeCreated | ForEach-Object {
        $d=@{}; foreach($x in ([xml]$_.ToXml()).Event.EventData.Data){ $d[$x.Name]=$x.'#text' }
        if($d.NewProcessName -match '\\(powershell|pwsh)\.exe$' -and (Split-Path $d.ParentProcessName -Leaf) -notin 'pwsh.exe','Runner.Worker.exe','provjobd.exe','hosted-compute-agent.exe'){
          $why=$d.CommandLine; if($why -match '-EncodedCommand\s+"?([A-Za-z0-9+/=]+)'){ try { $why=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($Matches[1])) } catch {} }
          $task=''; if($why -match "FromBase64String\('([^']+)'\)"){ try { $task=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Matches[1])) } catch {} }
          [pscustomobject]@{ at=[math]::Round(($_.TimeCreated-$from).TotalSeconds,1); parent=(Split-Path $d.ParentProcessName -Leaf); task=$(if($task){$task}else{($why -replace '\s+',' ')}) } } })
      $untilReady=@($list | Where-Object { $_.at -le $sec }).Count; Write-Host "PowerShell starts in the $what start: $untilReady until ready, $($list.Count) with the 60 s after it"
      foreach($l in $list){ Write-Host ("{0,6}  {1,-22} {2}" -f $l.at,$l.parent,$l.task.Substring(0,[math]::Min(260,$l.task.Length))) }
      Expect ($list.Count -gt 0) 'the count sees something'
      $rows.Add([ordered]@{ start=$what; readyAfter=$sec; untilReady=$untilReady; all=$list })
    }
  }
  elseif ($Part -eq 'both') {
    # The installed command and the app, each with what the other really wrote. Nothing is laid by hand.
    $command=(Get-Command station.cmd).Source; function Command([string]$arguments) { $o=(cmd /c "`"$command`" $arguments 2>&1") -join ' | '; @{ rc=$LASTEXITCODE; said=$o } }
    # Ends a program (and what it started) while it holds the lock with its record in it. Says whether that worked.
    function EndWhileLocked([scriptblock]$start,[string]$lock) { for($i=1;$i -le 12;$i++){ Fresh; if($lock -eq $listLock){ $r=Command 'stations add seed https://seed.example.test'; if($r.rc){ throw "seed: $($r.said)" } }
        $p=& $start; $c=[Diagnostics.Stopwatch]::StartNew(); while($c.Elapsed.TotalSeconds -lt 60){ $f=Get-Item $lock -Force -ErrorAction SilentlyContinue; if($f -and $f.Length -gt 0){ taskkill /PID $p.Id /T /F 2>&1 | Out-Null; break } }
        StopOurs; $f=Get-Item $lock -Force -ErrorAction SilentlyContinue; if($f -and $f.Length -gt 0){ Write-Host "held after $i tries: $(Names) owner $((Get-Acl $lock).Owner)"; return $true } }; return $false }
    $byCommand={ Start-Process cmd -ArgumentList '/c',"`"`"$command`" stations add cut https://cut.example.test`"" -PassThru -WindowStyle Hidden }; $byApp={ Start-Process $app.FullName -PassThru }
    Fresh; $r=Command 'stations add one https://one.example.test'; Expect ($r.rc -eq 0) "the command makes the first list: $($r.said)"; $made=Names
    Start-Process $app.FullName | Out-Null; $sec=WaitReady; Expect ([bool]$sec) "the app starts with the command's list and marker [$made]: ready after $sec s $(if(-not $sec){Why})"; Start-Sleep 12; StopOurs
    $r=Command 'stations list'; Expect ($r.rc -eq 0 -and $r.said -match 'one\.example\.test') "and the saved Station is still there: $($r.said)"
    Fresh; Start-Process $app.FullName | Out-Null; Expect ([bool](WaitReady)) 'the app makes the first list'; Start-Sleep 12; StopOurs; $made=Names
    $r=Command 'stations add two https://two.example.test'; Expect ($r.rc -eq 0) "the command adds to the app's list [$made]: $($r.said)"; $r=Command 'stations list'; Expect ($r.said -match 'two\.example\.test') "and lists it: $($r.said)"
    foreach($lock in $genesisLock,$listLock){ $what=Split-Path $lock -Leaf
      $held=EndWhileLocked $byCommand $lock; Expect $held "the command was ended while it held $what"; if($held){ Start-Process $app.FullName | Out-Null; $sec=WaitReady; Expect ([bool]$sec) "the app goes past the command's $what`: ready after $sec s $(if(-not $sec){Why})"; StopOurs }
      $held=EndWhileLocked $byApp $lock; Expect $held "the app was ended while it held $what"; if($held){ $c=[Diagnostics.Stopwatch]::StartNew(); $r=Command 'stations add three https://three.example.test'; Expect ($r.rc -eq 0) "the command goes past the app's $what after $([int]$c.Elapsed.TotalSeconds) s: $($r.said)" } }
  }
  elseif ($Part -eq 'orphan') {
    # Only the app ends, at different moments; its server lives on for a while. Opening the app again has to work.
    foreach($when in 'as soon as its server exists','two seconds later','when the server is ready'){ Fresh; $p=Start-Process $app.FullName -PassThru; $c=[Diagnostics.Stopwatch]::StartNew(); while(-not (Servers).Count -and $c.Elapsed.TotalSeconds -lt 120){ Start-Sleep -Milliseconds 30 }
      if($when -match 'two'){ Start-Sleep 2 } elseif($when -match 'ready'){ [void](WaitReady) }; $old=@(Servers | ForEach-Object ProcessId); Stop-Process -Id $p.Id -Force; Start-Sleep -Milliseconds 300; $alive=@($old | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue }).Count
      Expect ($old.Count -gt 0) "${when}: the app ended, its server $(if($alive){'lives on'}else{'ended with it'})"; $c.Restart(); Start-Process $app.FullName | Out-Null; Start-Sleep 1; $sec=WaitReady; $first=[int]$c.Elapsed.TotalSeconds; Start-Sleep 25
      $n=(Apps).Count; $servers=(Servers).Count; $said=@(Said) -join ' ## '; Expect ([bool]$sec -and $n -eq 1 -and $servers -eq 1) "${when}: opened again, ready after $first s, app $n times, server $servers times $said $(if(-not $sec){Why})"; Shot "orphan-$($when -replace ' ','-')"
      $rows.Add([ordered]@{ when=$when; serverLived=[bool]$alive; readyAfter=$first; apps=$n; servers=$servers }) }
  }
  elseif ($Part -eq 'look') {
    # What a person sees and waits for. A picture every second; the times of Windows, of our first line, of the first log line, and of the window.
    if($NoScan){ Add-MpPreference -ExclusionPath $install,$root,$env:TEMP -ExclusionProcess 'station-nightly.exe','station-node.exe'; Write-Host "the virus scanner leaves out: $((Get-MpPreference).ExclusionPath -join ', ')" }
    Write-Host "virus scanner on: $((Get-MpComputerStatus).RealTimeProtectionEnabled)"; $mark=Join-Path $env:TEMP 'station-run-begins.txt'; $log=Join-Path $logs 'station.log'
    foreach($round in 'first','second new folder','third new folder','ordinary start'){ if($round -eq 'ordinary start'){ StopOurs; Remove-Item $logs -Recurse -Force -ErrorAction SilentlyContinue } else { Fresh }; Remove-Item $mark -ErrorAction SilentlyContinue
      $t0=[DateTime]::UtcNow; $p=Start-Process $app.FullName -PassThru; $at=@{}; $next=0; $c=[Diagnostics.Stopwatch]::StartNew()
      while($c.Elapsed.TotalSeconds -lt 150){ $now=([DateTime]::UtcNow-$t0).TotalSeconds
        if(-not $at.ours -and (Test-Path $mark)){ $at.ours=([int64](Get-Content $mark)-([DateTimeOffset]$t0).ToUnixTimeMilliseconds())/1000 }
        if(-not $at.log -and (Test-Path $log)){ $at.log=((Get-Item $log).CreationTimeUtc-$t0).TotalSeconds }
        if(-not $at.window -and @(Said2 $p.Id).Count){ $at.window=$now; Shot "$round-window" }
        if(-not $at.server -and (Ready)){ $at.server=$now }
        if($now -ge $next -and $now -lt 60){ Shot ("{0}-{1:00}" -f $round,[int]$next); $next++ }
        if($at.window -and $at.server -and $now -gt $at.window+3){ break }; Start-Sleep -Milliseconds 60 }
      $at.process=((Get-Process -Id $p.Id -ErrorAction SilentlyContinue).StartTime.ToUniversalTime()-$t0).TotalSeconds; Shot "$round-end"
      Write-Host ("LOOK {0,-18} process {1:n1}  our first line {2:n1}  first log line {3:n1}  server {4:n1}  window {5:n1}" -f $round,$at.process,$at.ours,$at.log,$at.server,$at.window); $rows.Add([ordered]@{ round=$round; noScan=[bool]$NoScan; process=$at.process; ours=$at.ours; log=$at.log; server=$at.server; window=$at.window })
      if(Test-Path $log){ Copy-Item $log (Join-Path $Out "$($round -replace ' ','-').log") } }
    Expect ($rows.Count -eq 4) 'four starts were timed'
  }
  elseif ($Part -eq 'race') {
    # The folder exists because an earlier start had to wait. The app's own lock in config/ must not look like a lost list.
    # -Before: the build without the fix, where it does. How often says how sure the green one is.
    $missing=0; $ready=0; $tries=0
    function Outcome([string]$what) { $script:tries++; $c=[Diagnostics.Stopwatch]::StartNew(); $said=$null; $ok=$false
      while($c.Elapsed.TotalSeconds -lt 120){ if(Ready){ $ok=$true; break }; $said=@(Said | Where-Object { $_ -match 'connection list is missing' })[0]; if($said){ break }; Start-Sleep -Milliseconds 300 }
      if($said){ $script:missing++ } elseif($ok){ $script:ready++ }; Write-Host "try $script:tries, ${what}: $(if($said){'says that the list is missing'}elseif($ok){"ready after $([int]$c.Elapsed.TotalSeconds) s"}else{'neither'}) $(Why)"
      if($said -and $script:missing -eq 1){ Shot 'race-missing' } }
    $script:tries=0; $script:missing=0; $script:ready=0
    for($i=0;$i -lt 8;$i++){ Fresh; [IO.File]::WriteAllBytes($genesisLock,[byte[]]@()); icacls $genesisLock /setowner 'NT AUTHORITY\SYSTEM' | Out-Null; (Get-Item $genesisLock -Force).LastWriteTime=(Get-Date).AddMinutes(-6)
      Start-Process $app.FullName | Out-Null; $c=[Diagnostics.Stopwatch]::StartNew(); while($c.Elapsed.TotalSeconds -lt 60 -and -not @(Said).Count){ Start-Sleep -Milliseconds 300 }; StopOurs; Remove-Item $genesisLock -Force
      Start-Process $app.FullName | Out-Null; Outcome 'after deleting the lock' }
    for($i=0;$i -lt 2;$i++){ Fresh; [IO.File]::WriteAllBytes($genesisLock,[byte[]]@()); (Get-Item $genesisLock -Force).LastWriteTime=(Get-Date).AddSeconds(-255); Start-Process $app.FullName | Out-Null; Outcome 'after a young lock' }
    $rows.Add([ordered]@{ before=[bool]$Before; tries=$script:tries; missing=$script:missing; ready=$script:ready }); Write-Host "list missing in $($script:missing) of $($script:tries), ready in $($script:ready)"
    if($Before){ Expect ($script:missing -gt 0) "without the fix it says so $($script:missing) times of $($script:tries)" } else { Expect ($script:ready -eq $script:tries) "with the fix it is ready $($script:ready) times of $($script:tries)" }
  }
  elseif ($Part -eq 'private') {
    # The preview "Private connection for the Station app": what the real server writes for it, and whose it is.
    $me=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value; $sid=[Security.Principal.SecurityIdentifier]
    function Whose([string]$path) { if(-not (Test-Path -LiteralPath $path)){ return [ordered]@{ name=(Split-Path $path -Leaf); there=$false } }
      $item=Get-Item -LiteralPath $path -Force; $acl=if($item.PSIsContainer){[IO.FileSystemAclExtensions]::GetAccessControl([IO.DirectoryInfo]$item)}else{[IO.FileSystemAclExtensions]::GetAccessControl([IO.FileInfo]$item)}
      $rules=@($acl.GetAccessRules($true,$true,$sid)); $own=$acl.GetOwner($sid).Value -eq $me
      [ordered]@{ name=$item.Name; there=$true; ownerIsMe=$own; protected=$acl.AreAccessRulesProtected; entries=$rules.Count; onlyMe=[bool](@($rules | Where-Object { $_.IdentityReference.Value -ne $me }).Count -eq 0); mineAlone=[bool]($own -and $acl.AreAccessRulesProtected -and $rules.Count -eq 1 -and $rules[0].IdentityReference.Value -eq $me) } }
    $station=Join-Path $root 'instances\nightly'; $wanted='security','security\host-identity.crt','security\host-identity.key','runtime','runtime\host-tls.json','runtime\local-grant.secret','runtime\host-enrollment'
    Fresh; Start-Process $app.FullName | Out-Null; Expect ([bool](WaitReady)) 'a home to begin with'; Start-Sleep 10; StopOurs
    Expect (Test-Path (Join-Path $station 'config')) 'the home is where this trial looks'
    [IO.File]::WriteAllText((Join-Path $station 'config\feature-previews.json'),'{"pinned-local-host":{"enabled":true}}')
    Remove-Item $logs -Recurse -Force -ErrorAction SilentlyContinue; Start-Process $app.FullName | Out-Null; $sec=WaitReady; Expect ([bool]$sec) "with the preview on: ready after $sec s"
    $c=[Diagnostics.Stopwatch]::StartNew(); while($c.Elapsed.TotalSeconds -lt 40 -and -not (Test-Path (Join-Path $station 'runtime\host-tls.json'))){ Start-Sleep -Milliseconds 300 }; Start-Sleep 5
    foreach($name in $wanted){ $one=Whose (Join-Path $station $name); $rows.Add($one); Write-Host "note: $($one | ConvertTo-Json -Compress)" }
    Write-Host "note: also in runtime: $((Get-ChildItem (Join-Path $station 'runtime') -Force -ErrorAction SilentlyContinue).Name -join ', '); in security: $((Get-ChildItem (Join-Path $station 'security') -Force -ErrorAction SilentlyContinue).Name -join ', ')"
    $file=Join-Path $station 'runtime\host-tls.json'; Expect (Test-Path $file) 'the server wrote the address file'
    if(Test-Path $file){ $port=(Get-Content $file -Raw | ConvertFrom-Json).tlsPort; Expect ([bool](Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)) 'and it listens on that port' }
    Expect ([bool](Whose (Join-Path $station 'runtime')).mineAlone) 'its folder is mine alone'; Expect ([bool](Whose $file).mineAlone) 'the file is mine alone'; Shot 'private'
  }
  elseif ($Part -eq 'history') {
    # Real history whose list is gone: exactly one lock must not turn that into a new start.
    foreach($case in 'with its marker','without its marker','only an unknown file'){
      Fresh
      if($case -eq 'only an unknown file'){ New-Item -ItemType Directory -Force (Join-Path $root 'config') | Out-Null; Set-Content (Join-Path $root 'config\mine.txt') 'mine' }
      else { Start-Process $app.FullName | Out-Null; Expect ([bool](WaitReady)) "${case}: a real home"; StopOurs; Get-ChildItem (Join-Path $root 'config') -Force -Filter 'profiles.*' | Remove-Item -Force; if($case -eq 'without its marker'){ Remove-Item (Join-Path $root '.station-profile-store-v1') -Force } }
      [IO.File]::WriteAllText($listLock,'{}'); $kept={ @(Get-ChildItem $root -Recurse -Force -File | Where-Object { $_.Name -match 'environment\.json|\.key$|\.sqlite$|\.db$|mine\.txt|local-grant' } | ForEach-Object { "$($_.FullName) $($_.Length)" }) }; $history=& $kept
      Start-Process $app.FullName | Out-Null; $said=$null; $c=[Diagnostics.Stopwatch]::StartNew(); while($c.Elapsed.TotalSeconds -lt 90 -and -not $said){ $said=@(Said | Where-Object { $_ -match 'connection list is missing|without a compatible' })[0]; Start-Sleep -Milliseconds 300 }
      Shot "history-$($case -replace ' ','-')"; Expect ([bool]$said) "${case}: it still says so: $said $(if(-not $said){Why})"; StopOurs
      Expect (-not (Test-Path (Join-Path $root 'config\profiles.json'))) "${case}: no new list was made"; Expect (@(Compare-Object @($history) @(& $kept)).Count -eq 0) "${case}: $(@($history).Count) files of the history are untouched"
      $rows.Add([ordered]@{ history=$case; said=$said; files=@($history).Count })
    }
  }
  elseif ($Part -eq 'twice') {
    for($i=1;$i -le 5;$i++){ Fresh; Start-Process $app.FullName | Out-Null; if($i -gt 2){ Start-Sleep -Milliseconds (400*($i-2)) }; Start-Process $app.FullName | Out-Null
      $sec=WaitReady; Start-Sleep 6; $n=(Apps).Count; $servers=(Servers).Count; $said=@(Said) -join ' ## '; Expect ([bool]$sec -and $n -eq 1 -and $servers -eq 1 -and -not $said) "opened twice, try ${i}: ready after $sec s, app $n times, server $servers times $said"
      $rows.Add([ordered]@{ twice=$i; readyAfter=$sec; apps=$n; servers=$servers }) }
    Shot 'twice'
  }
  elseif ($Part -eq 'locks') {
    $old={ param($path,[int]$minutes) New-Item -ItemType Directory -Force (Split-Path $path) | Out-Null; [IO.File]::WriteAllBytes($path,[byte[]]@()); (Get-Item $path -Force).LastWriteTime=(Get-Date).AddMinutes(-$minutes) }
    # 1. As an earlier version left it: old, empty, never protected.
    foreach($lock in $genesisLock,$listLock){
      Fresh; if($lock -eq $listLock){ Start-Process $app.FullName | Out-Null; Expect ([bool](WaitReady)) 'a home to begin with'; StopOurs }
      & $old $lock 6; $owner=(Get-Acl $lock).Owner; Start-Process $app.FullName | Out-Null; $sec=WaitReady
      Expect ([bool]$sec) "an old empty lock of $owner at $(Split-Path $lock -Leaf): ready after $sec s"; Expect (-not (Test-Path $lock)) 'and it is gone'; Expect ((Apps).Count -eq 1) "the app is there once: $((Apps).Count)"; Shot "lock-$(if($lock -eq $genesisLock){'genesis'}else{'list'})"
      $rows.Add([ordered]@{ lock=(Split-Path $lock -Leaf); owner=$owner; readyAfter=$sec })
    }
    # 2. Not old enough yet: the app says so, waits, and comes back by itself, once.
    Fresh; & $old $genesisLock 4; Start-Process $app.FullName | Out-Null; $said=$null; $c=[Diagnostics.Stopwatch]::StartNew()
    while($c.Elapsed.TotalSeconds -lt 100 -and -not $said){ $said=@(Said | Where-Object { $_ -match 'still locked' })[0]; Start-Sleep -Milliseconds 300 }
    Shot 'young-lock'; Expect ([bool]$said) "it says that it waits: $said"; $sec=WaitReady; Expect ([bool]$sec) "and goes on by itself after $sec s$(if(-not $sec){' '+(Why)})"; Start-Sleep 8; Expect ((Apps).Count -eq 1) "the app is there once: $((Apps).Count)"; Shot 'young-lock-after'
    $rows.Add([ordered]@{ lock='four minutes old'; said=$said; readyAfter=$sec })
    # 3. Somebody else's: it stays, is named, and nothing restarts for ever.
    Fresh; & $old $genesisLock 6; icacls $genesisLock /setowner 'NT AUTHORITY\SYSTEM' | Out-Null; (Get-Item $genesisLock -Force).LastWriteTime=(Get-Date).AddMinutes(-6); $owner=(Get-Acl $genesisLock).Owner
    $first=(Start-Process $app.FullName -PassThru).Id; $said=$null; $c.Restart()
    while($c.Elapsed.TotalSeconds -lt 100 -and -not $said){ $said=@(Said | Where-Object { $_ -match 'may not clear' })[0]; Start-Sleep -Milliseconds 300 }
    Shot 'foreign-lock'; Expect ([bool]$said) "a lock of ${owner}: $said"; Expect ($said -and $said.Contains($genesisLock)) 'the sentence names the file'; Start-Sleep 30
    Expect (Test-Path $genesisLock) 'the lock is still there'; $now=Apps; Expect ($now.Count -eq 1 -and $now[0].Id -eq $first) 'the app waits and did not start again by itself'
    Remove-Item $genesisLock -Force; StopOurs; Start-Process $app.FullName | Out-Null; $sec=WaitReady; Expect ([bool]$sec) "after deleting that one file it starts: $sec s$(if(-not $sec){' '+(Why)})"
    $rows.Add([ordered]@{ lock='another owner'; owner=$owner; said=$said })
  }
  else {
    # Uncut first starts say how long the list takes. The first on a new machine is far slower than the others, so the second one counts.
    foreach($round in 'cold','warm'){ Fresh; $c=[Diagnostics.Stopwatch]::StartNew(); Start-Process $app.FullName | Out-Null; while(-not (Marker) -and $c.Elapsed.TotalSeconds -lt 200){ Start-Sleep -Milliseconds 20 }
      $list=$c.Elapsed.TotalMilliseconds; Expect (Marker) "$round`: the list stands after $([int]$list) ms"; Expect ([bool](WaitReady)) 'the uncut first start is ready' }
    $begin=8*([int]$Part.Substring(5)-1)
    for($n=$begin;$n -lt $begin+8;$n++){
      $ms=[int]($list*1.1*($n+0.5)/24); Fresh; $proc=Start-Process $app.FullName -PassThru; $c.Restart(); while($c.ElapsedMilliseconds -lt $ms){ Start-Sleep -Milliseconds 5 }
      taskkill /PID $proc.Id /T /F 2>&1 | Out-Null; $at=$c.ElapsedMilliseconds; StopOurs; $left=Names
      Start-Process $app.FullName | Out-Null; $sec=WaitReady; $said=@(Said | Where-Object { $_ -match 'Station (cannot|could|couldn|is almost|found)|connection list is missing' }) -join ' ## '
      Expect ([bool]$sec) "cut $($n+1) after $at ms, left [$left]: ready after $sec s $said"; if(-not $sec){ Shot "cut-$($n+1)" }
      # By design one empty temporary per lock stays for a day (the app and its helper can be cut in the same moment). One with contents, a second
      # one of the same lock, or any other temporary is a fault. Main's own save leaves an empty profiles.<process>.<time>.tmp; it is only noted.
      StopOurs; $after=Names; $temporaries=@($after -split ' ' | Where-Object { $_ -match '\.tmp:\d+$' }); $mains=@($temporaries | Where-Object { $_ -match '^profiles\.\d+\.\d+\.tmp:0$' })
      $locks=@($temporaries | Where-Object { $_ -match '\.lock(\.reclaim)?\.[0-9a-f-]{36}\.tmp:0$' }); $names=@($locks | ForEach-Object { $_ -replace '\.[0-9a-f-]{36}\.tmp:0$','' })
      if($mains.Count){ Write-Host "note: $($mains.Count) empty file(s) of main's own save" }
      Expect ($temporaries.Count -eq $mains.Count+$locks.Count -and @($names | Select-Object -Unique).Count -eq $names.Count) "cut $($n+1) leaves at most one empty temporary per lock: $after"
      $rows.Add([ordered]@{ cut=$n+1; afterMs=$at; left=$left; readyAfter=$sec; after=$after; said=$said })
    }
  }
} catch { Expect $false "the part could not finish: $_ (line $($_.InvocationInfo.ScriptLineNumber))"; Shot "$Part-broken" }
if(Test-Path $logs){ Copy-Item $logs (Join-Path $Out 'app-logs') -Recurse -ErrorAction SilentlyContinue }
StopOurs
[ordered]@{ part=$Part; version=$app.VersionInfo.ProductVersion; rows=$rows; failed=$problems } | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $Out "result-$Part.json")
if ($problems.Count) { exit 1 }
# Not the result of the last program this script happened to call.
exit 0
