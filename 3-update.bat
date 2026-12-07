@echo off
cd /d "%~dp0"
set /p MSG=What did you change? (short note): 
if "%MSG%"=="" set MSG=update
git add .
git commit -m "%MSG%"
git push
echo.
echo Pushed. Cloudflare will redeploy in about 1 minute.
pause
