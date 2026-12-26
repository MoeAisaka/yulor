import { access, copyFile, mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { resolve, join, extname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';

const source = resolve(process.argv[2] || 'deploy/lmc/web-build');
const target = resolve(process.argv[3] || 'deploy/lmc/web');
if (source === target) throw new Error('Build and served directories must differ');
await access(join(source, '_expo'));
let html = await readFile(join(source, 'index.html'), 'utf8');
// SPA exports can omit +html.tsx or inject legacy /favicon.ico; always keep a single canonical Yulor icon pair.
const iconTag = '<link rel="icon" href="/yulor-favicon.ico?v=yulor3" />';
html = html.replace(/<link\b[^>]*\brel=["'](?:shortcut\s+)?icon["'][^>]*>\s*/gi, '');
if (html.includes('</head>')) {
    html = html.replace('</head>', `${iconTag}</head>`);
}
const appleIconTag = '<link rel="apple-touch-icon" sizes="180x180" href="/yulor-apple-touch-icon.png?v=yulor3" />';
html = html.replace(/<link\b[^>]*\brel=["']apple-touch-icon["'][^>]*>\s*/gi, '');
if (html.includes('</head>')) {
    html = html.replace('</head>', `${appleIconTag}</head>`);
}
// Stamp canonical <meta name="lmc-release"> so open tabs detect new web releases reliably.
let releaseMarker = (process.env.LMC_RELEASE_MARKER || '').trim();
if (!releaseMarker) {
    try {
        releaseMarker = (await readFile(join(source, 'yulor-build-marker.txt'), 'utf8')).trim().split(/\r?\n/)[0]?.trim() || '';
    } catch {
        // Fallback below when no explicit build marker file is present.
    }
}
if (!releaseMarker) {
    const entryMatch = /\/_expo\/static\/js\/web\/(index-[a-f0-9]+)\.js/i.exec(html);
    releaseMarker = entryMatch
        ? `web-${entryMatch[1]}`
        : `web-${createHash('sha256').update(html).digest('hex').slice(0, 12)}`;
}
const safeReleaseMarker = releaseMarker.replace(/[&"<>]/g, '');
if (safeReleaseMarker) {
    const metaTag = `<meta name="lmc-release" content="${safeReleaseMarker}" />`;
    if (/<meta\b[^>]*\bname=["']lmc-release["'][^>]*>/i.test(html)) {
        html = html.replace(/<meta\b[^>]*\bname=["']lmc-release["'][^>]*>/i, metaTag);
    } else if (html.includes('</head>')) {
        html = html.replace('</head>', `${metaTag}</head>`);
    }
}
if (!html.toString().includes('<html')) throw new Error('Missing Web build HTML');
await mkdir(target, { recursive: true });
// Publish every exported resource before HTML; retain old content hashes.
const files = [];
async function collect(directory, prefix = '') {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink()) throw new Error('Build must not contain symlinks');
        if (entry.isDirectory()) await collect(join(directory, entry.name), relative);
        else if (entry.isFile() && relative !== 'index.html') files.push(relative);
    }
}
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
await collect(source);
const manifest = [];
for (const relative of files) {
    const bytes = await readFile(join(source, relative));
    let previous;
    try { previous = await readFile(join(target, relative)); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (previous && digest(previous) !== digest(bytes) && /^(assets|_expo)\//.test(relative)) {
        throw new Error(`Hashed asset content conflict: ${relative}`);
    }
    manifest.push({ relative, bytes, previous });
}
for (const { relative, bytes, previous } of manifest) {
    if (previous && digest(previous) === digest(bytes)) continue;
    const destination = join(target, relative);
    await mkdir(resolve(destination, '..'), { recursive: true });
    if (previous) await copyFile(destination, `${destination}.previous-${randomUUID()}`);
    const pendingAsset = `${destination}.${randomUUID()}.tmp`;
    await writeFile(pendingAsset, bytes);
    await rename(pendingAsset, destination);
}
for (const { relative, bytes } of manifest) {
    if (digest(await readFile(join(target, relative))) !== digest(bytes)) throw new Error(`Published asset mismatch: ${relative}`);
}
const compressibleExts = new Set(['.js', '.mjs', '.css', '.svg', '.json', '.wasm', '.webmanifest', '.ttf', '.txt']);
for (const { relative, bytes } of manifest) {
    if (bytes.length < 1024 || !compressibleExts.has(extname(relative).toLowerCase())) continue;
    const destination = join(target, relative);
    const destStat = await stat(destination);
    const writeSidecarIfNeeded = async (ext, compress) => {
        const outPath = `${destination}${ext}`;
        let needs = true;
        try {
            const existing = await stat(outPath);
            if (existing.mtimeMs >= destStat.mtimeMs) needs = false;
        } catch {
            // Sidecar not yet present.
        }
        if (!needs) return;
        const compressed = compress();
        if (compressed.length >= Math.floor(bytes.length * 0.98)) return;
        const tmp = `${outPath}.${randomUUID()}.tmp`;
        await writeFile(tmp, compressed);
        await rename(tmp, outPath);
    };
    await writeSidecarIfNeeded('.br', () => brotliCompressSync(bytes, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 } }));
    await writeSidecarIfNeeded('.gz', () => gzipSync(bytes, { level: 9 }));
}
try { await copyFile(join(target, 'index.html'), join(target, `index.previous-${Date.now()}.html`)); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
const pending = join(target, `.index-${randomUUID()}.tmp`);
await writeFile(pending, html);
await rename(pending, join(target, 'index.html'));
console.log('Published Web assets and atomically switched HTML; older assets retained');
