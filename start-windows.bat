@echo off
rem Double-click this file to start StreamSay. It opens the page in your browser.
rem Close this window (or press Ctrl+C) to stop StreamSay.
cd /d "%~dp0"

rem StreamSay needs Node.js 20 or newer. If it is missing or too old, open the download page and explain.
set "NODE_OK=1"
where node >nul 2>nul
if errorlevel 1 (
  set "NODE_OK=0"
  set "NODE_WHY=It is not installed on this computer yet."
)
if "%NODE_OK%"=="1" (
  node -e "process.exit(parseInt(process.versions.node) >= 20 ? 0 : 1)" >nul 2>nul
  if errorlevel 1 (
    set "NODE_OK=0"
    set "NODE_WHY=The one on this computer is too old."
  )
)
if "%NODE_OK%"=="0" (
  echo.
  echo StreamSay needs Node.js, a free program, version 20 or newer. %NODE_WHY%
  echo.
  echo Your web browser is opening the Node.js page now:
  echo   1. Press the green button marked LTS.
  echo   2. Open the file it downloads and click Next until it finishes.
  echo   3. Come back and double-click this file again.
  echo.
  if not defined STREAMSAY_NO_BROWSER start "" https://nodejs.org
  pause
  exit /b 1
)
if not exist node_modules\express-rate-limit\package.json (
  echo First run: installing what StreamSay needs ^(about a minute^)...
  call npm ci
  if errorlevel 1 ( echo The install failed. Check your internet connection and try again. & pause & exit /b 1 )
)
if not defined STREAMSAY_NO_BROWSER start "" cmd /c "timeout /t 3 >nul & start http://localhost:3000"
call npm start
