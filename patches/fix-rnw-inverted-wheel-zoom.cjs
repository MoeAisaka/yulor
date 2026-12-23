/**
 * Patches react-native-web's VirtualizedList inverted wheel handler so
 * Ctrl+wheel (Windows/Linux browser zoom) and trackpad pinch-zoom (which
 * dispatches wheel events with ctrlKey=true) are never swallowed by
 * unconditional ev.preventDefault().
 *
 * Upstream reference: necolas/react-native-web#995 / #2418.
 */
const fs = require('fs');
const path = require('path');

const MARKER = '/* yulor:allow-ctrl-wheel-zoom-v2 */';
const LEGACY_MARKER = '/* yulor:allow-ctrl-wheel-zoom */';
const TARGETS = [
  'dist/vendor/react-native/VirtualizedList/index.js',
  'dist/cjs/vendor/react-native/VirtualizedList/index.js',
];

function findRnwRoots(baseDir) {
  const roots = new Set();
  const candidates = [
    path.join(baseDir, 'node_modules/react-native-web'),
    path.join(baseDir, 'packages/lmc-app/node_modules/react-native-web'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      try {
        roots.add(fs.realpathSync(candidate));
      } catch {
        roots.add(candidate);
      }
    }
  }
  return Array.from(roots);
}

function patchFile(filePath) {
  if (!fs.existsSync(filePath)) return 'missing';
  const src = fs.readFileSync(filePath, 'utf8');
  if (src.includes(MARKER)) return 'already';

  if (src.includes(LEGACY_MARKER)) {
    const upgraded = src.replace(
      `${LEGACY_MARKER}\n      if (ev.ctrlKey || ev.metaKey) return;`,
      `${MARKER}\n      if (ev.ctrlKey) return;`,
    );
    if (upgraded !== src) {
      fs.writeFileSync(filePath, upgraded, 'utf8');
      return 'patched';
    }
  }

  const patterns = [
    /(this\.invertedWheelEventHandler\s*=\s*ev\s*=>\s*\{)/,
    /(this\.invertedWheelEventHandler\s*=\s*function\s*\(ev\)\s*\{)/,
  ];
  for (const re of patterns) {
    if (re.test(src)) {
      const next = src.replace(re, `$1\n      ${MARKER}\n      if (ev.ctrlKey) return;`);
      fs.writeFileSync(filePath, next, 'utf8');
      return 'patched';
    }
  }
  console.warn(`[patch] fix-rnw-inverted-wheel-zoom: invertedWheelEventHandler pattern not found in ${filePath}`);
  return 'unmatched';
}

const repoRoot = path.resolve(__dirname, '..');
let patched = 0;
for (const root of findRnwRoots(repoRoot)) {
  for (const rel of TARGETS) {
    if (patchFile(path.join(root, rel)) === 'patched') patched += 1;
  }
}
if (patched > 0) {
  console.log(`[patch] fix-rnw-inverted-wheel-zoom: patched ${patched} file(s)`);
}
