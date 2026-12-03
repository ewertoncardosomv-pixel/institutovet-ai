@echo off
cd /d "%~dp0"
title INSTITUTOVET AI - criar administrador
call npm run admin:create
echo.
pause
