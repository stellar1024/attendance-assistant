#!/usr/bin/env bash
# 构建桌面启动器 zip 包（自包含：启动器脚本 + server/local-service.mjs + 使用说明）。
# 用法：bash scripts/build-launchers.sh
# 生成：launchers/macos/AttendanceAssistant-macos.zip
#       launchers/windows/AttendanceAssistant-windows.zip
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

MAC_NOTE='考勤统计助手 · macOS 桌面启动器
================================

一、启动
1. 解压本压缩包，得到 AttendanceAssistant 文件夹（请保持文件夹结构不变）。
2. 双击文件夹里的 AttendanceAssistant.command 即可启动。
   首次打开若提示"无法打开，因为无法验证开发者"：
   右键点击 AttendanceAssistant.command → 选择"打开" → 在弹窗中再点"打开"。
3. 启动后会自动打开浏览器；保持终端窗口运行即可持续接收提醒通知与一键锁屏。

二、环境要求
- Node.js 18 或更高版本（https://nodejs.org）

三、说明
- 服务仅监听 127.0.0.1（本机回环），不接受外部连接，也不会上传任何数据。
- 端口默认 47821；自定义参数可在终端中执行：
  node server/local-service.mjs --help
- 关闭终端窗口即停止本机提醒服务。
'

WIN_NOTE='考勤统计助手 · Windows 桌面启动器
================================

一、启动
1. 解压本压缩包，得到 AttendanceAssistant 文件夹（请保持文件夹结构不变）。
2. 双击文件夹里的 AttendanceAssistant.bat 即可启动。
3. 启动后会自动打开浏览器；保持命令行窗口运行即可持续接收提醒通知与一键锁屏。

二、环境要求
- Node.js 18 或更高版本（https://nodejs.org）

三、说明
- 服务仅监听 127.0.0.1（本机回环），不接受外部连接，也不会上传任何数据。
- 端口默认 47821；自定义参数可在命令行中执行：
  node server\local-service.mjs --help
- 关闭命令行窗口即停止本机提醒服务。
'

build_one() {
  local platform="$1" launcher="$2" out="$3" note="$4"
  local stage="$TMP/$platform/AttendanceAssistant"
  mkdir -p "$stage/server"
  cp "$launcher" "$stage/"
  cp "server/local-service.mjs" "$stage/server/"
  printf '%s' "$note" > "$stage/使用说明.txt"
  chmod 755 "$stage/$(basename "$launcher")"
  rm -f "$ROOT/$out"
  (cd "$TMP/$platform" && zip -X -q -r "$ROOT/$out" AttendanceAssistant)
  echo "built $out"
}

build_one macos "launchers/macos/AttendanceAssistant.command" "launchers/macos/AttendanceAssistant-macos.zip" "$MAC_NOTE"
build_one windows "launchers/windows/AttendanceAssistant.bat" "launchers/windows/AttendanceAssistant-windows.zip" "$WIN_NOTE"
