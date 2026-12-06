@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ========================================
echo   JC Local System V1 - 安装
echo ========================================
echo.

where node >nul 2>&1
if errorlevel 1 (
    echo [错误] 未找到 Node.js。请先安装 Node.js LTS。
    echo 下载: https://nodejs.org/
    pause
    exit /b 1
)

echo 检测到 Node.js:
node --version
echo.

echo 正在安装依赖...
call npm install
if errorlevel 1 (
    echo [错误] npm install 失败
    pause
    exit /b 1
)

echo.
echo 正在编译 better-sqlite3 原生模块...
call npm rebuild better-sqlite3
if errorlevel 1 (
    echo [警告] better-sqlite3 编译可能失败，请检查是否安装了 Visual Studio Build Tools
)

echo.
echo 正在编译 sharp 原生模块（Formal Export 图片优化）...
call npm rebuild sharp
if errorlevel 1 (
    echo [警告] sharp 编译可能失败，请检查是否安装了 Visual Studio Build Tools
)

echo.
echo 正在安装 Hotsnet 图片上传引擎...
pushd "%~dp0tools\hotsnet-image-uploader"
if exist package-lock.json (
    call npm ci
) else (
    call npm install
)
if errorlevel 1 (
    popd
    echo [错误] Hotsnet 上传引擎依赖安装失败
    pause
    exit /b 1
)

echo 正在安装 Hotsnet 上传专用 Chromium...
call npx playwright install chromium
if errorlevel 1 (
    popd
    echo [错误] Chromium 安装失败，请检查网络后重新运行 install.bat
    pause
    exit /b 1
)
popd

echo.
echo 正在初始化数据库...
call npm run db:migrate
if errorlevel 1 (
    echo [错误] 数据库迁移失败
    pause
    exit /b 1
)

echo.
echo ========================================
echo   安装完成！
echo   请运行 start-jc-local.bat 启动系统
echo ========================================
pause
