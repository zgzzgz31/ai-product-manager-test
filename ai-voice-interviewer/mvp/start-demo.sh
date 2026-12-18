#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
echo "启动 智面官（MindHire Voice）MVP -> http://localhost:3088"
node server.mjs
