@echo off
cd /d "%~dp0"
title INSTITUTOVET AI - atualizando
call "%~dp0PARAR.bat"
echo.
echo Instalando dependencias (pode levar alguns minutos)...
call npm ci
if errorlevel 1 (
  echo.
  echo [PROBLEMA] A instalacao das dependencias falhou. Veja a mensagem acima.
  pause
  exit /b 1
)
echo.
echo Atualizacao concluida. Ligando o sistema...
call "%~dp0INICIAR.bat"
