@echo off
setlocal
cd /d "%~dp0"
if "%1688_COLLECTOR_PORT%"=="" set "1688_COLLECTOR_PORT=3858"
call npm run build
if errorlevel 1 exit /b 1
node "src\open-existing.mjs"
set "existing_result=%errorlevel%"
if "%existing_result%"=="0" (
  echo Collector is already running. Opened the existing page.
  exit /b 0
)
if "%existing_result%"=="2" (
  echo [ERROR] An older Collector build is still running on port %1688_COLLECTOR_PORT%.
  echo Close that Collector window and run this file again. The old build was not reused.
  exit /b 2
)
node "dist\src\collector-cli.js"
endlocal
