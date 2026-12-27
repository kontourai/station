param([Parameter(Mandatory)][string]$Installer,[Parameter(Mandatory)][string]$Out,[Parameter(Mandatory)][ValidateSet('count','locks','cuts-1','cuts-2','cuts-3')][string]$Part)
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
      Start-Sleep 20; Shot "count-$what"
      $list=@(Get-WinEvent -FilterHashtable @{LogName='Security';Id=4688;StartTime=$from} -ErrorAction SilentlyContinue | Sort-Object TimeCreated | ForEach-Object {
        $d=@{}; foreach($x in ([xml]$_.ToXml()).Event.EventData.Data){ $d[$x.Name]=$x.'#text' }
        if($d.NewProcessName -match '\\(powershell|pwsh)\.exe$' -and (Split-Path $d.ParentProcessName -Leaf) -notin 'pwsh.exe','Runner.Worker.exe','provjobd.exe','hosted-compute-agent.exe'){
          $why=$d.CommandLine; if($why -match '-EncodedCommand\s+"?([A-Za-z0-9+/=]+)'){ try { $why=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($Matches[1])) } catch {} }
          $task=''; if($why -match "FromBase64String\('([^']+)'\)"){ try { $task=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Matches[1])) } catch {} }
          [pscustomobject]@{ at=[math]::Round(($_.TimeCreated-$from).TotalSeconds,1); parent=(Split-Path $d.ParentProcessName -Leaf); task=$(if($task){$task}else{($why -replace '\s+',' ')}) } } })
      $before=@($list | Where-Object { $_.at -le $sec }).Count; Write-Host "PowerShell starts in the $what start: $before until ready, $($list.Count) with the 20 s after it"
      foreach($l in $list){ Write-Host ("{0,6}  {1,-22} {2}" -f $l.at,$l.parent,$l.task.Substring(0,[math]::Min(260,$l.task.Length))) }
      Expect ($list.Count -gt 0) 'the count sees something'
      $rows.Add([ordered]@{ start=$what; readyAfter=$sec; untilReady=$before; all=$list })
    }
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
