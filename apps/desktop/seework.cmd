@echo off
setlocal
rem Same data folder as the app, so finished chats appear in it
if not defined SEEWORK_DATA_DIR set "SEEWORK_DATA_DIR=%APPDATA%\SeeWork\data"
set "ELECTRON_RUN_AS_NODE=1"
"%~dp0..\..\SeeWork.exe" "%~dp0..\runtime\seework-cli.mjs" %*
exit /b %ERRORLEVEL%
