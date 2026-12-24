; Removes what MK Downloader adds at run time. Electron names its login item
; after the app id (here com.mohamed.mkdownloader), and the app registers the
; mkdownloader: scheme itself. Skipped on an upgrade, which runs this macro
; through the old uninstaller; the new version keeps its login item.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${APP_ID}"
    DeleteRegKey HKCU "Software\Classes\mkdownloader"
  ${endIf}
!macroend
