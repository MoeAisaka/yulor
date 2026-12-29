#!/usr/bin/env bash
# Yulor Isolated Docker Micro-App Sandbox Manager (MIT)
# Runs dynamic internal web micro-apps inside an `--internal` Docker network
# with zero outbound internet/LAN/host/DB reachability, read-only rootfs,
# dropped capabilities, non-root UID, and strict CPU/memory/PID quotas.
# Only the Yulor Center container joins this network to reverse-proxy
# authenticated requests from `*.apps.<domain>` behind per-app SSO + ACL.

set -euo pipefail

YULOR_APPS_NET="${YULOR_APPS_NET:-yulor-apps-sandbox}"
YULOR_APPS_SUBNET="${YULOR_APPS_SUBNET:-172.30.0.0/24}"
YULOR_APPS_DATA_ROOT="${YULOR_APPS_DATA_ROOT:-/data/yulor-apps/data}"
YULOR_CENTER_CONTAINER="${YULOR_CENTER_CONTAINER:-company-yulor-center}"
APP_PREFIX="yulor-app-"

usage() {
  cat <<'USAGE'
Usage:
  sandbox-appctl.sh init-network
  sandbox-appctl.sh deploy <slug> <image> [--port 8080] [--memory 512m] [--cpus 1.0] [--pids 128] [--user 65534:65534] [--env KEY=VAL]...
  sandbox-appctl.sh list
  sandbox-appctl.sh status <slug>
  sandbox-appctl.sh logs <slug> [lines]
  sandbox-appctl.sh stop <slug>
  sandbox-appctl.sh remove <slug> [--purge-data]
  sandbox-appctl.sh verify-isolation <slug> [--host-ip <lan-ip>] [--mysql-host <name>]

Environment overrides:
  YULOR_APPS_NET          Isolated Docker bridge name (default: yulor-apps-sandbox)
  YULOR_APPS_SUBNET       Bridge subnet CIDR (default: 172.30.0.0/24)
  YULOR_APPS_DATA_ROOT    Host root for per-app /app-data volumes (default: /data/yulor-apps/data)
  YULOR_CENTER_CONTAINER  Yulor Center container to attach to sandbox network (default: company-yulor-center)
USAGE
}

validate_slug() {
  local slug="$1"
  if [[ ! "$slug" =~ ^[a-z0-9][a-z0-9-]{1,31}$ ]]; then
    echo "ERROR: Invalid app slug '$slug' (must match ^[a-z0-9][a-z0-9-]{1,31}$)" >&2
    exit 1
  fi
}

container_name() {
  echo "${APP_PREFIX}$1"
}

cmd_init_network() {
  if ! docker network inspect "$YULOR_APPS_NET" >/dev/null 2>&1; then
    docker network create \
      --driver bridge \
      --internal \
      --subnet "$YULOR_APPS_SUBNET" \
      --opt "com.docker.network.bridge.name=br-yulor-apps" \
      --label "yulor.sandbox.network=true" \
      "$YULOR_APPS_NET" >/dev/null
    echo "CREATED_INTERNAL_NETWORK: $YULOR_APPS_NET ($YULOR_APPS_SUBNET)"
  else
    local is_internal
    is_internal=$(docker network inspect -f '{{.Internal}}' "$YULOR_APPS_NET")
    if [[ "$is_internal" != "true" ]]; then
      echo "ERROR: Existing network '$YULOR_APPS_NET' is NOT --internal! Refusing to proceed." >&2
      exit 1
    fi
    echo "EXISTING_INTERNAL_NETWORK_OK: $YULOR_APPS_NET"
  fi

  mkdir -p "$YULOR_APPS_DATA_ROOT"
  chmod 0750 "$YULOR_APPS_DATA_ROOT"

  if docker inspect "$YULOR_CENTER_CONTAINER" >/dev/null 2>&1; then
    if ! docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$YULOR_CENTER_CONTAINER" | grep -qw "$YULOR_APPS_NET"; then
      docker network connect "$YULOR_APPS_NET" "$YULOR_CENTER_CONTAINER"
      echo "ATTACHED_CENTER: $YULOR_CENTER_CONTAINER -> $YULOR_APPS_NET"
    else
      echo "CENTER_ALREADY_ATTACHED: $YULOR_CENTER_CONTAINER -> $YULOR_APPS_NET"
    fi
  else
    echo "WARN: Center container '$YULOR_CENTER_CONTAINER' not found; attach manually after startup." >&2
  fi
}

cmd_deploy() {
  if [[ $# -lt 2 ]]; then
    usage >&2
    exit 1
  fi
  local slug="$1"
  local image="$2"
  shift 2
  validate_slug "$slug"

  local port="8080"
  local memory="512m"
  local cpus="1.0"
  local pids="128"
  local user_spec="65534:65534"
  local -a env_args=()

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --port) port="$2"; shift 2 ;;
      --memory) memory="$2"; shift 2 ;;
      --cpus) cpus="$2"; shift 2 ;;
      --pids) pids="$2"; shift 2 ;;
      --user) user_spec="$2"; shift 2 ;;
      --env) env_args+=(-e "$2"); shift 2 ;;
      *) echo "ERROR: Unknown option: $1" >&2; exit 1 ;;
    esac
  done

  if [[ ! "$port" =~ ^[0-9]{2,5}$ ]] || (( port < 1024 || port > 65535 )); then
    echo "ERROR: Port must be an unprivileged TCP port in 1024..65535 (got $port)" >&2
    exit 1
  fi
  if [[ ! "$user_spec" =~ ^[0-9]+(:[0-9]+)?$ ]]; then
    echo "ERROR: --user must be numeric UID or UID:GID (got $user_spec)" >&2
    exit 1
  fi
  local uid_part="${user_spec%%:*}"
  local gid_part="${user_spec#*:}"
  if [[ "$user_spec" != *:* ]]; then
    gid_part="$uid_part"
  fi
  if (( 10#$uid_part == 0 || 10#$gid_part == 0 )); then
    echo "ERROR: Refusing to run sandbox micro-app as root UID/GID ($user_spec)" >&2
    exit 1
  fi
  user_spec="${uid_part}:${gid_part}"

  cmd_init_network

  local cname
  cname="$(container_name "$slug")"
  local data_dir="${YULOR_APPS_DATA_ROOT}/${slug}"
  mkdir -p "$data_dir"
  chmod 0750 "$data_dir"
  local cur_owner=""
  cur_owner=$(stat -c '%u:%g' "$data_dir" 2>/dev/null || stat -f '%u:%g' "$data_dir" 2>/dev/null || true)
  if [[ "$cur_owner" != "$user_spec" ]]; then
    if ! chown "$user_spec" "$data_dir" 2>/dev/null; then
      if ! docker run --rm --network=none --user 0:0 --entrypoint /bin/sh \
        --mount "type=bind,source=${data_dir},target=/target" \
        "$image" -c 'chown "$1" /target && chmod 0750 /target' _ "$user_spec" >/dev/null 2>&1; then
        echo "ERROR: Cannot set owner ${user_spec} on ${data_dir}; run as root or pre-chown ${data_dir} to ${user_spec}" >&2
        exit 1
      fi
    fi
  fi

  if docker inspect "$cname" >/dev/null 2>&1; then
    docker rm -f "$cname" >/dev/null
  fi

  local -a run_args=(
    docker run -d
    --name "$cname"
    --hostname "$cname"
    --network "$YULOR_APPS_NET"
    --read-only
    --tmpfs /tmp:rw,noexec,nosuid,size=64m
    --cap-drop=ALL
    --security-opt=no-new-privileges:true
    --user "$user_spec"
    --cpus="$cpus"
    --memory="$memory"
    --memory-swap="$memory"
    --pids-limit="$pids"
    --mount "type=bind,source=${data_dir},target=/app-data"
    --restart unless-stopped
    --label "yulor.sandbox=true"
    --label "yulor.sandbox.app=${slug}"
    --label "yulor.sandbox.port=${port}"
    -e "PORT=${port}"
    -e "YULOR_APP_SLUG=${slug}"
    -e "YULOR_APP_DATA_DIR=/app-data"
  )
  if [[ ${#env_args[@]} -gt 0 ]]; then
    run_args+=("${env_args[@]}")
  fi
  run_args+=("$image")

  "${run_args[@]}" >/dev/null
  echo "DEPLOYED_SANDBOX_APP: container=${cname} upstream=http://${cname}:${port} network=${YULOR_APPS_NET}"
}

cmd_list() {
  docker ps -a \
    --filter "label=yulor.sandbox=true" \
    --format "table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Label \"yulor.sandbox.port\"}}"
}

cmd_status() {
  validate_slug "$1"
  local cname
  cname="$(container_name "$1")"
  docker inspect -f 'name={{.Name}} status={{.State.Status}} readonly={{.HostConfig.ReadonlyRootfs}} user={{.Config.User}} mem={{.HostConfig.Memory}} pids={{.HostConfig.PidsLimit}} capDrop={{.HostConfig.CapDrop}} secOpt={{.HostConfig.SecurityOpt}} net={{range $k, $v := .NetworkSettings.Networks}}{{$k}}({{$v.IPAddress}}) {{end}}' "$cname"
}

cmd_logs() {
  validate_slug "$1"
  local lines="${2:-100}"
  docker logs --tail "$lines" "$(container_name "$1")"
}

cmd_stop() {
  validate_slug "$1"
  docker stop "$(container_name "$1")" >/dev/null
  echo "STOPPED: $(container_name "$1")"
}

cmd_remove() {
  validate_slug "$1"
  local slug="$1"
  local purge="${2:-}"
  local cname
  cname="$(container_name "$slug")"
  docker rm -f "$cname" >/dev/null 2>&1 || true
  if [[ "$purge" == "--purge-data" ]]; then
    rm -rf "${YULOR_APPS_DATA_ROOT:?}/${slug}"
    echo "REMOVED_AND_PURGED: $cname"
  else
    echo "REMOVED: $cname (data retained at ${YULOR_APPS_DATA_ROOT}/${slug})"
  fi
}

cmd_verify_isolation() {
  validate_slug "$1"
  local slug="$1"
  shift
  local host_ip=""
  local mysql_host="company-yulor-mysql"
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --host-ip) host_ip="$2"; shift 2 ;;
      --mysql-host) mysql_host="$2"; shift 2 ;;
      *) echo "ERROR: Unknown option: $1" >&2; exit 1 ;;
    esac
  done
  local cname
  cname="$(container_name "$slug")"

  local ro_flag uid_val cap_drop sec_opt net_internal
  ro_flag=$(docker inspect -f '{{.HostConfig.ReadonlyRootfs}}' "$cname")
  uid_val=$(docker exec "$cname" id -u)
  cap_drop=$(docker inspect -f '{{.HostConfig.CapDrop}}' "$cname")
  sec_opt=$(docker inspect -f '{{.HostConfig.SecurityOpt}}' "$cname")
  net_internal=$(docker network inspect -f '{{.Internal}}' "$YULOR_APPS_NET")

  [[ "$ro_flag" == "true" ]] || { echo "FAIL: rootfs not read-only" >&2; exit 1; }
  [[ "$uid_val" != "0" ]] || { echo "FAIL: running as root (uid=0)" >&2; exit 1; }
  [[ "$cap_drop" == *"ALL"* ]] || { echo "FAIL: CapDrop missing ALL ($cap_drop)" >&2; exit 1; }
  [[ "$sec_opt" == *"no-new-privileges:true"* ]] || { echo "FAIL: missing no-new-privileges ($sec_opt)" >&2; exit 1; }
  [[ "$net_internal" == "true" ]] || { echo "FAIL: network $YULOR_APPS_NET is not --internal" >&2; exit 1; }

  # Verify rootfs write is denied and /app-data is writable by the non-root container user
  docker exec "$cname" sh -eu -c '
    if touch /yulor-ro-test 2>/dev/null; then
      echo "FAIL_RO_WRITE" >&2; exit 1
    fi
    echo "RO_FS_OK"
    touch /app-data/.yulor-write-check
    rm -f /app-data/.yulor-write-check
    echo "APP_DATA_WRITABLE_OK"
  '
  # Verify CapEff=0 and NoNewPrivs=1 directly from /proc/1/status
  docker exec "$cname" sh -eu -c '
    grep -E "^(NoNewPrivs|CapEff):" /proc/1/status
    grep -q "^NoNewPrivs:[[:space:]]*1$" /proc/1/status
    grep -q "^CapEff:[[:space:]]*0000000000000000$" /proc/1/status
  '
  # Verify zero default route (enforced by Docker --internal) using pure POSIX sh without awk quoting hazards
  docker exec "$cname" sh -eu -c '
    test -r /proc/net/route || { echo "FAIL: /proc/net/route unreadable" >&2; exit 1; }
    header=1
    while IFS="$(printf "\t ")" read -r iface dest _rest; do
      if [ "$header" -eq 1 ]; then header=0; continue; fi
      if [ "$dest" = "00000000" ]; then
        echo "FAIL_DEFAULT_ROUTE_PRESENT: iface=$iface" >&2
        exit 1
      fi
    done < /proc/net/route
    echo "NO_DEFAULT_ROUTE_OK"
  '
  if [[ -n "$host_ip" ]]; then
    if docker exec "$cname" sh -c "command -v python3 >/dev/null 2>&1"; then
      docker exec -i "$cname" python3 - "$host_ip" "$mysql_host" <<'PY'
import socket, sys
host_ip, mysql_host = sys.argv[1], sys.argv[2]
for target, port in [("1.1.1.1", 443), (host_ip, 4193), (host_ip, 14242), (mysql_host, 3306)]:
    try:
        s = socket.create_connection((target, port), timeout=1.5)
        s.close()
        raise SystemExit(f"FAIL_REACHABLE: {target}:{port}")
    except OSError:
        print(f"BLOCKED_OK: {target}:{port}")
PY
    elif docker exec "$cname" sh -c "command -v node >/dev/null 2>&1"; then
      docker exec -i "$cname" node - "$host_ip" "$mysql_host" <<'JS'
const net = require('net');
const [hostIp, mysqlHost] = process.argv.slice(2);
const targets = [['1.1.1.1', 443], [hostIp, 4193], [hostIp, 14242], [mysqlHost, 3306]];
(async () => {
  for (const [host, port] of targets) {
    const ok = await new Promise((resolve) => {
      const sock = net.createConnection({ host, port, timeout: 1500 });
      sock.once('connect', () => { sock.destroy(); resolve(true); });
      sock.once('timeout', () => { sock.destroy(); resolve(false); });
      sock.once('error', () => { sock.destroy(); resolve(false); });
    });
    if (ok) { console.error(`FAIL_REACHABLE: ${host}:${port}`); process.exit(1); }
    console.log(`BLOCKED_OK: ${host}:${port}`);
  }
})();
JS
    else
      echo "FAIL: container lacks python3 or node to execute --host-ip network isolation probe" >&2
      exit 1
    fi
  fi
  echo "SANDBOX_ISOLATION_VERIFIED: ${cname} (uid=${uid_val}, ro=true, capEff=0, noNewPrivs=1, internalNet=true)"
}

case "${1:-}" in
  init-network) shift; cmd_init_network "$@" ;;
  deploy) shift; cmd_deploy "$@" ;;
  list) shift; cmd_list "$@" ;;
  status) shift; cmd_status "$@" ;;
  logs) shift; cmd_logs "$@" ;;
  stop) shift; cmd_stop "$@" ;;
  remove) shift; cmd_remove "$@" ;;
  verify-isolation) shift; cmd_verify_isolation "$@" ;;
  *) usage; exit 1 ;;
esac
