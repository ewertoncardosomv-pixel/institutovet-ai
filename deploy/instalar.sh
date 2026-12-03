#!/usr/bin/env bash
# Instala o INSTITUTOVET AI no servidor. Nao altera os outros sistemas.
set -euo pipefail
cd "$(dirname "$0")"
DOMAIN=ia.4vetmkt.com.br
CADDY=gestao-caddy-1

echo "== 1/5 Conferindo espaco em disco"
AVAIL=$(df --output=avail -BG / | tail -1 | tr -dc 0-9)
echo "Livre: ${AVAIL} GB"
if [ "$AVAIL" -lt 5 ]; then echo "PARE: menos de 5 GB livres. Nada foi instalado."; exit 1; fi

echo "== 2/5 Descobrindo a rede do Caddy"
NET=$(docker inspect "$CADDY" --format '{{range $k,$v := .NetworkSettings.Networks}}{{println $k}}{{end}}' | head -1)
[ -n "$NET" ] || { echo "Nao achei a rede do Caddy."; exit 1; }
echo "Rede: $NET"

echo "== 3/5 Criando configuracao (.env)"
if [ ! -f .env ]; then
  umask 077
  cat > .env <<EOF
CADDY_NETWORK=$NET
DB_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -hex 48)
NODE_ENV=production
PORT=3333
HOST=0.0.0.0
ADMIN_ORIGIN=https://$DOMAIN
TRUST_PROXY=172.16.0.0/12,10.0.0.0/8,192.168.0.0/16
STUDIO_MEDIA_DIR=/data/media
STUDIO_MEDIA_BACKUP_DIR=/data/backups/studio-media
BACKUP_DIR=/data/backups
OPENAI_API_KEY=
GEMINI_API_KEY=
ANTHROPIC_API_KEY=
EOF
  echo "Criado deploy/.env (as chaves das IAs ficam vazias por enquanto)."
else
  echo "deploy/.env ja existe; mantido."
fi

echo "== 4/5 Construindo e iniciando (pode levar varios minutos)"
docker compose up -d --build
docker builder prune -f >/dev/null 2>&1 || true

echo "== 5/5 Registrando o endereco no Caddy"
CFILE=$(docker inspect "$CADDY" --format '{{range .Mounts}}{{if eq .Destination "/etc/caddy/Caddyfile"}}{{.Source}}{{end}}{{end}}')
if [ -z "$CFILE" ] || [ ! -f "$CFILE" ]; then
  echo "Nao achei o Caddyfile sozinho. Aplicacao no ar, mas sem endereco. Mande este resultado:"
  docker inspect "$CADDY" --format '{{range .Mounts}}{{println .Destination .Source}}{{end}}'
  exit 1
fi
if grep -q "^$DOMAIN" "$CFILE"; then
  echo "Endereco ja estava no Caddy."
else
  cp "$CFILE" "$CFILE.antes-ivai"
  cat >> "$CFILE" <<EOF

# INSTITUTOVET AI (contêiner em /root/institutovet-ai/deploy, mesma rede Docker)
$DOMAIN {
	encode zstd gzip
	header {
		Strict-Transport-Security "max-age=31536000"
		-Server
	}
	request_body {
		max_size 100MB
	}
	reverse_proxy ivai-web:80 {
		transport http {
			read_timeout 15m
			write_timeout 15m
		}
	}
}
EOF
  if docker exec "$CADDY" caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1; then
    docker exec "$CADDY" caddy reload --config /etc/caddy/Caddyfile
    echo "Caddy recarregado."
  else
    cat "$CFILE.antes-ivai" > "$CFILE"
    echo "Configuracao do Caddy invalida: voltei ao arquivo anterior. Os outros sites nao foram afetados."
    exit 1
  fi
fi
echo
docker compose ps
echo "PRONTO: https://$DOMAIN (o certificado pode levar 1 a 2 minutos)."
