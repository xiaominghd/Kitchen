@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title XiaoLiangKou Canteen

where node >nul 2>nul
if errorlevel 1 goto no_node

node server.js
if errorlevel 1 pause
exit /b

:no_node
echo.
echo  Node.js not found.
echo  Please install Node.js 18 or newer, then run start.bat again.
echo.
pause
exit /b 1
