@echo off
setlocal
rem Same data folder as the app, so finished chats appear in it
if not defined KECODE_DATA_DIR set "KECODE_DATA_DIR=%APPDATA%\Kecode\data"
set "ELECTRON_RUN_AS_NODE=1"
"%~dp0..\..\Kecode.exe" "%~dp0..\runtime\kecode-cli.mjs" %*
exit /b %ERRORLEVEL%
