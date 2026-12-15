#!/usr/bin/env bash
# Fetch and verify official Windows onboarding assets (OpenSSH MSI + Node.js 22 LTS portable ZIP)
# into Yulor Server's local LAN acceleration directory ($DATA_DIR/assets).
# Works for any self-hosted Yulor instance; if assets are absent, Yulor gracefully falls back online.
#
# Usage:
#   DATA_DIR=/srv/data ./deploy/lmc/fetch-lan-assets.sh
#
# Optional overrides:
#   NODE_CHANNEL       - Official Node.js dist channel (default: latest-v22.x)
#   NODE_DIST_BASE     - Node.js dist mirror base URL (default: https://nodejs.org/dist)
#   OPENSSH_MSI_URL    - Explicit OpenSSH Win64 MSI URL (auto-resolved from GitHub Releases if unset)
#   OPENSSH_MSI_SHA256 - Optional expected SHA-256 hex digest to pin the downloaded OpenSSH MSI
#   SKIP_OPENSSH       - Set to 1 to skip OpenSSH MSI download
#   FORCE_OPENSSH      - Set to 1 to overwrite an existing OpenSSH-Win64.msi
set -euo pipefail

DATA_DIR="${DATA_DIR:-/srv/data}"
ASSETS_DIR="${DATA_DIR%/}/assets"
NODE_CHANNEL="${NODE_CHANNEL:-latest-v22.x}"
NODE_DIST_BASE="${NODE_DIST_BASE:-https://nodejs.org/dist}"
OPENSSH_MSI_URL="${OPENSSH_MSI_URL:-}"
OPENSSH_MSI_SHA256="${OPENSSH_MSI_SHA256:-}"

mkdir -p "$ASSETS_DIR"
# Stage temp files inside $ASSETS_DIR so final mv is a same-filesystem atomic rename.
TMP_DIR="$(mktemp -d "$ASSETS_DIR/.tmp-fetch-XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

check_magic_hex() {
  local file="$1"
  local expected="$2"
  local actual
  actual="$(od -An -tx1 -N4 "$file" | tr -d ' \n')"
  [[ "$actual" == "$expected" ]]
}

echo "[1/2] Fetching official Windows Node.js (${NODE_CHANNEL}) portable ZIP..."
curl -fsSL "${NODE_DIST_BASE}/${NODE_CHANNEL}/SHASUMS256.txt" -o "$TMP_DIR/SHASUMS256.txt"
NODE_ZIP_NAME="$(awk '/win-x64\.zip$/ {print $2; exit}' "$TMP_DIR/SHASUMS256.txt")"
EXPECTED_NODE_SHA="$(awk -v f="$NODE_ZIP_NAME" '$2 == f {print $1; exit}' "$TMP_DIR/SHASUMS256.txt")"
if [[ -z "$NODE_ZIP_NAME" || ! "$EXPECTED_NODE_SHA" =~ ^[a-f0-9]{64}$ ]]; then
  echo "ERROR: could not resolve win-x64.zip SHA-256 from ${NODE_DIST_BASE}/${NODE_CHANNEL}/SHASUMS256.txt" >&2
  exit 1
fi

curl -fsSL "${NODE_DIST_BASE}/${NODE_CHANNEL}/${NODE_ZIP_NAME}" -o "$TMP_DIR/node-win-x64.zip.tmp"
ACTUAL_NODE_SHA="$(sha256_file "$TMP_DIR/node-win-x64.zip.tmp")"
if [[ "$ACTUAL_NODE_SHA" != "$EXPECTED_NODE_SHA" ]]; then
  echo "ERROR: Node.js ZIP SHA-256 mismatch (expected $EXPECTED_NODE_SHA, got $ACTUAL_NODE_SHA)" >&2
  exit 1
fi
if ! check_magic_hex "$TMP_DIR/node-win-x64.zip.tmp" "504b0304"; then
  echo "ERROR: downloaded Node.js asset failed PK ZIP magic check" >&2
  exit 1
fi
chmod 0644 "$TMP_DIR/node-win-x64.zip.tmp"
mv -f "$TMP_DIR/node-win-x64.zip.tmp" "$ASSETS_DIR/node-win-x64.zip"
echo "  [OK] $ASSETS_DIR/node-win-x64.zip (${NODE_ZIP_NAME}, sha256=${ACTUAL_NODE_SHA})"

if [[ "${SKIP_OPENSSH:-0}" != "1" ]]; then
  echo "[2/2] Fetching official Windows OpenSSH MSI..."
  if [[ -f "$ASSETS_DIR/OpenSSH-Win64.msi" && "${FORCE_OPENSSH:-0}" != "1" ]]; then
    EXISTING_SHA="$(sha256_file "$ASSETS_DIR/OpenSSH-Win64.msi")"
    echo "  [SKIP] $ASSETS_DIR/OpenSSH-Win64.msi already present (sha256=${EXISTING_SHA}; set FORCE_OPENSSH=1 to overwrite)"
  else
    if [[ -z "$OPENSSH_MSI_URL" ]]; then
      OPENSSH_MSI_URL="$(
        curl -fsSL "https://api.github.com/repos/PowerShell/Win32-OpenSSH/releases?per_page=10" \
          | grep -oE 'https://github\.com/PowerShell/Win32-OpenSSH/releases/download/[^"]+OpenSSH-Win64[^"]*\.msi' \
          | head -n 1 || true
      )"
    fi
    if [[ -z "$OPENSSH_MSI_URL" ]]; then
      echo "ERROR: could not auto-resolve OpenSSH-Win64*.msi from GitHub Releases; pass OPENSSH_MSI_URL explicitly." >&2
      exit 1
    fi
    echo "  Downloading ${OPENSSH_MSI_URL}..."
    curl -fsSL "$OPENSSH_MSI_URL" -o "$TMP_DIR/OpenSSH-Win64.msi.tmp"
    if ! check_magic_hex "$TMP_DIR/OpenSSH-Win64.msi.tmp" "d0cf11e0"; then
      echo "ERROR: downloaded OpenSSH asset failed OLE/MSI magic check" >&2
      exit 1
    fi
    chmod 0644 "$TMP_DIR/OpenSSH-Win64.msi.tmp"
    MSI_SHA="$(sha256_file "$TMP_DIR/OpenSSH-Win64.msi.tmp")"
    if [[ -n "$OPENSSH_MSI_SHA256" ]]; then
      EXPECTED_MSI_SHA="$(printf '%s' "$OPENSSH_MSI_SHA256" | tr 'A-F' 'a-f')"
      if [[ "$MSI_SHA" != "$EXPECTED_MSI_SHA" ]]; then
        echo "ERROR: OpenSSH MSI SHA-256 mismatch (expected $EXPECTED_MSI_SHA, got $MSI_SHA)" >&2
        exit 1
      fi
    fi
    mv -f "$TMP_DIR/OpenSSH-Win64.msi.tmp" "$ASSETS_DIR/OpenSSH-Win64.msi"
    echo "  [OK] $ASSETS_DIR/OpenSSH-Win64.msi (sha256=${MSI_SHA})"
  fi
fi

echo "Done! Verify live status at GET <your-yulor-origin>/v1/lmc/ssh/assets/manifest"
