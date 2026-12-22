#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
DIST_DIR="${1:-${ROOT_DIR}/dist}"
mkdir -p "${DIST_DIR}"
DIST_DIR="$(cd "${DIST_DIR}" && pwd)"
APP_DIR="${DIST_DIR}/Yulor Connect.app"
OUT_ZIP="${DIST_DIR}/YulorConnect-macos.zip"
ICON_PNG="${ROOT_DIR}/../lmc-app/sources/assets/images/yulor-icon.png"

rm -rf "${APP_DIR}" "${OUT_ZIP}"
mkdir -p "${APP_DIR}/Contents/MacOS" "${APP_DIR}/Contents/Resources"

TMP_BUILD="$(mktemp -d)"
trap 'rm -rf "${TMP_BUILD}"' EXIT

echo "Compiling Yulor Connect for macOS (arm64 + x86_64 universal)..."
swiftc -O -target arm64-apple-macos13.0 \
  -framework AppKit -framework SwiftUI -framework Foundation \
  "${SCRIPT_DIR}/YulorConnectApp.swift" \
  -o "${TMP_BUILD}/YulorConnect-arm64"

swiftc -O -target x86_64-apple-macos13.0 \
  -framework AppKit -framework SwiftUI -framework Foundation \
  "${SCRIPT_DIR}/YulorConnectApp.swift" \
  -o "${TMP_BUILD}/YulorConnect-x86_64"

lipo -create "${TMP_BUILD}/YulorConnect-arm64" "${TMP_BUILD}/YulorConnect-x86_64" \
  -output "${APP_DIR}/Contents/MacOS/YulorConnect"
chmod +x "${APP_DIR}/Contents/MacOS/YulorConnect"

# Generate AppIcon.icns from yulor-icon.png if available
ICON_PLIST_ENTRY=""
if [ -f "${ICON_PNG}" ] && command -v sips >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1; then
  ICONSET="${TMP_BUILD}/AppIcon.iconset"
  mkdir -p "${ICONSET}"
  for sz in 16 32 128 256 512; do
    sips -z "${sz}" "${sz}" "${ICON_PNG}" --out "${ICONSET}/icon_${sz}x${sz}.png" >/dev/null
    sz2=$((sz * 2))
    sips -z "${sz2}" "${sz2}" "${ICON_PNG}" --out "${ICONSET}/icon_${sz}x${sz}@2x.png" >/dev/null
  done
  iconutil -c icns "${ICONSET}" -o "${APP_DIR}/Contents/Resources/AppIcon.icns"
  ICON_PLIST_ENTRY="<key>CFBundleIconFile</key><string>AppIcon</string>"
fi

cat > "${APP_DIR}/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>zh_CN</string>
  <key>CFBundleLocalizations</key>
  <array>
    <string>zh-Hans</string>
    <string>en</string>
  </array>
  <key>NSLocalNetworkUsageDescription</key><string>Yulor Connect 需要访问局域网内的 Yulor 服务以完成本机免密绑定。</string>
  <key>CFBundleExecutable</key><string>YulorConnect</string>
  <key>CFBundleIdentifier</key><string>com.yulor.connect</string>
  <key>CFBundleName</key><string>Yulor Connect</string>
  <key>CFBundleDisplayName</key><string>Yulor Connect</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  ${ICON_PLIST_ENTRY}
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key><true/>
  </dict>
  <key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleURLName</key><string>Yulor Connect Pairing</string>
      <key>CFBundleURLSchemes</key>
      <array>
        <string>yulor-connect</string>
      </array>
    </dict>
  </array>
</dict>
</plist>
EOF

# Ad-hoc sign bundle so macOS executes cleanly after user approval
codesign --force --deep --sign - "${APP_DIR}" >/dev/null 2>&1 || true

# Self-test the compiled universal binary
"${APP_DIR}/Contents/MacOS/YulorConnect" --self-test

# Package cleanly into zip (preserving .app permissions and symlinks, without __MACOSX junk)
(cd "${DIST_DIR}" && ditto -c -k --norsrc --keepParent "Yulor Connect.app" "${OUT_ZIP}")
SHA=$(shasum -a 256 "${OUT_ZIP}" | awk '{print $1}')
SIZE=$(stat -f %z "${OUT_ZIP}")
echo "BUILT_MACOS_CONNECT_APP=${OUT_ZIP} size=${SIZE} sha256=${SHA}"
