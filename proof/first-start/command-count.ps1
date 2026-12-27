param([Parameter(Mandatory)][string]$Out)
# How many PowerShell programs does the built `station` command start for what a person does, and how long do they take? Only counts.
$ErrorActionPreference='Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Only for a disposable GitHub machine' }
New-Item -ItemType Directory -Force $Out | Out-Null
$env:DO_NOT_TRACK='1'; $bash='C:\Program Files\Git\bin\bash.exe'; $place=Join-Path $env:RUNNER_TEMP 'person'; New-Item -ItemType Directory -Force $place | Out-Null
$env:STATION_ROOT=''; Remove-Item Env:STATION_ROOT -ErrorAction SilentlyContinue
# Windows itself notes every process that begins and ends, with its whole command line.
foreach($g in '{0CCE922B-69AE-11D9-BED3-505054503030}','{0CCE922C-69AE-11D9-BED3-505054503030}'){ auditpol /set /subcategory:"$g" /success:enable | Out-Null }
New-Item 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System\Audit' -Force | Out-Null
Set-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System\Audit' ProcessCreationIncludeCmdLine_Enabled 1 -Type DWord
wevtutil sl Security /ms:1073741824
function Details($e) { $d=@{}; foreach($x in ([xml]$e.ToXml()).Event.EventData.Data){ $d[$x.Name]=$x.'#text' }; $d }
$rows=[Collections.Generic.List[object]]::new()
function Count([string]$what,[string]$arguments,[int]$after=0) {
  $from=Get-Date; $log=Join-Path $Out "$($what -replace '[^a-z0-9]+','-').log"
  & $bash -c "./station $arguments" *> $log; $rc=$LASTEXITCODE; $sec=((Get-Date)-$from).TotalSeconds; if($after){ Start-Sleep $after }
  $ends=@{}; foreach($e in Get-WinEvent -FilterHashtable @{LogName='Security';Id=4689;StartTime=$from} -ErrorAction SilentlyContinue){ $d=Details $e; if($d.ProcessName -match '\\powershell\.exe$'){ $ends[$d.ProcessId]=$e.TimeCreated } }
  $list=@(Get-WinEvent -FilterHashtable @{LogName='Security';Id=4688;StartTime=$from} -ErrorAction SilentlyContinue | Sort-Object TimeCreated | ForEach-Object { $d=Details $_
    if($d.NewProcessName -match '\\powershell\.exe$'){ $why=[string]$d.CommandLine; if($why -match '-EncodedCommand\s+"?([A-Za-z0-9+/=]+)'){ try { $why=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($Matches[1])) } catch {} }
      $task=''; if($why -match "FromBase64String\('([^']+)'\)"){ try { $task=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Matches[1])) } catch {} }
      [pscustomobject]@{ at=[math]::Round(($_.TimeCreated-$from).TotalSeconds,1); ms=$(if($ends[$d.NewProcessId]){[int]($ends[$d.NewProcessId]-$_.TimeCreated).TotalMilliseconds}else{$null}); parent=(Split-Path $d.ParentProcessName -Leaf); task=$(if($task){$task}else{$why -replace '\s+',' '}) } } })
  $during=@($list | Where-Object { $_.at -le $sec }); $ms=($during | Measure-Object ms -Sum).Sum
  Write-Host ("COUNT {0}: rc {1}, {2:n1} s, {3} PowerShell starts taking {4:n1} s in all{5}" -f $what,$rc,$sec,$during.Count,($ms/1000),$(if($after){", $($list.Count-$during.Count) more in the $after s after it"}))
  foreach($l in $list){ Write-Host ("{0,7} {1,6} ms  {2,-16} {3}" -f $l.at,$l.ms,$l.parent,$l.task.Substring(0,[math]::Min(230,$l.task.Length))) }
  if($rc){ Get-Content $log -Tail 12 | Write-Host }
  $rows.Add([ordered]@{ what=$what; rc=$rc; seconds=[math]::Round($sec,1); starts=$during.Count; powershellSeconds=[math]::Round($ms/1000,1); later=$list.Count-$during.Count; all=$list })
}
$at="--home=$(($place -replace '\\','/'))/home --instance=person"
Count 'first start' "start $at --port=48141 --ui-port=48000" 20
Count 'open' "open $at --print"
Count 'add a Station' 'stations add studio https://studio.example.test'
Count 'add another one' 'stations add laptop https://laptop.example.test'
Count 'stop' "stop $at"
Count 'second start' "start $at --port=48141 --ui-port=48000" 20
Count 'open again' "open $at --print"
Count 'stop again' "stop $at"
$rows | ConvertTo-Json -Depth 6 | Set-Content (Join-Path $Out 'command-count.json')
Write-Host ''; Write-Host 'SUMMARY'; $rows | ForEach-Object { Write-Host ("SUMMARY {0,-16} {1,6} s  {2,3} starts  {3,6} s in PowerShell  later {4}  rc {5}" -f $_.what,$_.seconds,$_.starts,$_.powershellSeconds,$_.later,$_.rc) }
