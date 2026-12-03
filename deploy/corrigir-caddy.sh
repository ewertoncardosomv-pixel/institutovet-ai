#!/usr/bin/env bash
# Diagnostica e corrige o registro de ia.4vetmkt.com.br no Caddy. Nao mexe nos outros sites.
set -uo pipefail
CADDY=gestao-caddy-1
DOMAIN=ia.4vetmkt.com.br
CFILE=$(docker inspect "$CADDY" --format '{{range .Mounts}}{{if eq .Destination "/etc/caddy/Caddyfile"}}{{.Source}}{{end}}{{end}}')
echo "Arquivo no servidor: $CFILE"
H=$(grep -c "$DOMAIN" "$CFILE" 2>/dev/null || echo 0)
C=$(docker exec "$CADDY" grep -c "$DOMAIN" /etc/caddy/Caddyfile 2>/dev/null || echo 0)
echo "Linhas com o dominio -> no servidor: $H | dentro do Caddy: $C"
if [ "$H" -eq 0 ]; then
  echo "O bloco nao esta no arquivo do servidor. Mande este resultado para o suporte."; exit 1
fi
if [ "$C" -gt 0 ]; then
  echo "O Caddy ja enxerga o bloco. Recarregando."
  docker exec "$CADDY" caddy reload --config /etc/caddy/Caddyfile; exit $?
fi
echo "Caddy enxerga uma versao antiga do arquivo. Validando o arquivo novo antes de reiniciar..."
if docker run --rm -v "$CFILE":/etc/caddy/Caddyfile:ro caddy:2-alpine caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1; then
  echo "Arquivo valido. Reiniciando o Caddy (alguns segundos)."
  docker restart "$CADDY"
  sleep 8
  docker exec "$CADDY" grep -c "$DOMAIN" /etc/caddy/Caddyfile
  docker ps --format 'table {{.Names}}\t{{.Status}}' | grep -i caddy
  echo "PRONTO. Aguarde 1 a 2 minutos e abra https://$DOMAIN"
else
  echo "Arquivo novo NAO e valido. Nada foi reiniciado. Voltando ao backup."
  cp "$CFILE.antes-ivai" "$CFILE"; exit 1
fi
