param([Parameter(Mandatory)][string]$File)
# Only reads: the service's state and which of the build's programs run, about every two seconds, until the file named .stop is there. A
# state shorter than that can be missed. A question to Windows that fails is written down as such; a line that cannot be written ends this
# with an error.
$ErrorActionPreference = 'Stop'
function Look {
  $service = try { "$((Get-Service msiserver).Status)" } catch { 'not readable' }
  $names = try { @(Get-Process | Where-Object { $_.ProcessName -in 'candle', 'light', 'makensis', 'msiexec' } | ForEach-Object { $_.ProcessName } | Sort-Object -Unique) -join '+' } catch { 'not readable' }
  Add-Content -LiteralPath $File -Value "$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds());$service;$names"
}
while (-not (Test-Path -LiteralPath "$File.stop")) { Look; Start-Sleep 2 }
Look
exit 0
