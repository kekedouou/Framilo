@echo off
setlocal
chcp 65001 >nul
set "ELECTRON_RUN_AS_NODE="
set "FRAMILO_RUNTIME=%~dp0standalone\node_modules\electron\dist\electron.exe"
if not exist "%FRAMILO_RUNTIME%" (
  echo 找不到独立版的开发运行程序，请检查 apps\standalone。
  pause
  exit /b 1
)
"%FRAMILO_RUNTIME%" "%~dp0standalone" --return-to-plugin %*
set "FRAMILO_RESULT=%ERRORLEVEL%"
if "%FRAMILO_RESULT%"=="0" echo 已切回插件版，可以在 Eagle 中打开 Framilo。
if "%FRAMILO_RESULT%"=="2" echo 已取消切换。
exit /b %FRAMILO_RESULT%
