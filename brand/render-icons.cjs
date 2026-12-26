#!/usr/bin/env node
// Render the code-native Yulor mark. No credentials, network calls or runtime state.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createRequire } = require('node:module');
const root = path.resolve(__dirname, '..');
const sharp = createRequire(path.join(root, 'packages/lmc-app/package.json'))('sharp');

async function main() {
  // One line, so public/yulor-icon.svg is byte for byte what yulorMark.ts builds.
  const source = (await fs.readFile(path.join(__dirname, 'yulor-mark.svg'), 'utf8')).replace(/>\s+</g, '><').trim();
  const swap = (svg, pairs) => pairs.reduce((out, [from, to]) => {
    if (!out.includes(from)) throw new Error(`yulor-mark.svg has no ${from}; update render-icons.cjs with it`);
    return out.replaceAll(from, to);
  }, svg);
  const paths = source.match(/<path\b[^>]*\/>/g) || [];
  if (paths.length !== 2) throw new Error('The mark is two strokes');
  const rim = source.match(/<rect x="0\.5"[^>]*\/>/)[0];
  // iOS cuts its own corner, and would show a rim of ours cut in two.
  const fullBleed = swap(source, [[' rx="18.5"', ''], [rim, '']]);
  // Scaled into the safe zone of Android's icon masks, and centered on the strokes themselves.
  const glyph = (strokes) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><g transform="translate(32 32) scale(0.74) translate(-32.1 -32.8)">${strokes.join('')}</g></svg>`;
  const foreground = glyph(paths);
  const monochrome = glyph(paths.map(p => p.replace(/ stroke="[^"]*"/, ' stroke="#FFFFFF"')));
  // MARK_FITTED in yulorMark.ts: at 16px the strokes are drawn longer, wider and nearly white, on the pixel grid, or the joining one fades to a dash.
  const fitted = (svg) => swap(svg, [
    ['M17.2 19.2 24 27.1', 'M14 16 23 26.6'], ['M47 19.2 38 29.7Q33 35.6 33 41.2V46.4', 'M50 16 39.6 28.4Q34 35 34 41V48'],
    ['#D4E4FF', '#EEF4FF'], ['stroke-width="10.2"', 'stroke-width="11"'], [rim, ''],
  ]);
  const masters = new Map();
  // Every size is scaled down from one 4096px drawing.
  const master = (svg) => masters.get(svg) || masters.set(svg, sharp(Buffer.from(svg), { density: 72 * 64 }).png().toBuffer()).get(svg);
  const png = async (size, svg = source) => {
    const image = sharp(await master(size === 16 ? fitted(svg) : svg)).resize(size, size);
    return (svg === fullBleed ? image.removeAlpha() : image).png({ compressionLevel: 9 }).toBuffer();
  };
  const write = async (rel, bytes) => {
    const file = path.join(root, rel);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, bytes);
  };
  const image = 'packages/lmc-app/sources/assets/images/';
  const pub = 'packages/lmc-app/public/';
  const desktop = 'packages/lmc-app/src-tauri/icons/yulor/';
  for (const [rel, size, svg] of [
    [image + 'yulor-logo.png', 256], [image + 'yulor-logo@2x.png', 512], [image + 'yulor-logo@3x.png', 768],
    [image + 'yulor-icon.png', 1024], [image + 'yulor-favicon.png', 48],
    [image + 'favicon.png', 48],
    [image + 'yulor-adaptive.png', 1024, foreground], [image + 'yulor-monochrome.png', 256, monochrome],
    [image + 'yulor-splash.png', 512], [image + 'lmc-logo.png', 128, fullBleed],
    [pub + 'yulor-icon-192.png', 192], [pub + 'yulor-icon-512.png', 512],
    [pub + 'lmc-icon-192.png', 192], [pub + 'lmc-icon-512.png', 512],
    [pub + 'yulor-apple-touch-icon.png', 180, fullBleed], [pub + 'apple-touch-icon.png', 180, fullBleed],
    [desktop + '32x32.png', 32], [desktop + '128x128.png', 128], [desktop + '128x128@2x.png', 256],
  ]) await write(rel, await png(size, svg));
  // Modern ICO entries may embed PNGs, preserving alpha at every size.
  const ico = async (svg) => {
    const sizes = [16, 32, 48, 64, 128, 256];
    const images = await Promise.all(sizes.map(size => png(size, svg)));
    const header = Buffer.alloc(6 + sizes.length * 16);
    header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
    let offset = header.length;
    images.forEach((bytes, i) => {
      const at = 6 + i * 16;
      header[at] = header[at + 1] = sizes[i] === 256 ? 0 : sizes[i];
      header.writeUInt16LE(1, at + 4); header.writeUInt16LE(32, at + 6);
      header.writeUInt32LE(bytes.length, at + 8); header.writeUInt32LE(offset, at + 12);
      offset += bytes.length;
    });
    return Buffer.concat([header, ...images]);
  };
  const normal = await ico(source);
  const inner = source.replace(/^.*<\/defs>/, '').replace(/<\/svg>$/, '');
  const active = source
    .replace('</defs>', '<mask id="m"><rect width="64" height="64" fill="#FFFFFF"/><circle cx="51" cy="13" r="15" fill="#000000"/></mask></defs>')
    .replace(inner, `<g mask="url(#m)">${inner}</g><circle cx="51" cy="13" r="11.5" fill="#FF3B30"/>`);
  await write(pub + 'yulor-favicon.ico', normal);
  await write(pub + 'favicon.ico', normal);
  await write(pub + 'yulor-favicon-active.ico', await ico(active));
  await write(pub + 'favicon-active.ico', await ico(active));
  await write(image + 'favicon-active.png', await png(64, active));
  await write(desktop + 'icon.ico', normal);
  const chunks = [];
  for (const [type, size] of [['icp4', 16], ['icp5', 32], ['icp6', 64], ['ic07', 128], ['ic08', 256], ['ic09', 512], ['ic10', 1024], ['ic11', 32], ['ic12', 64], ['ic13', 256], ['ic14', 512]]) {
    const bytes = await png(size), header = Buffer.alloc(8);
    header.write(type, 0, 'ascii'); header.writeUInt32BE(bytes.length + 8, 4);
    chunks.push(header, bytes);
  }
  const header = Buffer.alloc(8); header.write('icns', 0, 'ascii');
  header.writeUInt32BE(8 + chunks.reduce((sum, bytes) => sum + bytes.length, 0), 4);
  await write(desktop + 'icon.icns', Buffer.concat([header, ...chunks]));
  await write(pub + 'yulor-icon.svg', Buffer.from(source + '\n'));
  console.log('Rendered Yulor application, browser, touch and desktop icons from brand/yulor-mark.svg');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
