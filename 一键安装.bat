@echo off
rem Build from source and install. Needs Node.js. (End users: use the zip in release\ instead.)
cd /d "%~dp0"
if not exist node_modules call npm install || goto :err
call npm run release || goto :err
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0release\AI-Autofill\install.ps1"
exit /b 0
:err
echo Build failed.
pause
