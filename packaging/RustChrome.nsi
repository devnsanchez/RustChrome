Unicode true
RequestExecutionLevel user
ManifestDPIAware true
ManifestSupportedOS all
Name "RustChrome"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\RustChrome"
BrandingText "RustChrome ${VERSION}    •    Windows x64"
CRCCheck force
!ifdef FAST
  SetCompressor zlib
!else
  SetCompressor /SOLID lzma
  SetCompressorDictSize 32
!endif
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "RustChrome"
VIAddVersionKey "CompanyName" "RustChrome"
VIAddVersionKey "FileDescription" "Installation de RustChrome"
VIAddVersionKey "FileVersion" "${VERSION}.0"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "RustChrome"

!include "MUI2.nsh"
!include "WinVer.nsh"
!include "x64.nsh"
!include "LogicLib.nsh"
!include "WordFunc.nsh"
!define APPKEY "Software\Clients\StartMenuInternet\RustChrome"
!define LEGACYAPP "Software\Clients\StartMenuInternet\Sillage"
!define LEGACYDIR "$LOCALAPPDATA\Programs\Sillage"
!define RUNKEY "Software\Microsoft\Windows\CurrentVersion\Run"
; The uninstall key and ProgIDs are stable IDs, including across a rename.
!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Sillage"
!define HOSTKEY "Software\Chromium\NativeMessagingHosts\fr.sillage.browser"
!define HTMLID "SillageHTML"
!define URLID "SillageURL"
!define PDFID "SillagePDF"

!ifdef APP_ICON
  !define MUI_ICON "${APP_ICON}"
  !define MUI_UNICON "${APP_ICON}"
!endif
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Bienvenue dans RustChrome"
!define MUI_WELCOMEPAGE_TEXT "Ce navigateur sera installé uniquement pour votre compte Windows.$\r$\n$\r$\nQuittez le navigateur, y compris dans la zone de notification, avant de continuer. Votre navigateur par défaut restera inchangé."
!insertmacro MUI_PAGE_WELCOME
!define MUI_COMPONENTSPAGE_NODESC
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\RustChrome.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Ouvrir RustChrome"
!insertmacro MUI_PAGE_FINISH
!define MUI_WELCOMEPAGE_TEXT "Les fichiers du programme seront retirés. Vos profils, favoris et autres données personnelles resteront sur cet ordinateur."
!insertmacro MUI_UNPAGE_WELCOME
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH
!insertmacro MUI_LANGUAGE "French"

!macro CHECK_CLOSED RELATIVE
  ${If} ${FileExists} "$INSTDIR\${RELATIVE}"
    ; Never terminate the browser. Ask for write access without actually modifying it.
    System::Call 'kernel32::CreateFileW(w "$INSTDIR\${RELATIVE}", i 0x40000000, i 7, p 0, i 3, i 128, p 0) p.r1'
    ${If} $1 == -1
      MessageBox MB_ICONEXCLAMATION|MB_OK "Quittez le navigateur, y compris dans la zone de notification, puis relancez cette opération." /SD IDOK
      SetErrorLevel 32
      Abort
    ${EndIf}
    System::Call 'kernel32::CloseHandle(p r1)'
  ${EndIf}
!macroend

!macro CHECK_BINARIES
  !insertmacro CHECK_CLOSED "RustChrome.exe"
  !insertmacro CHECK_CLOSED "engine\Chrome-bin\RustChrome.exe"
  !insertmacro CHECK_CLOSED "engine\Fjord\Chrome-bin\RustChrome.exe"
  !insertmacro CHECK_CLOSED "engine\Fjord\Chrome-bin\chrome_proxy.exe"
  !insertmacro CHECK_CLOSED "RustChromeUpdate.exe"
  !insertmacro CHECK_CLOSED "engine\Chrome-bin\chrome_proxy.exe"
  ${If} $INSTDIR == "${LEGACYDIR}"
    !insertmacro CHECK_CLOSED "Sillage.exe"
    !insertmacro CHECK_CLOSED "engine\Chrome-bin\chrome.exe"
    !insertmacro CHECK_CLOSED "SillageUpdate.exe"
  ${EndIf}
!macroend

!macro REGISTER_TYPE PROGID LABEL
  WriteRegStr HKCU "Software\Classes\${PROGID}" "" "${LABEL}"
  WriteRegStr HKCU "Software\Classes\${PROGID}\DefaultIcon" "" '"$INSTDIR\RustChrome.exe",0'
  WriteRegStr HKCU "Software\Classes\${PROGID}\shell\open\command" "" '"$INSTDIR\RustChrome.exe" "%1"'
!macroend

Section "Navigateur RustChrome" Browser
  SectionIn RO
  ; Recheck after the interactive component selection, just before writing.
  !insertmacro CHECK_BINARIES
  SetOverwrite on
  !include ".cache\install-files.nsh"
  SetOutPath "$INSTDIR"
  ; Same two installation-file capabilities as Chromium's
  ; chrome/installer/setup/configure_app_container_sandbox.cc. Only the
  ; engine binaries and resources need read/execute access. Never grant
  ; access to the profile, or turn off the sandbox to work around an ACL.
  nsExec::ExecToStack '"$SYSDIR\icacls.exe" "$INSTDIR\engine" /grant "*S-1-15-3-1024-3424233489-972189580-2057154623-747635277-1604371224-316187997-3786583170-1043257646:(OI)(CI)(RX)" "*S-1-15-3-1024-2302894289-466761758-1166120688-1039016420-2430351297-4240214049-4028510897-3317428798:(OI)(CI)(RX)" /L /Q'
  Pop $0
  Pop $1
  ${If} $0 != 0
    SetErrorLevel 5
    Abort "Impossible de préparer le bac à sable du moteur. Vérifiez les droits du dossier de RustChrome."
  ${EndIf}
  ; Both original and renamed install folders may contain the older icon.
  ${If} ${FileExists} "$INSTDIR\extension\RustChrome.ico"
    Delete "$INSTDIR\extension\sillage.ico"
  ${EndIf}
  ${If} $INSTDIR == "${LEGACYDIR}"
    ; Only migrate the standard Run command owned by this installation.
    ReadRegStr $0 HKCU "${RUNKEY}" "Sillage"
    ${If} $0 == '"$INSTDIR\Sillage.exe"'
      ReadRegStr $1 HKCU "${RUNKEY}" "RustChrome"
      ${If} $1 == ""
        WriteRegStr HKCU "${RUNKEY}" "RustChrome" '"$INSTDIR\RustChrome.exe"'
        ReadRegStr $1 HKCU "${RUNKEY}" "RustChrome"
      ${EndIf}
      ${If} $1 == '"$INSTDIR\RustChrome.exe"'
        DeleteRegValue HKCU "${RUNKEY}" "Sillage"
      ${EndIf}
    ${EndIf}
    Delete "$INSTDIR\SillageUpdate.exe"
    Delete "$INSTDIR\Sillage.exe"
    Delete "$INSTDIR\engine\Chrome-bin\chrome.exe"
    ; The same third-party notice is now shipped as engine.txt.
    ${If} ${FileExists} "$INSTDIR\extension\licenses\engine.txt"
      Delete "$INSTDIR\extension\licenses\chromium.txt"
    ${EndIf}
    ${If} ${FileExists} "$INSTDIR\Sillage.exe"
    ${OrIf} ${FileExists} "$INSTDIR\SillageUpdate.exe"
    ${OrIf} ${FileExists} "$INSTDIR\engine\Chrome-bin\chrome.exe"
      SetErrorLevel 32
      Abort "Quittez le navigateur puis relancez cette mise à jour."
    ${EndIf}
    Delete "$SMPROGRAMS\Sillage.lnk"
    Delete "$DESKTOP\Sillage.lnk"
    ReadRegStr $0 HKCU "Software\RegisteredApplications" "Sillage"
    ${If} $0 == "${LEGACYAPP}\Capabilities"
      DeleteRegValue HKCU "Software\RegisteredApplications" "Sillage"
      DeleteRegKey HKCU "${LEGACYAPP}"
    ${EndIf}
  ${EndIf}
  !ifdef UPDATE_ENABLED
    WriteRegDWORD HKCU "${UNKEY}" "ManagedUpdater" 1
  !else
    ; A previous signed-update build may have installed the helper. Retire that
    ; channel when replacing it with a build without an update URL.
    ReadRegDWORD $0 HKCU "${UNKEY}" "ManagedUpdater"
    ${If} $0 == 1
      Delete "$INSTDIR\RustChromeUpdate.exe"
      ${If} ${FileExists} "$INSTDIR\RustChromeUpdate.exe"
        Abort "L’ancien programme de mise à jour est encore actif. Relancez l’installation."
      ${EndIf}
    ${EndIf}
    WriteRegDWORD HKCU "${UNKEY}" "ManagedUpdater" 0
  !endif
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\RustChrome.lnk" "$INSTDIR\RustChrome.exe"

  WriteRegStr HKCU "${UNKEY}" "DisplayName" "RustChrome"
  WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNKEY}" "Publisher" "RustChrome"
  WriteRegStr HKCU "${UNKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNKEY}" "DisplayIcon" '"$INSTDIR\RustChrome.exe",0'
  WriteRegStr HKCU "${UNKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNKEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNKEY}" "EstimatedSize" ${KIB}
  WriteRegDWORD HKCU "${UNKEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${UNKEY}" "NoModify" 1

  ; Advertise capabilities. Windows and the user choose the default application.
  !insertmacro REGISTER_TYPE "${HTMLID}" "Document HTML RustChrome"
  !insertmacro REGISTER_TYPE "${PDFID}" "Document PDF RustChrome"
  !insertmacro REGISTER_TYPE "${URLID}" "Adresse web RustChrome"
  WriteRegStr HKCU "Software\Classes\${URLID}" "URL Protocol" ""
  WriteRegStr HKCU "${APPKEY}" "" "RustChrome"
  WriteRegStr HKCU "${APPKEY}\DefaultIcon" "" '"$INSTDIR\RustChrome.exe",0'
  WriteRegStr HKCU "${APPKEY}\shell\open\command" "" '"$INSTDIR\RustChrome.exe"'
  WriteRegStr HKCU "${APPKEY}\Capabilities" "ApplicationName" "RustChrome"
  WriteRegStr HKCU "${APPKEY}\Capabilities" "ApplicationDescription" "Navigateur web RustChrome pour Windows"
  WriteRegStr HKCU "${APPKEY}\Capabilities" "ApplicationIcon" '"$INSTDIR\RustChrome.exe",0'
  WriteRegStr HKCU "${APPKEY}\Capabilities\Startmenu" "StartMenuInternet" "RustChrome"
  WriteRegStr HKCU "${APPKEY}\Capabilities\URLAssociations" "http" "${URLID}"
  WriteRegStr HKCU "${APPKEY}\Capabilities\URLAssociations" "https" "${URLID}"
  WriteRegStr HKCU "${APPKEY}\Capabilities\FileAssociations" ".htm" "${HTMLID}"
  WriteRegStr HKCU "${APPKEY}\Capabilities\FileAssociations" ".html" "${HTMLID}"
  WriteRegStr HKCU "${APPKEY}\Capabilities\FileAssociations" ".mht" "${HTMLID}"
  WriteRegStr HKCU "${APPKEY}\Capabilities\FileAssociations" ".mhtml" "${HTMLID}"
  WriteRegStr HKCU "${APPKEY}\Capabilities\FileAssociations" ".pdf" "${PDFID}"
  WriteRegStr HKCU "Software\RegisteredApplications" "RustChrome" "${APPKEY}\Capabilities"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
SectionEnd

Section "Créer un raccourci sur le bureau" Desktop
  CreateShortcut "$DESKTOP\RustChrome.lnk" "$INSTDIR\RustChrome.exe"
SectionEnd

Function .onInit
  ${IfNot} ${AtLeastWin10}
  ${OrIfNot} ${IsNativeAMD64}
    MessageBox MB_ICONSTOP|MB_OK "RustChrome nécessite Windows 10 ou 11 sur un PC x64." /SD IDOK
    Abort
  ${EndIf}
  SetShellVarContext current
  SetRegView 64
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\RustChrome"
  ; Preserve the installed extension path and any local configuration. Only
  ; accept the two fixed per-user paths, never a free-form registry path.
  ReadRegStr $0 HKCU "${UNKEY}" "InstallLocation"
  ${If} $0 == "${LEGACYDIR}"
    StrCpy $INSTDIR "${LEGACYDIR}"
  ${ElseIf} $0 != ""
  ${AndIf} $0 != $INSTDIR
    MessageBox MB_ICONSTOP|MB_OK "Impossible de vérifier le dossier d’installation de RustChrome." /SD IDOK
    Abort
  ${EndIf}
  ReadRegStr $0 HKCU "${UNKEY}" "DisplayVersion"
  ${If} $0 != ""
    ${VersionCompare} "$0" "${VERSION}" $2
    ${If} $2 == 1
      MessageBox MB_ICONSTOP|MB_OK "Une version plus récente de RustChrome est déjà installée." /SD IDOK
      SetErrorLevel 1638
      Abort
    ${EndIf}
  ${EndIf}
  !insertmacro CHECK_BINARIES

  ${If} ${FileExists} "$INSTDIR\RustChrome.exe"
  ${OrIf} ${FileExists} "$INSTDIR\Sillage.exe"
    ${IfNot} ${FileExists} "$DESKTOP\RustChrome.lnk"
    ${AndIfNot} ${FileExists} "$DESKTOP\Sillage.lnk"
      !insertmacro UnselectSection ${Desktop}
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.onInit
  SetShellVarContext current
  SetRegView 64
  ReadRegStr $0 HKCU "${UNKEY}" "InstallLocation"
  ${If} $INSTDIR != "$LOCALAPPDATA\Programs\RustChrome"
  ${AndIf} $INSTDIR != "${LEGACYDIR}"
    Abort
  ${EndIf}
  ${If} $INSTDIR != $0
    MessageBox MB_ICONSTOP|MB_OK "Impossible de vérifier le dossier d’installation de RustChrome." /SD IDOK
    Abort
  ${EndIf}
  !insertmacro CHECK_BINARIES
FunctionEnd

Section "Uninstall"
  ReadRegStr $0 HKCU "${RUNKEY}" "RustChrome"
  ${If} $0 == '"$INSTDIR\RustChrome.exe"'
    DeleteRegValue HKCU "${RUNKEY}" "RustChrome"
  ${EndIf}
  ; A portable copy may have taken ownership of the native-messaging manifest.
  ReadRegStr $0 HKCU "${HOSTKEY}" ""
  ${If} $0 == "$LOCALAPPDATA\Sillage\native.json"
    StrCpy $3 "RustChrome"
    ${If} $INSTDIR == "${LEGACYDIR}"
      StrCpy $3 "Sillage"
    ${EndIf}
    nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command "try { $$p = Join-Path $$env:LOCALAPPDATA $\'Sillage\native.json$\'; $$h = Get-Content -Raw -Encoding UTF8 -LiteralPath $$p | ConvertFrom-Json; $$e = Join-Path $$env:LOCALAPPDATA $\'Programs\$3\RustChrome.exe$\'; if ($$h.name -eq $\'fr.sillage.browser$\' -and ($$h.path -eq $$e -or $$h.path -eq ($\'\\?\$\' + $$e))) { exit 0 } } catch {} exit 1"'
    Pop $1
    Pop $2
    ${If} $1 == 0
      DeleteRegValue HKCU "${HOSTKEY}" ""
      DeleteRegKey /ifempty HKCU "${HOSTKEY}"
      Delete "$LOCALAPPDATA\Sillage\native.json"
    ${EndIf}
  ${EndIf}
  DeleteRegValue HKCU "Software\RegisteredApplications" "RustChrome"
  DeleteRegKey HKCU "${APPKEY}"
  DeleteRegKey HKCU "Software\Classes\${HTMLID}"
  DeleteRegKey HKCU "Software\Classes\${PDFID}"
  DeleteRegKey HKCU "Software\Classes\${URLID}"
  DeleteRegKey HKCU "${UNKEY}"
  Delete "$SMPROGRAMS\RustChrome.lnk"
  Delete "$DESKTOP\RustChrome.lnk"
  ; Chromium creates this cache alongside the bundled color theme.
  Delete "$INSTDIR\fjord-theme\Cached Theme.pak"
  !include ".cache\uninstall-files.nsh"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
SectionEnd
