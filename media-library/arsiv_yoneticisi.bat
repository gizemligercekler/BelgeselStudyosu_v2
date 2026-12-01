@echo off
chcp 65001 >nul
setlocal
title Belgesel Studyosu v2 - Kisisel Medya Arsiv Yoneticisi
set "PYTHONIOENCODING=utf-8"
set "PYTHONUTF8=1"

cd /d "%~dp0"

echo ========================================================================
echo   Belgesel Studyosu v2 - Gorsel Kisisel Medya Arsiv Yoneticisi
echo   Tarayici otomatik aciliyor: http://127.0.0.1:8765
echo ========================================================================

where python >nul 2>&1
if %errorlevel%==0 (
    python "%~dp0review_ui.py" --host 127.0.0.1 --port 8765 --open
) else (
    py -3 "%~dp0review_ui.py" --host 127.0.0.1 --port 8765 --open
)

echo.
pause
endlocal
