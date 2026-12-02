@echo off
rem 重启看门狗（计划外置）：关应用 → 等 → 拉起 → 复核，日志留在本目录。
rem 由上一回合用 Start-Process 拉起，父进程即便被连坐，本进程也已独立。
set LOG=D:\deepseekH\hive-bot\tools\restart-hive.log
set EXE=D:\deepseek\DeepSeek Harness.exe

echo [%date% %time%] watchdog fired, session=%SESSIONNAME% >> "%LOG%"
rem 留 12 秒给调用方确认脚本确实起来了
timeout /t 12 /nobreak >nul

taskkill /F /IM "DeepSeek Harness.exe" >> "%LOG%" 2>&1
echo [%date% %time%] taskkill exit=%ERRORLEVEL% >> "%LOG%"
timeout /t 8 /nobreak >nul

start "" "%EXE%"
echo [%date% %time%] relaunch attempt 1 issued >> "%LOG%"

timeout /t 25 /nobreak >nul
tasklist /FI "IMAGENAME eq DeepSeek Harness.exe" /NH > "%TEMP%\hive-tasklist.txt" 2>&1
find /I "DeepSeek Harness.exe" "%TEMP%\hive-tasklist.txt" >nul
if errorlevel 1 (
  echo [%date% %time%] 第一次没起来，重试 >> "%LOG%"
  start "" "%EXE%"
  echo [%date% %time%] relaunch attempt 2 issued >> "%LOG%"
) else (
  echo [%date% %time%] 确认已在运行 >> "%LOG%"
)
echo [%date% %time%] watchdog done >> "%LOG%"
