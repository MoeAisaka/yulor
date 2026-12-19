#!/usr/bin/env sh
# One-line Yulor CLI installer for macOS & Linux (no git clone or pnpm required).
#
# Install only:
#   curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.sh | sh
#
# Install and connect to your Yulor center immediately:
#   curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.sh | sh -s -- --connect https://yulor.example.com
#
# Install and launch interactive guided setup (pair + CLI check + boot autostart):
#   curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.sh | sh -s -- --setup
set -eu

REPO="${YULOR_REPO:-MoeAisaka/yulor}"
VERSION="${YULOR_CLI_VERSION:-latest}"
CONNECT_URL="${YULOR_CONNECT:-}"
RUN_SETUP="${YULOR_SETUP:-0}"
INSTALL_ROOT="${YULOR_CLI_DIR:-$HOME/.yulor/cli}"
BIN_DIR="${YULOR_BIN_DIR:-$HOME/.local/bin}"
SKIP_CHECKSUM="${YULOR_SKIP_CHECKSUM:-0}"

usage() {
  cat <<'EOF'
Yulor CLI installer (macOS / Linux)

Usage:
  install.sh [options]

Options:
  --connect <url>   After installing, run `yulor connect <url>` immediately
  --setup           After installing, launch interactive `yulor setup` wizard
  --version <tag>   Release tag to install (default: latest)
  --bin-dir <dir>   Where to place the `yulor` command (default: ~/.local/bin)
  --skip-checksum   Install without verifying SHA256SUMS.txt (same as YULOR_SKIP_CHECKSUM=1; not recommended)
  -h, --help        Show this help

The download is verified against the release's SHA256SUMS.txt. A missing or unreachable
checksum file, a missing entry or a mismatched hash aborts the install.
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --connect) CONNECT_URL="$2"; shift 2 ;;
    --connect=*) CONNECT_URL="${1#*=}"; shift ;;
    --setup) RUN_SETUP="1"; shift ;;
    --version) VERSION="$2"; shift 2 ;;
    --version=*) VERSION="${1#*=}"; shift ;;
    --bin-dir) BIN_DIR="$2"; shift 2 ;;
    --bin-dir=*) BIN_DIR="${1#*=}"; shift ;;
    --skip-checksum) SKIP_CHECKSUM="1"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 1 ;;
  esac
done

say() { printf '\n\033[1m==> %s\033[0m\n' "$1"; }
die() { printf '\n\033[31merror: %s\033[0m\n' "$1" >&2; exit 1; }

command -v curl >/dev/null 2>&1 || die "curl is required."
command -v tar >/dev/null 2>&1 || die "tar is required."
if ! command -v node >/dev/null 2>&1; then
  if [ "$(uname -s)" = "Darwin" ]; then
    echo "macOS Node.js install hint: brew install node" >&2
  else
    echo "Linux Node.js 22 LTS hint: curl -fsSL https://fnm.vercel.app/install | bash && fnm install 22" >&2
  fi
  die "Node.js 20+ is required. Install from https://nodejs.org/ and re-run."
fi
command -v npm >/dev/null 2>&1 || die "npm is required (bundled with Node.js)."

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
if [ "$NODE_MAJOR" -lt 20 ]; then
  die "Node.js 20+ is required (found $(node -v))."
fi

if [ "$VERSION" = "latest" ]; then
  BASE_URL="https://github.com/${REPO}/releases/latest/download"
else
  BASE_URL="https://github.com/${REPO}/releases/download/${VERSION}"
fi

TMP_DIR="$(mktemp -d)"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT INT TERM

say "Downloading Yulor CLI (${VERSION}) from ${REPO}"
curl -fsSL "${BASE_URL}/yulor-cli.tar.gz" -o "${TMP_DIR}/yulor-cli.tar.gz" \
  || die "Failed to download ${BASE_URL}/yulor-cli.tar.gz. Check https://github.com/${REPO}/releases"

# Fail closed: install only a download whose SHA-256 matches the release's SHA256SUMS.txt.
if [ "$SKIP_CHECKSUM" = "1" ]; then
  printf '\n\033[33mwarning: YULOR_SKIP_CHECKSUM=1 -- installing WITHOUT SHA-256 verification (not recommended).\033[0m\n' >&2
else
  curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "${TMP_DIR}/SHA256SUMS.txt" \
    || die "Could not download ${BASE_URL}/SHA256SUMS.txt, so the download cannot be verified. Refusing to install. Re-run later, or set YULOR_SKIP_CHECKSUM=1 to install unverified (not recommended)."
  EXPECTED="$(awk '{ sub(/\r$/, "") } $2 == "yulor-cli.tar.gz" || $2 == "*yulor-cli.tar.gz" { print tolower($1); exit }' "${TMP_DIR}/SHA256SUMS.txt")"
  case "$EXPECTED" in
    ????????????????????????????????????????????????????????????????) ;;
    *) die "SHA256SUMS.txt has no valid entry for yulor-cli.tar.gz. Refusing to install. Set YULOR_SKIP_CHECKSUM=1 to install unverified (not recommended)." ;;
  esac
  case "$EXPECTED" in
    *[!0-9a-f]*) die "SHA256SUMS.txt has a malformed hash for yulor-cli.tar.gz. Refusing to install." ;;
  esac
  if command -v sha256sum >/dev/null 2>&1; then
    ACTUAL="$(sha256sum "${TMP_DIR}/yulor-cli.tar.gz" | awk '{print tolower($1)}')"
  elif command -v shasum >/dev/null 2>&1; then
    ACTUAL="$(shasum -a 256 "${TMP_DIR}/yulor-cli.tar.gz" | awk '{print tolower($1)}')"
  else
    die "Neither sha256sum nor shasum is available to verify the download. Install one, or set YULOR_SKIP_CHECKSUM=1 to install unverified (not recommended)."
  fi
  [ "$EXPECTED" = "$ACTUAL" ] || die "SHA-256 checksum mismatch! Expected ${EXPECTED}, got ${ACTUAL}. Refusing to install."
  echo "Verified SHA-256: ${ACTUAL}"
fi

say "Installing to ${INSTALL_ROOT}"
mkdir -p "$INSTALL_ROOT" "$BIN_DIR"
rm -rf "${INSTALL_ROOT}/staging"
mkdir -p "${INSTALL_ROOT}/staging"
tar -xzf "${TMP_DIR}/yulor-cli.tar.gz" -C "${INSTALL_ROOT}/staging"

# Install platform-native runtime dependencies for this OS/CPU
(cd "${INSTALL_ROOT}/staging/package" && npm install --omit=dev --no-audit --no-fund --loglevel=error)

rm -rf "${INSTALL_ROOT}/current.prev"
if [ -d "${INSTALL_ROOT}/current" ]; then
  mv "${INSTALL_ROOT}/current" "${INSTALL_ROOT}/current.prev"
fi
mv "${INSTALL_ROOT}/staging/package" "${INSTALL_ROOT}/current"
rm -rf "${INSTALL_ROOT}/staging" "${INSTALL_ROOT}/current.prev"

cat > "${BIN_DIR}/yulor" <<EOF
#!/usr/bin/env sh
exec node "${INSTALL_ROOT}/current/bin/yulor.mjs" "\$@"
EOF
chmod +x "${BIN_DIR}/yulor"

cat > "${BIN_DIR}/lmc" <<EOF
#!/usr/bin/env sh
exec node "${INSTALL_ROOT}/current/bin/happy.mjs" "\$@"
EOF
chmod +x "${BIN_DIR}/lmc"

ORIG_PATH="${PATH}"
export PATH="${BIN_DIR}:${PATH}"
INSTALLED_VER="$("${BIN_DIR}/yulor" --version 2>/dev/null | head -n 1 || echo "installed")"
say "Yulor CLI ready (${INSTALLED_VER})"

ensure_path_in_rc() {
  rc_file="$1"
  [ -n "$rc_file" ] || return 0
  if [ -f "$rc_file" ] && grep -Fq "${BIN_DIR}" "$rc_file" 2>/dev/null; then
    return 0
  fi
  {
    printf '\n# Added by Yulor CLI installer\n'
    printf 'export PATH="%s:$PATH"\n' "$BIN_DIR"
  } >> "$rc_file" 2>/dev/null && echo "Added ${BIN_DIR} to ${rc_file}" || true
}

case ":${ORIG_PATH}:" in
  *":${BIN_DIR}:"*) ;;
  *)
    SHELL_NAME="$(basename "${SHELL:-sh}")"
    case "$SHELL_NAME" in
      zsh) ensure_path_in_rc "$HOME/.zshrc" ;;
      bash)
        if [ -f "$HOME/.bashrc" ]; then ensure_path_in_rc "$HOME/.bashrc"; else ensure_path_in_rc "$HOME/.profile"; fi
        ;;
      *) ensure_path_in_rc "$HOME/.profile" ;;
    esac
    ;;
esac

if [ "$RUN_SETUP" = "1" ]; then
  say "Launching interactive Yulor setup wizard"
  if [ -n "$CONNECT_URL" ]; then
    "${BIN_DIR}/yulor" setup --server "$CONNECT_URL"
  else
    "${BIN_DIR}/yulor" setup
  fi
elif [ -n "$CONNECT_URL" ]; then
  say "Connecting to ${CONNECT_URL}"
  "${BIN_DIR}/yulor" connect "$CONNECT_URL"
else
  cat <<EOF

Next steps:
  yulor setup                                 # Interactive guided setup (pair + CLI check + autostart)
  yulor connect https://your-yulor.example.com
  # or for a local quick-start center:
  yulor connect http://localhost:4193
EOF
fi
