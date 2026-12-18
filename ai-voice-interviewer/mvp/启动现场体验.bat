@echo off
chcp 65001 >nul
title MindHire - Onsite
cd /d "%~dp0"
node onsite.mjs
pause
