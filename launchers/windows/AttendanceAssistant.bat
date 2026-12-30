@echo off
setlocal EnableExtensions
chcp 65001 >nul
title 考勤统计助手 · 本机服务

rem 考勤统计助手 Windows 启动器：
rem 下载 zip 后解压，双击本文件即可启动本机提醒服务（127.0.0.1:47821）并打开浏览器。
rem 需要本机已安装 Node.js 18+（https://nodejs.org）。

cd /d "%~dp0"
set "APP_ROOT=%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   未检测到 Node.js。
  echo   请先安装 Node.js 18 或更高版本：https://nodejs.org
  echo   安装完成后重新双击本文件即可。
  echo.
  pause
  exit /b 1
)

if not exist "%APP_ROOT%server\local-service.mjs" (
  echo.
  echo   未找到 server\local-service.mjs。
  echo   请保持解压后的文件夹结构不变（本文件与 server 目录在一起）。
  echo.
  pause
  exit /b 1
)

echo 正在启动考勤统计助手…
echo 服务只监听 127.0.0.1，关闭本窗口即停止本机提醒服务。
echo.

node "%APP_ROOT%server\local-service.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
  echo.
  echo 服务已退出（代码 %EXIT_CODE%）。如果提示端口被占用，请关闭已运行的实例后重试。
  pause
)
endlocal & exit /b %EXIT_CODE%
