@echo off
chcp 65001 >nul
title MindHire Voice MVP - http://localhost:3088
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto no_node
echo Starting MindHire Voice MVP server on http://localhost:3088 ...
node server.mjs --open
echo.
pause
exit /b 0
:no_node
echo [ERROR] Node.js not found. Please install Node.js 18+ first.
pause
exit /b 1
