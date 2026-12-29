# See README.md. Prints the facts first. Ends with 0 when everything ran and every check was clean, 1 when something is missing or a control
# did not behave, 2 when everything ran and at least one check was not clean.
$ErrorActionPreference = 'Stop'; $PSNativeCommandUseErrorActionPreference = $false
Set-StrictMode -Version Latest
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Only for a disposable GitHub machine' }
$work = Join-Path $env:RUNNER_TEMP 'msi-compare'; New-Item -ItemType Directory -Force $work | Out-Null
$began = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$lastStart = 50 * 60; $longest = 8 * 60   # seconds: no program starts or runs beyond the first, none runs longer than the second
$smallFiles = 17110; $mainMiB = 90; $serverMiB = 40
$wrong = [Collections.Generic.List[string]]::new(); $runs = [Collections.Generic.List[object]]::new()
$samples = Join-Path $work 'samples.txt'; $sampler = $null
function Now { [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - $began }
function State { try { "$((Get-CimInstance Win32_Service -Filter "Name='msiserver'").State)" } catch { 'not readable' } }
$system = Get-CimInstance Win32_OperatingSystem
$facts = [ordered]@{
  system = $system.Caption; systemBuild = $system.Version; image = "$env:ImageOS $env:ImageVersion"; processors = [Environment]::ProcessorCount
  memoryMiB = [int]($system.TotalVisibleMemorySize / 1024); serviceBefore = State
}

# The reading can be used when it was alive until asked to stop, ended well, covers all runs without a long gap and left no question open.
function Reading {
  $alive = -not $sampler.HasExited; New-Item "$samples.stop" -Force | Out-Null
  $ended = $sampler.WaitForExit(20000); if (-not $ended) { $sampler.Kill() }
  $lines = @(if (Test-Path $samples) { Get-Content $samples })
  $at = @($lines | ForEach-Object { [long]($_ -split ';')[0] - $began })
  $gap = 0; for ($i = 1; $i -lt $at.Count; $i++) { $gap = [Math]::Max($gap, $at[$i] - $at[$i - 1]) }
  $unread = @($lines | Where-Object { $_ -match 'not readable' }).Count
  # Each change once, with the second at which it was first seen. Processes of the service are numbered in the order they appeared.
  $changes = @(); $last = ''; $processes = @()
  foreach ($line in $lines) {
    $when, $state, $process, $programs = $line -split ';', 4
    if ($process -and $process -ne '0' -and $process -notin $processes) { $processes += $process }
    $number = if ($process -and $process -ne '0') { " (process $([array]::IndexOf($processes, $process) + 1))" }
    $now = "$state$number, $programs"
    if ($now -ne $last) { $changes += "$([long]$when - $began) s: $now"; $last = $now }
  }
  $facts.service = $changes
  $facts.reading = [ordered]@{ samples = $lines.Count; largestGap = $gap; notReadable = $unread; aliveUntilStop = $alive; exit = $(if ($ended) { $sampler.ExitCode } else { 'did not end' }) }
  $from = if ($runs.Count) { $runs[0].start } else { Now }; $to = if ($runs.Count) { $runs[-1].end } else { 0 }
  if (-not $alive -or -not $ended -or $sampler.ExitCode -ne 0 -or $lines.Count -lt 2 -or $unread -or $gap -gt 30 -or $at[0] -gt $from -or $at[-1] -lt $to) { $wrong.Add('the reading of the service is not usable') }
}
# Windows' own records since the start: numbers only. Of a crash, the program, the module and the exception code, each only from a fixed list or pattern.
function Events([hashtable]$Filter) {
  try { Get-WinEvent -FilterHashtable $Filter -ErrorAction Stop } catch { if ($_.FullyQualifiedErrorId -notlike 'NoMatchingEventsFound*') { $wrong.Add("Windows' records of $($Filter.ProviderName) were not readable") } }
}
function Records {
  $since = [DateTimeOffset]::FromUnixTimeSeconds($began).LocalDateTime
  $programs = 'candle.exe', 'light.exe', 'smoke.exe', 'msiexec.exe'
  $modules = 'ntdll.dll', 'kernel32.dll', 'kernelbase.dll', 'msi.dll', 'winterop.dll', 'clr.dll', 'mscorwks.dll', 'coreclr.dll', 'ucrtbase.dll', 'msvcrt.dll', 'ole32.dll', 'oleaut32.dll', 'combase.dll', 'rpcrt4.dll', 'vbscript.dll', 'jscript.dll', 'cabinet.dll', 'wintrust.dll', 'advapi32.dll'
  $facts.records = @(
    foreach ($where in @(@('System', 'Service Control Manager'), @('Application', 'MsiInstaller'))) {
      Events @{ LogName = $where[0]; ProviderName = $where[1]; StartTime = $since } |
        Where-Object { $where[1] -eq 'MsiInstaller' -or $_.Message -match 'Windows Installer|msiserver' } |
        Group-Object Id | ForEach-Object { "$($where[1]) $($_.Name): $($_.Count) times, after $(@($_.Group | Sort-Object TimeCreated | Select-Object -First 20 | ForEach-Object { [int]($_.TimeCreated - $since).TotalSeconds }) -join ', ') s" }
    })
  $facts.crashes = @(
    Events @{ LogName = 'Application'; ProviderName = 'Application Error'; Id = 1000; StartTime = $since } | Sort-Object TimeCreated | Select-Object -First 20 | ForEach-Object {
      $field = @($_.Properties | ForEach-Object { "$($_.Value)" })
      if ($field.Count -lt 7) { 'a crash record without the expected fields' } else {
        $program = if ($field[0] -in $programs) { $field[0].ToLowerInvariant() } else { 'another program' }
        $module = if ($field[3] -in $modules) { $field[3].ToLowerInvariant() } else { 'another module' }
        $code = if ($field[6] -match '^(0x)?[0-9a-fA-F]{1,8}$') { $field[6] } else { 'no code' }
        "$([int]($_.TimeCreated - $since).TotalSeconds) s: $program in $module, $code"
      }
    })
}
function Kinds([string]$Tool, [string]$Size, [string]$Surroundings) { @($runs | Where-Object { $_.tool -eq $Tool -and $_.package -eq $Size -and $_.environment -eq $Surroundings } | ForEach-Object { $_.kind }) }
# What the eight comparable runs of light say together. Only the pattern, no cause beyond it.
function Pattern {
  $cell = [ordered]@{}
  foreach ($size in 'big', 'small') { foreach ($around in 'emptied', 'full') { $cell["$size/$around"] = @(Kinds 'light' $size $around) } }
  $facts.lightByCell = [ordered]@{}; foreach ($name in $cell.Keys) { $facts.lightByCell[$name] = $cell[$name] -join ', ' }
  $all = @($cell.Values | ForEach-Object { $_ })
  if (@($cell.Values | Where-Object { @($_).Count -ne 2 }).Count) { return 'incomplete: no statement' }
  if (@($all | Where-Object { $_ -notin 'clean', 'service not reached' }).Count) { return 'at least one run ended in another way: read the runs one by one' }
  if ('service not reached' -notin $all) { return 'not reproduced: all eight clean' }
  if (@($cell.Values | Where-Object { $_[0] -ne $_[1] }).Count) { return 'the same call ended differently the first and the second time: order or chance matters, read it with the service state' }
  $failed = @($cell.Keys | Where-Object { $cell[$_][0] -ne 'clean' }) -join ' + '
  switch ($failed) {
    'big/emptied + small/emptied' { 'goes with the emptied environment, at both sizes' }
    'big/emptied + big/full' { 'goes with the size, in both environments' }
    'big/emptied' { 'only with both the size and the emptied environment' }
    'big/emptied + big/full + small/emptied + small/full' { 'always, whatever size and environment' }
    default { "in: $failed" }
  }
}
function Done {
  if ($sampler) { Reading }
  Records; $facts.serviceAtTheEnd = State; $facts.seconds = Now
  $facts.runs = @($runs); $facts.pattern = Pattern
  # The control has to fail in a known way and is judged where it runs. Everything else that is not clean is a finding.
  $facts.findings = @($runs | Where-Object { $_.package -ne 'invalid' -and $_.kind -ne 'clean' } | ForEach-Object { "$($_.number) $($_.tool) $($_.package) $($_.environment): $($_.kind)" })
  $facts.incompleteOrWrong = @($wrong)
  $facts.result = if ($wrong.Count) { 'incomplete or a control failed' } elseif ($facts.findings.Count) { 'complete, with findings' } else { 'complete, everything clean' }
  $facts | ConvertTo-Json -Depth 5
  exit $(if ($wrong.Count) { 1 } elseif ($facts.findings.Count) { 2 } else { 0 })
}
trap { $wrong.Add("stopped by $($_.Exception.GetType().Name) at line $($_.InvocationInfo.ScriptLineNumber)"); Done }

# WiX as Tauri 2.13.1 downloads it, with the parts its own check of required files leaves out.
$zip = Join-Path $work 'wix314.zip'; $wix = Join-Path $work 'WixTools314'
Invoke-WebRequest 'https://github.com/wixtoolset/wix3/releases/download/wix3141rtm/wix314-binaries.zip' -OutFile $zip
$facts.wixArchive = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant()
if ($facts.wixArchive -ne '6ac824e1642d6f7277d0ed7ea09411a508f6116ba6fae0aa5f2c7daa2ff43d31') { $wrong.Add('the WiX archive is not the expected one'); Done }
Expand-Archive -LiteralPath $zip -DestinationPath $wix
$missing = @('candle.exe', 'light.exe', 'smoke.exe', 'smoke.exe.config', 'wix.dll', 'winterop.dll', 'darice.cub', 'WixUIExtension.dll', 'WixUtilExtension.dll' | Where-Object { -not (Test-Path (Join-Path $wix $_)) })
if ($missing.Count) { $wrong.Add("WiX lacks $($missing -join ', ')"); Done }
# A 32-bit process has far less room for addresses, whatever memory the machine has.
$facts.needs32Bit = [ordered]@{}
foreach ($name in 'light', 'smoke') {
  $facts.needs32Bit[$name] = try {
    $stream = [IO.File]::OpenRead((Join-Path $wix "$name.exe")); $reader = [Reflection.PortableExecutable.PEReader]::new($stream)
    "$($reader.PEHeaders.CoffHeader.Machine), $($reader.PEHeaders.CorHeader.Flags)"
  } catch { 'not readable' } finally { $stream.Dispose() }
}

# Neutral contents, the same on every machine: each piece half chance from a fixed seed, half repetition, so that packing has real work.
$random = [Random]::new(20261228); $filler = [Text.Encoding]::ASCII.GetBytes('neutral filler ' * 70000)
function Piece([int]$Length) {
  $bytes = [byte[]]::new($Length); $half = [int][Math]::Floor($Length / 2); $chance = [byte[]]::new($half); $random.NextBytes($chance)
  [Array]::Copy($chance, 0, $bytes, 0, $half); [Array]::Copy($filler, 0, $bytes, $half, $Length - $half); , $bytes
}
function Large([string]$Path, [int]$MiB) { $file = [IO.File]::Create($Path); try { for ($i = 0; $i -lt $MiB; $i++) { $piece = Piece 1MB; $file.Write($piece, 0, $piece.Length) } } finally { $file.Dispose() } }
$guid = 0
function NextGuid { $script:guid++; '{0:x8}-5f0e-4c1d-9a00-0123456789ab' -f $script:guid }
function Component([string]$Id, [string]$Source) { "<Component Id=`"$Id`" Guid=`"$(NextGuid)`" Win64=`"`$(var.Win64)`" KeyPath=`"yes`"><File Id=`"PathFile_$Id`" Source=`"$Source`" /></Component>" }
# The parts of Tauri's own package description that matter for packing and checking. Fixed product number, so that both runs get the same.
function Description([string]$Size, [string]$Main, [string]$Files, [string]$Outside, [string[]]$Ids) {
@"
<?xml version="1.0" encoding="utf-8"?>
<?define Win64 = "yes" ?>
<Wix xmlns="http://schemas.microsoft.com/wix/2006/wi"><Product Id="$(NextGuid)" Name="Neutral $Size check" UpgradeCode="$(NextGuid)" Language="!(loc.TauriLanguage)" Manufacturer="Neutral test" Version="1.0.0">
<Package Id="*" Keywords="Installer" InstallerVersion="450" Languages="0" Compressed="yes" InstallScope="perMachine" SummaryCodepage="!(loc.TauriCodepage)" />
<Property Id="REINSTALLMODE" Value="amus" /><MajorUpgrade Schedule="afterInstallInitialize" AllowDowngrades="yes" />
<Media Id="1" Cabinet="app.cab" EmbedCab="yes" />
<UI><Property Id="WIXUI_INSTALLDIR" Value="INSTALLDIR" /></UI><UIRef Id="WixUI_InstallDir" />
<Directory Id="TARGETDIR" Name="SourceDir"><Directory Id="ProgramFiles64Folder" Name="PFiles"><Directory Id="INSTALLDIR" Name="Neutral $Size check" /></Directory>$Outside</Directory>
<DirectoryRef Id="INSTALLDIR"><Component Id="Path" Guid="$(NextGuid)" Win64="`$(var.Win64)"><File Id="Path" Source="$Main" KeyPath="yes" Checksum="yes" /></Component>$Files</DirectoryRef>
<Feature Id="MainProgram" Title="Application" Level="1" ConfigurableDirectory="INSTALLDIR" AllowAdvertise="no" Display="expand" Absent="disallow"><ComponentRef Id="Path" />$(($Ids | ForEach-Object { "<ComponentRef Id=`"$_`" />" }) -join '')</Feature>
</Product></Wix>
"@
}
$inputs = Join-Path $work 'inputs'; New-Item -ItemType Directory $inputs | Out-Null
$oneFile = Join-Path $inputs 'one.dat'; [IO.File]::WriteAllBytes($oneFile, (Piece 22000))
$main = Join-Path $inputs 'main.dat'; Large $main $mainMiB; $server = Join-Path $inputs 'server.dat'; Large $server $serverMiB
$ids = [Collections.Generic.List[string]]::new(); $text = [Text.StringBuilder]::new(); $ids.Add('F00000'); [void]$text.Append((Component 'F00000' $server))
$perFolder = 14; $perGroup = 40; $folders = [int][Math]::Ceiling($smallFiles / $perFolder); $number = 0
for ($folder = 0; $folder -lt $folders; $folder++) {
  $group = [int][Math]::Floor($folder / $perGroup)
  if ($folder % $perGroup -eq 0) { [void]$text.Append("<Directory Id=`"IG$group`" Name=`"neutral-group-$group`">") }
  $path = Join-Path $inputs "neutral-group-$group/neutral-part-$folder"; New-Item -ItemType Directory -Force $path | Out-Null
  [void]$text.Append("<Directory Id=`"IP$folder`" Name=`"neutral-part-$folder`">")
  for ($i = 0; $i -lt $perFolder -and $number -lt $smallFiles; $i++) {
    $number++; $id = 'F{0:d5}' -f $number; $file = Join-Path $path "neutral-file-$number.dat"
    [IO.File]::WriteAllBytes($file, (Piece (1800 + ($number * 7919) % 40000))); $ids.Add($id); [void]$text.Append((Component $id $file))
  }
  [void]$text.Append('</Directory>')
  if ($folder % $perGroup -eq $perGroup - 1 -or $folder -eq $folders - 1) { [void]$text.Append('</Directory>') }
}
# Every file by its own bytes. Says how many differ, are missing or are new, without names.
function Inventory { $all = @{}; foreach ($file in Get-ChildItem $inputs -Recurse -File) { $all[$file.FullName] = (Get-FileHash -LiteralPath $file.FullName).Hash }; $all }
$inventory = Inventory
$facts.bigPackage = [ordered]@{ files = $ids.Count + 1; MiB = [int]((@(Get-ChildItem $inputs -Recurse -File) | Where-Object { $_.FullName -ne $oneFile } | Measure-Object Length -Sum).Sum / 1MB) }
# A machine-wide package with a file in a person's own folder: Windows' rules ICE38 and ICE64 have to refuse it.
$outside = "<Directory Id=`"LocalAppDataFolder`"><Directory Id=`"WrongFolder`" Name=`"Neutral control`"><Component Id=`"WrongPart`" Guid=`"$(NextGuid)`" Win64=`"`$(var.Win64)`"><File Id=`"WrongFile`" Source=`"$oneFile`" KeyPath=`"yes`" /></Component></Directory></Directory>"
$description = @{ big = Description 'big' $main "$text" '' $ids; small = Description 'small' $oneFile '' '' @(); invalid = Description 'invalid' $oneFile '' $outside @('WrongPart') }
$words = '<?xml version="1.0" encoding="utf-8"?><WixLocalization Culture="en-us" xmlns="http://schemas.microsoft.com/wix/2006/localization"><String Id="TauriLanguage">1033</String><String Id="TauriCodepage">1252</String></WixLocalization>'

# Runs one program of WiX. The environment is either this job's or what tauri-bundler 2.11.1 leaves: SYSTEMROOT, TMP, TEMP and TAURI*.
# Its text never leaves this function, only numbers and names of rules.
function Tool([string]$Tool, [string]$Package, [string]$Around, [string[]]$With, [string]$Folder, [string]$Output, [string]$Label = $Tool) {
  $limit = [Math]::Min($longest, $lastStart - (Now))
  $run = [ordered]@{ number = $runs.Count + 1; tool = $Label; package = $Package; environment = $Around; start = Now; end = Now; kind = 'not started'; serviceBefore = State }
  $runs.Add($run)
  if ($limit -lt 60) { $wrong.Add("run $($run.number) was not started: no time left"); return $run }
  $info = [Diagnostics.ProcessStartInfo]::new((Join-Path $wix "$Tool.exe"))
  $info.UseShellExecute = $false; $info.RedirectStandardOutput = $true; $info.RedirectStandardError = $true; $info.WorkingDirectory = $Folder
  foreach ($one in $With) { $info.ArgumentList.Add($one) }
  if ($Around -eq 'emptied') {
    $kept = @{}; foreach ($name in @($info.Environment.Keys)) { $upper = $name.ToUpperInvariant(); if ($upper -in 'SYSTEMROOT', 'TMP', 'TEMP' -or $upper.StartsWith('TAURI')) { $kept[$upper] = $info.Environment[$name] } }
    $info.Environment.Clear(); foreach ($name in $kept.Keys) { $info.Environment[$name] = $kept[$name] }
    $names = @($info.Environment.Keys | Sort-Object) -join ', '
    if ($names -ne 'SYSTEMROOT, TEMP, TMP') { $wrong.Add("run $($run.number): the emptied environment is not the expected one"); return $run }
  }
  $run.variables = $info.Environment.Count
  if ($Output -and (Test-Path $Output)) { Remove-Item -LiteralPath $Output }
  $clock = [Diagnostics.Stopwatch]::StartNew(); $run.start = Now
  $process = [Diagnostics.Process]::Start($info); $out = $process.StandardOutput.ReadToEndAsync(); $err = $process.StandardError.ReadToEndAsync()
  $memory = 0; $addresses = 0; $late = $false
  do {
    try { $process.Refresh(); $memory = [Math]::Max($memory, $process.PeakPagedMemorySize64); $addresses = [Math]::Max($addresses, $process.PeakVirtualMemorySize64) } catch { $null = $_ }
    if ($clock.Elapsed.TotalSeconds -gt $limit) { $late = $true; $process.Kill($true); $process.WaitForExit(); break }
  } until ($process.WaitForExit(250))
  $run.end = Now; $run.seconds = [Math]::Round($clock.Elapsed.TotalSeconds, 1); $run.serviceAfter = State
  $run.peakMemoryMiB = [int]($memory / 1MB); $run.peakAddressesMiB = [int]($addresses / 1MB)
  if (-not [Threading.Tasks.Task]::WaitAll(@($out, $err), 30000)) { $run.kind = 'text not readable'; $wrong.Add("run $($run.number): its text could not be read"); return $run }
  $said = $out.Result + "`n" + $err.Result; $run.exit = $process.ExitCode
  $made = if ($Output) { (Test-Path -LiteralPath $Output -PathType Leaf) -and (Get-Item -LiteralPath $Output).Length -gt 0 } else { $null }; if ($Output) { $run.output = $made; if ($made) { $run.outputMiB = [Math]::Round((Get-Item $Output).Length / 1MB, 1) } }
  $run.errors = @([regex]::Matches($said, 'error ((?:LGHT|SMOK|CNDL)\d{4})') | ForEach-Object { $_.Groups[1].Value } | Group-Object | ForEach-Object { "$($_.Name) x$($_.Count)" })
  $run.rulesBroken = @([regex]::Matches($said, 'error (?:LGHT|SMOK)0204\s*:\s*(ICE\d{2,3})') | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique)
  $run.rulesNotRun = @([regex]::Matches($said, "error (?:LGHT|SMOK)021[67].*?'(ICE\d{2,3})'") | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique)
  $run.rulesWarned = @([regex]::Matches($said, 'warning (?:LGHT|SMOK)\d{4}\s*:\s*(ICE\d{2,3})') | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique)
  if ($late) { $wrong.Add("run $($run.number) did not end in time") }
  $unreached = $said -match 'Installer Service could not be accessed'; $noError = -not $run.errors.Count
  $run.kind = if ($late) { 'did not end in time' }
    elseif ($unreached) { 'service not reached' }
    elseif ($run.rulesNotRun.Count) { 'rules could not run' }
    elseif ($run.exit -eq 0 -and $noError -and $made -eq $false) { 'no package, although it ended with 0' }
    elseif ($run.exit -eq 0 -and $noError) { 'clean' }
    elseif ($run.exit -eq 0) { 'errors, although it ended with 0' }
    elseif ($run.rulesBroken.Count -and @($run.errors | Where-Object { $_ -notmatch '^(LGHT|SMOK)0204 ' }).Count -eq 0) { 'rules broken' }
    else { 'failed in another way' }
  # An empty file counts as none. Ending with 0 without a package is a gap in the evidence, not a finding about the check.
  if ($run.exit -eq 0 -and $made -eq $false) { $wrong.Add("run $($run.number) ended with 0 without a package") }
  $run
}

# candle once per package; every light of a package gets exactly these objects. Not part of the comparison.
$objects = @{}
function Prepared([string]$Folder) { @('main.wixobj', 'locale.wxl' | ForEach-Object { $file = Join-Path $Folder $_; if (Test-Path -LiteralPath $file -PathType Leaf) { (Get-FileHash -LiteralPath $file).Hash } else { 'missing' } }) -join ' ' }
foreach ($size in 'big', 'small', 'invalid') {
  $folder = Join-Path $work "objects-$size"; New-Item -ItemType Directory $folder | Out-Null
  [IO.File]::WriteAllText((Join-Path $folder 'main.wxs'), $description[$size]); [IO.File]::WriteAllText((Join-Path $folder 'locale.wxl'), $words)
}
$sampler = Start-Process pwsh -ArgumentList '-NoProfile', '-File', "$PSScriptRoot/sample.ps1", '-File', $samples -PassThru -WindowStyle Hidden; $null = $sampler.Handle
for ($i = 0; $i -lt 60 -and -not (Test-Path $samples) -and -not $sampler.HasExited; $i++) { Start-Sleep -Milliseconds 500 }
if (-not (Test-Path $samples)) { $wrong.Add('the reading of the service did not start'); Done }
$extensions = '-ext', (Join-Path $wix 'WixUIExtension.dll'), '-ext', (Join-Path $wix 'WixUtilExtension.dll')
foreach ($size in 'big', 'small', 'invalid') {
  $folder = Join-Path $work "objects-$size"; $object = Join-Path $folder 'main.wixobj'
  $run = Tool 'candle' $size 'emptied' (@($extensions) + '-arch', 'x64', (Join-Path $folder 'main.wxs'), "-dSourceDir=$main") $folder $object
  if ($run.kind -ne 'clean') { $wrong.Add("candle did not make the objects of $size"); Done }
  $objects[$size] = Prepared $folder
}
function Light([string]$Size, [string]$Around, [switch]$Unchecked) {
  $folder = Join-Path $work "objects-$Size"; $output = Join-Path $work "$(if ($Unchecked) { 'unchecked' } else { 'output' })-$Size.msi"
  $before = Prepared $folder
  $with = @($extensions) + '-o', $output, '-cultures:en-us', '-loc', (Join-Path $folder 'locale.wxl'), '*.wixobj'
  if ($Unchecked) { $with += '-sval' }
  $run = Tool 'light' $Size $Around $with $folder $output $(if ($Unchecked) { 'light without check' } else { 'light' })
  $run.sameObjects = $before -eq $objects[$Size] -and (Prepared $folder) -eq $objects[$Size]
  if (-not $run.sameObjects) { $wrong.Add("the objects or words of $Size were not the same before and after run $($run.number)") }
  $run
}
# The comparison. Each call twice, the second half mirrored, so that a service that is awake by then shows. The first is Station's case.
foreach ($call in @('big', 'emptied'), @('big', 'full'), @('small', 'emptied'), @('small', 'full'), @('small', 'full'), @('small', 'emptied'), @('big', 'full'), @('big', 'emptied')) { $null = Light $call[0] $call[1] }

# The control: refused for exactly these two rules, by both programs in both environments. Anything else says that a clean check proves nothing.
function Control($Run) { if ($Run.kind -ne 'rules broken' -or $Run.exit -eq 0 -or ($Run.rulesBroken -join '+') -ne 'ICE38+ICE64') { $wrong.Add("control $($Run.number) ($($Run.tool), $($Run.environment)) did not fail for ICE38 and ICE64: $($Run.kind)") } }
foreach ($around in 'emptied', 'full') { Control (Light 'invalid' $around) }
# The other way: the package first, without a check, then Smoke's default validation of the finished file in a process of its own.
foreach ($size in 'invalid', 'small', 'big') {
  $built = Light $size 'emptied' -Unchecked; $package = Join-Path $work "unchecked-$size.msi"
  if ($built.kind -ne 'clean') { $wrong.Add("no finished $size package for the separate check: $($built.kind)"); continue }
  $first = (Get-FileHash $package).Hash
  foreach ($around in 'emptied', 'full') {
    $before = (Get-FileHash $package).Hash
    $run = Tool 'smoke' $size $around @($package) $work ''
    $run.samePackage = $before -eq $first -and (Get-FileHash $package).Hash -eq $first
    if (-not $run.samePackage) { $wrong.Add("the $size package was not the same before and after run $($run.number)") }
    if ($size -eq 'invalid') { Control $run }
  }
}
# Where both checked the small package cleanly, they also have to give the same hints. light leaves out ICE08, 33, 47 and 66 by default, smoke only
# ICE33 and 66, so ICE08 and 47 are not compared. Without a clean run of both there is nothing to compare, and the answer stays empty.
$hints = @{}
foreach ($tool in 'light', 'smoke') { $hints[$tool] = @($runs | Where-Object { $_.tool -eq $tool -and $_.package -eq 'small' -and $_.kind -eq 'clean' } | ForEach-Object { @($_.rulesWarned | Where-Object { $_ -notin 'ICE08', 'ICE47' }) -join '+' } | Select-Object -Unique) }
$facts.sameHintsOnSmall = $null
if ($hints.light.Count -and $hints.smoke.Count) {
  $facts.sameHintsOnSmall = @(@($hints.light) + @($hints.smoke) | Select-Object -Unique).Count -eq 1
  if (-not $facts.sameHintsOnSmall) { $wrong.Add('light and smoke give different hints on the small package') }
}
$after = Inventory
$facts.contentsChanged = @($inventory.Keys | Where-Object { $after[$_] -ne $inventory[$_] }).Count + @($after.Keys | Where-Object { -not $inventory.ContainsKey($_) }).Count
if ($facts.contentsChanged) { $wrong.Add("$($facts.contentsChanged) of the packed files changed during the runs") }
Done
