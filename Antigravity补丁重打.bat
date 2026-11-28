@echo off
cd /d "%~dp0"
echo ========================================================
echo   正在准备编译并注入 Antigravity 第三方模型补丁...
echo ========================================================
echo.
echo [1/5] 正在检测并关闭运行中的 Antigravity 进程...
taskkill /F /IM Antigravity.exe /T >nul 2>&1
taskkill /F /IM language_server*.exe /T >nul 2>&1
timeout /t 2 /nobreak >nul

echo [2/5] 正在检查未完成的回滚现场并清理残留锁 (deploy.lock)...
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

echo [3/5] 正在编译并注入补丁 (repatch.bat)...
call "%~dp0api_model_integration\repatch.bat" %*
if errorlevel 1 (
    echo.
    echo [失败] 补丁注入未完成，请检查上方报错信息后重试。
    pause
    exit /b 1
)

echo.
echo [4/5] 补丁注入成功！正在安装并同步主题补丁 (theme-patch)...
node "%~dp0api_model_integration\theme-patch\install.mjs" install
if errorlevel 1 (
    echo.
    echo [失败] 主题补丁安装未完成，请检查上方报错信息。
    pause
    exit /b 1
)

echo.
echo [5/5] 正在重新启动 Antigravity 并等待主题实时校验...
if exist "%LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe" (
    explorer.exe "%LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe"
) else (
    echo.
    echo [失败] 未在 %LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe 找到主程序，请手动启动。
    pause
    exit /b 1
)
timeout /t 5 /nobreak >nul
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