#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Installation de QuickServe (Order-Stream) sur un VPS Ubuntu neuf.
#
# Avant de lancer :
#   1. DNS : un enregistrement A "quickserve" -> IP du nouveau VPS
#      (et le domaine écrit dans le fichier Caddyfile).
#   2. Se connecter au VPS : ssh ubuntu@IP   puis   sudo -i
#
# Installation neuve (avec données de démo) :
#   curl -fsSL https://raw.githubusercontent.com/Falitokiniaina/Order-Stream/main/install.sh | bash
#
# Installation en restaurant une sauvegarde (.sql.gz copiée sur le VPS) :
#   curl -fsSL https://raw.githubusercontent.com/Falitokiniaina/Order-Stream/main/install.sh | bash -s -- /root/db_AAAA-MM-JJ_HHMM.sql.gz
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

REPO="https://github.com/Falitokiniaina/Order-Stream.git"
APP_DIR="/opt/Order-Stream"
DATA_DIR="/srv/orderstream"
BACKUP_FILE="${1:-}"

if [ "$(id -u)" -ne 0 ]; then
  echo "Lancez ce script en root (sudo -i)."; exit 1
fi
if [ -n "$BACKUP_FILE" ] && [ ! -f "$BACKUP_FILE" ]; then
  echo "Sauvegarde introuvable : $BACKUP_FILE"; exit 1
fi

echo "==> 1/6 Mise à jour du système"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get upgrade -yq
apt-get install -yq git curl ufw openssl

echo "==> 2/6 Installation de Docker"
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi

echo "==> 3/6 Pare-feu (SSH, HTTP, HTTPS)"
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443
ufw --force enable

echo "==> 4/6 Récupération du code"
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" pull
else
  git clone "$REPO" "$APP_DIR"
fi
cd "$APP_DIR"

if [ ! -f .env ]; then
  echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)" > .env
  chmod 600 .env
  echo "    Mot de passe de la base généré dans $APP_DIR/.env"
fi
mkdir -p "$DATA_DIR/pgdata" "$DATA_DIR/backups" "$DATA_DIR/caddy/data" "$DATA_DIR/caddy/config"

echo "==> 5/6 Construction des images (plusieurs minutes)"
docker compose build

echo "==> 6/6 Base de données et démarrage"
docker compose up -d db
until docker compose exec -T db pg_isready -U orderstream >/dev/null 2>&1; do sleep 2; done

if [ -n "$BACKUP_FILE" ]; then
  echo "    Restauration de $BACKUP_FILE"
  gunzip -c "$BACKUP_FILE" | docker compose exec -T db psql -q -U orderstream orderstream
  docker compose run --rm -T migrate
else
  docker compose run --rm -T migrate
  docker compose run --rm -T seed
fi

docker compose up -d --remove-orphans
docker compose ps

DOMAIN="$(head -n1 Caddyfile | awk '{print $1}')"
echo
echo "Terminé. Application : https://$DOMAIN"
echo "Mot de passe de la base (pour DBeaver) : $(cut -d= -f2 .env)"
echo "Pensez à changer les mots de passe par défaut dans https://$DOMAIN/admin"
