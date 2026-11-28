@echo off
pushd "%~dp0"
if exist "%~dp0node_modules\.bin\tsc.cmd" (
  call npm run build
  if errorlevel 1 (
    popd
    exit /b 1
  )
) else if not exist "%~dp0dist\desktop.js" (
  echo [ERROR] Prebuilt dist\desktop.js not found and TypeScript compiler is not installed.
  echo         Run "npm ci --ignore-scripts && npm run build" first.
  popd
  exit /b 1
) else (
  echo [INFO] Using prebuilt dist/ artifacts ^(skipping tsc build^).
)
node "%~dp0scripts\deploy.mjs" %*
set "patchExit=%errorlevel%"
popd
exit /b %patchExit%
