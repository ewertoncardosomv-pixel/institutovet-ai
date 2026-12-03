@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================================
echo  INSTITUTOVET AI - enviar alteracoes e atualizar o servidor
echo ============================================================
echo.
echo [1/2] Enviando ao GitHub...
if exist .git\objects\maintenance.lock del /f /q .git\objects\maintenance.lock
if exist .git\index.lock del /f /q .git\index.lock
if exist .git\HEAD.lock del /f /q .git\HEAD.lock
git push
if errorlevel 1 (
  echo.
  echo ERRO ao enviar ao GitHub. Nada foi atualizado no servidor.
  pause
  exit /b 1
)
echo.
echo [2/2] Atualizando o servidor (pode levar alguns minutos)...
ssh -i "%USERPROFILE%\.ssh\gestao_hvf" -o IdentitiesOnly=yes root@216.238.98.252 "cd /root/institutovet-ai && git pull && cd deploy && docker compose up -d --build && docker compose ps"
if errorlevel 1 (
  echo.
  echo ERRO ao atualizar o servidor. Copie esta tela e envie ao suporte.
  pause
  exit /b 1
)
echo.
echo PRONTO. Abra https://ia.4vetmkt.com.br e atualize com Ctrl+F5.
pause
