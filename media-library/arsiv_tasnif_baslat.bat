@echo off
chcp 65001 >nul
setlocal
title Belgesel Studyosu - Kisisel Medya Arsiv Tasnifi
set "PYTHONIOENCODING=utf-8"
set "PYTHONUTF8=1"

cd /d "%~dp0"

where python >nul 2>&1
if %errorlevel%==0 (
    python "%~dp0index_library.py"
) else (
    py -3 "%~dp0index_library.py"
)

echo.
pause
endlocal
