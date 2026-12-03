# INSTITUTOVET AI - instalador para Windows
# Execute pelo arquivo INSTALAR.bat (duplo clique).
$ErrorActionPreference = 'Stop'
Set-Location -Path $PSScriptRoot
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Titulo($t) { Write-Host ""; Write-Host "=== $t ===" -ForegroundColor Cyan }
function Ok($t) { Write-Host "  [OK] $t" -ForegroundColor Green }
function Falha($t) { Write-Host ""; Write-Host "  [PROBLEMA] $t" -ForegroundColor Red; Write-Host ""; Read-Host "Pressione Enter para fechar"; exit 1 }

# 1. Node.js
Titulo "1/5 Verificando o Node.js"
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Start-Process "https://nodejs.org/pt-br/download"
  Falha "Node.js nao encontrado. Abri o site: instale a versao LTS (22 ou mais nova) e rode o INSTALAR.bat de novo."
}
$ver = (& node -v).Trim()
$major = [int]($ver.TrimStart('v').Split('.')[0])
if ($major -lt 22) {
  Start-Process "https://nodejs.org/pt-br/download"
  Falha "Seu Node.js e $ver. O sistema precisa da versao 22 ou mais nova. Instale a LTS atual e rode de novo."
}
Ok "Node.js $ver"

# 2. PostgreSQL
Titulo "2/5 Verificando o PostgreSQL"
$psql = (Get-Command psql -ErrorAction SilentlyContinue).Source
if (-not $psql) {
  $psql = Get-ChildItem "C:\Program Files\PostgreSQL\*\bin\psql.exe" -ErrorAction SilentlyContinue |
    Sort-Object { [int]($_.Directory.Parent.Name -replace '\D', '') } -Descending |
    Select-Object -First 1 -ExpandProperty FullName
}
if (-not $psql) {
  Start-Process "https://www.postgresql.org/download/windows/"
  Falha "PostgreSQL nao encontrado. Abri o site: baixe o instalador (versao 16 ou mais nova), anote a senha do usuario 'postgres' e rode o INSTALAR.bat de novo."
}
Ok "PostgreSQL encontrado: $psql"

# 3. Banco de dados do sistema
Titulo "3/5 Criando o banco de dados do sistema"
$envFile = Join-Path $PSScriptRoot "apps\api\.env"
if (-not (Test-Path $envFile)) { Falha "Arquivo apps\api\.env nao encontrado." }
$line = Select-String -Path $envFile -Pattern '^DATABASE_URL=(.+)$' | Select-Object -First 1
if (-not $line) { Falha "DATABASE_URL nao encontrada no apps\api\.env." }
$url = $line.Matches[0].Groups[1].Value.Trim()
if ($url -notmatch '^postgres(ql)?://([^:]+):([^@]+)@([^:/]+):(\d+)/(.+)$') { Falha "DATABASE_URL em formato inesperado." }
$dbUser = [Uri]::UnescapeDataString($Matches[2]); $dbPass = [Uri]::UnescapeDataString($Matches[3]); $dbHost = $Matches[4]; $dbPort = [int]$Matches[5]; $dbName = [Uri]::UnescapeDataString($Matches[6])
if ($dbUser -notmatch '^[A-Za-z_][A-Za-z0-9_]{0,62}$') { Falha "O usuário do banco em DATABASE_URL deve conter apenas letras, números e sublinhado (começando por letra ou _)." }
if ($dbName -notmatch '^[A-Za-z_][A-Za-z0-9_]{0,62}$') { Falha "O nome do banco em DATABASE_URL deve conter apenas letras, números e sublinhado (começando por letra ou _)." }
if ($dbPort -lt 1 -or $dbPort -gt 65535) { Falha "A porta do PostgreSQL em DATABASE_URL é inválida." }
if ($dbHost -notmatch '^[A-Za-z0-9._-]+$') { Falha "O host do PostgreSQL em DATABASE_URL contém caracteres não permitidos pelo instalador." }
$dbPassSql = $dbPass.Replace("'", "''")

Write-Host "  Digite a senha do usuario 'postgres' (a que voce definiu ao instalar o PostgreSQL)."
$sec = Read-Host "  Senha do postgres" -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
try { $env:PGPASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }

function Psql($sql) {
  $out = & $psql -h $dbHost -p $dbPort -U postgres -d postgres -tA -v ON_ERROR_STOP=1 -c $sql 2>&1
  if ($LASTEXITCODE -ne 0) { Falha "O PostgreSQL recusou o comando. Senha do 'postgres' correta? Detalhe: $out" }
  return ($out | Out-String).Trim()
}

$roleExists = Psql "SELECT 1 FROM pg_roles WHERE rolname = '$dbUser'"
if ($roleExists -eq '1') {
  Psql "ALTER ROLE `"$dbUser`" WITH LOGIN PASSWORD '$dbPassSql'" | Out-Null
  Ok "Usuario '$dbUser' ja existia (senha sincronizada com o .env)"
} else {
  Psql "CREATE ROLE `"$dbUser`" WITH LOGIN PASSWORD '$dbPassSql'" | Out-Null
  Ok "Usuario '$dbUser' criado"
}
$dbExists = Psql "SELECT 1 FROM pg_database WHERE datname = '$dbName'"
if ($dbExists -eq '1') {
  Ok "Banco '$dbName' ja existia (nada foi apagado)"
} else {
  Psql "CREATE DATABASE `"$dbName`" OWNER `"$dbUser`"" | Out-Null
  Ok "Banco '$dbName' criado"
}
Remove-Item Env:\PGPASSWORD

# 4. Dependencias e tabelas
Titulo "4/5 Instalando dependencias (pode levar alguns minutos)"
& npm ci
if ($LASTEXITCODE -ne 0) { Falha "npm ci falhou. Veja a mensagem acima." }
Ok "Dependencias instaladas"
& npm run db:migrate
if ($LASTEXITCODE -ne 0) { Falha "Nao foi possivel criar as tabelas. Veja a mensagem acima." }
Ok "Tabelas prontas"

# 5. Administrador
Titulo "5/5 Primeiro administrador"
$resp = Read-Host "  Criar um superadministrador agora? (S/N)"
if ($resp -match '^[sS]') {
  & npm run admin:create
}

Write-Host ""
Write-Host "Instalacao concluida." -ForegroundColor Green
Write-Host "Proximos passos:"
Write-Host "  1) Cole as chaves das IAs no arquivo apps\api\.env (vou abri-lo no Bloco de Notas agora)."
Write-Host "  2) De dois cliques em INICIAR.bat para ligar o sistema."
Write-Host ""
Start-Process notepad.exe $envFile
Read-Host "Pressione Enter para fechar"
