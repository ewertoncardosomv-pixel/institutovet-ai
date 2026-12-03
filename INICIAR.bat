@echo off
cd /d "%~dp0"
title INSTITUTOVET AI - inicializador

REM Se os dois servicos ja estiverem ativos, apenas abre o painel.
netstat -ano | findstr /R /C:":3333 .*LISTENING" >nul
set API_UP=%ERRORLEVEL%
netstat -ano | findstr /R /C:":5173 .*LISTENING" >nul
set ADMIN_UP=%ERRORLEVEL%
if "%API_UP%"=="0" if "%ADMIN_UP%"=="0" (
  start "" http://localhost:5173
  exit /b 0
)
if "%API_UP%"=="0" (
  echo [PROBLEMA] A porta 3333 ja esta ocupada, mas o painel nao esta ativo.
  echo Verifique o processo existente antes de iniciar novamente.
  pause
  exit /b 1
)
if "%ADMIN_UP%"=="0" (
  echo [PROBLEMA] A porta 5173 ja esta ocupada, mas a API nao esta ativa.
  echo Verifique o processo existente antes de iniciar novamente.
  pause
  exit /b 1
)

echo Ligando o INSTITUTOVET AI...
start "INSTITUTOVET AI - backend" /D "%~dp0" cmd /k "npm run dev:api"
start "INSTITUTOVET AI - painel" /D "%~dp0" cmd /k "npm run dev:admin"

echo Aguardando API e painel ficarem prontos (ate 90 segundos)...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$deadline=(Get-Date).AddSeconds(90); $api=$false; $ui=$false; do { try { $r=Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3333/api/health' -TimeoutSec 2; if ($r.StatusCode -eq 200) {$api=$true} } catch {}; try { $r=Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:5173' -TimeoutSec 2; if ($r.StatusCode -eq 200) {$ui=$true} } catch {}; if ($api -and $ui) { exit 0 }; Start-Sleep -Seconds 2 } while ((Get-Date) -lt $deadline); exit 1"
if errorlevel 1 (
  echo.
  echo [PROBLEMA] A API e o painel nao responderam no prazo.
  echo Confira as janelas do backend e do painel para ver a mensagem de erro.
  pause
  exit /b 1
)
echo Sistema pronto.
start "" http://localhost:5173
