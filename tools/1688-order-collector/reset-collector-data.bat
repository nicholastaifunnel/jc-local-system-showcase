@echo off
setlocal
cd /d "%~dp0"
if not exist "dist\src\reset-data-cli.js" (
  echo Collector 尚未构建，请先运行 install.bat。
  exit /b 1
)
node "dist\src\reset-data-cli.js" %*
endlocal
