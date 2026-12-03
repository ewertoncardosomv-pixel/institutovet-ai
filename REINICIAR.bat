@echo off
cd /d "%~dp0"
call "%~dp0PARAR.bat"
timeout /t 2 /nobreak >nul
call "%~dp0INICIAR.bat"
