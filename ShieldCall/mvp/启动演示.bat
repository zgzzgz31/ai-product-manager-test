@echo off
chcp 65001 >nul
title 灵盾代接 (ShieldCall Local) - AI代接演示系统
cd /d "%~dp0"
echo 正在启动 灵盾代接 (ShieldCall Local) 本地演示服务...
echo 如浏览器未自动打开，请手动访问 http://localhost:8765
start "" "http://localhost:8765"
node server.mjs
pause
