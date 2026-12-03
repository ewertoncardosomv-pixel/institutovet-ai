@echo off
cd /d "%~dp0"
title INSTITUTOVET AI - diagnostico
echo Verificando o ambiente do INSTITUTOVET AI...
echo Nenhuma chave de API sera exibida.
echo.
call npm run diagnose
if errorlevel 1 (
  echo.
  echo [ATENCAO] Foram encontradas falhas. Corrija-as antes de usar em producao.
) else (
  echo.
  echo Diagnostico concluido. Consulte tambem os testes completos antes de producao.
)
echo.
pause
