import { execFile, spawn } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { lstat, open, readFile, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { scrubSharedSandboxEnv, wrapCommandForSharedLinuxSandbox } from '@/daemon/linuxSandbox';
import { stripSharedMemberPathsFromEnv } from '@/daemon/sharedUserEnv';
import { getDisabledSshCommand } from '@/modules/workspace/gitWorkflowHandlers';
import type { PathValidationResult } from './pathSecurity';

function isWithinCanonicalRoot(candidatePath: string, canonicalRoot: string): boolean {
    const rel = relative(canonicalRoot, candidatePath);
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

const execFileAsync = promisify(execFile);

export type CheckReadPathFn = (targetPath: string, sharedScope?: boolean) => Promise<PathValidationResult>;

// ============================================================================
// 1. Ripgrep strict flag allowlist (fixes `-0L`/`-.L` bypass AND `-tswift` P2)
// ============================================================================

const SAFE_RG_BOOL_SHORT_FLAGS = new Set([
    'i', 's', 'S', 'w', 'F', 'v', 'n', 'N', 'H', 'I', 'l', 'c', 'o', 'q',
    'u', 'a', '0', '.', 'p', 'x', 'U', 'P', 'b', 'h', 'v',
]);

const SAFE_RG_VALUE_SHORT_FLAGS = new Set([
    't', 'T', 'g', 'e', 'm', 'A', 'B', 'C', 'd', 'E', 'r', 'M',
]);

const SAFE_RG_BOOL_LONG_FLAGS = new Set([
    '--files', '--json', '--vimgrep', '--heading', '--no-heading',
    '--line-number', '--no-line-number', '--column', '--no-column',
    '--with-filename', '--no-filename', '--files-with-matches', '--files-without-match',
    '--count', '--count-matches', '--ignore-case', '--smart-case', '--case-sensitive',
    '--fixed-strings', '--word-regexp', '--line-regexp', '--invert-match',
    '--hidden', '--no-ignore', '--no-ignore-vcs', '--no-ignore-dot', '--no-ignore-parent',
    '--no-ignore-global', '--null', '--null-data', '--trim', '--no-messages',
    '--glob-case-insensitive', '--multiline', '--multiline-dotall', '--pcre2',
    '--stats', '--text', '--binary', '--one-file-system', '--only-matching',
    '--quiet', '--pretty', '--sort-files', '--byte-offset', '--include-zero',
    '--passthru', '--crlf', '--no-crlf', '--auto-hybrid-regex',
]);

const SAFE_RG_VALUE_LONG_FLAGS = new Set([
    '--glob', '--iglob', '--type', '--type-not', '--regexp', '--max-count',
    '--max-depth', '--max-filesize', '--max-columns', '--after-context',
    '--before-context', '--context', '--color', '--colors', '--sort', '--sortr',
    '--encoding', '--replace', '--engine', '--field-context-separator',
    '--field-match-separator', '--path-separator', '--context-separator',
]);

export async function validateSharedRipgrepArgs(
    args: readonly unknown[],
    cwd: string,
    checkReadPath: CheckReadPathFn,
): Promise<{ ok: true } | { ok: false; error: string }> {
    if (!Array.isArray(args)) return { ok: false, error: '搜索参数必须为字符串数组' };
    let afterDoubleDash = false;
    for (let i = 0; i < args.length; i += 1) {
        const arg = args[i];
        if (typeof arg !== 'string') return { ok: false, error: '搜索参数必须为字符串' };

        if (!afterDoubleDash && arg === '--') {
            afterDoubleDash = true;
            continue;
        }

        if (!afterDoubleDash && arg.startsWith('--')) {
            const eqIdx = arg.indexOf('=');
            const flagName = eqIdx >= 0 ? arg.slice(0, eqIdx) : arg;
            if (SAFE_RG_BOOL_LONG_FLAGS.has(flagName)) {
                if (eqIdx >= 0) return { ok: false, error: '共享访问不允许使用该搜索参数' };
                continue;
            }
            if (SAFE_RG_VALUE_LONG_FLAGS.has(flagName)) {
                if (eqIdx < 0) {
                    if (i + 1 >= args.length) return { ok: false, error: '搜索参数缺少取值' };
                    i += 1; // consume value
                }
                continue;
            }
            return { ok: false, error: `共享访问不允许使用该搜索参数: ${flagName}` };
        }

        if (!afterDoubleDash && arg.startsWith('-') && arg.length > 1) {
            const cluster = arg.slice(1);
            let consumedInlineValue = false;
            for (let j = 0; j < cluster.length; j += 1) {
                const ch = cluster[j];
                if (SAFE_RG_VALUE_SHORT_FLAGS.has(ch)) {
                    if (j + 1 < cluster.length) {
                        // Attached value like `-tswift`, `-ePATTERN`, `-m50`, `-A3`
                        consumedInlineValue = true;
                    } else {
                        if (i + 1 >= args.length) return { ok: false, error: '搜索参数缺少取值' };
                        i += 1; // consume next argv token as flag value
                    }
                    break;
                }
                if (SAFE_RG_BOOL_SHORT_FLAGS.has(ch)) {
                    continue;
                }
                return { ok: false, error: `共享访问不允许使用该搜索参数: -${ch}` };
            }
            void consumedInlineValue;
            continue;
        }

        // Positional arg (pattern or path): check absolute/traversal paths and any existing on-disk path/symlink.
        if (arg.startsWith('/') || arg.startsWith('~') || arg.includes('..') || /^[a-z]:[\\/]/i.test(arg)) {
            const argCheck = await checkReadPath(resolve(cwd, arg), true);
            if (!argCheck.valid) {
                return { ok: false, error: argCheck.error || '共享访问路径越界' };
            }
            continue;
        }
        try {
            const candidate = resolve(cwd, arg);
            await lstat(candidate);
            const argCheck = await checkReadPath(candidate, true);
            if (!argCheck.valid) {
                return { ok: false, error: argCheck.error || '共享访问路径越界' };
            }
        } catch {
            // Not an existing path (e.g. regex search pattern); safe.
        }
    }
    return { ok: true };
}

// ============================================================================
// 2. Difftastic strict allowlist + regular-file-only guard (fixes dir symlink & P2)
// ============================================================================

const SAFE_DIFF_BOOL_FLAGS = new Set([
    '--check-only', '--exit-code', '--ignore-comments', '--skip-unchanged', '--sort-paths',
]);

const SAFE_DIFF_VALUE_FLAGS = new Set([
    '--display', '--color', '--width', '--context', '--tab-width',
    '--syntax-highlight', '--background', '--strip-cr', '--graph-limit',
    '--byte-limit', '--parse-error-limit', '--language', '--override',
]);

function isNullDeviceOperand(arg: string): boolean {
    if (arg === '/dev/null') return true;
    if (process.platform === 'win32' && /^nul$/i.test(arg)) return true;
    return false;
}

export async function validateSharedDifftasticArgs(
    args: readonly unknown[],
    cwd: string,
    checkReadPath: CheckReadPathFn,
): Promise<{ ok: true } | { ok: false; error: string }> {
    if (!Array.isArray(args)) return { ok: false, error: '对比参数必须为字符串数组' };
    let afterDoubleDash = false;
    for (let i = 0; i < args.length; i += 1) {
        const arg = args[i];
        if (typeof arg !== 'string') return { ok: false, error: '对比参数必须为字符串' };

        if (!afterDoubleDash && arg === '--') {
            afterDoubleDash = true;
            continue;
        }

        if (!afterDoubleDash && arg.startsWith('-')) {
            const eqIdx = arg.indexOf('=');
            const flagName = eqIdx >= 0 ? arg.slice(0, eqIdx) : arg;
            if (SAFE_DIFF_BOOL_FLAGS.has(flagName)) {
                if (eqIdx >= 0) return { ok: false, error: '共享访问不允许使用该对比参数' };
                continue;
            }
            if (SAFE_DIFF_VALUE_FLAGS.has(flagName)) {
                if (eqIdx < 0) {
                    if (i + 1 >= args.length) return { ok: false, error: '对比参数缺少取值' };
                    i += 1; // consume value (e.g., `--display inline`, `--color always`)
                }
                continue;
            }
            return { ok: false, error: `共享访问不允许使用该对比参数: ${flagName}` };
        }

        if (isNullDeviceOperand(arg)) continue;

        const candidate = resolve(cwd, arg);
        const argCheck = await checkReadPath(candidate, true);
        if (!argCheck.valid || !argCheck.resolvedPath) {
            return { ok: false, error: argCheck.error || '共享访问路径越界' };
        }
        // Refuse directories on shared sessions so difftastic cannot traverse symlinks inside folders.
        try {
            const st = await stat(argCheck.resolvedPath);
            if (!st.isFile()) {
                return { ok: false, error: '共享访问仅允许对比工作区内的普通文件，不支持对比目录' };
            }
        } catch {
            return { ok: false, error: '目标对比文件不存在或不可访问' };
        }
    }
    return { ok: true };
}

// ============================================================================
// 3. Linux bwrap race-free writeFile & non-Linux O_NOFOLLOW writeFile
// ============================================================================

const SANDBOXED_WRITE_FILE_HELPER = `
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => {
  try {
    const req = JSON.parse(raw);
    const target = path.resolve(req.targetPath);
    const allowedRoots = (req.allowedRoots || []).map((r) => fs.realpathSync(r));
    const sshBin = req.sshBinDir ? path.resolve(req.sshBinDir) : null;
    const isWithin = (p, root) => {
      const rel = path.relative(root, p);
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    };
    const parentReal = fs.realpathSync(path.dirname(target));
    if (!allowedRoots.some((r) => isWithin(parentReal, r))) {
      process.stdout.write(JSON.stringify({ success: false, error: '共享访问仅允许写入当前会话工作目录内的文件' }));
      return;
    }
    const safeTarget = path.join(parentReal, path.basename(target));
    if (sshBin && isWithin(safeTarget, sshBin)) {
      process.stdout.write(JSON.stringify({ success: false, error: '禁止修改受保护的 SSH 隔离封装目录' }));
      return;
    }
    const buf = Buffer.from(req.contentBase64, 'base64');
    const O_NOFOLLOW = fs.constants.O_NOFOLLOW || 0;
    if (req.expectedHash === null || req.expectedHash === undefined) {
      let fd;
      try {
        fd = fs.openSync(safeTarget, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW, 0o644);
      } catch (err) {
        if (err && err.code === 'EEXIST') {
          process.stdout.write(JSON.stringify({ success: false, error: 'File already exists but was expected to be new' }));
          return;
        }
        if (err && err.code === 'ELOOP') {
          process.stdout.write(JSON.stringify({ success: false, error: '共享访问禁止通过符号链接写入文件' }));
          return;
        }
        throw err;
      }
      try {
        fs.writeFileSync(fd, buf);
      } finally {
        fs.closeSync(fd);
      }
    } else {
      let fd;
      try {
        fd = fs.openSync(safeTarget, fs.constants.O_RDWR | O_NOFOLLOW);
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          process.stdout.write(JSON.stringify({ success: false, error: 'File does not exist but hash was provided' }));
          return;
        }
        if (err && err.code === 'ELOOP') {
          process.stdout.write(JSON.stringify({ success: false, error: '共享访问禁止通过符号链接写入文件' }));
          return;
        }
        throw err;
      }
      try {
        const st = fs.fstatSync(fd);
        if (!st.isFile()) {
          process.stdout.write(JSON.stringify({ success: false, error: '共享访问仅允许写入普通文件' }));
          return;
        }
        const existing = fs.readFileSync(fd);
        const existingHash = crypto.createHash('sha256').update(existing).digest('hex');
        if (existingHash !== req.expectedHash) {
          process.stdout.write(JSON.stringify({ success: false, error: 'File hash mismatch. Expected: ' + req.expectedHash + ', Actual: ' + existingHash }));
          return;
        }
        fs.ftruncateSync(fd, 0);
        fs.writeSync(fd, buf, 0, buf.length, 0);
      } finally {
        fs.closeSync(fd);
      }
    }
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    process.stdout.write(JSON.stringify({ success: true, hash }));
  } catch (err) {
    process.stdout.write(JSON.stringify({ success: false, error: err && err.message ? err.message : 'Failed to write file' }));
  }
});
`;

export async function runSandboxedLinuxWriteFile(opts: {
    targetPath: string;
    contentBase64: string;
    expectedHash?: string | null;
    workingDirectory: string;
    allowedRoots: string[];
    sshBinDir?: string;
    env?: NodeJS.ProcessEnv;
}): Promise<{ success: boolean; hash?: string; error?: string }> {
    const cleanHostEnv = stripSharedMemberPathsFromEnv(opts.env ?? process.env);
    const sandboxEnv = scrubSharedSandboxEnv(cleanHostEnv);
    const wrapped = wrapCommandForSharedLinuxSandbox(
        process.execPath,
        ['-e', SANDBOXED_WRITE_FILE_HELPER],
        {
            engine: 'terminal',
            cwd: opts.workingDirectory,
            env: sandboxEnv,
        },
    );
    if (!wrapped.sandboxed) {
        return {
            success: false,
            error: '共享会话文件写入必须在 Linux 沙箱 (bwrap) 中执行，当前主机沙箱不可用',
        };
    }

    return await new Promise((resolvePromise) => {
        const child = spawn(wrapped.command, wrapped.args, {
            cwd: opts.workingDirectory,
            stdio: ['pipe', 'pipe', 'pipe'],
            env: sandboxEnv,
            windowsHide: true,
        });
        let stdout = '';
        let stderr = '';
        const timer = setTimeout(() => {
            try { child.kill('SIGKILL'); } catch {}
            resolvePromise({ success: false, error: 'Sandboxed writeFile timed out' });
        }, 15_000);

        child.stdout.on('data', (d) => { stdout += d.toString(); });
        child.stderr.on('data', (d) => { stderr += d.toString(); });
        child.on('error', (err) => {
            clearTimeout(timer);
            resolvePromise({ success: false, error: err.message });
        });
        child.on('close', () => {
            clearTimeout(timer);
            try {
                const parsed = JSON.parse(stdout.trim());
                if (parsed && typeof parsed.success === 'boolean') {
                    resolvePromise(parsed);
                    return;
                }
            } catch {
                // fall through
            }
            resolvePromise({ success: false, error: stderr.trim() || 'Sandboxed writeFile failed' });
        });
        child.stdin.end(JSON.stringify({
            targetPath: opts.targetPath,
            contentBase64: opts.contentBase64,
            expectedHash: opts.expectedHash ?? null,
            allowedRoots: opts.allowedRoots,
            sshBinDir: opts.sshBinDir ?? null,
        }));
    });
}

/**
 * Non-Linux shared write helper using O_NOFOLLOW + fd-based expectedHash verification.
 * Eliminates target-file symlink swaps between hash check and write on macOS/POSIX.
 */
export async function runNoFollowWriteFile(opts: {
    resolvedPath: string;
    contentBase64: string;
    expectedHash?: string | null;
    canonicalRoots: readonly string[];
}): Promise<{ success: boolean; hash?: string; error?: string }> {
    const buffer = Buffer.from(opts.contentBase64, 'base64');
    const oNoFollow = typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0;

    if (opts.expectedHash === null || opts.expectedHash === undefined) {
        let fh;
        try {
            fh = await open(
                opts.resolvedPath,
                fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | oNoFollow,
                0o644,
            );
        } catch (err) {
            const code = (err as NodeJS.ErrnoException)?.code;
            if (code === 'EEXIST') return { success: false, error: 'File already exists but was expected to be new' };
            if (code === 'ELOOP') return { success: false, error: '共享访问禁止通过符号链接写入文件' };
            return { success: false, error: err instanceof Error ? err.message : 'Failed to write file' };
        }
        try {
            const realAfter = await realpath(opts.resolvedPath);
            if (!opts.canonicalRoots.some((r) => isWithinCanonicalRoot(realAfter, r))) {
                return { success: false, error: '共享访问仅允许写入当前会话工作目录内的文件' };
            }
            await fh.writeFile(buffer);
        } finally {
            await fh.close();
        }
    } else {
        let fh;
        try {
            fh = await open(opts.resolvedPath, fsConstants.O_RDWR | oNoFollow);
        } catch (err) {
            const code = (err as NodeJS.ErrnoException)?.code;
            if (code === 'ENOENT') return { success: false, error: 'File does not exist but hash was provided' };
            if (code === 'ELOOP') return { success: false, error: '共享访问禁止通过符号链接写入文件' };
            return { success: false, error: err instanceof Error ? err.message : 'Failed to write file' };
        }
        try {
            const st = await fh.stat();
            if (!st.isFile()) {
                return { success: false, error: '共享访问仅允许写入普通文件' };
            }
            const existingBuffer = await fh.readFile();
            const existingHash = createHash('sha256').update(existingBuffer).digest('hex');
            if (existingHash !== opts.expectedHash) {
                return {
                    success: false,
                    error: `File hash mismatch. Expected: ${opts.expectedHash}, Actual: ${existingHash}`,
                };
            }
            await fh.truncate(0);
            await fh.write(buffer, 0, buffer.length, 0);
        } finally {
            await fh.close();
        }
    }

    const hash = createHash('sha256').update(buffer).digest('hex');
    return { success: true, hash };
}

const SANDBOXED_FS_READ_HELPER = `
const fs = require('node:fs');
const path = require('node:path');
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => {
  try {
    const req = JSON.parse(raw);
    const allowedRoots = (req.allowedRoots || []).map((r) => {
      try { return fs.realpathSync(r); } catch { return null; }
    }).filter(Boolean);
    if (allowedRoots.length === 0) {
      process.stdout.write(JSON.stringify({ success: false, error: '会话工作目录不可用' }));
      return;
    }
    const isWithin = (p, root) => {
      const rel = path.relative(root, p);
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    };
    const resolveConfined = (targetPath) => {
      const abs = path.resolve(req.workingDirectory, targetPath);
      const real = fs.realpathSync(abs);
      if (!allowedRoots.some((r) => isWithin(real, r))) {
        throw new Error('共享访问仅允许读取当前会话工作目录内的文件');
      }
      return real;
    };

    if (req.op === 'readFile') {
      const real = resolveConfined(req.targetPath);
      const maxBytes = Number(req.maxBytes) || (8 * 1024 * 1024);
      const fd = fs.openSync(real, 'r');
      try {
        const st = fs.fstatSync(fd);
        if (!st.isFile()) {
          process.stdout.write(JSON.stringify({ success: false, error: '仅支持普通文件' }));
          return;
        }
        if (st.size > maxBytes) {
          process.stdout.write(JSON.stringify({
            success: false,
            error: '文件过大，请使用分段预览或下载（单次读取上限 ' + Math.round(maxBytes / (1024 * 1024)) + ' MB）',
          }));
          return;
        }
        const chunks = [];
        let totalRead = 0;
        const step = 64 * 1024;
        while (true) {
          const toRead = Math.min(step, maxBytes + 1 - totalRead);
          const part = Buffer.alloc(toRead);
          const n = fs.readSync(fd, part, 0, toRead, totalRead);
          if (n === 0) break;
          totalRead += n;
          if (totalRead > maxBytes) {
            process.stdout.write(JSON.stringify({
              success: false,
              error: '文件过大，请使用分段预览或下载（单次读取上限 ' + Math.round(maxBytes / (1024 * 1024)) + ' MB）',
            }));
            return;
          }
          chunks.push(n === toRead ? part : part.subarray(0, n));
        }
        const buf = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, totalRead);
        process.stdout.write(JSON.stringify({ success: true, content: buf.toString('base64') }));
      } finally {
        fs.closeSync(fd);
      }
      return;
    }

    if (req.op === 'listDirectory') {
      const dir = resolveConfined(req.targetPath);
      const entries = fs.readdirSync(dir, { withFileTypes: true }).map((entry) => {
        const full = path.join(dir, entry.name);
        let type = 'other';
        if (entry.isDirectory()) type = 'directory';
        else if (entry.isFile()) type = 'file';
        let size;
        let modified;
        try {
          const st = fs.statSync(full);
          size = st.size;
          modified = st.mtime.getTime();
        } catch {}
        return { name: entry.name, type, size, modified };
      });
      entries.sort((a, b) => {
        if (a.type === 'directory' && b.type !== 'directory') return -1;
        if (a.type !== 'directory' && b.type === 'directory') return 1;
        return a.name.localeCompare(b.name);
      });
      process.stdout.write(JSON.stringify({ success: true, entries }));
      return;
    }

    if (req.op === 'getDirectoryTree') {
      const maxDepth = Number(req.maxDepth);
      if (!Number.isFinite(maxDepth) || maxDepth < 0) {
        process.stdout.write(JSON.stringify({ success: false, error: 'maxDepth must be non-negative' }));
        return;
      }
      const rootPath = resolveConfined(req.targetPath);
      const buildTree = (p, name, depth) => {
        try {
          const st = fs.statSync(p);
          const node = {
            name,
            path: p,
            type: st.isDirectory() ? 'directory' : 'file',
            size: st.size,
            modified: st.mtime.getTime(),
          };
          if (st.isDirectory() && depth < maxDepth) {
            const children = [];
            for (const entry of fs.readdirSync(p, { withFileTypes: true })) {
              if (entry.isSymbolicLink()) continue;
              const child = buildTree(path.join(p, entry.name), entry.name, depth + 1);
              if (child) children.push(child);
            }
            children.sort((a, b) => {
              if (a.type === 'directory' && b.type !== 'directory') return -1;
              if (a.type !== 'directory' && b.type === 'directory') return 1;
              return a.name.localeCompare(b.name);
            });
            node.children = children;
          }
          return node;
        } catch {
          return null;
        }
      };
      const baseName = rootPath === '/' ? '/' : (rootPath.split('/').pop() || rootPath);
      const tree = buildTree(rootPath, baseName, 0);
      if (!tree) {
        process.stdout.write(JSON.stringify({ success: false, error: 'Failed to access the specified path' }));
        return;
      }
      process.stdout.write(JSON.stringify({ success: true, tree }));
      return;
    }

    if (req.op === 'readResourceChunk') {
      const limit = Number(req.limit) || (100 * 1024 * 1024);
      const prefixOnly = req.prefixOnly === true;
      const offset = Number(req.offset) || 0;
      const rawChunkSize = Number(req.chunkSize) || (prefixOnly ? (256 * 1024) : (192 * 1024));
      const chunkSize = prefixOnly ? Math.min(Math.max(1, rawChunkSize), 256 * 1024) : rawChunkSize;
      if (prefixOnly) {
        if (offset !== 0) {
          process.stdout.write(JSON.stringify({ success: false, error: '头部预览仅支持从文件起始位置读取' }));
          return;
        }
      } else if (!Number.isSafeInteger(offset) || offset < 0 || offset > limit) {
        process.stdout.write(JSON.stringify({ success: false, error: '无效的下载位置' }));
        return;
      }
      if (!prefixOnly && offset > 0 && (!req.expectedRevision || !String(req.expectedRevision).trim())) {
        process.stdout.write(JSON.stringify({ success: false, error: '分段下载必须提供有效文件版本校验' }));
        return;
      }
      const real = resolveConfined(req.targetPath);
      const fd = fs.openSync(real, 'r');
      try {
        const info = fs.fstatSync(fd);
        if (!info.isFile()) {
          process.stdout.write(JSON.stringify({ success: false, error: '仅支持普通文件' }));
          return;
        }
        if (!prefixOnly && info.size > limit) {
          process.stdout.write(JSON.stringify({ success: false, error: '文件过大，请在会话设备上打开（下载上限 ' + Math.round(limit / (1024 * 1024)) + ' MB）' }));
          return;
        }
        const revision = info.ino + ':' + info.mtimeMs + ':' + info.size;
        if (req.expectedRevision !== undefined && req.expectedRevision !== null && req.expectedRevision !== revision) {
          process.stdout.write(JSON.stringify({ success: false, error: '文件已变化，请重新下载' }));
          return;
        }
        if (offset > info.size) {
          process.stdout.write(JSON.stringify({ success: false, error: '无效的下载位置' }));
          return;
        }
        const len = Math.min(chunkSize, info.size - offset);
        const buf = Buffer.alloc(len);
        let bytesRead = 0;
        while (bytesRead < len) {
          const n = fs.readSync(fd, buf, bytesRead, len - bytesRead, offset + bytesRead);
          if (n === 0) break;
          bytesRead += n;
        }
        process.stdout.write(JSON.stringify({
          success: true,
          name: path.basename(real),
          content: buf.subarray(0, bytesRead).toString('base64'),
          size: info.size,
          revision,
          nextOffset: (!prefixOnly && offset + bytesRead < info.size) ? offset + bytesRead : null,
        }));
      } finally {
        fs.closeSync(fd);
      }
      return;
    }

    process.stdout.write(JSON.stringify({ success: false, error: 'Unsupported read op' }));
  } catch (err) {
    process.stdout.write(JSON.stringify({ success: false, error: err && err.message ? err.message : 'Failed to read' }));
  }
});
`;

export async function runSandboxedLinuxFsReadOp(opts: {
    op: 'readFile' | 'listDirectory' | 'getDirectoryTree' | 'readResourceChunk';
    targetPath: string;
    workingDirectory: string;
    allowedRoots: string[];
    extraReadOnlyMemberPlanRoots?: string[];
    maxBytes?: number;
    maxDepth?: number;
    offset?: number;
    expectedRevision?: string;
    chunkSize?: number;
    limit?: number;
    prefixOnly?: boolean;
    env?: NodeJS.ProcessEnv;
}): Promise<any> {
    const cleanHostEnv = stripSharedMemberPathsFromEnv(opts.env ?? process.env);
    const sandboxEnv = scrubSharedSandboxEnv(cleanHostEnv);
    const allowPlanRoMounts = opts.op === 'readFile' || opts.op === 'readResourceChunk';
    const wrapped = wrapCommandForSharedLinuxSandbox(
        process.execPath,
        ['-e', SANDBOXED_FS_READ_HELPER],
        {
            engine: 'terminal',
            cwd: opts.workingDirectory,
            env: sandboxEnv,
            ...(allowPlanRoMounts && opts.extraReadOnlyMemberPlanRoots?.length
                ? { extraReadOnlyMemberPlanRoots: opts.extraReadOnlyMemberPlanRoots }
                : {}),
        },
    );
    if (!wrapped.sandboxed) {
        return {
            success: false,
            error: '共享会话文件读取必须在 Linux 沙箱 (bwrap) 中执行，当前主机沙箱不可用',
        };
    }

    return await new Promise((resolvePromise) => {
        const child = spawn(wrapped.command, wrapped.args, {
            cwd: opts.workingDirectory,
            stdio: ['pipe', 'pipe', 'pipe'],
            env: sandboxEnv,
            windowsHide: true,
        });
        const chunks: Buffer[] = [];
        let stderr = '';
        const timer = setTimeout(() => {
            try { child.kill('SIGKILL'); } catch {}
            resolvePromise({ success: false, error: 'Sandboxed fs read timed out' });
        }, 20_000);

        child.stdout.on('data', (d) => { chunks.push(Buffer.from(d)); });
        child.stderr.on('data', (d) => { stderr += d.toString(); });
        child.on('error', (err) => {
            clearTimeout(timer);
            resolvePromise({ success: false, error: err.message });
        });
        child.on('close', () => {
            clearTimeout(timer);
            try {
                const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8').trim());
                if (parsed && typeof parsed.success === 'boolean') {
                    resolvePromise(parsed);
                    return;
                }
            } catch {
                // fall through
            }
            resolvePromise({ success: false, error: stderr.trim() || 'Sandboxed fs read failed' });
        });
        child.stdin.end(JSON.stringify({
            op: opts.op,
            targetPath: opts.targetPath,
            workingDirectory: opts.workingDirectory,
            allowedRoots: opts.allowedRoots,
            maxBytes: opts.maxBytes,
            maxDepth: opts.maxDepth,
            offset: opts.offset,
            expectedRevision: opts.expectedRevision,
            chunkSize: opts.chunkSize,
            limit: opts.limit,
            prefixOnly: opts.prefixOnly,
        }));
    });
}

// ============================================================================
// 4. Non-Linux shared-host shell-free read-only Git/file UI query dispatcher
//    (Restores Git views on macOS/Windows shared hosts while blocking all arbitrary shell)
// ============================================================================

const ALLOWED_RO_GIT_SUBCOMMANDS = new Set([
    'rev-parse',
    'status',
    'diff',
    'log',
    'show',
    'ls-files',
    'blame',
    'merge-base',
]);

const FORBIDDEN_RO_GIT_FLAGS = new Set([
    '-c', '-C', '--exec-path', '--git-dir', '--work-tree', '--namespace',
    '--config-env', '--ext-diff', '--output', '--textconv', '--upload-pack',
    '--paginate', '--no-replace-objects', '--super-prefix', '--contents',
]);

const FORBIDDEN_RO_GIT_PREFIXES = [
    '--exec-path=', '--git-dir=', '--work-tree=', '--namespace=',
    '--config-env=', '--output=', '--upload-pack=', '--super-prefix=', '--contents=',
];

function tokenizeSafeNoShell(raw: string): string[] | null {
    const tokens: string[] = [];
    let current = '';
    let hasToken = false;
    let quote: "'" | '"' | null = null;
    for (let i = 0; i < raw.length; i += 1) {
        const ch = raw[i];
        if (quote === "'") {
            if (ch === "'") {
                quote = null;
            } else {
                current += ch;
            }
            hasToken = true;
            continue;
        }
        if (quote === '"') {
            if (ch === '"') {
                quote = null;
                hasToken = true;
                continue;
            }
            // Reject command substitution / backticks / newlines inside double quotes
            if (ch === '`' || ch === '\n' || ch === '\r' || (ch === '$' && raw[i + 1] === '(')) {
                return null;
            }
            if (ch === '\\' && i + 1 < raw.length && ['"', '\\', '$', '`'].includes(raw[i + 1])) {
                current += raw[i + 1];
                i += 1;
                hasToken = true;
                continue;
            }
            current += ch;
            hasToken = true;
            continue;
        }
        // Unquoted context: reject ALL shell operators & redirections
        if ([';', '|', '&', '`', '>', '<', '\n', '\r', '(', ')'].includes(ch)) {
            return null;
        }
        if (ch === '$' && (raw[i + 1] === '(' || raw[i + 1] === '{')) {
            return null;
        }
        if (ch === "'" || ch === '"') {
            quote = ch;
            hasToken = true;
            continue;
        }
        if (/\s/.test(ch)) {
            if (hasToken) {
                tokens.push(current);
                current = '';
                hasToken = false;
            }
            continue;
        }
        if (ch === '\\' && i + 1 < raw.length) {
            current += raw[i + 1];
            i += 1;
            hasToken = true;
            continue;
        }
        current += ch;
        hasToken = true;
    }
    if (quote !== null) return null;
    if (hasToken) tokens.push(current);
    return tokens;
}

function unquoteSingleShellArg(raw: string): string | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const tokens = tokenizeSafeNoShell(trimmed);
    if (!tokens || tokens.length !== 1) return null;
    return tokens[0];
}

function isSafeRelativeGitPath(rel: string): boolean {
    if (!rel || rel.includes('\0') || rel.startsWith('/') || rel.startsWith('\\') || /^[A-Za-z]:/.test(rel)) {
        return false;
    }
    const segs = rel.replace(/\\/g, '/').split('/');
    return !segs.includes('..');
}

function neutralizedGitPrefixArgs(): string[] {
    return [
        '-c', 'core.fsmonitor=false',
        '-c', 'protocol.ext.allow=never',
        '-c', 'core.pager=cat',
        '-c', 'core.askPass=',
        '-c', 'credential.helper=',
        '-c', `core.sshCommand=${getDisabledSshCommand()}`,
    ];
}

async function collectRepoFilterDisableFlags(cwd: string, env: NodeJS.ProcessEnv): Promise<string[] | null> {
    try {
        const res = await execFileAsync(
            'git',
            ['-c', 'core.fsmonitor=false', '-c', 'protocol.ext.allow=never', 'config', '--list', '--null'],
            { cwd, timeout: 5_000, maxBuffer: 1024 * 1024, windowsHide: true, env, encoding: 'utf8' },
        );
        const disableFlags: string[] = [];
        const seen = new Set<string>();
        for (const entry of String(res.stdout ?? '').split('\0')) {
            const nl = entry.indexOf('\n');
            const key = (nl >= 0 ? entry.slice(0, nl) : entry).trim();
            if (!key.startsWith('filter.')) continue;
            const m = /^filter\.([^.]+)\.(clean|smudge|process|required)$/i.exec(key);
            if (!m) return null; // fail closed on unusual filter name
            const kind = m[2].toLowerCase();
            const normKey = `filter.${m[1]}.${kind}`;
            if (!seen.has(normKey)) {
                seen.add(normKey);
                disableFlags.push('-c', kind === 'required' ? `${normKey}=false` : `${normKey}=`);
            }
        }
        return disableFlags;
    } catch {
        return [];
    }
}

async function execReadOnlyGit(
    gitArgs: string[],
    cwd: string,
    timeout: number,
    encoding: 'utf8' | 'buffer' = 'utf8',
): Promise<{ success: boolean; stdout?: string; stderr?: string; exitCode?: number; error?: string }> {
    const cleanEnv = {
        ...scrubSharedSandboxEnv(stripSharedMemberPathsFromEnv(process.env)),
        GIT_TERMINAL_PROMPT: '0',
    };
    const filterDisableFlags = await collectRepoFilterDisableFlags(cwd, cleanEnv);
    if (filterDisableFlags === null) {
        return { success: false, error: '仓库包含不受支持的过滤器配置，已拒绝只读查询', exitCode: 1 };
    }
    // Inject `--no-ext-diff --no-textconv` onto diff/show/log so repo `diff.external` or `textconv` never runs.
    const safeGitArgs = [...gitArgs];
    const subIdx = safeGitArgs[0] === '-c' ? 2 : 0;
    const subcmd = safeGitArgs[subIdx];
    if (subcmd === 'diff' || subcmd === 'show' || subcmd === 'log') {
        const extra: string[] = [];
        if (!safeGitArgs.includes('--no-ext-diff')) extra.push('--no-ext-diff');
        if (!safeGitArgs.includes('--no-textconv')) extra.push('--no-textconv');
        if (extra.length > 0) {
            safeGitArgs.splice(subIdx + 1, 0, ...extra);
        }
    }
    try {
        const res = await execFileAsync('git', [...neutralizedGitPrefixArgs(), ...filterDisableFlags, ...safeGitArgs], {
            cwd,
            timeout,
            maxBuffer: 10 * 1024 * 1024,
            windowsHide: true,
            env: cleanEnv,
            encoding: encoding === 'buffer' ? 'buffer' : 'utf8',
        });
        const stdout = encoding === 'buffer'
            ? (res.stdout as unknown as Buffer).toString('base64')
            : String(res.stdout ?? '');
        const stderr = encoding === 'buffer'
            ? (res.stderr as unknown as Buffer).toString('utf8')
            : String(res.stderr ?? '');
        return { success: true, stdout, stderr, exitCode: 0 };
    } catch (error: any) {
        const stdout = Buffer.isBuffer(error?.stdout) ? error.stdout.toString('utf8') : String(error?.stdout ?? '');
        const stderr = Buffer.isBuffer(error?.stderr) ? error.stderr.toString('utf8') : String(error?.stderr ?? error?.message ?? 'git failed');
        return {
            success: false,
            stdout,
            stderr,
            exitCode: typeof error?.code === 'number' ? error.code : 1,
            error: error?.message || 'git failed',
        };
    }
}

export async function tryRunReadOnlyNonLinuxSharedQuery(
    rawCommand: string,
    cwd: string,
    timeout: number,
    checkReadPath: CheckReadPathFn,
): Promise<{ matched: true; response: { success: boolean; stdout?: string; stderr?: string; exitCode?: number; error?: string } } | { matched: false }> {
    const cmd = rawCommand.trim();

    // 1. Exact compound diffstat query (`gitStatusFiles.ts`)
    if (cmd === 'git -c core.quotepath=false diff --numstat && echo "---STAGED---" && git -c core.quotepath=false diff --cached --numstat') {
        const unstaged = await execReadOnlyGit(['-c', 'core.quotepath=false', 'diff', '--numstat'], cwd, timeout);
        if (!unstaged.success) return { matched: true, response: unstaged };
        const staged = await execReadOnlyGit(['-c', 'core.quotepath=false', 'diff', '--cached', '--numstat'], cwd, timeout);
        if (!staged.success) return { matched: true, response: staged };
        return {
            matched: true,
            response: {
                success: true,
                stdout: `${unstaged.stdout ?? ''}${unstaged.stdout && !unstaged.stdout.endsWith('\n') ? '\n' : ''}---STAGED---\n${staged.stdout ?? ''}`,
                stderr: '',
                exitCode: 0,
            },
        };
    }

    // 2. Exact `git -c core.quotepath=false show HEAD:<path> | base64` (`AllFilesDiffView.tsx` / `gitDiffCommand.ts`)
    const base64ShowMatch = /^git\s+-c\s+core\.quotepath=false\s+show\s+HEAD:(.+?)\s*\|\s*base64$/.exec(cmd);
    if (base64ShowMatch) {
        const relPath = unquoteSingleShellArg(base64ShowMatch[1]);
        if (!relPath || !isSafeRelativeGitPath(relPath)) {
            return { matched: false };
        }
        const response = await execReadOnlyGit(['-c', 'core.quotepath=false', 'show', `HEAD:${relPath}`], cwd, timeout, 'buffer');
        return { matched: true, response };
    }

    // 3. Tokenized single shell-free command (`cat -- <path>` or read-only `git ...`)
    const tokens = tokenizeSafeNoShell(cmd);
    if (!tokens || tokens.length === 0) return { matched: false };

    // 3a. Exact `cat -- <path>` (`InlineFileDiff.tsx`)
    if (tokens[0] === 'cat' && tokens.length === 3 && tokens[1] === '--') {
        const rel = tokens[2];
        if (!isSafeRelativeGitPath(rel)) return { matched: false };
        const check = await checkReadPath(resolve(cwd, rel), true);
        if (!check.valid || !check.resolvedPath) {
            return { matched: true, response: { success: false, error: check.error || 'Access denied', exitCode: 1 } };
        }
        try {
            const st = await stat(check.resolvedPath);
            if (!st.isFile() || st.size > 10 * 1024 * 1024) {
                return { matched: true, response: { success: false, error: '目标不是可读取的普通文件或超出上限', exitCode: 1 } };
            }
            const content = await readFile(check.resolvedPath, 'utf8');
            return { matched: true, response: { success: true, stdout: content, stderr: '', exitCode: 0 } };
        } catch (err) {
            return {
                matched: true,
                response: { success: false, error: err instanceof Error ? err.message : 'Failed to read file', exitCode: 1 },
            };
        }
    }

    // 3b. Narrow read-only `git` subcommand
    if (tokens[0] !== 'git') return { matched: false };
    let idx = 1;
    const validatedArgs: string[] = [];
    // Allow ONLY `-c core.quotepath=false` as a top-level git option.
    if (tokens[idx] === '-c' && tokens[idx + 1] === 'core.quotepath=false') {
        validatedArgs.push('-c', 'core.quotepath=false');
        idx += 2;
    }
    const subcmd = tokens[idx];
    if (!subcmd || !ALLOWED_RO_GIT_SUBCOMMANDS.has(subcmd)) {
        return { matched: false };
    }
    validatedArgs.push(subcmd);
    idx += 1;

    let afterDashDash = false;
    for (; idx < tokens.length; idx += 1) {
        const tok = tokens[idx];
        if (!afterDashDash && tok === '--') {
            afterDashDash = true;
            validatedArgs.push(tok);
            continue;
        }
        if (!afterDashDash) {
            if (FORBIDDEN_RO_GIT_FLAGS.has(tok) || FORBIDDEN_RO_GIT_PREFIXES.some((p) => tok.startsWith(p))) {
                return { matched: false };
            }
            if (subcmd === 'branch' && (tok === '-d' || tok === '-D' || tok === '-m' || tok === '-M' || tok === '-c' || tok === '-C' || tok === '-f' || tok === '--delete' || tok === '--move' || tok === '--copy' || tok === '--force' || tok === '--set-upstream-to' || tok === '--unset-upstream')) {
                return { matched: false };
            }
            if (subcmd === 'diff' && tok === '--no-index') {
                return { matched: false };
            }
            // Block absolute, home-relative, or parent-traversal paths before `--` (prevents `git diff /owner/file a.txt` implicit --no-index reads).
            if (!tok.startsWith('-') && (tok.startsWith('/') || tok.startsWith('\\') || tok.startsWith('~') || /^[A-Za-z]:/.test(tok) || tok.includes('..'))) {
                return { matched: false };
            }
            validatedArgs.push(tok);
        } else {
            if (!isSafeRelativeGitPath(tok)) return { matched: false };
            const candidate = resolve(cwd, tok);
            try {
                await lstat(candidate);
                const check = await checkReadPath(candidate, true);
                if (!check.valid) return { matched: false };
            } catch {
                // Deleted tracked files won't exist on disk; safe relative path already checked.
            }
            validatedArgs.push(tok);
        }
    }

    const response = await execReadOnlyGit(validatedArgs, cwd, timeout);
    return { matched: true, response };
}
