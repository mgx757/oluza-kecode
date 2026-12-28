# إضافات SeeWork على مثبّت electron-builder (nsis.include في prepare.cjs).
# التحديث من داخل التطبيق (--updated) يعرض نافذة التقدّم بس: كل الصفحات قبلها تنتخطى، ولما يخلص يفتح SeeWork ويقفل المثبّت لحاله.

# ينحط قبل صفحة التقدّم مباشرة
!macro customPageAfterChangeDir
  Function seeworkProgressShow
    ${if} ${isUpdated}
      ${if} $LANGUAGE == 1025
        !insertmacro MUI_HEADER_TEXT "يتحدّث SeeWork" "ياخذ ثلاث إلى أربع دقايق، ويفتح لحاله لما يخلص. لا تفتحه الحين."
      ${else}
        !insertmacro MUI_HEADER_TEXT "Updating SeeWork" "This takes three to four minutes. SeeWork opens by itself when it's done, so don't open it now."
      ${endIf}
    ${endIf}
  FunctionEnd
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW seeworkProgressShow
!macroend

# نفس الصفحة الأخيرة الأصلية (assistedInstaller.nsh)، وتنتخطى وقت التحديث
!macro customFinishPage
  Function StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endIf}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  Function seeworkFinishPre
    ${if} ${isUpdated}
      HideWindow
      Call StartApp
      Abort
    ${endIf}
  FunctionEnd

  !define MUI_PAGE_CUSTOMFUNCTION_PRE seeworkFinishPre
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !insertmacro MUI_PAGE_FINISH
!macroend
