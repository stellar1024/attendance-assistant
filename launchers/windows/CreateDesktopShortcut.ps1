# 在桌面创建「考勤统计助手」快捷方式（最小化运行启动器）
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$bat = Join-Path $here 'AttendanceAssistant.bat'
$icon = Join-Path $here '..\..\icons\favicon.ico'
$desktop = [Environment]::GetFolderPath('Desktop')
$lnkPath = Join-Path $desktop '考勤统计助手.lnk'

$shell = New-Object -ComObject WScript.Shell
$lnk = $shell.CreateShortcut($lnkPath)
$lnk.TargetPath = $bat
$lnk.WorkingDirectory = $here
$lnk.Description = '考勤统计助手 · 本地工时与打卡统计'
if (Test-Path $icon) { $lnk.IconLocation = "$icon,0" }
$lnk.WindowStyle = 7
$lnk.Save()
Write-Host "已创建桌面快捷方式：$lnkPath"
