; H1BOT NSIS additions (K1).
;
; electron-builder already writes the `h1bot://` handler from the `protocols`
; entry in electron-builder.config.ts. These macros rewrite it to point at the
; freshly installed copy so an older dev/beta install cannot keep the scheme
; after a prod install, and remove it on uninstall. No secret and no user data
; is touched; app data is intentionally kept on uninstall.

!macro customInstall
  DeleteRegKey HKCU "Software\Classes\h1bot"
  WriteRegStr HKCU "Software\Classes\h1bot" "" "URL:H1BOT"
  WriteRegStr HKCU "Software\Classes\h1bot" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\h1bot\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr HKCU "Software\Classes\h1bot\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\h1bot"
!macroend
