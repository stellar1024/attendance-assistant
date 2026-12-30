#!/usr/bin/env bash
# 用 Pake（Tauri）把应用打包为桌面安装包：macOS .dmg（universal）/ Windows .exe。
# 用法：bash scripts/package-desktop.sh [输出目录]
# 前置：Node.js 20+、Rust（rustup）；macOS universal 需先 rustup target add
#       x86_64-apple-darwin aarch64-apple-darwin。pake-cli 未安装时自动 npm -g 安装。
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
OUT="${1:-$ROOT/dist-out}"
VERSION=$(node -p "require('./package.json').version")

echo "[package-desktop] assembling dist-desktop (v${VERSION})..."
node scripts/build-desktop-dist.mjs

if ! command -v pake >/dev/null 2>&1; then
  echo "[package-desktop] installing pake-cli..."
  npm install -g pake-cli
fi

mkdir -p "$OUT"
cd "$OUT"

ARGS=( "$ROOT/dist-desktop"
  --name "AttendanceAssistant"
  --title "考勤统计助手"
  --icon "$ROOT/icons/icon-512.png"
  --width 1180
  --height 800
  --min-width 920
  --min-height 620
  --app-version "$VERSION"
  --identifier "com.stellar1024.attendance-assistant"
  --json )

case "$(uname -s)" in
  Darwin) ARGS+=( --targets universal ) ;;
  MINGW*|MSYS*|CYGWIN*) ARGS+=( --installer-language zh-CN ) ;;
esac

echo "[package-desktop] pake ${ARGS[*]}"
pake "${ARGS[@]}"
echo "[package-desktop] outputs in: $OUT"
ls -la "$OUT"
