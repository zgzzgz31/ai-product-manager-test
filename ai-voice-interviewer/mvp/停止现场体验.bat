@echo off
chcp 65001 >nul
cd /d "%~dp0"
node onsite.mjs --stop
if errorlevel 1 pause
