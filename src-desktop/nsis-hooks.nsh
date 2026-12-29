; Station NSIS installer hooks (station#3379).
;
; The stock uninstaller emits a per-file `Delete` for every file in the build
; it was generated from, then `RMDir` (no /r) on the directories. That removes
; a clean install of the SAME build, but it can only name files that build
; contains: anything whose path changed between versions is never named again,
; survives the uninstall, and leaves its directory non-empty so the `RMDir`
; fails too. Because install also overlays rather than replaces, those orphans
; accumulate. Measured on a real host: an upgraded tree held 62,656 files
; against 34,844 for a clean install of the identical build, and uninstalling
; it exited 0 while leaving 27,812 files behind — exactly the difference.
;
; That matters beyond disk. Node resolves from `node_modules`, so a file
; deleted between versions stays resolvable after an upgrade, and the shipped
; build is not the tree that runs.
;
; Resource cleanup operates only on $INSTDIR. NSIS derives $INSTDIR from the location
; of uninstall.exe, so it is always the directory this app was installed into.
; Station's shared user root is STATION_ROOT (%USERPROFILE%\.station by
; default); STATION_HOME is one channel runtime leaf beneath it. Neither lives
; here, and the packaged runtime treats $INSTDIR as read-only.

!include "${__FILEDIR__}\..\dist-desktop-wix-resources\installer-path-budget.nsh"

; Opens the app the way the bundler's template does after a successful update.
!ifmacrondef StationRunApp
!macro StationRunApp arguments
  nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" "${arguments}"
!macroend
!endif

; Opens the app again when this installer was started by its updater, which ends
; the app first and passes /R to have it back, and its arguments in /ARGS. It
; only tries: nothing here can tell whether the app opened.
!macro StationStartAgain
  ClearErrors
  ${GetOptions} $InstallerArgs "/R" $0
  ${IfNot} ${Errors}
    ${GetOptions} $InstallerArgs "/ARGS" $0
    !insertmacro StationRunApp "$0"
  ${EndIf}
!macroend

; The open files of the two programs. While one is open for writing, Windows
; starts no program from it. Beside each, the attributes to give back.
Var StationHeldApp
Var StationAppAttributes
Var StationHeldServer
Var StationServerAttributes
; " Nothing was changed." for the messages, or empty when an attribute could not
; be given back.
Var StationUnchanged

; Opens this program for writing and keeps it open. Jumps to `runs` when Windows
; refuses because the program runs, and to `denied` for any other reason. A
; read-only file can't be opened so, but it can be replaced; it is read-only
; again as soon as the installer lets go of it (StationRelease).
!macro StationHold program held attributes runs denied
  StrCpy ${held} ""
  StrCpy ${attributes} ""
  ${If} ${FileExists} "$INSTDIR\${program}"
    System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\${program}") i .r0'
    ${If} $0 != -1
      StrCpy ${attributes} $0
      IntOp $0 $0 & 1
      ${If} $0 = 1
        IntOp $0 ${attributes} ^ 1
        System::Call 'kernel32::SetFileAttributesW(w "$INSTDIR\${program}", i r0) i .r0'
        ${If} $0 = 0
          StrCpy ${attributes} ""
        ${EndIf}
      ${Else}
        StrCpy ${attributes} ""
      ${EndIf}
    ${EndIf}
    ; GENERIC_READ|GENERIC_WRITE, others may only read, OPEN_EXISTING.
    System::Call 'kernel32::CreateFileW(w "$INSTDIR\${program}", i 0xC0000000, i 1, p 0, i 3, i 0x80, p 0) p .r0 ?e'
    StrCpy ${held} $0
    Pop $0
    ${If} ${held} = -1
      StrCpy ${held} ""
      !insertmacro StationRelease "${program}" ${held} ${attributes}
      ; ERROR_SHARING_VIOLATION
      IntCmp $0 32 ${runs} ${denied} ${denied}
    ${EndIf}
  ${EndIf}
!macroend

!macro StationRelease program held attributes
  ${If} ${held} != ""
    FileClose ${held}
    StrCpy ${held} ""
  ${EndIf}
  ${If} ${attributes} != ""
    System::Call 'kernel32::SetFileAttributesW(w "$INSTDIR\${program}", i ${attributes}) i .s'
    Pop ${held}
    ${If} ${held} = 0
      StrCpy $StationUnchanged ""
    ${EndIf}
    StrCpy ${held} ""
    StrCpy ${attributes} ""
  ${EndIf}
!macroend

!macro StationReleasePrograms
  !insertmacro StationRelease "${MAINBINARYNAME}.exe" $StationHeldApp $StationAppAttributes
  !insertmacro StationRelease "station-node.exe" $StationHeldServer $StationServerAttributes
!macroend

; Station's own server runs from station-node.exe and can outlive the app by up
; to 35 seconds. Windows does not let a running program be replaced, so wait
; for it here, while the installation is still whole. The app is looked at as
; well: somebody may open it again while the message below stands. Neither is
; ended here, because it may be finishing work.
; When this is through, both programs are held, so that neither starts while the
; old folders go. StationReleasePrograms must follow.
!macro StationWaitForServer
  Push $0
  Push $1
  StrCpy $StationUnchanged " Nothing was changed."
  station_server_wait:
  StrCpy $1 0
  station_server_look:
  ; The app first: its server runs along with it.
  !insertmacro StationHold "${MAINBINARYNAME}.exe" $StationHeldApp $StationAppAttributes station_app_runs station_files_denied
  !insertmacro StationHold "station-node.exe" $StationHeldServer $StationServerAttributes station_server_runs station_files_denied
  Goto station_server_gone
  station_app_runs:
  ; It may just be closing, so give it 5 seconds. An open app never goes away
  ; by waiting.
  IntCmp $1 10 station_app_open 0 station_app_open
  station_server_runs:
  !insertmacro StationReleasePrograms
  StrCmp $1 0 0 +2
  DetailPrint "Waiting for Station to close..."
  IntCmp $1 80 station_server_stays
  Sleep 500
  IntOp $1 $1 + 1
  Goto station_server_look
  station_server_stays:
  MessageBox MB_ICONEXCLAMATION|MB_RETRYCANCEL "Station is still finishing its work. Wait a moment, then press Retry.$StationUnchanged" /SD IDCANCEL IDRETRY station_server_wait
  Goto station_start_again
  station_files_denied:
  !insertmacro StationReleasePrograms
  MessageBox MB_ICONEXCLAMATION|MB_RETRYCANCEL "Windows couldn't replace Station's files. Check that you can write to $INSTDIR, then choose Retry." /SD IDCANCEL IDRETRY station_server_wait
  station_start_again:
  !insertmacro StationStartAgain
  Goto station_server_cancelled
  station_app_open:
  ; It is open already, so there is nothing to start again.
  MessageBox MB_ICONEXCLAMATION|MB_RETRYCANCEL "Station is open again. Close it, then press Retry.$StationUnchanged" /SD IDCANCEL IDRETRY station_server_wait
  station_server_cancelled:
  SetErrorLevel 5
  Quit
  station_server_gone:
  Pop $1
  Pop $0
!macroend

!macro NSIS_HOOK_PREINSTALL
  !ifdef STATION_RUNTIME_KIB
    !define /redef /math ESTIMATEDSIZE ${ESTIMATEDSIZE} + ${STATION_RUNTIME_KIB}
  !endif
  Push $0
  StrLen $0 "$INSTDIR"
  ${If} $0 > ${STATION_WINDOWS_MAX_INSTALL_ROOT}
    Pop $0
    MessageBox MB_ICONSTOP|MB_OK "The installation folder is too long. Choose a shorter folder (at most ${STATION_WINDOWS_MAX_INSTALL_ROOT} characters), such as C:\Station, to keep Station's runtime files within Windows path limits. Runtime extraction has been stopped." /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  Pop $0

  Push $0
  Push $1
  Push $2
  System::Call 'kernel32::GetDiskFreeSpaceExW(w "$INSTDIR", *l .r0, p 0, p 0) i .r1'
  ${If} $1 = 0
    MessageBox MB_ICONSTOP|MB_OK "Station could not check free disk space in the installation folder. No runtime files were changed. Check that the drive is available and try again." /SD IDOK
    SetErrorLevel 3
    Quit
  ${EndIf}
  System::Int64Op $0 / 1024
  Pop $0
  System::Int64Op ${ESTIMATEDSIZE} + 524288
  Pop $2
  System::Int64Op $0 < $2
  Pop $1
  ${If} $1 = 1
    MessageBox MB_ICONSTOP|MB_OK "Station needs $2 KiB free on the installation drive (including 512 MiB of working space); only $0 KiB is available. Free disk space and retry the update. No runtime files were changed." /SD IDOK
    SetErrorLevel 3
    Quit
  ${EndIf}
  Pop $2
  Pop $1
  Pop $0

  ; Ask before destroying anything. The template's own running-app check runs
  ; AFTER this hook, so without this the resource directories would already be
  ; gone by the time the user is asked whether Station may be closed — and
  ; cancelling would leave a gutted install behind. Files held open by a live
  ; sidecar (node-pty, esbuild) also fail to delete, so the copy that follows
  ; would overwrite an inconsistent tree.
  !insertmacro CheckIfAppIsRunning "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  !insertmacro StationWaitForServer

  ; Clear the directory resources so this install replaces the previous build
  ; instead of merging with it. Each is fully re-created by the copy that
  ; follows. Keep this list in step with `bundle.resources` in
  ; tauri.windows.conf.json — a resource directory that is renamed or dropped
  ; stops being cleared here and accumulates until the next uninstall.
  !ifndef STATION_RUNTIME_SHA256
  RMDir /r "$INSTDIR\node_modules"
  !endif
  RMDir /r "$INSTDIR\dist-server"
  RMDir /r "$INSTDIR\schemas"
  RMDir /r "$INSTDIR\examples"
  ; The template checks for a running app and replaces both programs next, so
  ; they can't stay held. An app opened in this moment is left to that check.
  !insertmacro StationReleasePrograms
!macroend

!ifdef STATION_RUNTIME_SHA256
!macro NSIS_HOOK_POSTINSTALL
  ; Verify with this installer's Node and checker. Never trust a writable
  ; version marker or load JavaScript from the installed dependency tree.
  IfFileExists "$INSTDIR\node_modules\*.*" 0 station_runtime_copy
  ; A changed build digest lets us skip an unnecessary file scan. A matching
  ; marker alone is never enough to accept a previous tree.
  ClearErrors
  FileOpen $0 "$INSTDIR\.station-runtime-sha256" r
  IfErrors station_runtime_replace
  FileRead $0 $1
  FileClose $0
  StrCmp $1 "${STATION_RUNTIME_SHA256}" 0 station_runtime_replace
  InitPluginsDir
  File "/oname=$PLUGINSDIR\station-check.cjs" "${STATION_RUNTIME_CHECK}"
  System::Call 'kernel32::SetEnvironmentVariableW(w "NODE_OPTIONS", p 0)'
  nsExec::Exec '"$INSTDIR\station-node.exe" "$PLUGINSDIR\station-check.cjs" "$INSTDIR\node_modules" "${STATION_RUNTIME_SHA256}"'
  Pop $0
  StrCmp $0 "0" station_runtime_done
  station_runtime_replace:
  RMDir /r "$INSTDIR\node_modules"
  IfFileExists "$INSTDIR\node_modules\*.*" 0 station_runtime_copy
  MessageBox MB_ICONSTOP|MB_OK "Station could not replace the previous runtime. Close Station and retry the update." /SD IDOK
  SetErrorLevel 4
  Quit
  station_runtime_copy:
  !insertmacro StationInstallRuntime
  FileOpen $0 "$INSTDIR\.station-runtime-sha256" w
  FileWrite $0 "${STATION_RUNTIME_SHA256}"
  FileClose $0
  station_runtime_done:
!macroend
!endif

!macro NSIS_HOOK_POSTUNINSTALL
  ; The template has already deleted every file the current build names.
  ; Anything still here belongs to a build that no longer exists, so
  ; uninstalling must take it — otherwise "uninstalled" leaves most of the
  ; application on disk.
  ;
  ; Accepted trade, stated deliberately: this removes $INSTDIR wholesale, so a
  ; user who installed into a directory they also keep other files in loses
  ; those too. That is standard NSIS practice and is what makes the residual
  ; provably zero; the alternative — recursing only into the three resource
  ; directories — would spare foreign files but silently keep orphans from any
  ; resource directory added later without updating these hooks.
  RMDir /r "$INSTDIR"
!macroend
