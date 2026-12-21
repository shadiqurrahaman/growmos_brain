@echo off
rem Starts GrowMos from the source code (until the installer is ready).
rem Double-click this file. The first start takes a few minutes.
cd /d "%~dp0"
where npm >nul 2>nul || (
  echo Node.js is not installed. Install it from https://nodejs.org and try again.
  pause
  exit /b 1
)
if not exist node_modules (
  echo Installing, this happens only once...
  call npm install --no-audit --no-fund || goto :failed
)
echo Building and starting GrowMos...
call npm start -w @growmos/desktop
exit /b 0
:failed
echo.
echo Something went wrong. Send a screenshot of this window to the developer.
pause
exit /b 1
