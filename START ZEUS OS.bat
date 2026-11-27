@echo off
setlocal
cd /d "%~dp0"
title ZEUS OS - Local Launcher

echo.
echo  ZEUS OS
echo Starting your local charging dashboard...
echo.

where node >nul 2>nul
if errorlevel 1 (
    echo Node.js is required. Trying to install the current LTS version...
    where winget >nul 2>nul
    if errorlevel 1 goto NODE_MISSING
    winget install --id OpenJS.NodeJS.LTS --exact --accept-source-agreements --accept-package-agreements
    if errorlevel 1 goto NODE_MISSING
    set "PATH=%ProgramFiles%\nodejs;%ProgramFiles(x86)%\nodejs;%PATH%"
)
where npm >nul 2>nul
if errorlevel 1 goto NODE_MISSING

if not exist ".env" (
    copy ".env.example" ".env" >nul
    if errorlevel 1 (
        echo Could not create the local configuration file.
        pause
        exit /b 1
    )
)

if not exist "node_modules" (
    echo First run: installing required packages. This can take a few minutes...
    call npm ci
    if errorlevel 1 (
        echo.
        echo Package installation failed. Check your internet connection and try again.
        pause
        exit /b 1
    )
)

powershell -NoProfile -Command "try { $h=Invoke-RestMethod 'http://127.0.0.1:3001/api/health' -TimeoutSec 2; $w=Invoke-WebRequest 'http://127.0.0.1:5173/' -TimeoutSec 2; if ($h.status -eq 'ok' -and $w.StatusCode -eq 200) { exit 0 } } catch {}; exit 1" >nul 2>nul
if errorlevel 1 (
    echo Starting the ZEUS OS services in a separate window...
    start "ZEUS OS services - close this window to stop" cmd /k "cd /d ""%~dp0"" && npm run dev"
    timeout /t 6 /nobreak >nul
)

start "" "http://127.0.0.1:5173/driver/dashboard"
echo The app is opening in your browser.
echo Leave the ZEUS OS services window open while you use the app.
echo.
pause
exit /b 0

:NODE_MISSING
echo.
echo Node.js could not be installed automatically.
echo Install the Node.js LTS version, then double-click this file again:
start "" "https://nodejs.org/en/download"
pause
exit /b 1
