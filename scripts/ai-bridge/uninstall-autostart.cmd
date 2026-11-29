@echo off
rem إلغاء تشغيل الجسر مع الويندوز (لا يوقف نافذة تعمل الآن؛ أغلقيها يدويًا).
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$link = Join-Path ([Environment]::GetFolderPath('Startup')) 'Yasmin AI Bridge.lnk';" ^
  "if (Test-Path $link) { Remove-Item $link; Write-Host 'Removed.' } else { Write-Host 'Not installed.' }"
pause
