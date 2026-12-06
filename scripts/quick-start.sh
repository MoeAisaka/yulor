#!/usr/bin/env sh
# Foolproof one-line Yulor self-hosted server quick-start (no git, Node.js, or pnpm required).
#
# Local 30-second trial (http://localhost:4193):
#   curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/quick-start.sh | sh
#
# Public domain with automatic Let's Encrypt HTTPS (via built-in Caddy):
#   curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/quick-start.sh | sh -s -- --domain yulor.example.com
set -eu

INSTALL_DIR="${YULOR_INSTALL_DIR:-./yulor-server}"
DOMAIN=""
PUBLIC_ORIGIN_OVERRIDE=""
EXTERNAL_DB_URL=""
PORT="4193"
BIND_IP="127.0.0.1"
VERSION="${YULOR_VERSION:-latest}"
MULTI_ACCOUNT="1"
SETUP_LANG=""
LAN_MODE="0"
INTERACTIVE="0"

usage() {
  cat <<'EOF'
Yulor quick-start installer

Usage:
  quick-start.sh [options]

Options:
  --interactive            Launch interactive bilingual guided wizard (scripts/setup.sh)
  --domain <host>          Public domain for automatic HTTPS via built-in Caddy (e.g. yulor.example.com)
  --public-origin <url>    Canonical public URL behind an existing reverse proxy / tunnel (CF Tunnel, FRP, Nginx)
  --lan                    Expose on LAN (bind 0.0.0.0 + detect LAN IP)
  --external-db-url <url>  Use an existing external MySQL 8.x (mysql://user:pass@host:3306/db)
  --dir <path>             Installation directory (default: ./yulor-server)
  --port <port>            Local HTTP port when not using --domain (default: 4193)
  --bind <ip>              Host bind IP for direct HTTP access (default: 127.0.0.1)
  --version <tag>          Docker image tag on ghcr.io/moeaisaka/yulor (default: latest)
  --lang <zh-Hans|en>      Pre-select browser first-run language
  --multi-account          Enable multi-account invitations and resource sharing (default: enabled)
  --single-account         Disable multi-account invitations
  -h, --help               Show this help
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --interactive|-i) INTERACTIVE="1"; shift ;;
    --domain) DOMAIN="$2"; shift 2 ;;
    --domain=*) DOMAIN="${1#*=}"; shift ;;
    --public-origin) PUBLIC_ORIGIN_OVERRIDE="$2"; shift 2 ;;
    --public-origin=*) PUBLIC_ORIGIN_OVERRIDE="${1#*=}"; shift ;;
    --external-db-url) EXTERNAL_DB_URL="$2"; shift 2 ;;
    --external-db-url=*) EXTERNAL_DB_URL="${1#*=}"; shift ;;
    --lan) LAN_MODE="1"; BIND_IP="0.0.0.0"; shift ;;
    --dir) INSTALL_DIR="$2"; shift 2 ;;
    --dir=*) INSTALL_DIR="${1#*=}"; shift ;;
    --port) PORT="$2"; shift 2 ;;
    --port=*) PORT="${1#*=}"; shift ;;
    --bind) BIND_IP="$2"; shift 2 ;;
    --bind=*) BIND_IP="${1#*=}"; shift ;;
    --version) VERSION="$2"; shift 2 ;;
    --version=*) VERSION="${1#*=}"; shift ;;
    --lang) SETUP_LANG="$2"; shift 2 ;;
    --lang=*) SETUP_LANG="${1#*=}"; shift ;;
    --multi-account) MULTI_ACCOUNT="1"; shift ;;
    --single-account) MULTI_ACCOUNT="0"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 1 ;;
  esac
done

if [ "$INTERACTIVE" = "1" ]; then
  SCRIPT_DIR="$(cd "$(dirname "$0")" 2>/dev/null && pwd || true)"
  if [ -n "$SCRIPT_DIR" ] && [ -f "${SCRIPT_DIR}/setup.sh" ]; then
    exec sh "${SCRIPT_DIR}/setup.sh" --dir "$INSTALL_DIR" --version "$VERSION"
  else
    exec sh -c 'curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/setup.sh | sh -s -- "$@"' _ --dir "$INSTALL_DIR" --version "$VERSION"
  fi
fi

say() { printf '\n\033[1m==> %s\033[0m\n' "$1"; }
die() { printf '\n\033[31merror: %s\033[0m\n' "$1" >&2; exit 1; }

command -v docker >/dev/null 2>&1 || die "Docker is required. Install Docker Desktop or Docker Engine first: https://docs.docker.com/get-docker/"
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is required ('docker compose' not available)."

rand_hex() {
  bytes="$1"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  elif [ -r /dev/urandom ]; then
    od -An -N "$bytes" -tx1 /dev/urandom | tr -d ' \n'
  else
    die "Neither openssl nor /dev/urandom is available to generate random secrets."
  fi
}

mkdir -p "$INSTALL_DIR"
INSTALL_DIR="$(cd "$INSTALL_DIR" && pwd)"
cd "$INSTALL_DIR"

if [ -n "$DOMAIN" ]; then
  # Strip any accidental scheme or trailing slash
  DOMAIN="$(printf '%s' "$DOMAIN" | sed -E 's#^https?://##; s#/.*$##')"
  ORIGIN="https://${DOMAIN}"
elif [ -n "$PUBLIC_ORIGIN_OVERRIDE" ]; then
  ORIGIN="$(printf '%s' "$PUBLIC_ORIGIN_OVERRIDE" | sed -E 's#/$##')"
elif [ "$LAN_MODE" = "1" ]; then
  LAN_IP="$(ip route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") {print $(i+1); exit}}' || ipconfig getifaddr en0 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}' || echo 127.0.0.1)"
  ORIGIN="http://${LAN_IP}:${PORT}"
else
  ORIGIN="http://localhost:${PORT}"
fi

if [ ! -f .env ]; then
  say "Generating private configuration in ${INSTALL_DIR}/.env"
  MYSQL_PASSWORD="$(rand_hex 24)"
  MYSQL_ROOT_PASSWORD="$(rand_hex 24)"
  LMC_MASTER_KEY="$(rand_hex 32)"
  SETUP_TOKEN=""
  case "$ORIGIN" in
    http://localhost:*|http://127.0.0.1:*) ;;
    *) SETUP_TOKEN="$(rand_hex 16)" ;;
  esac
  umask 077
  cat > .env <<EOF
YULOR_VERSION=${VERSION}
LMC_MASTER_KEY=${LMC_MASTER_KEY}
LMC_PUBLIC_ORIGIN=${ORIGIN}
PUBLIC_URL=${ORIGIN}
PORT=${PORT}
YULOR_BIND_IP=${BIND_IP}
LMC_MULTI_ACCOUNT_ENABLED=${MULTI_ACCOUNT}
EOF
  if [ -n "$EXTERNAL_DB_URL" ]; then
    cat >> .env <<EOF
DATABASE_URL=${EXTERNAL_DB_URL}
EOF
  else
    cat >> .env <<EOF
MYSQL_DATABASE=lmc
MYSQL_USER=lmc
MYSQL_PASSWORD=${MYSQL_PASSWORD}
MYSQL_ROOT_PASSWORD=${MYSQL_ROOT_PASSWORD}
EOF
  fi
  if [ -n "$DOMAIN" ]; then
    cat >> .env <<EOF
YULOR_DOMAIN=${DOMAIN}
EOF
  fi
  if [ -n "$SETUP_TOKEN" ]; then
    cat >> .env <<EOF
LMC_SETUP_TOKEN=${SETUP_TOKEN}
EOF
  fi
  if [ -n "$DOMAIN" ] || [ -n "$PUBLIC_ORIGIN_OVERRIDE" ] || [ "$LAN_MODE" = "1" ]; then
    cat >> .env <<EOF
LMC_TRUSTED_PROXIES=127.0.0.1/32,::1/128,172.16.0.0/12,10.0.0.0/8,192.168.0.0/16
EOF
  fi
else
  say "Keeping existing ${INSTALL_DIR}/.env (secrets are never overwritten)"
  ORIGIN="$(grep -E '^LMC_PUBLIC_ORIGIN=' .env | head -n 1 | cut -d= -f2-)"
  DOMAIN="$(grep -E '^YULOR_DOMAIN=' .env 2>/dev/null | head -n 1 | cut -d= -f2- || true)"
  SETUP_TOKEN="$(grep -E '^LMC_SETUP_TOKEN=' .env 2>/dev/null | head -n 1 | cut -d= -f2- || true)"
  if [ -z "$EXTERNAL_DB_URL" ] && grep -qE '^DATABASE_URL=' .env 2>/dev/null && ! grep -qE '^MYSQL_PASSWORD=' .env 2>/dev/null; then
    EXTERNAL_DB_URL="external"
  fi
fi

say "Writing docker-compose.yml"
if [ -n "$EXTERNAL_DB_URL" ]; then
cat > docker-compose.yml <<'EOF'
name: yulor

services:
  yulor:
    image: ghcr.io/moeaisaka/yulor:${YULOR_VERSION:-latest}
    restart: unless-stopped
    env_file:
      - path: .env
        required: false
    extra_hosts:
      - 'host.docker.internal:host-gateway'
    environment:
      LMC_BIND_HOST: 0.0.0.0
      LMC_WEB_DIR: /srv/web
      DATA_DIR: /srv/data
      PORT: ${PORT:-4193}
    ports:
      - '${YULOR_BIND_IP:-127.0.0.1}:${PORT:-4193}:${PORT:-4193}'
    volumes:
      - yulor-data:/srv/data
    healthcheck:
      test: ['CMD-SHELL', 'node -e "fetch(\"http://127.0.0.1:\" + (process.env.PORT || 4193) + \"/health\").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"']
      interval: 10s
      timeout: 5s
      retries: 12
      start_period: 25s

  caddy:
    image: caddy:2-alpine
    profiles: ['caddy']
    restart: unless-stopped
    environment:
      YULOR_DOMAIN: ${YULOR_DOMAIN:?Set YULOR_DOMAIN in .env}
    ports:
      - '80:80'
      - '443:443'
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data
      - caddy-config:/config
    depends_on:
      yulor:
        condition: service_healthy

volumes:
  yulor-data:
  caddy-data:
  caddy-config:
EOF
else
cat > docker-compose.yml <<'EOF'
name: yulor

services:
  mysql:
    image: mysql:8.4
    restart: unless-stopped
    environment:
      MYSQL_DATABASE: ${MYSQL_DATABASE:-lmc}
      MYSQL_USER: ${MYSQL_USER:-lmc}
      MYSQL_PASSWORD: ${MYSQL_PASSWORD:?Set MYSQL_PASSWORD in .env}
      MYSQL_ROOT_PASSWORD: ${MYSQL_ROOT_PASSWORD:?Set MYSQL_ROOT_PASSWORD in .env}
    command: ['--character-set-server=utf8mb4', '--collation-server=utf8mb4_bin']
    volumes:
      - mysql-data:/var/lib/mysql
    healthcheck:
      test: ['CMD-SHELL', 'mysqladmin ping -h 127.0.0.1 --silent']
      interval: 5s
      timeout: 5s
      retries: 30

  yulor:
    image: ghcr.io/moeaisaka/yulor:${YULOR_VERSION:-latest}
    restart: unless-stopped
    env_file:
      - path: .env
        required: false
    environment:
      DATABASE_URL: mysql://${MYSQL_USER:-lmc}:${MYSQL_PASSWORD}@mysql:3306/${MYSQL_DATABASE:-lmc}
      LMC_BIND_HOST: 0.0.0.0
      LMC_WEB_DIR: /srv/web
      DATA_DIR: /srv/data
      PORT: ${PORT:-4193}
    ports:
      - '${YULOR_BIND_IP:-127.0.0.1}:${PORT:-4193}:${PORT:-4193}'
    volumes:
      - yulor-data:/srv/data
    depends_on:
      mysql:
        condition: service_healthy
    healthcheck:
      test: ['CMD-SHELL', 'node -e "fetch(\"http://127.0.0.1:\" + (process.env.PORT || 4193) + \"/health\").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"']
      interval: 10s
      timeout: 5s
      retries: 12
      start_period: 25s

  caddy:
    image: caddy:2-alpine
    profiles: ['caddy']
    restart: unless-stopped
    environment:
      YULOR_DOMAIN: ${YULOR_DOMAIN:?Set YULOR_DOMAIN in .env}
    ports:
      - '80:80'
      - '443:443'
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data
      - caddy-config:/config
    depends_on:
      yulor:
        condition: service_healthy

volumes:
  mysql-data:
  yulor-data:
  caddy-data:
  caddy-config:
EOF
fi

if [ -n "$DOMAIN" ] && [ ! -f Caddyfile ]; then
  cat > Caddyfile <<'EOF'
{$YULOR_DOMAIN} {
    encode zstd gzip
    reverse_proxy yulor:4193 {
        header_up Host {host}
        header_up X-Real-IP {remote_host}
    }
}
EOF
fi

say "Pulling prebuilt images and starting Yulor"
if [ -n "$DOMAIN" ]; then
  docker compose --profile caddy pull
  docker compose --profile caddy up -d --wait
else
  docker compose pull
  docker compose up -d --wait
fi

say "Yulor is up and running!"
cat <<EOF

  Open in browser:  ${ORIGIN}
EOF
LANG_SUFFIX=""
if [ -n "$SETUP_LANG" ]; then
  LANG_SUFFIX="&lang=${SETUP_LANG}"
fi
if [ -n "${SETUP_TOKEN:-}" ]; then
  cat <<EOF
  First-run setup:  ${ORIGIN}/?setup=${SETUP_TOKEN}${LANG_SUFFIX}
  (One-time token:  ${SETUP_TOKEN})
EOF
else
  if [ -n "$SETUP_LANG" ]; then
    cat <<EOF
  First-run setup:  Open ${ORIGIN}/?lang=${SETUP_LANG} in your browser to create your admin account.
EOF
  else
    cat <<EOF
  First-run setup:  Open ${ORIGIN} in your browser to create your admin account.
EOF
  fi
fi
cat <<EOF

  Connect any Mac / Linux execution machine in one command:
    curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.sh | sh -s -- --connect ${ORIGIN}

  Connect any Windows machine (PowerShell):
    \$env:YULOR_CONNECT="${ORIGIN}"; irm https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.ps1 | iex

  Manage this server:
    cd "${INSTALL_DIR}"
    docker compose logs -f yulor
    docker compose pull && docker compose up -d
EOF
