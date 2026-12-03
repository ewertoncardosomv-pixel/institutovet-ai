@echo off
cd /d "%~dp0apps\api"
title INSTITUTOVET AI - usuarios e senha
call npx tsx --env-file=.env src\scripts\reset-password.ts
echo.
pause
