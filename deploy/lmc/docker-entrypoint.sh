#!/bin/sh
set -eu

# Started as root (the image default): make sure the data volume belongs to the unprivileged
# `node` user -- volumes created by older root-run images are root-owned -- then re-run this
# script as `node`. Started directly as non-root (`--user node`), this block is skipped.
if [ "$(id -u)" = "0" ] && command -v gosu >/dev/null 2>&1; then
  mkdir -p "${DATA_DIR:-/srv/data}" && chown -R node:node "${DATA_DIR:-/srv/data}" && exec gosu node "$0" "$@"
fi

if [ "${YULOR_SKIP_MIGRATE:-0}" != "1" ] && [ -n "${DATABASE_URL:-}" ]; then
  echo "[yulor] Ensuring database migrations are applied..."
  attempt=0
  max_attempts="${YULOR_MIGRATE_RETRIES:-20}"
  until ../../node_modules/.bin/prisma migrate deploy; do
    attempt=$((attempt + 1))
    if [ "$attempt" -ge "$max_attempts" ]; then
      echo "[yulor] Database migration failed after ${attempt} attempts." >&2
      exit 1
    fi
    echo "[yulor] Waiting for MySQL (${attempt}/${max_attempts})..."
    sleep 2
  done
fi

exec "$@"
