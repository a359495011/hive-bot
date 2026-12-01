@echo off
rem 启动 Hive 的独立宿主（hivebot profile）。与 DS Bot 的 desktop profile 互不干扰。
setlocal
dsh --profile hivebot
endlocal
