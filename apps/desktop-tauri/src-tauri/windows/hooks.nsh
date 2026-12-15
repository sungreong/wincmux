!define WINCMUX_CORE_SOURCE "${__FILEDIR__}\..\binaries\wincmux-core-x86_64-pc-windows-msvc.exe"
!macro WinCMuxPrepare
  InitPluginsDir
  File /oname=$PLUGINSDIR\wincmux-core-setup.exe "${WINCMUX_CORE_SOURCE}"
  ExecWait '"$PLUGINSDIR\wincmux-core-setup.exe" --prepare-update' $0
  ${If} $0 != 0
    IfSilent +2
    MessageBox MB_OK|MB_ICONEXCLAMATION "실행 중인 터미널이 있거나 WinCMux를 안전하게 종료할 수 없습니다. 작업을 마친 뒤 다시 실행하세요."
    SetErrorLevel 1
    Abort
  ${EndIf}
!macroend
; NSIS indexes installation locations and uninstall entries by product name.
; Keep existing MCP clients pointing at the same server.cjs on upgrades.
!define WINCMUX_OLD_LOCATION "Software\manaflow\WinCMux Tauri"
!define WINCMUX_OLD_UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\WinCMux Tauri"
!define WINCMUX_SHCNE_UPDATEITEM 0x00002000
!define WINCMUX_SHCNF_PATHW 0x0005
!define MUI_CUSTOMFUNCTION_GUIINIT WinCMuxFindPreviousInstall
Var WinCMuxPreviousDir
Function WinCMuxFindPreviousInstall
  ReadRegStr $0 HKCU "${WINCMUX_OLD_LOCATION}" ""
  ReadRegStr $1 HKCU "${WINCMUX_OLD_UNINSTALL}" "MainBinaryName"
  ReadRegStr $2 HKCU "${WINCMUX_OLD_UNINSTALL}" "InstallLocation"
  ${If} $0 != ""
  ${AndIf} $1 == "wincmux-tauri.exe"
  ${AndIf} $2 == '"$0"'
  ${AndIf} ${FileExists} "$0\wincmux-tauri.exe"
    StrCpy $WinCMuxPreviousDir $0
    ReadRegStr $1 HKCU "Software\manaflow\WinCMux" ""
    ${If} $1 == ""
    ${AndIf} $INSTDIR == "$LOCALAPPDATA\WinCMux"
      StrCpy $INSTDIR $WinCMuxPreviousDir
    ${EndIf}
  ${EndIf}
FunctionEnd

!macro WinCMuxMigrateShortcut folder
  !insertmacro IsShortcutTarget "${folder}\WinCMux Tauri.lnk" "$INSTDIR\wincmux-tauri.exe"
  Pop $0
  ${If} $0 = 1
    ${IfNot} ${FileExists} "${folder}\WinCMux.lnk"
      Rename "${folder}\WinCMux Tauri.lnk" "${folder}\WinCMux.lnk"
    ${Else}
      !insertmacro IsShortcutTarget "${folder}\WinCMux.lnk" "$INSTDIR\wincmux-tauri.exe"
      Pop $0
      ${If} $0 = 1
        Delete "${folder}\WinCMux Tauri.lnk"
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro WinCMuxNotifyShellItem path
  ${If} ${FileExists} "${path}"
    System::Call 'SHELL32::SHChangeNotify(i ${WINCMUX_SHCNE_UPDATEITEM}, i ${WINCMUX_SHCNF_PATHW}, w "${path}", p 0)'
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  ${If} ${Silent}
    Call WinCMuxFindPreviousInstall
    SetOutPath "$INSTDIR"
  ${EndIf}
  !insertmacro WinCMuxPrepare
!macroend
!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro WinCMuxPrepare
!macroend
!macro NSIS_HOOK_POSTINSTALL
  ReadRegStr $0 HKCU "${UNINSTKEY}" "InstallLocation"
  ${If} $WinCMuxPreviousDir == $INSTDIR
  ${AndIf} $0 == '"$INSTDIR"'
    !insertmacro WinCMuxMigrateShortcut "$SMPROGRAMS"
    !insertmacro WinCMuxMigrateShortcut "$DESKTOP"
    DeleteRegKey HKCU "${WINCMUX_OLD_UNINSTALL}"
    DeleteRegValue HKCU "${WINCMUX_OLD_LOCATION}" ""
    DeleteRegKey /ifempty HKCU "${WINCMUX_OLD_LOCATION}"
  ${EndIf}
  WriteRegStr HKCU "Software\Classes\wincmux" "" "URL:WinCMux notification"
  WriteRegStr HKCU "Software\Classes\wincmux" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\wincmux\shell\open\command" "" '$\"$INSTDIR\wincmux-tauri.exe$\" --open-notification $\"%1$\"'
  !insertmacro WinCMuxNotifyShellItem "$INSTDIR\wincmux-tauri.exe"
  ${If} $AppStartMenuFolder == ""
    !insertmacro WinCMuxNotifyShellItem "$SMPROGRAMS\WinCMux.lnk"
  ${Else}
    !insertmacro WinCMuxNotifyShellItem "$SMPROGRAMS\$AppStartMenuFolder\WinCMux.lnk"
  ${EndIf}
  !insertmacro WinCMuxNotifyShellItem "$DESKTOP\WinCMux.lnk"
  ExecWait '"$PLUGINSDIR\wincmux-core-setup.exe" --cancel-update'
!macroend
!macro NSIS_HOOK_POSTUNINSTALL
  ReadRegStr $1 HKCU "Software\Classes\wincmux\shell\open\command" ""
  ${If} $1 == '$\"$INSTDIR\wincmux-tauri.exe$\" --open-notification $\"%1$\"'
    DeleteRegKey HKCU "Software\Classes\wincmux"
  ${EndIf}
  ExecWait '"$PLUGINSDIR\wincmux-core-setup.exe" --cancel-update'
!macroend

; MUI abort callbacks release a preparation lease immediately when the user cancels.
!define MUI_CUSTOMFUNCTION_ABORT WinCMuxCancel
!define MUI_CUSTOMFUNCTION_UNABORT un.WinCMuxCancel
Function WinCMuxCancel
  IfFileExists "$PLUGINSDIR\wincmux-core-setup.exe" 0 +2
  ExecWait '"$PLUGINSDIR\wincmux-core-setup.exe" --cancel-update'
FunctionEnd
Function un.WinCMuxCancel
  IfFileExists "$PLUGINSDIR\wincmux-core-setup.exe" 0 +2
  ExecWait '"$PLUGINSDIR\wincmux-core-setup.exe" --cancel-update'
FunctionEnd
