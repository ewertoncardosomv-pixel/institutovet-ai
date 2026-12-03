@echo off
title Desligando o INSTITUTOVET AI
echo Desligando o INSTITUTOVET AI...
taskkill /FI "WINDOWTITLE eq INSTITUTOVET AI - backend*" /T /F >nul 2>&1
taskkill /FI "WINDOWTITLE eq INSTITUTOVET AI - painel*" /T /F >nul 2>&1
for %%P in (3333 5173) do (
  for /f "tokens=5" %%I in ('netstat -ano ^| findstr /R /C:":%%P .*LISTENING"') do taskkill /PID %%I /T /F >nul 2>&1
)
echo Sistema desligado.
