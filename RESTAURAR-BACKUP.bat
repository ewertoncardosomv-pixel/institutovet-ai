@echo off
cd /d "%~dp0"
title INSTITUTOVET AI - restaurar backup
call "%~dp0PARAR.bat"
cd /d "%~dp0apps\api"
call npx tsx --env-file=.env src\scripts\restore-backup.ts
echo.
pause
