@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

set PORT=3847
set LOCK_FILE=%~dp0.jc-local.lock
set PID_FILE=%~dp0.jc-local.pid

echo ========================================
echo   JC Local System V1 - 停止
echo ========================================

set FOUND=0

if exist "%PID_FILE%" (
    set /p TARGET_PID=<"%PID_FILE%"
    echo 正在停止进程 PID: !TARGET_PID!
    taskkill /PID !TARGET_PID! /F >nul 2>&1
    set FOUND=1
)

:: 备用：按端口查找
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":%PORT% " ^| findstr "LISTENING"') do (
    echo 正在停止端口 %PORT% 上的进程 PID: %%a
    taskkill /PID %%a /F >nul 2>&1
    set FOUND=1
)

del "%LOCK_FILE%" 2>nul
del "%PID_FILE%" 2>nul

if %FOUND% equ 0 (
    echo 未检测到运行中的 JC Local System 实例。
) else (
    echo JC Local System 已停止。
)

pause
