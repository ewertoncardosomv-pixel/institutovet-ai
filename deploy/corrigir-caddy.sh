#!/usr/bin/env bash
# Registra ia.4vetmkt.com.br no Caddy, validando antes e recarregando SEM reiniciar. Nao mexe nos outros sites.
set -uo pipefail
cd "$(dirname "$0")"
CADDY=gestao-caddy-1
DOMAIN=ia.4vetmkt.com.br
CFILE=$(docker inspect "$CADDY" --format '{{range .Mounts}}{{if eq .Destination "/etc/caddy/Caddyfile"}}{{.Source}}{{end}}{{end}}')
echo "Arquivo no servidor: $CFILE"
if grep -q "^$DOMAIN" "$CFILE"; then
  echo "Bloco ja esta no arquivo."
else
  cp "$CFILE" "$CFILE.antes-ivai2"
  cat caddy-ivai.conf >> "$CFILE"
  echo "Bloco adicionado (backup: $CFILE.antes-ivai2)."
fi
docker cp "$CFILE" "$CADDY":/tmp/Caddyfile.new
echo "--- Validando dentro do Caddy ---"
if docker exec "$CADDY" caddy validate --config /tmp/Caddyfile.new --adapter caddyfile 2>&1 | tail -15; then :; fi
if docker exec "$CADDY" caddy validate --config /tmp/Caddyfile.new --adapter caddyfile >/dev/null 2>&1; then
  docker exec "$CADDY" caddy reload --config /tmp/Caddyfile.new --adapter caddyfile 2>&1 | tail -5
  echo "PRONTO. Aguarde 1 a 2 minutos e abra https://$DOMAIN"
else
  echo "Configuracao INVALIDA. Nada foi recarregado. Voltando ao backup."
  [ -f "$CFILE.antes-ivai2" ] && cp "$CFILE.antes-ivai2" "$CFILE"
  exit 1
fi
