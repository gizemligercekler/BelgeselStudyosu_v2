@echo off
chcp 65001 >nul
echo AI Studio Bot icin Chrome baslatiliyor...

set "CHROME_PATH="
if exist "C:\Program Files\Google\Chrome\Application\chrome.exe" set "CHROME_PATH=C:\Program Files\Google\Chrome\Application\chrome.exe"
if exist "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe" set "CHROME_PATH=C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
if exist "%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe" set "CHROME_PATH=%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"

if "%CHROME_PATH%"=="" (
    echo HATA: Chrome bulunamadi! chrome_baslat.bat icindeki yolu kontrol et.
    pause
    exit /b 1
)

start "" "%CHROME_PATH%" --remote-debugging-port=9222 --user-data-dir="%USERPROFILE%\ChromeAIBotProfile" --hide-crash-restore-bubble --disable-session-crashed-bubble --noerrdialogs --disable-features=Translate --disable-translate "https://aistudio.google.com/prompts/new_chat"
echo Chrome acildi. AI Studio'da Nano Banana 3 (yedek: Nano Banana 2.1) acik olduktan sonra botu baslatabilirsin!