@echo off
chcp 65001 >nul
setlocal
title Belgesel Studyosu v2

set "ROOT_DIR=%~dp0"
set "STUDIO_DIR=%ROOT_DIR%belgeselci"

echo ========================================================================
echo   Belgesel Studyosu v2 - Hibrit 1080p Belgesel Kurgu Studyosu
echo ========================================================================
echo.
echo [Ipucu 1] YZ resim/video uretimi icin once AIStudioBot\chrome_baslat.bat ile Chrome'u acabilirsiniz.
echo [Ipucu 2] Proje timeline.json hazir olunca AIStudioBot\bot.py ile eksik YZ sahnelerini otomatik uretebilirsiniz.
echo.
echo Web Studyo baslatiliyor (http://localhost:3000) ...
echo Durdurmak icin bu pencerede Ctrl+C tuslarina basin.
echo.

if not exist "%STUDIO_DIR%\package.json" (
    echo HATA: belgeselci\package.json bulunamadi: "%STUDIO_DIR%"
    pause
    exit /b 1
)

cd /d "%STUDIO_DIR%"

rem 3 saniye bekleyip varsayilan tarayicida http://localhost:3000 adresini ac
start "" /min cmd /c "timeout /t 3 /nobreak >nul & start "" http://localhost:3000"

call npm run dev
if errorlevel 1 (
    echo.
    echo HATA: Sunucu baslatilamadi. Node.js ve npm bagimliliklarini kontrol edin.
    pause
)
endlocal
