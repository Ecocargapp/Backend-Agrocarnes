#!/usr/bin/env bash
# Respaldo diario de la base de datos agrocarnes.
# Lo instala setup-servidor.sh en cron (02:30 todos los días). Uso manual:
#   bash /var/www/agrocarnes-backend/scripts/respaldo-bd.sh
# Deja archivos comprimidos en /var/backups/agrocarnes y conserva 30 días.
# Necesita sudo sin contraseña para el usuario que lo corre (ubuntu en EC2).
set -euo pipefail

DEST=/var/backups/agrocarnes
DIAS=30
ENV_FILE="$(dirname "$0")/../.env"

set -a; . "$ENV_FILE"; set +a
sudo mkdir -p "$DEST"
sudo chown "$(id -u):$(id -g)" "$DEST"
chmod 700 "$DEST"

ARCHIVO="$DEST/agrocarnes-$(date +%Y%m%d-%H%M%S).sql.gz"
TMP="$ARCHIVO.parcial"
trap 'rm -f "$TMP"' EXIT
# Desde la migración 023 las tablas tienen Row Level Security forzada y el
# usuario de la app no puede volcarlas completas (pg_dump se detiene). El
# respaldo corre como el superusuario postgres del servidor (conexión local por
# socket), que sí lee todas las filas de todas las empresas.
sudo -n -u postgres pg_dump -d "$PGDATABASE" --no-owner --no-privileges | gzip -9 > "$TMP"
gzip -t "$TMP"
chmod 600 "$TMP"
mv "$TMP" "$ARCHIVO"

find "$DEST" -name 'agrocarnes-*.sql.gz' -mtime +"$DIAS" -delete
echo "Respaldo OK: $ARCHIVO ($(du -h "$ARCHIVO" | cut -f1))"
