#!/bin/sh
set -eu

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
