@echo off
rem Runs run-latest.ps1 from this folder. Examples:
rem   run-latest.bat              (dev mode: run the latest source)
rem   run-latest.bat -Mode pack   (production build into dist\win-unpacked)
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0run-latest.ps1" %*
set EXITCODE=%ERRORLEVEL%
echo.
if not "%EXITCODE%"=="0" echo Failed with exit code %EXITCODE%. Scroll up for the error message.
pause
exit /b %EXITCODE%
