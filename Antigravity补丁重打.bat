@echo off
setlocal EnableExtensions
chcp 936 >nul
cd /d "%~dp0"

set "PATCH_ARGS=%*"
if "%~1"=="" set "PATCH_ARGS=--patch-language-server"

set "IS_CHECK_OR_HELP=0"
set "IS_RESTORE=0"
echo %PATCH_ARGS% | findstr /I /C:"--check" /C:"--help" /C:" -h" >nul && set "IS_CHECK_OR_HELP=1"
if "%~1"=="-h" set "IS_CHECK_OR_HELP=1"
echo %PATCH_ARGS% | findstr /I /C:"--restore" >nul && set "IS_RESTORE=1"

echo ========================================================
echo   正在准备编译并注入 Antigravity 第三方模型补丁...
echo   参数: %PATCH_ARGS%
echo ========================================================
echo.

if "%IS_RESTORE%"=="0" (
    echo [1/6] 正在编译补丁源码 ^(npm run build^)...
    pushd "%~dp0api_model_integration"
    call npm run build
    if errorlevel 1 (
        popd
        echo.
        echo [失败] TypeScript 编译未通过，未关闭 Antigravity，未改动任何客户端文件。
        pause
        exit /b 1
    )
    popd
) else (
    echo [1/6] 检测到 --restore 参数，跳过源码编译。
)

if "%IS_CHECK_OR_HELP%"=="1" (
    echo [2/6] 正在执行只读检查/帮助...
    node "%~dp0api_model_integration\scripts\deploy.mjs" %PATCH_ARGS%
    if errorlevel 1 (
        pause
        exit /b 1
    )
    pause
    exit /b 0
)

if "%IS_RESTORE%"=="0" (
    echo [2/6] 正在执行只读兼容性预检 ^(不关闭客户端、不改文件^)...
    node "%~dp0api_model_integration\scripts\deploy.mjs" --check %PATCH_ARGS%
    if errorlevel 1 (
        echo.
        echo [拦截] 兼容性预检未通过，已中止操作；Antigravity 未被关闭，客户端文件未改动。
        pause
        exit /b 1
    )
) else (
    echo [2/6] 还原模式跳过注入预检。
)

echo.
echo [3/6] 预检通过！正在关闭运行中的 Antigravity 进程...
taskkill /F /IM Antigravity.exe /T >nul 2>&1
taskkill /F /IM language_server*.exe /T >nul 2>&1
timeout /t 2 /nobreak >nul

echo [4/6] 正在检查未完成的回滚现场并清理残留锁 ^(deploy.lock^)...
for /d %%D in ("%LOCALAPPDATA%\Programs\Antigravity\resources\.antigravity-patch-*") do (
    if exist "%%~fD\rollback-*" (
        echo.
        echo [拦截] 检测到上次换盘异常中断保留的回滚原件目录:
        echo        %%~fD
        echo        为保护原厂恢复文件不被误删，已中止脚本执行。请先处理后再重试。
        pause
        exit /b 1
    )
)
if exist "%LOCALAPPDATA%\Programs\Antigravity\resources\.antigravity-model-patch\deploy.lock" (
    del /f /q "%LOCALAPPDATA%\Programs\Antigravity\resources\.antigravity-model-patch\deploy.lock" >nul 2>&1
)
for /d %%D in ("%LOCALAPPDATA%\Programs\Antigravity\resources\.antigravity-patch-*") do (
    rmdir /s /q "%%~fD" >nul 2>&1
)

echo [5/6] 正在执行模型补丁部署与主题补丁同步...
node "%~dp0api_model_integration\scripts\deploy.mjs" %PATCH_ARGS%
if errorlevel 1 (
    echo.
    echo [失败] 补丁部署未完成，请检查上方报错信息后重试。
    pause
    exit /b 1
)

if "%IS_RESTORE%"=="1" (
    echo.
    echo ========================================================
    echo   [完成] 已还原 Antigravity 原厂文件。
    echo ========================================================
    pause
    exit /b 0
)

node "%~dp0api_model_integration\theme-patch\install.mjs" install
if errorlevel 1 (
    echo.
    echo [失败] 主题补丁安装未完成，请检查上方报错信息。
    pause
    exit /b 1
)

echo.
echo [6/6] 正在重新启动 Antigravity 并等待主题实时校验...
if exist "%LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe" (
    explorer.exe "%LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe"
) else (
    echo.
    echo [失败] 未在 %LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe 找到主程序，请手动启动。
    pause
    exit /b 1
)
timeout /t 3 /nobreak >nul
node "%~dp0api_model_integration\theme-patch\install.mjs" verify --wait
if errorlevel 1 (
    echo.
    echo [警告] 主题补丁已安装，但实时窗口验证未通过，请确认 Antigravity 已启动完成。
    pause
    exit /b 1
)
echo ========================================================
echo   [完成] Antigravity 补丁重打完毕，窗口将在 3 秒后自动关闭。
echo ========================================================
timeout /t 3
