@echo off
setlocal EnableExtensions
chcp 65001 >nul 2>&1
title RepoSpace Studio

set "IS_DOUBLE_CLICK=0"
set "CHECK_CMD=%CMDCMDLINE:"=%"
if /i not "%CHECK_CMD: /c =%"=="%CHECK_CMD%" (
  if "%~1"=="" set "IS_DOUBLE_CLICK=1"
)
set "REPOSPACE_DOUBLE_CLICK=%IS_DOUBLE_CLICK%"

where node >nul 2>&1
if errorlevel 1 (
  if defined ProgramFiles if exist "%ProgramFiles%\nodejs\node.exe" (
    set "PATH=%ProgramFiles%\nodejs;%PATH%"
  )
)

where node >nul 2>&1
if errorlevel 1 (
  echo.
  echo [RepoSpace] Node.js was not found on PATH.
  echo.
  echo Required: Node.js 22.18+ ^(22.x^), 24.x, or 26.x
  echo   - Download installer : https://nodejs.org/
  echo   - Or install via CLI : winget install OpenJS.NodeJS.LTS
  echo.
  echo After installing Node.js, close this window and double-click start.cmd again.
  set "EXIT_CODE=1"
  goto failed
)

node -- "%~dp0scripts\start_studio.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"

if "%EXIT_CODE%"=="0" exit /b 0
if "%EXIT_CODE%"=="130" exit /b 0
if "%EXIT_CODE%"=="-1073741510" exit /b 0

echo.
echo [RepoSpace] Exited with code %EXIT_CODE%.

:failed
if "%IS_DOUBLE_CLICK%"=="1" (
  echo.
  echo Press any key to close this window...
  pause >nul
)
exit /b %EXIT_CODE%
