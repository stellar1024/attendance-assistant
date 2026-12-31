#!/usr/bin/env bash
# 用 Pake（Tauri）把应用打包为桌面安装包：macOS .dmg（universal）/ Windows .msi。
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

# 补丁 Pake 模板能力：允许前端动态设置窗口标题（跟随界面语言）。
# pake 默认能力集不含 core:window:allow-set-title，前端只能改 document.title。
PKG_ROOT="$(npm root -g)/pake-cli"
CAP_FILE="$PKG_ROOT/src-tauri/capabilities/default.json"
if [ -f "$CAP_FILE" ] && ! grep -q 'core:window:allow-set-title' "$CAP_FILE"; then
  echo "[package-desktop] patching pake capability: core:window:allow-set-title"
  node -e "
    const fs = require('fs');
    const p = process.argv[1];
    const cap = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!cap.permissions.includes('core:window:allow-set-title')) {
      cap.permissions.push('core:window:allow-set-title');
      fs.writeFileSync(p, JSON.stringify(cap, null, 2) + '\n');
    }
  " "$CAP_FILE"
fi

# 按平台选择图标与应用名：
# - 图标统一使用浅色系高清版（desktop-light.icns / desktop-light.ico，1024 逐尺寸重绘），浅色 Dock 下不发虚
# - 应用名按系统适配：macOS 使用中文「考勤统计助手」（系统原生支持中文应用名，菜单栏 / 程序坞 / 应用程序一致）；
#   Windows 保留 ASCII「AttendanceAssistant」，避免安装路径、注册表与快捷方式出现编码兼容问题；
#   窗口标题仍由应用内跟随界面语言切换
case "$(uname -s)" in
  Darwin) APP_ICON="$ROOT/icons/desktop-light.icns"; APP_NAME="考勤统计助手" ;;
  MINGW*|MSYS*|CYGWIN*) APP_ICON="$ROOT/icons/desktop-light.ico"; APP_NAME="AttendanceAssistant" ;;
  *) APP_ICON="$ROOT/icons/desktop-light-1024.png"; APP_NAME="AttendanceAssistant" ;;
esac

mkdir -p "$OUT"
# 相对路径先解析为绝对路径，避免 cd 进 OUT 后再引用 "$OUT" 找不到目录（Windows runner 上曾因此失败）
OUT="$(cd "$OUT" && pwd)"
cd "$OUT"

ARGS=( "$ROOT/dist-desktop"
  --name "$APP_NAME"
  --title "考勤统计助手"
  --icon "$APP_ICON"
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

# 产物带上版本号，便于下载时一眼识别（如 AttendanceAssistant-1.18.0-macOS-universal.dmg）
rename_with_version() {
  local src="$1" suffix="$2"
  [ -f "$src" ] || return 0
  local ext="${src##*.}"
  local target="AttendanceAssistant-${VERSION}-${suffix}.${ext}"
  if [ "$src" != "$target" ]; then
    mv -f "$src" "$target"
    echo "[package-desktop] renamed: $src -> $target"
  fi
}
rename_with_version "考勤统计助手.dmg" "macOS-universal"
rename_with_version "AttendanceAssistant.dmg" "macOS-universal"
rename_with_version "AttendanceAssistant.msi" "Windows-x64"
rename_with_version "AttendanceAssistant.exe" "Windows-x64"

echo "[package-desktop] outputs in: $OUT"
ls -la "$OUT"
