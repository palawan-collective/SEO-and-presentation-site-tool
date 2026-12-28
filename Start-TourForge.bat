@echo off
title TourForge Lite
cd /d "%~dp0"
if not exist package.json goto wrongfolder
where node >nul 2>nul
if errorlevel 1 goto nonode
if exist node_modules\.ready goto run
echo First-time setup. This needs internet and takes a few minutes.
call npm ci
if errorlevel 1 goto failed
call npx playwright-core install chromium
if errorlevel 1 goto failed
type nul > node_modules\.ready

:run
echo Starting. Keep this window open while you use the tool.
start "" /min cmd /c "timeout /t 10 >nul & start http://localhost:3000"
call npm run dev
goto failed

:wrongfolder
echo Put this file inside the TourForge folder, next to package.json.
pause
exit /b 1

:nonode
echo Install Node.js 22 first, then double-click this file again.
start https://nodejs.org
pause
exit /b 1

:failed
echo Something went wrong. Send a photo of this window to support.
pause
exit /b 1
