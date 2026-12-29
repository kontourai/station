# See README.md. Prints the facts first. Ends with 0 when everything ran and every check was clean, 1 when something is missing or a control
# did not behave, 2 when everything ran and at least one check was not clean.
$ErrorActionPreference = 'Stop'; $PSNativeCommandUseErrorActionPreference = $false
Set-StrictMode -Version Latest
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Only for a disposable GitHub machine' }
$work = Join-Path $env:RUNNER_TEMP 'msi-variable'; New-Item -ItemType Directory -Force $work | Out-Null
$began = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$lastStart = 20 * 60; $longest = 6 * 60   # seconds: no program starts or runs beyond the first, none runs longer than the second
$lengths = 1000, 8000, 16000, 24000, 32000, 32766, 49162   # the last is the estimate for Station from a runtime built on a Mac
$smallFiles = 17110; $mainMiB = 90; $serverMiB = 40
$wrong = [Collections.Generic.List[string]]::new(); $runs = [Collections.Generic.List[object]]::new()
$samples = Join-Path $work 'samples.txt'; $sampler = $null; $serviceProcesses = @(); $arrivedAsAsked = $false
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
  $facts.service = $changes; $script:serviceProcesses = $processes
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
      # Depending on the Windows version, code and process come as text in base 16 or as numbers.
      $field = @($_.Properties | ForEach-Object { if ($_.Value -is [string] -or $_.Value -isnot [ValueType]) { "$($_.Value)" } else { try { '0x{0:x8}' -f ([long]$_.Value -band 0xffffffffL) } catch { '' } } })
      if ($field.Count -lt 7) { 'a crash record without the expected fields' } else {
        $program = if ($field[0] -in $programs) { $field[0].ToLowerInvariant() } else { 'another program' }
        $module = if ($field[3] -in $modules) { $field[3].ToLowerInvariant() } else { 'another module' }
        $code = if ($field[6] -match '^(0x)?[0-9a-fA-F]{1,8}$') { $field[6] } else { 'no code' }
        # Only a hint: whether the reading ever saw this process number as the service. Numbers can be used again.
        $which = if ($program -ne 'msiexec.exe' -or $field.Count -lt 9 -or $field[8] -notmatch '^(0x)?[0-9a-fA-F]{1,8}$') { '' } elseif ("$([Convert]::ToInt64($field[8], 16))" -in $serviceProcesses) { ' (number seen as the service)' } else { ' (number not seen as the service)' }
        "$([int]($_.TimeCreated - $since).TotalSeconds) s: $program$which in $module, $code"
      }
    })
}
function Kinds([string]$Tool, [string]$Size, [string]$Surroundings) { @($runs | Where-Object { $_.tool -eq $Tool -and $_.package -eq $Size -and $_.environment -eq $Surroundings } | ForEach-Object { $_.kind }) }
# What the runs of light on the small package say together. Only the pattern, no cause beyond it.
function Pattern {
  $facts.lightByLength = [ordered]@{ none = (Kinds 'light' 'small' 'none' | Group-Object | ForEach-Object { "$($_.Count)x $($_.Name)" }) -join ', ' }
  $facts.big = @(Kinds 'light' 'big' 'none' | ForEach-Object { "none: $_" }) + @($runs | Where-Object { $_.tool -eq 'light' -and $_.package -eq 'big' -and $_.environment -ne 'none' } | ForEach-Object { "$($_.environment): $($_.kind)" })
  if (-not $arrivedAsAsked) { return 'no statement: the environments did not arrive as asked, or were not checked' }
  if (@($runs | Where-Object { $_.kind -in 'could not be started', 'not started' }).Count) { return 'no statement: not every program was started' }
  $cell = [ordered]@{}; foreach ($name in @($lengths | ForEach-Object { "one of $_" }) + 'spread') { $cell[$name] = @(Kinds 'light' 'small' $name); $facts.lightByLength[$name] = $cell[$name] -join ', ' }
  $plain = @(Kinds 'light' 'small' 'none')
  if (@($cell.Values | Where-Object { @($_).Count -ne 2 }).Count -or $plain.Count -ne 2 * $cell.Count + 1) { return 'incomplete: no statement' }
  if (@($plain | Where-Object { $_ -ne 'clean' }).Count) { return 'not every run without a variable was clean: read the runs one by one' }
  if (@($cell.Values | Where-Object { $_[0] -ne $_[1] }).Count) { return 'the same length ended differently the first and the second time: read the runs one by one' }
  $bad = @($lengths | Where-Object { $cell["one of $_"][0] -ne 'clean' }); $good = @($lengths | Where-Object { $cell["one of $_"][0] -eq 'clean' })
  $spread = "32,000 characters of values in 32 variables: $($cell['spread'][0])"
  if (-not $bad.Count) { return "small package clean at every length; $spread" }
  if ($good.Count -and ($good | Measure-Object -Maximum).Maximum -gt ($bad | Measure-Object -Minimum).Minimum) { return "small package not clean at $($bad -join ', '), but clean at a greater length; $spread" }
  "small package clean up to $(if ($good.Count) { ($good | Measure-Object -Maximum).Maximum } else { 0 }) characters, not clean from $(($bad | Measure-Object -Minimum).Minimum); $spread"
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

# A neutral text in the shape of a resource list, of exactly this length.
function Filler([int]$Length) {
  $list = [Text.StringBuilder]::new('{"bundle":{"resources":{'); $i = 0
  while ($list.Length -lt $Length) { [void]$list.Append("`"../neutral/package-$('{0:d4}' -f $i)`":`"node_modules/neutral-$('{0:d4}' -f $i)`","); $i++ }
  $list.ToString(0, $Length)
}
# Which of these lengths a program can give itself, as the Tauri CLI does with TAURI_CONFIG before it starts light. Read back in this process.
$facts.canBeSet = [ordered]@{}
foreach ($length in $lengths) {
  $facts.canBeSet["$length"] = try { [Environment]::SetEnvironmentVariable('NEUTRAL_LENGTH', (Filler $length)); [Environment]::GetEnvironmentVariable('NEUTRAL_LENGTH').Length -eq $length } catch { $false }
  [Environment]::SetEnvironmentVariable('NEUTRAL_LENGTH', $null)
}
$greatest = @($lengths | Where-Object { $facts.canBeSet["$_"] })[-1]
# Gives a program the environment tauri-bundler 2.11.1 leaves: SYSTEMROOT, TMP, TEMP and TAURI*. Of the last there is none here ('none'),
# TAURI_CONFIG with a neutral text of the given length ('one of N'), or 32 variables of 1000 characters each ('spread').
function Surround([Diagnostics.ProcessStartInfo]$Info, [string]$Around) {
  $kept = @{}; foreach ($name in @($Info.Environment.Keys)) { $upper = $name.ToUpperInvariant(); if ($upper -in 'SYSTEMROOT', 'TMP', 'TEMP' -or $upper.StartsWith('TAURI')) { $kept[$upper] = $Info.Environment[$name] } }
  $Info.Environment.Clear(); foreach ($name in $kept.Keys) { $Info.Environment[$name] = $kept[$name] }
  if ((@($Info.Environment.Keys | Sort-Object) -join ', ') -ne 'SYSTEMROOT, TEMP, TMP') { return $false }
  if ($Around -match '^one of (\d+)$') { $Info.Environment['TAURI_CONFIG'] = Filler ([int]$Matches[1]) }
  elseif ($Around -eq 'spread') { foreach ($i in 1..32) { $Info.Environment["TAURI_NEUTRAL_$i"] = Filler 1000 } }
  elseif ($Around -eq 'halves') { foreach ($i in 1..2) { $Info.Environment["TAURI_NEUTRAL_$i"] = Filler 16000 } }   # only for the witness's own control
  elseif ($Around -ne 'none') { throw 'unknown environment' }
  $true
}
# A witness for the way there: a 32-bit program of the .NET Framework, as light is, started with the same environment, lists the names in TAURI* with
# the length of each. It shows what a program started this way can find, not what light reads.
function Arrived([string]$Around) {
  $info = [Diagnostics.ProcessStartInfo]::new("$env:SystemRoot\SysWOW64\WindowsPowerShell\v1.0\powershell.exe"); $info.UseShellExecute = $false; $info.RedirectStandardOutput = $true; $info.RedirectStandardError = $true
  foreach ($one in '-NoProfile', '-NonInteractive', '-Command', '$f = foreach ($e in [Environment]::GetEnvironmentVariables().GetEnumerator()) { if ($e.Key -like "TAURI*") { "$($e.Key)=$($e.Value.Length)" } }; [Console]::Write("$([IntPtr]::Size * 8) $($f -join ",")")') { $info.ArgumentList.Add($one) }
  if (-not (Surround $info $Around)) { return 'wrong environment' }
  try { $child = [Diagnostics.Process]::Start($info) } catch { return 'could not be started' }
  $out = $child.StandardOutput.ReadToEndAsync(); $err = $child.StandardError.ReadToEndAsync()   # the second is read and dropped
  if (-not $child.WaitForExit(60000)) { $child.Kill($true); $child.WaitForExit(); return 'did not end' }
  if (-not [Threading.Tasks.Task]::WaitAll(@($out, $err), 30000)) { return 'text not readable' }
  if ($child.ExitCode -ne 0 -or $out.Result.Length -gt 2000 -or $out.Result -notmatch '^32 ((TAURI_[A-Z0-9_]+=\d+(,|$))*)$') { return 'no usable answer' }
  @($Matches[1] -split ',' | Where-Object { $_ } | Sort-Object) -join ','
}
# Names and lengths that have to arrive.
function Asked([string]$Around) {
  if ($Around -eq 'none') { '' } elseif ($Around -eq 'spread') { @(1..32 | ForEach-Object { "TAURI_NEUTRAL_$_=1000" } | Sort-Object) -join ',' } else { "TAURI_CONFIG=$($Around -replace '\D')" }
}
# Runs one program of WiX in such an environment.
# Its text never leaves this function, only numbers and names of rules.
function Tool([string]$Tool, [string]$Package, [string]$Around, [string[]]$With, [string]$Folder, [string]$Output, [string]$Label = $Tool) {
  $limit = [Math]::Min($longest, $lastStart - (Now))
  $run = [ordered]@{ number = $runs.Count + 1; tool = $Label; package = $Package; environment = $Around; start = Now; end = Now; kind = 'not started'; serviceBefore = State }
  $runs.Add($run)
  if ($limit -lt 60) { $wrong.Add("run $($run.number) was not started: no time left"); return $run }
  $info = [Diagnostics.ProcessStartInfo]::new((Join-Path $wix "$Tool.exe"))
  $info.UseShellExecute = $false; $info.RedirectStandardOutput = $true; $info.RedirectStandardError = $true; $info.WorkingDirectory = $Folder
  foreach ($one in $With) { $info.ArgumentList.Add($one) }
  if (-not (Surround $info $Around)) { $wrong.Add("run $($run.number): the emptied environment is not the expected one"); return $run }
  $run.variables = $info.Environment.Count
  if ($Output -and (Test-Path $Output)) { Remove-Item -LiteralPath $Output }
  $clock = [Diagnostics.Stopwatch]::StartNew(); $run.start = Now
  try { $process = [Diagnostics.Process]::Start($info) } catch { $run.kind = 'could not be started'; $run.end = Now; $wrong.Add("run $($run.number) could not be started"); return $run }
  $out = $process.StandardOutput.ReadToEndAsync(); $err = $process.StandardError.ReadToEndAsync()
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
  $run = Tool 'candle' $size 'none' (@($extensions) + '-arch', 'x64', (Join-Path $folder 'main.wxs'), "-dSourceDir=$main") $folder $object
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
# Before anything is compared: exactly the names and lengths asked for have to arrive. The same amount in another shape must not pass for them.
$facts.arrived = [ordered]@{}; $arrivedAsAsked = $true
foreach ($around in @('none') + @($lengths | ForEach-Object { "one of $_" }) + 'spread') {
  $got = Arrived $around; $same = $got -ceq (Asked $around); $facts.arrived[$around] = if ($same) { 'as asked' } elseif ($got -like 'TAURI*' -or $got -eq '') { 'other names or lengths' } else { $got }
  if (-not $same) { $arrivedAsAsked = $false; $wrong.Add("the environment '$around' did not arrive as asked: $($facts.arrived[$around])") }
}
$got = Arrived 'halves'; $facts.arrived.wrongShape = if ($got -ceq 'TAURI_NEUTRAL_1=16000,TAURI_NEUTRAL_2=16000' -and $got -cne (Asked 'spread') -and $got -cne (Asked 'one of 32000')) { 'told apart' } else { 'not told apart' }
if ($facts.arrived.wrongShape -ne 'told apart') { $arrivedAsAsked = $false; $wrong.Add('the witness does not tell 2 times 16,000 characters from 32 times 1,000 or once 32,000') }
# Station's case first, while the service still sleeps: the big package with the greatest length a program can give itself. Then the big one without.
if (-not $greatest) { $wrong.Add('no length could be set'); Done }
$null = Light 'big' "one of $greatest"; $null = Light 'big' 'none'
# The small package: every length twice, rising and then falling, and a run without a variable before and after each, so that a lasting fault shows.
$rising = @($lengths | ForEach-Object { "one of $_" }) + 'spread'; $falling = @($rising); [array]::Reverse($falling)
$null = Light 'small' 'none'; foreach ($around in $rising + $falling) { $null = Light 'small' $around; $null = Light 'small' 'none' }

# The control: refused for exactly these two rules, by both programs in both environments. Anything else says that a clean check proves nothing.
function Control($Run) { if ($Run.kind -ne 'rules broken' -or $Run.exit -eq 0 -or ($Run.rulesBroken -join '+') -ne 'ICE38+ICE64') { $wrong.Add("control $($Run.number) ($($Run.tool), $($Run.environment)) did not fail for ICE38 and ICE64: $($Run.kind)") } }
Control (Light 'invalid' 'none')
# Also with the greatest length at which light called the small package clean: there it still has to notice a broken one.
$clean = @($lengths | Where-Object { @(Kinds 'light' 'small' "one of $_" | Where-Object { $_ -ne 'clean' }).Count -eq 0 })
if ($clean.Count) { Control (Light 'invalid' "one of $($clean[-1])") }
# The other way: the package first, without a check, then Smoke's default validation of the finished file in a process of its own.
foreach ($size in 'invalid', 'small') {
  $built = Light $size 'none' -Unchecked; $package = Join-Path $work "unchecked-$size.msi"
  if ($built.kind -ne 'clean') { $wrong.Add("no finished $size package for the separate check: $($built.kind)"); continue }
  $first = (Get-FileHash $package).Hash
  foreach ($around in $(if ($size -eq 'invalid') { 'none' } else { 'none', "one of $greatest" })) {
    $before = (Get-FileHash $package).Hash
    $run = Tool 'smoke' $size $around @($package) $work ''
    $run.samePackage = $before -eq $first -and (Get-FileHash $package).Hash -eq $first
    if (-not $run.samePackage) { $wrong.Add("the $size package was not the same before and after run $($run.number)") }
    if ($size -eq 'invalid') { Control $run }
  }
}
$after = Inventory
$facts.contentsChanged = @($inventory.Keys | Where-Object { $after[$_] -ne $inventory[$_] }).Count + @($after.Keys | Where-Object { -not $inventory.ContainsKey($_) }).Count
if ($facts.contentsChanged) { $wrong.Add("$($facts.contentsChanged) of the packed files changed during the runs") }
Done
