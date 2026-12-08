@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Starting NewYearGram Local Server on http://localhost:8085/ ...
start "" http://localhost:8085/
node local-server.js
pause
