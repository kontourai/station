# Can this machine make and install an .msi at all? A tiny package of one text file, no Station code. Disposable GitHub machine only.
# Red when anything on the way does not work, also when only the untouched machine fails; the facts are printed first either way.
# Says fixed words and numbers: the state of the Windows Installer service, WiX's error numbers and exit codes.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Only for a disposable GitHub machine' }
$work = Join-Path $env:RUNNER_TEMP 'msi-check'; New-Item -ItemType Directory -Force $work | Out-Null; Set-Location $work
function Service {
  $service = Get-CimInstance Win32_Service -Filter "Name='msiserver'"
  if (-not $service) { return 'missing' }
  "$($service.State), start mode $($service.StartMode)"
}
$system = Get-CimInstance Win32_OperatingSystem
$wrong = [Collections.Generic.List[string]]::new()
function Done { $facts.wrong = @($wrong); $facts.serviceAtTheEnd = Service; $facts | ConvertTo-Json -Depth 5; exit [int]($wrong.Count -gt 0) }
$facts = [ordered]@{ system = $system.Caption; build = $system.Version; image = "$env:ImageOS $env:ImageVersion"; powershell = $PSVersionTable.PSVersion.ToString(); installerProgram = (Get-Item "$env:SystemRoot\System32\msiexec.exe").VersionInfo.ProductVersion; serviceBefore = Service; tries = @() }
$bin = if ($env:WIX) { Join-Path $env:WIX 'bin' } else { '' }
if (-not $bin -or -not (Test-Path (Join-Path $bin 'light.exe'))) { $facts.wix = 'not installed'; $wrong.Add('WiX is missing'); Done }
$facts.wix = (Get-Item (Join-Path $bin 'light.exe')).VersionInfo.FileVersion
'a test file' | Set-Content only.txt
@'
<?xml version="1.0" encoding="utf-8"?>
<Wix xmlns="http://schemas.microsoft.com/wix/2006/wi">
  <Product Id="*" Name="Trial check only" Language="1033" Version="1.0.0" Manufacturer="Test only" UpgradeCode="6f1d5c0e-6a0b-4a5b-9a52-7a3c1f6f2d11">
    <Package InstallerVersion="450" Compressed="yes" InstallScope="perMachine" />
    <MediaTemplate EmbedCab="yes" />
    <Directory Id="TARGETDIR" Name="SourceDir"><Directory Id="ProgramFilesFolder"><Directory Id="D" Name="Trial check only">
      <Component Id="C" Guid="0b0f3a52-6f0d-4c47-8b0c-3f0a5c1d9e21"><File Id="F" Source="only.txt" KeyPath="yes" /></Component>
    </Directory></Directory></Directory>
    <Feature Id="All" Level="1"><ComponentRef Id="C" /></Feature>
  </Product>
</Wix>
'@ | Set-Content check.wxs -Encoding utf8
& (Join-Path $bin 'candle.exe') -nologo check.wxs | Out-Null
$facts.candle = $LASTEXITCODE
if ($LASTEXITCODE -ne 0 -or -not (Test-Path check.wixobj)) { $wrong.Add('the package did not compile'); Done }
# WiX's own check of the finished package stays on, as in the build: that check is what failed there.
function MakeOnce([string]$When, [string]$Name) {
  $said = & (Join-Path $bin 'light.exe') -nologo -out "$Name.msi" check.wixobj 2>&1 | Out-String; $code = $LASTEXITCODE
  $facts.tries += [ordered]@{ when = $When; exit = $code; errors = @([regex]::Matches($said, 'LGHT\d{4}') | ForEach-Object { $_.Value } | Select-Object -Unique); serviceNotReached = $said -match 'Installer Service could not be accessed'; made = Test-Path "$Name.msi"; serviceAfter = Service }
  # Only a package that WiX itself has found good counts, not one that a failed check left behind.
  if ($code -eq 0 -and (Test-Path "$Name.msi")) { $script:good = (Resolve-Path "$Name.msi").Path } else { $wrong.Add("no good package $When") }
}
$good = $null
MakeOnce 'as the machine comes' 'first'
try { Start-Service msiserver -ErrorAction Stop; $facts.startWhenAsked = "started: $(Service)" } catch { $facts.startWhenAsked = "refused: $($_.Exception.GetBaseException().GetType().Name), $(Service)"; $wrong.Add('the service did not start when asked') }
MakeOnce 'after starting the service' 'second'
if (-not $good) { $facts.nextSteps = 'not tried'; $wrong.Add('no good package at all'); Done }
# Unpacking is what the release workflow does with its finished .msi. Each step needs the one before.
$installed = Join-Path ${env:ProgramFiles(x86)} 'Trial check only\only.txt'
foreach ($step in @(@('unpack', '/a'), @('install', '/i'), @('uninstall', '/x'))) {
  $more = if ($step[1] -eq '/a') { @("TARGETDIR=`"$work\unpacked`"") } else { @() }
  $run = Start-Process msiexec.exe -ArgumentList (@($step[1], "`"$good`"", '/qn', '/norestart') + $more) -PassThru; $null = $run.Handle
  if (-not $run.WaitForExit(120000)) { $facts[$step[0]] = 'did not end in 120 s, nothing after it was tried'; $wrong.Add("$($step[0]) did not end"); Done }
  $there = switch ($step[0]) { 'unpack' { [bool](Get-ChildItem "$work\unpacked" -Recurse -Filter only.txt -ErrorAction SilentlyContinue) } default { Test-Path -LiteralPath $installed } }
  $facts[$step[0]] = "ended with $($run.ExitCode), file $(if ($there) { 'there' } else { 'not there' })"
  if ($run.ExitCode -ne 0 -or $there -eq ($step[0] -eq 'uninstall')) { $wrong.Add("$($step[0]) did not do its work"); Done }
}
Done
