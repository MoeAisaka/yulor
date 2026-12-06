#!/usr/bin/env sh
# Interactive bilingual Yulor Centre guided deployment wizard (macOS / Linux / NAS).
#
# Run directly:
#   curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/setup.sh | sh
#   # or locally:
#   sh scripts/setup.sh [--lang zh|en] [--dir ./yulor-server] [--version latest]
set -eu

INSTALL_DIR="${YULOR_INSTALL_DIR:-./yulor-server}"
VERSION="${YULOR_VERSION:-latest}"
LANG_CHOICE="${YULOR_SETUP_LANG:-}"
DRY_RUN="0"
NON_INTERACTIVE="${YULOR_NON_INTERACTIVE:-0}"

while [ $# -gt 0 ]; do
  case "$1" in
    --lang) LANG_CHOICE="$2"; shift 2 ;;
    --lang=*) LANG_CHOICE="${1#*=}"; shift ;;
    --dir) INSTALL_DIR="$2"; shift 2 ;;
    --dir=*) INSTALL_DIR="${1#*=}"; shift ;;
    --version) VERSION="$2"; shift 2 ;;
    --version=*) VERSION="${1#*=}"; shift ;;
    --dry-run) DRY_RUN="1"; shift ;;
    --yes|-y|--non-interactive) NON_INTERACTIVE="1"; shift ;;
    -h|--help)
      cat <<'EOF'
Yulor interactive server setup wizard (macOS / Linux / NAS)

Usage:
  setup.sh [--lang zh|en] [--dir ./yulor-server] [--version latest] [--yes] [--dry-run]
EOF
      exit 0
      ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

# Support `curl ... | sh` by reading interactive prompts from /dev/tty when available
TTY_IN="/dev/stdin"
HAS_TTY="0"
if [ "$NON_INTERACTIVE" != "1" ]; then
  if [ -t 0 ]; then
    HAS_TTY="1"
  elif [ -r /dev/tty ]; then
    TTY_IN="/dev/tty"
    HAS_TTY="1"
  fi
fi

ask() {
  prompt="$1"
  default="$2"
  if [ "$HAS_TTY" != "1" ]; then
    printf '%s' "$default"
    return
  fi
  if [ -n "$default" ]; then
    printf '%s [%s]: ' "$prompt" "$default" >&2
  else
    printf '%s: ' "$prompt" >&2
  fi
  IFS= read -r ans < "$TTY_IN" || ans=""
  if [ -z "$ans" ]; then
    printf '%s' "$default"
  else
    printf '%s' "$ans"
  fi
}

ask_secret() {
  prompt="$1"
  if [ "$HAS_TTY" != "1" ]; then
    printf ''
    return
  fi
  printf '%s: ' "$prompt" >&2
  if command -v stty >/dev/null 2>&1; then
    stty -echo < "$TTY_IN" 2>/dev/null || true
    IFS= read -r ans < "$TTY_IN" || ans=""
    stty echo < "$TTY_IN" 2>/dev/null || true
    printf '\n' >&2
  else
    IFS= read -r ans < "$TTY_IN" || ans=""
  fi
  printf '%s' "$ans"
}

# Step 0: Language selection
if [ -z "$LANG_CHOICE" ]; then
  if [ "$HAS_TTY" = "1" ]; then
    printf '\n\033[1m============================================================\033[0m\n' >&2
    printf '\033[1m  Yulor Self-Hosted Deployment Wizard / Yulor 傻瓜式引导部署\033[0m\n' >&2
    printf '\033[1m============================================================\033[0m\n' >&2
    printf '  1) 简体中文 (默认)\n' >&2
    printf '  2) English\n' >&2
    lang_ans="$(ask 'Choose language / 请选择语言 (1/2)' '1')"
    case "$lang_ans" in
      2|en|EN|english) LANG_CHOICE="en" ;;
      *) LANG_CHOICE="zh" ;;
    esac
  else
    case "${LC_ALL:-${LANG:-}}" in
      zh*|ZH*) LANG_CHOICE="zh" ;;
      *) LANG_CHOICE="en" ;;
    esac
  fi
fi

IS_ZH="0"
WEB_LANG="en"
case "$LANG_CHOICE" in
  zh|zh-CN|zh-Hans|1) IS_ZH="1"; WEB_LANG="zh-Hans" ;;
esac

msg() {
  if [ "$IS_ZH" = "1" ]; then printf '%s' "$1"; else printf '%s' "$2"; fi
}

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$(msg "$1" "$2")"; }
ok()  { printf '  \033[32m✓\033[0m %s\n' "$(msg "$1" "$2")"; }
warn(){ printf '  \033[33m!\033[0m %s\n' "$(msg "$1" "$2")"; }
die() { printf '\n\033[31merror: %s\033[0m\n' "$(msg "$1" "$2")" >&2; exit 1; }

rand_hex() {
  bytes="$1"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  elif [ -r /dev/urandom ]; then
    od -An -N "$bytes" -tx1 /dev/urandom | tr -d ' \n'
  else
    die "缺少 openssl 或 /dev/urandom，无法生成安全密钥。" "Neither openssl nor /dev/urandom is available to generate secrets."
  fi
}

detect_lan_ip() {
  ip=""
  if command -v ip >/dev/null 2>&1; then
    ip="$(ip route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") {print $(i+1); exit}}' || true)"
  fi
  if [ -z "$ip" ] && command -v ipconfig >/dev/null 2>&1; then
    ip="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true)"
  fi
  if [ -z "$ip" ] && command -v hostname >/dev/null 2>&1; then
    ip="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
  fi
  printf '%s' "${ip:-192.168.1.100}"
}

port_in_use() {
  p="$1"
  if command -v ss >/dev/null 2>&1; then
    ss -tln 2>/dev/null | awk '{print $4}' | grep -Eq "(:|\\.)${p}$"
  elif command -v lsof >/dev/null 2>&1; then
    lsof -iTCP:"$p" -sTCP:LISTEN -nP >/dev/null 2>&1
  elif command -v netstat >/dev/null 2>&1; then
    netstat -an 2>/dev/null | grep -E "LISTEN" | grep -Eq "(:|\\.)${p}[[:space:]]"
  else
    return 1
  fi
}

tcp_check() {
  host="$1"
  port="$2"
  if command -v nc >/dev/null 2>&1; then
    nc -z -w 4 "$host" "$port" >/dev/null 2>&1
  elif command -v bash >/dev/null 2>&1; then
    bash -c "exec 3<>/dev/tcp/${host}/${port}" >/dev/null 2>&1
  else
    return 0
  fi
}

# Step 1: Environment Preflight
say "第 1/5 步 · 环境与依赖预检" "Step 1/5 · Environment & Dependency Preflight"

OS_NAME="$(uname -s)"
ARCH_NAME="$(uname -m)"
ok "检测到系统: ${OS_NAME} (${ARCH_NAME})" "Detected system: ${OS_NAME} (${ARCH_NAME})"

if ! command -v docker >/dev/null 2>&1; then
  warn "未检测到 Docker。" "Docker is not installed."
  if [ "$OS_NAME" = "Darwin" ]; then
    printf '  %s\n    brew install --cask docker   # or OrbStack: brew install --cask orbstack\n' "$(msg 'macOS 安装建议:' 'macOS install hint:')"
  else
    printf '  %s\n    curl -fsSL https://get.docker.com | sh\n' "$(msg 'Linux 一键安装 Docker:' 'Linux one-line Docker install:')"
  fi
  die "请先安装并启动 Docker 后再重新运行本向导。" "Please install and start Docker, then re-run this wizard."
fi

if ! docker compose version >/dev/null 2>&1; then
  die "未检测到 Docker Compose v2（docker compose 不可用），请升级 Docker。" "Docker Compose v2 ('docker compose') is required."
fi

if [ "$DRY_RUN" != "1" ]; then
  if ! docker info >/dev/null 2>&1; then
    die "Docker 守护进程未运行或当前用户无权限（可尝试启动 Docker Desktop 或使用 sudo）。" "Docker daemon is not reachable (start Docker Desktop or run with sudo)."
  fi
fi
ok "Docker 与 Docker Compose v2 就绪" "Docker & Docker Compose v2 ready"

# Memory advisory
MEM_MB=""
if [ "$OS_NAME" = "Darwin" ] && command -v sysctl >/dev/null 2>&1; then
  MEM_MB="$(sysctl -n hw.memsize 2>/dev/null | awk '{printf "%d", $1/1048576}' || true)"
elif [ -r /proc/meminfo ]; then
  MEM_MB="$(awk '/MemTotal:/ {printf "%d", $2/1024}' /proc/meminfo 2>/dev/null || true)"
fi
if [ -n "$MEM_MB" ]; then
  if [ "$MEM_MB" -lt 1536 ]; then
    warn "可用物理内存约 ${MEM_MB}MB（内置 MySQL 8.4 建议 ≥ 2GB，也可在下一步选择外部 MySQL）。" "System RAM is ~${MEM_MB}MB (2GB+ recommended for built-in MySQL 8.4, or choose an external MySQL next)."
  else
    ok "系统内存充足 (${MEM_MB}MB)" "System memory OK (${MEM_MB}MB)"
  fi
fi

# GHCR connectivity advisory
if command -v curl >/dev/null 2>&1 && [ "$DRY_RUN" != "1" ]; then
  if curl -fsSIL --connect-timeout 4 https://ghcr.io/v2/ >/dev/null 2>&1 || [ "$(curl -s -o /dev/null -w '%{http_code}' --connect-timeout 4 https://ghcr.io/v2/ 2>/dev/null || echo 000)" = "401" ]; then
    ok "GHCR 镜像仓库 (ghcr.io) 连接正常" "GHCR registry (ghcr.io) reachable"
  else
    warn "直连 ghcr.io 较慢或受限；如拉取失败请为 Docker 配置代理或镜像加速。" "Direct access to ghcr.io looks slow/blocked; configure a Docker proxy or mirror if pull fails."
  fi
fi

# Step 2: Install Directory & Network Topology
say "第 2/5 步 · 选择部署目录与网络访问方式" "Step 2/5 · Install Directory & Network Access Mode"

INSTALL_DIR="$(ask "$(msg '部署配置文件目录' 'Deployment directory')" "$INSTALL_DIR")"
mkdir -p "$INSTALL_DIR"
INSTALL_DIR="$(cd "$INSTALL_DIR" && pwd)"

if [ "$IS_ZH" = "1" ]; then
  cat >&2 <<'EOF'

  请选择访问方式：
    1) 本机快速体验（http://localhost:4193，最简单）
    2) 局域网 / 群晖 NAS 访问（自动绑定局域网 IP，手机和内网电脑直连）
    3) 公网域名 + 自动 HTTPS（内置 Caddy 自动签发 Let's Encrypt 证书，需开放 80/443）
    4) 已有反向代理或内网穿透（Nginx / 群晖反代 / Cloudflare Tunnel / FRP / Tailscale）
EOF
else
  cat >&2 <<'EOF'

  Choose how you will access Yulor:
    1) Local machine trial (http://localhost:4193 — fastest)
    2) LAN / Home NAS (accessible on your local network from phones & PCs)
    3) Public domain + Automatic HTTPS (built-in Caddy + Let's Encrypt, needs ports 80/443)
    4) Existing reverse proxy or tunnel (Nginx / Synology / Cloudflare Tunnel / FRP / Tailscale)
EOF
fi

NET_MODE="$(ask "$(msg '请选择网络模式 (1-4)' 'Select network mode (1-4)')" '1')"
PORT="4193"
BIND_IP="127.0.0.1"
DOMAIN=""
ORIGIN="http://localhost:4193"
USE_CADDY="0"
TRUSTED_PROXIES=""
PROXY_SNIPPET_MODE=""

case "$NET_MODE" in
  2)
    LAN_IP="$(detect_lan_ip)"
    LAN_IP="$(ask "$(msg '本机局域网 IP（供手机/其他电脑访问）' 'LAN IP address for browser & agents')" "$LAN_IP")"
    PORT="$(ask "$(msg '监听端口' 'HTTP port')" '4193')"
    BIND_IP="0.0.0.0"
    ORIGIN="http://${LAN_IP}:${PORT}"
    TRUSTED_PROXIES="127.0.0.1/32,::1/128,172.16.0.0/12,10.0.0.0/8,192.168.0.0/16"
    ;;
  3)
    DOMAIN="$(ask "$(msg '请输入已解析到本机的公网域名（如 yulor.example.com）' 'Public domain pointing to this server (e.g. yulor.example.com)')" '')"
    DOMAIN="$(printf '%s' "$DOMAIN" | sed -E 's#^https?://##; s#/.*$##')"
    [ -n "$DOMAIN" ] || die "公网域名不能为空。" "Public domain cannot be empty."
    if port_in_use 80 || port_in_use 443; then
      warn "检测到 80 或 443 端口已被占用！如已有 Nginx/群晖反代，建议改选模式 4。" "Port 80 or 443 appears in use! If you run Nginx/Synology proxy, consider mode 4."
    fi
    ORIGIN="https://${DOMAIN}"
    BIND_IP="127.0.0.1"
    USE_CADDY="1"
    TRUSTED_PROXIES="127.0.0.1/32,::1/128,172.16.0.0/12,10.0.0.0/8,192.168.0.0/16"
    ;;
  4)
    ORIGIN="$(ask "$(msg '外部访问地址（含协议与非标准端口，如 https://yulor.example.com:11455）' 'Canonical public URL (including scheme & port, e.g. https://yulor.example.com)')" 'https://yulor.example.com')"
    ORIGIN="$(printf '%s' "$ORIGIN" | sed -E 's#/$##')"
    PORT="$(ask "$(msg '本机后端监听端口' 'Local backend port')" '4193')"
    BIND_IP="$(ask "$(msg '本机监听地址（同机反代/CF Tunnel 填 127.0.0.1，跨机反代填 0.0.0.0）' 'Local bind IP (127.0.0.1 for local proxy/CF Tunnel, 0.0.0.0 for remote proxy)')" '127.0.0.1')"
    TRUSTED_PROXIES="127.0.0.1/32,::1/128,172.16.0.0/12,10.0.0.0/8,192.168.0.0/16"
    PROXY_SNIPPET_MODE="1"
    ;;
  *)
    PORT="$(ask "$(msg '本机端口' 'Local port')" '4193')"
    BIND_IP="127.0.0.1"
    ORIGIN="http://localhost:${PORT}"
    ;;
esac

if port_in_use "$PORT"; then
  warn "端口 ${PORT} 当前已被占用，如为新部署请确认是否更换端口。" "Port ${PORT} appears to be in use; confirm or choose another port for a fresh install."
fi

# Step 3: Database Configuration
say "第 3/5 步 · 数据库配置" "Step 3/5 · Database Configuration"
if [ "$IS_ZH" = "1" ]; then
  cat >&2 <<'EOF'
  1) 一键内置 MySQL 8.4（推荐，零配置自动初始化并持久化数据卷）
  2) 连接已有外部 MySQL 8.x（如 NAS 已有 MySQL / 云数据库 RDS）
EOF
else
  cat >&2 <<'EOF'
  1) Built-in Docker MySQL 8.4 (Recommended — zero-config persistent volume)
  2) Existing external MySQL 8.x (e.g. NAS MySQL / cloud RDS)
EOF
fi
DB_MODE="$(ask "$(msg '请选择数据库模式 (1/2)' 'Select database mode (1/2)')" '1')"

USE_BUNDLED_MYSQL="1"
EXTERNAL_DATABASE_URL=""
if [ "$DB_MODE" = "2" ]; then
  USE_BUNDLED_MYSQL="0"
  DB_HOST="$(ask "$(msg '外部 MySQL 主机地址（同机可用 host.docker.internal）' 'External MySQL host (use host.docker.internal for host DB)')" 'host.docker.internal')"
  DB_PORT="$(ask "$(msg 'MySQL 端口' 'MySQL port')" '3306')"
  DB_NAME="$(ask "$(msg '数据库名（建议 utf8mb4_bin）' 'Database name (utf8mb4_bin recommended)')" 'yulor')"
  DB_USER="$(ask "$(msg '数据库用户名' 'Database username')" 'yulor')"
  DB_PASS="$(ask_secret "$(msg '数据库密码' 'Database password')")"
  if [ "$DRY_RUN" != "1" ] && [ "$DB_HOST" != "host.docker.internal" ]; then
    if tcp_check "$DB_HOST" "$DB_PORT"; then
      ok "外部 MySQL TCP 连通检测通过 (${DB_HOST}:${DB_PORT})" "External MySQL TCP reachable (${DB_HOST}:${DB_PORT})"
    else
      warn "暂未探测通 ${DB_HOST}:${DB_PORT}，请确认防火墙与白名单配置（将继续写入配置）。" "Could not reach ${DB_HOST}:${DB_PORT} from host right now; verify firewall/grants (continuing)."
    fi
  fi
  EXTERNAL_DATABASE_URL="mysql://${DB_USER}:${DB_PASS}@${DB_HOST}:${DB_PORT}/${DB_NAME}"
fi

# Step 4: Multi-Account & Security
say "第 4/5 步 · 账号模式与安全密钥" "Step 4/5 · Account Mode & Security Secrets"
MA_ANS="$(ask "$(msg '是否启用多账号邀请与团队共享协作？(Y/n)' 'Enable multi-account invitations & team sharing? (Y/n)')" 'Y')"
case "$MA_ANS" in
  n|N|no|NO) MULTI_ACCOUNT="0" ;;
  *) MULTI_ACCOUNT="1" ;;
esac

cd "$INSTALL_DIR"
SETUP_TOKEN=""
if [ ! -f .env ]; then
  LMC_MASTER_KEY="$(rand_hex 32)"
  MYSQL_PASSWORD="$(rand_hex 24)"
  MYSQL_ROOT_PASSWORD="$(rand_hex 24)"
  case "$ORIGIN" in
    http://localhost:*|http://127.0.0.1:*) ;;
    *) SETUP_TOKEN="$(rand_hex 16)" ;;
  esac
  umask 077
  cat > .env <<EOF
# Generated by Yulor Setup Wizard
YULOR_VERSION=${VERSION}
LMC_MASTER_KEY=${LMC_MASTER_KEY}
LMC_PUBLIC_ORIGIN=${ORIGIN}
PUBLIC_URL=${ORIGIN}
PORT=${PORT}
YULOR_BIND_IP=${BIND_IP}
LMC_MULTI_ACCOUNT_ENABLED=${MULTI_ACCOUNT}
EOF
  if [ "$USE_BUNDLED_MYSQL" = "1" ]; then
    cat >> .env <<EOF
MYSQL_DATABASE=lmc
MYSQL_USER=lmc
MYSQL_PASSWORD=${MYSQL_PASSWORD}
MYSQL_ROOT_PASSWORD=${MYSQL_ROOT_PASSWORD}
EOF
  else
    cat >> .env <<EOF
DATABASE_URL=${EXTERNAL_DATABASE_URL}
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
  if [ -n "$TRUSTED_PROXIES" ]; then
    cat >> .env <<EOF
LMC_TRUSTED_PROXIES=${TRUSTED_PROXIES}
EOF
  fi
  ok "已生成安全配置与随机根密钥: ${INSTALL_DIR}/.env (权限 600)" "Generated private config & random keys: ${INSTALL_DIR}/.env (chmod 600)"
else
  warn "检测到已有 ${INSTALL_DIR}/.env，保留原有密钥不覆盖。" "Keeping existing ${INSTALL_DIR}/.env (existing secrets preserved)."
  ORIGIN="$(grep -E '^LMC_PUBLIC_ORIGIN=' .env | head -n 1 | cut -d= -f2- || printf '%s' "$ORIGIN")"
  SETUP_TOKEN="$(grep -E '^LMC_SETUP_TOKEN=' .env 2>/dev/null | head -n 1 | cut -d= -f2- || true)"
  if grep -qE '^DATABASE_URL=' .env 2>/dev/null && ! grep -qE '^MYSQL_PASSWORD=' .env 2>/dev/null; then
    USE_BUNDLED_MYSQL="0"
  fi
fi

# Generate docker-compose.yml tailored to DB & Caddy choices
if [ "$USE_BUNDLED_MYSQL" = "1" ]; then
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
else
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
fi
ok "已生成 ${INSTALL_DIR}/docker-compose.yml" "Wrote ${INSTALL_DIR}/docker-compose.yml"

if [ "$USE_CADDY" = "1" ] && [ ! -f Caddyfile ]; then
  cat > Caddyfile <<'EOF'
{$YULOR_DOMAIN} {
    encode zstd gzip
    reverse_proxy yulor:4193 {
        header_up Host {host}
        header_up X-Real-IP {remote_host}
    }
}
EOF
  ok "已生成 ${INSTALL_DIR}/Caddyfile（自动 Let's Encrypt HTTPS + WebSocket）" "Wrote ${INSTALL_DIR}/Caddyfile (auto HTTPS + WebSocket)"
fi

# Step 5: Pull & Start
say "第 5/5 步 · 拉取镜像并启动 Yulor 中心" "Step 5/5 · Pull Images & Start Yulor Centre"
if [ "$DRY_RUN" = "1" ]; then
  ok "Dry-run 模式：已生成全部配置，未执行 docker compose up。" "Dry-run mode: generated all config files without starting containers."
else
  if [ "$USE_CADDY" = "1" ]; then
    docker compose --profile caddy pull
    docker compose --profile caddy up -d --wait
  else
    docker compose pull
    docker compose up -d --wait
  fi
  ok "Yulor 中心已启动并通过健康检查！" "Yulor Centre is running and healthy!"
fi

# Final Hand-Off Card
if [ -n "$SETUP_TOKEN" ]; then
  SETUP_URL="${ORIGIN}/?setup=${SETUP_TOKEN}&lang=${WEB_LANG}"
else
  SETUP_URL="${ORIGIN}/?lang=${WEB_LANG}"
fi

printf '\n\033[1;32m============================================================\033[0m\n'
printf '\033[1;32m  %s\033[0m\n' "$(msg 'Yulor 中心部署完成！接下来只需 2 步即可开始使用' 'Yulor Centre is ready! Just 2 quick steps left')"
printf '\033[1;32m============================================================\033[0m\n\n'

printf '  \033[1m1) %s\033[0m\n' "$(msg '浏览器打开下方链接，选好语言并创建主管理员账号：' 'Open this link in your browser to create your admin account:')"
printf '     %s\n\n' "$SETUP_URL"

printf '  \033[1m2) %s\033[0m\n' "$(msg '在你的主力开发机（Agent 机）上运行一行接入命令：' 'Connect your Mac / Linux / Windows execution machine:')"
printf '     # macOS / Linux:\n'
printf '     curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.sh | sh -s -- --connect %s\n\n' "$ORIGIN"
printf '     # Windows (PowerShell):\n'
printf '     $env:YULOR_CONNECT="%s"; irm https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.ps1 | iex\n\n' "$ORIGIN"

if [ "$PROXY_SNIPPET_MODE" = "1" ]; then
  printf '  \033[1m%s\033[0m\n' "$(msg '反向代理 / 内网穿透转发目标：' 'Reverse proxy / tunnel upstream target:')"
  printf '     http://127.0.0.1:%s  (%s)\n\n' "$PORT" "$(msg '请务必开启 WebSocket Upgrade / X-Forwarded-Proto 头透传' 'Enable WebSocket Upgrade & X-Forwarded-Proto headers')"
fi

printf '  \033[33m%s\033[0m\n' "$(msg '安全提醒：请妥善备份 .env 中的 LMC_MASTER_KEY（与数据库备份分开存放）。' 'Security tip: Back up LMC_MASTER_KEY in .env separately from DB backups.')"
printf '  %s: cd "%s" && docker compose logs -f yulor\n\n' "$(msg '查看日志' 'View logs')" "$INSTALL_DIR"
