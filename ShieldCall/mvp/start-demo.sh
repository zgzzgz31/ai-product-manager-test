#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"
echo "正在启动 灵盾代接 (ShieldCall Local) 本地演示服务: http://localhost:8765"
(sleep 1 && (open "http://localhost:8765" 2>/dev/null || xdg-open "http://localhost:8765" 2>/dev/null || true)) &
node server.mjs
