@echo off
setlocal
set "FRAMILO_ELECTRON=%~dp0node_modules\electron\dist\electron.exe"
if not exist "%FRAMILO_ELECTRON%" (
  echo Framilo requires the project's existing Electron runtime.
  exit /b 1
)
start "" "%FRAMILO_ELECTRON%" "%~dp0." %*
