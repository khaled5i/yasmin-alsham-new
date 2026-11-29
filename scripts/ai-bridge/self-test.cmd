@echo off
rem فحص الجسر بلا توليد: هل Codex وClaude Code موجودان ومسجّل دخولهما، وهل قاعدة البيانات جاهزة.
chcp 65001 >nul
cd /d "%~dp0..\.."
node --no-warnings --experimental-strip-types --import "./scripts/ai-bridge/register-ts.mjs" "./scripts/ai-bridge/bridge.mjs" --self-test
pause
