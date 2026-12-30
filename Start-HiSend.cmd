@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo HiSend needs Node.js 24 or newer.
  pause
  exit /b 1
)
echo Open http://127.0.0.1:5330 after the service starts.
echo Keep this window open. Press Ctrl+C to stop HiSend.
node server/index.mjs
pause
