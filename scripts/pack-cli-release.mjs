#!/usr/bin/env node
/**
 * Packages packages/lmc-cli into a standard cross-platform npm-compatible tarball
 * (`yulor-cli-v<version>.tar.gz` + `yulor-cli.tar.gz` + `SHA256SUMS.txt`) with root
 * directory `package/` so it works both via:
 *   - `curl .../install.sh | sh` / `irm .../install.ps1 | iex`
 *   - `npm install -g https://github.com/MoeAisaka/yulor/releases/latest/download/yulor-cli.tar.gz`
 */
import cp from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const outDir = path.resolve(process.argv[2] || path.join(repoRoot, 'dist-cli-release'));
const cliDir = path.join(repoRoot, 'packages/lmc-cli');
const cliPkg = JSON.parse(fs.readFileSync(path.join(cliDir, 'package.json'), 'utf8'));
const version = cliPkg.version;
const stageRoot = path.join(outDir, 'stage');
const pkgDir = path.join(stageRoot, 'package');

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(pkgDir, { recursive: true });

function run(cmd, args, cwd = repoRoot, extraEnv = {}) {
  console.log(`▶ ${cmd} ${args.join(' ')}`);
  const isWinPnpm = process.platform === 'win32' && cmd === 'pnpm';
  cp.execFileSync(isWinPnpm ? 'pnpm.cmd' : cmd, args, {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
    ...(isWinPnpm ? { shell: true } : {}),
  });
}

run('pnpm', ['--filter', 'lmc-wire', 'build']);
run('pnpm', ['--filter', 'link-my-cli', 'build']);

// Copy all runtime assets listed in package.json#files
for (const rel of [
  'dist',
  'bin',
  'scripts/unpack-tools.cjs',
  'scripts/antigravity-setup.cjs',
  'scripts/antigravity-mcp.cjs',
  'tools/archives',
  'tools/licenses',
  'README.md',
]) {
  const src = path.join(cliDir, rel);
  if (!fs.existsSync(src)) continue;
  const dst = path.join(pkgDir, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true });
}

// Write a clean standalone package.json without workspace devDependencies
const { devDependencies: _dev, packageManager: _pm, ...cleanPkg } = cliPkg;
cleanPkg.scripts = {
  postinstall: 'node scripts/unpack-tools.cjs',
};
fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify(cleanPkg, null, 2) + '\n', 'utf8');

const versionedName = `yulor-cli-v${version}.tar.gz`;
const latestName = 'yulor-cli.tar.gz';
const versionedPath = path.join(outDir, versionedName);
const latestPath = path.join(outDir, latestName);

run('tar', ['-czf', versionedPath, '-C', stageRoot, 'package'], repoRoot, { COPYFILE_DISABLE: '1' });
fs.copyFileSync(versionedPath, latestPath);
fs.rmSync(stageRoot, { recursive: true, force: true });

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

const checksums = [
  `${sha256File(versionedPath)}  ${versionedName}`,
  `${sha256File(latestPath)}  ${latestName}`,
].join('\n') + '\n';
fs.writeFileSync(path.join(outDir, 'SHA256SUMS.txt'), checksums, 'utf8');

const sizeMb = (fs.statSync(versionedPath).size / (1024 * 1024)).toFixed(2);
console.log(`\n✓ Packaged ${versionedPath} (${sizeMb} MB)`);
console.log(checksums);
