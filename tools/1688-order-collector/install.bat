@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js 20 or newer is required.
  exit /b 1
)
call npm install
if errorlevel 1 exit /b 1
call npx playwright install chromium
if errorlevel 1 exit /b 1
call npm run build
if errorlevel 1 exit /b 1
PowerShell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-desktop-shortcut.ps1"
if errorlevel 1 exit /b 1
echo.
echo Installation complete.
echo Start with start-1688-collector.bat
endlocal
