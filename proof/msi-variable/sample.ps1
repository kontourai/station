param([Parameter(Mandatory)][string]$File)
# Only reads: the installer service's state and process, and which of the programs run, about every two seconds, until the file named .stop
# is there. A state shorter than that can be missed. A question to Windows that fails is written down as such; a line that cannot be written
# ends this with an error.
$ErrorActionPreference = 'Stop'
function Look {
  $service = try { $one = Get-CimInstance Win32_Service -Filter "Name='msiserver'"; "$($one.State);$($one.ProcessId)" } catch { 'not readable;' }
  $names = try { @(Get-Process | Where-Object { $_.ProcessName -in 'candle', 'light', 'smoke', 'msiexec' } | ForEach-Object { $_.ProcessName } | Sort-Object -Unique) -join '+' } catch { 'not readable' }
  Add-Content -LiteralPath $File -Value "$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds());$service;$names"
}
while (-not (Test-Path -LiteralPath "$File.stop")) { Look; Start-Sleep 2 }
Look
exit 0
