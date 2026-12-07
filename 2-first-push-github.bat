@echo off
cd /d "%~dp0"
echo Create an empty PRIVATE repository on github.com first, then paste its URL here.
echo Example: https://github.com/yourname/social-loop.git
set /p REPO=GitHub repo URL: 
if not exist .git git init
git add .
git commit -m "first deploy"
git branch -M main
git remote remove origin >nul 2>&1
git remote add origin %REPO%
git push -u origin main
echo.
echo If it asked you to sign in to GitHub, do that and run this file again.
pause
