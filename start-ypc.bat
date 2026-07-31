@echo off
setlocal EnableExtensions
cd /d "%~dp0"

set "PORT=4173"
set "URL=http://localhost:%PORT%"

where npm >nul 2>&1
if errorlevel 1 (
  echo npm was not found on PATH. Install Node.js, then try again.
  pause
  exit /b 1
)

if not exist "node_modules\serve\package.json" (
  echo Installing dependencies...
  call npm install
  if errorlevel 1 (
    echo npm install failed.
    pause
    exit /b 1
  )
)

echo Starting YPC local server on %URL% ...
start "yt-mpc-local" /min cmd /c "npm start"

echo Waiting for server...
powershell -NoProfile -Command ^
  "$url='%URL%'; $ok=$false; for ($i=0; $i -lt 60; $i++) { try { $r=Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -ge 200 -and $r.StatusCode -lt 500) { $ok=$true; break } } catch {} ; Start-Sleep -Milliseconds 500 }; if (-not $ok) { exit 1 }"

if errorlevel 1 (
  echo Server did not become ready in time.
  echo Check the minimized "yt-mpc-local" window for errors.
  pause
  exit /b 1
)

echo Opening Chrome...
start "" chrome "%URL%" 2>nul
if errorlevel 1 (
  start "" "%ProgramFiles%\Google\Chrome\Application\chrome.exe" "%URL%" 2>nul
)
if errorlevel 1 (
  start "" "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" "%URL%" 2>nul
)
if errorlevel 1 (
  start "" "%LocalAppData%\Google\Chrome\Application\chrome.exe" "%URL%" 2>nul
)
if errorlevel 1 (
  echo Chrome was not found. Opening default browser instead...
  start "" "%URL%"
)

echo Ready. Close the minimized server window to stop the app.
exit /b 0
