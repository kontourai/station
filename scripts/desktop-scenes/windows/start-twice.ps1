# The installed app starts on a fresh machine, signs in to its own Station,
# and does both again after it was ended the hard way, as when the computer
# goes off. The tray's Quit is not pressed here.
param([Parameter(Mandatory)][string]$Installer, [Parameter(Mandatory)][string]$Out)
. (Join-Path $PSScriptRoot 'helpers.ps1')

Step 'Install' { Install }
Step 'First start' { StartAndSignIn 'first-start' }
Step 'Close the window' {
  # Closing only hides Station: running work goes on.
  $open = @(StationWindows)
  if (-not $open.Count) { throw "Station's window is not there; a message may stand in its place." }
  foreach ($window in $open) { $window.Close() }
  Until 30 { @(StationWindows).Count -eq 0 } 'Hiding the window' | Out-Null
  Start-Sleep 3
  # Also when all is green: a picture shows what a check may get wrong.
  Picture 'window-closed'
  if (-not @(Apps).Count) { throw 'The app ended when its window was closed.' }
  if (-not (ServerAnswers)) { throw 'The server ended when the window was closed.' }
}
Step 'End Station' { StopOurs }
Step 'Second start' { StartAndSignIn 'second-start' }
Finish
