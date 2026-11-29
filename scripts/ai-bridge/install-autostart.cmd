@echo off
rem تشغيل الجسر تلقائيًا مع دخول الويندوز (اختصار مصغّر في مجلد بدء التشغيل)، ثم تشغيله الآن.
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$target = Join-Path '%~dp0' 'run-bridge.cmd';" ^
  "$link = Join-Path ([Environment]::GetFolderPath('Startup')) 'Yasmin AI Bridge.lnk';" ^
  "$shell = New-Object -ComObject WScript.Shell; $s = $shell.CreateShortcut($link);" ^
  "$s.TargetPath = $target; $s.WorkingDirectory = '%~dp0'; $s.WindowStyle = 7; $s.Description = 'Yasmin AI dress image bridge'; $s.Save();" ^
  "Write-Host ('Startup shortcut: ' + $link)"
start "Yasmin AI Bridge" /min "%~dp0run-bridge.cmd"
echo تم: الجسر يعمل الآن (نافذة مصغّرة) وسيعمل تلقائيًا مع كل تشغيل للويندوز.
pause
