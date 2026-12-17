@echo off
rem استيراد واتساب الليلي: نسخة جوال المحل (الكاملة + الملفات التزايدية) => رسائل بالموقع.
rem مهمة ويندوز «Yasmin WhatsApp Import» تشغّله كل يوم 7 الصبح، أو أول ما يشتغل الكمبيوتر إذا كان طافي.
rem السجل: Documents\whatsapp-backup\device-sync.log
chcp 65001 >nul
cd /d "%~dp0..\.."
set LOG=%USERPROFILE%\Documents\whatsapp-backup\device-sync.log
echo ==== %DATE% %TIME% ==== >> "%LOG%"
node --no-deprecation scripts\whatsapp\device-sync.mjs --go >> "%LOG%" 2>&1
echo exit %ERRORLEVEL% >> "%LOG%"
