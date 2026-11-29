@echo off
rem جسر توليد صورة الفستان: يعمل ويعيد التشغيل تلقائيًا إن توقف. أغلقي النافذة لإيقافه.
title Yasmin AI Bridge
chcp 65001 >nul
cd /d "%~dp0..\.."

:loop
node --no-warnings --experimental-strip-types --import "./scripts/ai-bridge/register-ts.mjs" "./scripts/ai-bridge/bridge.mjs"
if %errorlevel%==3 (
  echo الجسر يعمل بالفعل في نافذة أخرى.
  timeout /t 5 /nobreak >nul
  exit /b 0
)
echo توقف الجسر؛ إعادة التشغيل بعد 5 ثوانٍ...
timeout /t 5 /nobreak >nul
goto loop
