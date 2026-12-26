#!/usr/bin/env bash
# Run this script on a Mac with Xcode installed to package the Safari Web Extension
# into an iOS / iPadOS / macOS Xcode project.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="${SCRIPT_DIR}/../xcode-project"

echo "正在轉換成 iOS / iPadOS / macOS Safari 擴充功能 Xcode 專案..."
xcrun safari-web-extension-converter "${SCRIPT_DIR}" \
  --project-location "${PROJECT_DIR}" \
  --app-name "Hold2xSpeed" \
  --bundle-identifier "com.local.hold2xspeed" \
  --swift \
  --ios-only

echo ""
echo "轉換完成！專案位置：${PROJECT_DIR}"
echo "接下來只要在 Xcode 選取你的 iPhone / iPad，按 Play (▶) 安裝，再到「設定 → Safari → 延伸功能」開啟即可。"
