@echo off
setlocal
cd /d "%~dp0"
if not exist "dist\src\reset-zero-cli.js" (
  call npm run build
  if errorlevel 1 exit /b 1
)
node dist\src\reset-zero-cli.js
if errorlevel 1 exit /b 1
echo.
echo This action removes Collector orders and numbered output folders.
echo It does not remove the 1688 profile or the JC production database.
set /p "RESET_PHRASE=Type RESET_COLLECTOR_TO_ZERO to continue: "
if not "%RESET_PHRASE%"=="RESET_COLLECTOR_TO_ZERO" (
  echo Confirmation did not match. Nothing was deleted.
  exit /b 1
)
node dist\src\reset-zero-cli.js --confirm "%RESET_PHRASE%"
