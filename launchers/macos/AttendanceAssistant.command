#!/bin/zsh
# 考勤统计助手 macOS 启动器：启动本机提醒服务并自动打开浏览器。
# 下载 zip 后解压，双击本文件即可运行；
# 首次打开若提示“无法打开 / 无法验证开发者”，请右键点击本文件 → 选择“打开”。

cd "$(dirname "$0")" || exit 1
APP_ROOT="$(pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "  未检测到 Node.js。"
  echo "  请先安装 Node.js 18 或更高版本：https://nodejs.org"
  echo "  安装完成后重新双击本文件即可。"
  echo ""
  read -r "?按回车键退出…" _
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if [[ "$NODE_MAJOR" -lt 18 ]]; then
  echo "当前 Node.js 版本过低（需要 18+），请前往 https://nodejs.org 升级。"
  read -r "?按回车键退出…" _
  exit 1
fi

if [[ ! -f "$APP_ROOT/server/local-service.mjs" ]]; then
  echo "未找到 server/local-service.mjs，请保持解压后的文件夹结构不变（本文件与 server 目录在一起）。"
  read -r "?按回车键退出…" _
  exit 1
fi

echo "正在启动考勤统计助手…（关闭本终端窗口即停止本机提醒服务）"
exec node "$APP_ROOT/server/local-service.mjs" "$@"
