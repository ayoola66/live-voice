@echo off
rem Double-click this file to start LiveVoice. It opens the page in your browser.
rem Close this window (or press Ctrl+C) to stop LiveVoice.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get it from https://nodejs.org ^(version 20 or newer^), then double-click this file again.
  pause
  exit /b 1
)
if not exist node_modules (
  echo First run: installing what LiveVoice needs ^(about a minute^)...
  call npm install
  if errorlevel 1 ( echo The install failed. Check your internet connection and try again. & pause & exit /b 1 )
)
start "" cmd /c "timeout /t 3 >nul & start http://localhost:3000"
call npm start
