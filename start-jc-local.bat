@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

set PORT=3847
set HOST=127.0.0.1
set LOCK_FILE=%~dp0.jc-local.lock
set PID_FILE=%~dp0.jc-local.pid
set URL=http://localhost:%PORT%

echo ========================================
echo   JC Local System V1 - 启动
echo ========================================

:: 检查是否已在运行
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":%PORT% " ^| findstr "LISTENING"') do (
    echo 检测到端口 %PORT% 已被占用，正在打开浏览器...
    start "" "%URL%"
    exit /b 0
)

if exist "%LOCK_FILE%" (
    echo 检测到锁文件，检查是否为陈旧锁...
    if exist "%PID_FILE%" (
        set /p OLD_PID=<"%PID_FILE%"
        tasklist /FI "PID eq !OLD_PID!" 2>nul | findstr /I "node.exe" >nul
        if not errorlevel 1 (
            echo 系统已在运行，正在打开浏览器...
            start "" "%URL%"
            exit /b 0
        )
    )
    echo 清除陈旧锁文件...
    del "%LOCK_FILE%" 2>nul
    del "%PID_FILE%" 2>nul
)

:: 创建锁文件
echo %DATE% %TIME% > "%LOCK_FILE%"

:: 后台启动服务
echo 正在启动本地服务 (端口 %PORT%)...
start /B "" cmd /c "node_modules\.bin\next.cmd start -p %PORT% --hostname %HOST% > data\logs\server.log 2>&1"

:: 等待 health check
set RETRIES=0
:WAIT_LOOP
timeout /t 2 /nobreak >nul
set /a RETRIES+=1

powershell -Command "try { $r = Invoke-WebRequest -Uri '%URL%/api/health' -UseBasicParsing -TimeoutSec 3; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }"
if %errorlevel% equ 0 goto READY

if %RETRIES% geq 30 (
    echo.
    echo [错误] 服务启动超时。可能原因：
    echo   - 端口 %PORT% 被其他程序占用
    echo   - 数据库文件损坏或路径无写入权限
    echo   - Node.js 依赖未正确安装
    echo.
    echo 请运行 install.bat 后重试，或查看 data\logs\ 日志。
    del "%LOCK_FILE%" 2>nul
    pause
    exit /b 1
)
goto WAIT_LOOP

:READY
:: 记录 PID（尽力获取监听端口的进程）
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":%PORT% " ^| findstr "LISTENING"') do (
    echo %%a > "%PID_FILE%"
)

echo 服务已就绪！
start "" "%URL%"
echo 浏览器已打开: %URL%
echo 关闭此窗口不会停止服务。请使用 stop-jc-local.bat 停止。
pause
