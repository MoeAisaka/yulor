import { spawn } from 'node:child_process';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import axios from 'axios';
import { configuration } from '@/configuration';
import {
    isBlockedLocalOpenExtension,
    MAX_LOCAL_OPEN_BYTES,
    normalizeDownloadDirInput,
    resolveMachineDefaultDownloadDir,
    sanitizeLocalFileName,
    type LocalFileOpenMode,
} from './localFileOpen';

export interface MachineBrowseDirectoryEntry {
    name: string;
    path: string;
}

export interface MachineBrowseQuickDir {
    id: string;
    label: string;
    path: string;
}
import {
    ensureSharedAccountSsh,
    resolveSystemOpenSshBinary,
    type SharedAccountSshInfo,
    type SharedLanDeviceEntry,
} from './sharedUserEnv';
import { invokeLanCompanionAction } from './lanCompanion';

const COMPANION_INLINE_WRITE_MAX_BYTES = 3_800_000;
const JSON_MARKER = 'YULOR_JSON:';

export type LanDeviceBrowseResult =
    | {
        ok: true;
        currentPath: string;
        parentPath: string | null;
        quickDirs: MachineBrowseQuickDir[];
        dirs: MachineBrowseDirectoryEntry[];
        truncated: boolean;
        transport: 'companion' | 'ssh';
        defaultDownloadDir: string;
    }
    | {
        ok: false;
        error: string;
        blocked?: boolean;
    };

export type LanDeviceSaveResult =
    | {
        ok: true;
        path: string;
        dir: string;
        name: string;
        bytes: number;
        mode: LocalFileOpenMode;
        transport: 'companion' | 'ssh';
        actionApplied: boolean;
        notice?: string;
    }
    | {
        ok: false;
        error: string;
        blocked?: boolean;
    };

function resolveRemotePlatform(osKind: SharedLanDeviceEntry['os']): NodeJS.Platform {
    if (osKind === 'windows') return 'win32';
    if (osKind === 'macos') return 'darwin';
    return 'linux';
}

function resolveMode(rawMode: unknown, rawReveal: unknown): LocalFileOpenMode {
    if (rawMode === 'save' || rawMode === 'reveal' || rawMode === 'open') {
        return rawMode;
    }
    return rawReveal === true ? 'reveal' : 'save';
}

function resolveMemberLanDevice(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    alias: string;
}): { ok: true; sshInfo: SharedAccountSshInfo; device: SharedLanDeviceEntry } | { ok: false; error: string } {
    const aliasTrimmed = opts.alias.trim();
    if (!aliasTrimmed) {
        return { ok: false, error: '缺少绑定设备别名' };
    }
    const sshInfo = ensureSharedAccountSsh({
        accountId: opts.accountId,
        accountUsername: opts.accountUsername,
        lmcHomeDir: opts.lmcHomeDir,
    });
    const device = sshInfo.devices.find((d) => d.alias.toLowerCase() === aliasTrimmed.toLowerCase());
    if (!device) {
        return { ok: false, error: `未找到已绑定的个人电脑「${aliasTrimmed}」` };
    }
    return { ok: true, sshInfo, device };
}

export function encodePowerShellCommand(script: string): string {
    const rawEncoded = Buffer.from(script, 'utf16le').toString('base64');
    // Windows OpenSSH (default cmd.exe shell) caps command lines at 8,191 chars.
    // Compress larger scripts with GZip inside a tiny PowerShell 5.1/7-safe bootstrap
    // so -EncodedCommand stays comfortably under ~5,000 chars while keeping stdin free.
    if (rawEncoded.length <= 2400) {
        return rawEncoded;
    }
    const compact = script
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .join('\n');
    const gzB64 = gzipSync(Buffer.from(compact, 'utf8'), { level: 9 }).toString('base64');
    const bootstrap =
        `$m=New-Object IO.MemoryStream(,[Convert]::FromBase64String('${gzB64}'));` +
        `$g=New-Object IO.Compression.GZipStream($m,[IO.Compression.CompressionMode]::Decompress);` +
        `$r=New-Object IO.StreamReader($g,[Text.Encoding]::UTF8);` +
        `$c=$r.ReadToEnd();$r.Close();iex $c`;
    return Buffer.from(bootstrap, 'utf16le').toString('base64');
}

function parseMarkedJson(stdout: string): Record<string, unknown> | null {
    const lines = stdout.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
        const line = lines[i].trim();
        const idx = line.indexOf(JSON_MARKER);
        if (idx >= 0) {
            const payload = line.slice(idx + JSON_MARKER.length).trim();
            try {
                const parsed = JSON.parse(payload);
                if (parsed && typeof parsed === 'object') {
                    return parsed as Record<string, unknown>;
                }
            } catch {
                // Keep scanning earlier lines.
            }
        }
    }
    return null;
}

export function runSshCommand(opts: {
    configPath: string;
    alias: string;
    remoteCommand: string;
    stdinText?: string;
    timeoutMs: number;
}): Promise<{ code: number; stdout: string; stderr: string; timedOut: boolean }> {
    return new Promise((resolve) => {
        const sshBin = resolveSystemOpenSshBinary('ssh');
        const args = [
            '-T',
            '-F',
            opts.configPath,
            '-o',
            'BatchMode=yes',
            '-o',
            'ConnectTimeout=8',
            '-o',
            'StrictHostKeyChecking=accept-new',
            opts.alias,
            opts.remoteCommand,
        ];
        const child = spawn(sshBin, args, {
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
        });
        let stdout = '';
        let stderr = '';
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            try {
                child.kill('SIGKILL');
            } catch {
                // Ignore kill errors.
            }
        }, opts.timeoutMs);

        child.stdout.on('data', (chunk: Buffer) => {
            if (stdout.length < 512 * 1024) stdout += chunk.toString('utf8');
        });
        child.stderr.on('data', (chunk: Buffer) => {
            if (stderr.length < 128 * 1024) stderr += chunk.toString('utf8');
        });
        child.on('error', (err) => {
            clearTimeout(timer);
            resolve({ code: -1, stdout, stderr: err.message || String(err), timedOut });
        });
        child.on('close', (code) => {
            clearTimeout(timer);
            resolve({ code: typeof code === 'number' ? code : -1, stdout, stderr, timedOut });
        });
        child.stdin.on('error', (err) => {
            // Remote ssh or target script exiting before stdin drains emits EPIPE;
            // absorb it here so the host daemon never hits uncaughtException.
            if (!stderr) {
                stderr = err.message || String(err);
            }
        });
        if (opts.stdinText !== undefined) {
            child.stdin.end(opts.stdinText, 'utf8');
        } else {
            child.stdin.end();
        }
    });
}

export function buildWindowsBrowseScript(params: { targetPath?: string; defaultDownloadDir?: string }): string {
    const reqJson = JSON.stringify({
        targetPath: params.targetPath ?? '',
        defaultDownloadDir: params.defaultDownloadDir ?? '',
    });
    const reqB64 = Buffer.from(reqJson, 'utf8').toString('base64');
    return `
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$req = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("${reqB64}")) | ConvertFrom-Json
$homeDir = $env:USERPROFILE
$defaultDir = if ($req.defaultDownloadDir) { $req.defaultDownloadDir } else { Join-Path $homeDir "Downloads\\Yulor" }
if ($defaultDir -eq "~") { $defaultDir = $homeDir }
elseif ($defaultDir.StartsWith("~\\") -or $defaultDir.StartsWith("~/")) { $defaultDir = Join-Path $homeDir $defaultDir.Substring(2).Replace("/", "\\") }

$cand = [string]$req.targetPath
if ($cand -eq "~") { $cand = $homeDir }
elseif ($cand.StartsWith("~\\") -or $cand.StartsWith("~/")) { $cand = Join-Path $homeDir $cand.Substring(2).Replace("/", "\\") }

$cur = $null
$fallbacks = @()
if ($cand) { $fallbacks += $cand }
else {
  $fallbacks += $defaultDir
  $fallbacks += (Join-Path $homeDir "Downloads")
  $fallbacks += $homeDir
}
foreach ($p in $fallbacks) {
  if ($p -and (Test-Path -LiteralPath $p -PathType Container)) {
    $cur = (Get-Item -LiteralPath $p).FullName
    break
  }
}
if (-not $cur) {
  $errObj = @{ ok = $false; error = "目标目录不存在或无访问权限" } | ConvertTo-Json -Compress
  Write-Output ("${JSON_MARKER}" + $errObj)
  exit 0
}

$parentObj = [System.IO.Directory]::GetParent($cur)
$parentPath = if ($parentObj) { $parentObj.FullName } else { $null }

$quick = @()
$seen = @{}
function Add-Quick([string]$id, [string]$label, [string]$p, [bool]$always = $false) {
  if (-not $p) { return }
  $key = $p.ToLowerInvariant()
  if ($seen.ContainsKey($key)) { return }
  if ($always -or (Test-Path -LiteralPath $p -PathType Container)) {
    $seen[$key] = $true
    $script:quick += [PSCustomObject]@{ id = $id; label = $label; path = $p }
  }
}
Add-Quick "default-download" "默认下载" $defaultDir $true
Add-Quick "downloads" "下载" (Join-Path $homeDir "Downloads") $false
Add-Quick "desktop" "桌面" (Join-Path $homeDir "Desktop") $false
Add-Quick "documents" "文档" (Join-Path $homeDir "Documents") $false
Add-Quick "home" "主目录" $homeDir $true
foreach ($d in [System.IO.DriveInfo]::GetDrives()) {
  try {
    if ($d.IsReady -and ($d.DriveType -eq [System.IO.DriveType]::Fixed -or $d.DriveType -eq [System.IO.DriveType]::Removable)) {
      $root = $d.RootDirectory.FullName
      $lbl = $root.TrimEnd("\\")
      Add-Quick ("drive-" + $lbl.ToLowerInvariant()) $lbl $root $false
    }
  } catch {}
}

$dirs = @()
$truncated = $false
try {
  $items = Get-ChildItem -LiteralPath $cur -Directory -ErrorAction SilentlyContinue | Where-Object { -not $_.Name.StartsWith(".") } | Sort-Object Name
  foreach ($it in $items) {
    if ($dirs.Count -ge 200) { $truncated = $true; break }
    $dirs += [PSCustomObject]@{ name = $it.Name; path = $it.FullName }
  }
} catch {}

$out = [PSCustomObject]@{
  ok = $true
  currentPath = $cur
  parentPath = $parentPath
  quickDirs = $quick
  dirs = $dirs
  truncated = $truncated
  defaultDownloadDir = $defaultDir
} | ConvertTo-Json -Compress -Depth 5
Write-Output ("${JSON_MARKER}" + $out)
`;
}

export function buildPosixBrowseCommand(params: { targetPath?: string; defaultDownloadDir?: string }): string {
    const reqB64 = Buffer.from(
        JSON.stringify({
            targetPath: params.targetPath ?? '',
            defaultDownloadDir: params.defaultDownloadDir ?? '',
        }),
        'utf8',
    ).toString('base64');
    const pyScript = `
import base64, json, os, sys
req = json.loads(base64.b64decode(sys.argv[1]).decode('utf-8'))
home = os.path.expanduser('~')
def exp(p):
    if not p: return ''
    return os.path.expanduser(p)
default_dir = exp(req.get('defaultDownloadDir') or '') or os.path.join(home, 'Downloads', 'Yulor')
cand = exp(req.get('targetPath') or '')
fallbacks = [cand] if cand else [default_dir, os.path.join(home, 'Downloads'), home]
cur = None
for p in fallbacks:
    if p and os.path.isdir(p):
        cur = os.path.realpath(p)
        break
if not cur:
    print('${JSON_MARKER}' + json.dumps({'ok': False, 'error': '目标目录不存在或无访问权限'}, ensure_ascii=False))
    sys.exit(0)
parent = os.path.dirname(cur)
parent_path = None if parent == cur else parent
quick = []
seen = set()
def add_q(qid, label, p, always=False):
    if not p or p in seen: return
    if always or os.path.isdir(p):
        seen.add(p)
        quick.append({'id': qid, 'label': label, 'path': p})
add_q('default-download', '默认下载', default_dir, True)
add_q('downloads', '下载', os.path.join(home, 'Downloads'))
add_q('desktop', '桌面', os.path.join(home, 'Desktop'))
add_q('documents', '文档', os.path.join(home, 'Documents'))
add_q('home', '主目录', home, True)
if sys.platform == 'darwin' and os.path.isdir('/Volumes'):
    add_q('volumes', 'Volumes', '/Volumes')
dirs = []
truncated = False
try:
    names = sorted(os.listdir(cur), key=lambda s: s.lower())
    for name in names:
        if name.startswith('.'): continue
        full = os.path.join(cur, name)
        if os.path.isdir(full):
            if len(dirs) >= 200:
                truncated = True
                break
            dirs.append({'name': name, 'path': full})
except Exception:
    pass
print('${JSON_MARKER}' + json.dumps({
    'ok': True, 'currentPath': cur, 'parentPath': parent_path,
    'quickDirs': quick, 'dirs': dirs, 'truncated': truncated,
    'defaultDownloadDir': default_dir,
}, ensure_ascii=False))
`.trim();
    const pyB64 = Buffer.from(pyScript, 'utf8').toString('base64');
    return `python3 -c "import base64,sys; exec(base64.b64decode('${pyB64}').decode('utf-8'))" '${reqB64}'`;
}

export function buildWindowsSaveScript(params: {
    safeName: string;
    targetDir?: string;
    defaultDownloadDir?: string;
}): string {
    const reqB64 = Buffer.from(
        JSON.stringify({
            safeName: params.safeName,
            targetDir: params.targetDir ?? '',
            defaultDownloadDir: params.defaultDownloadDir ?? '',
        }),
        'utf8',
    ).toString('base64');
    return `
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$req = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("${reqB64}")) | ConvertFrom-Json
$homeDir = $env:USERPROFILE
$dir = if ($req.targetDir) { [string]$req.targetDir } elseif ($req.defaultDownloadDir) { [string]$req.defaultDownloadDir } else { Join-Path $homeDir "Downloads\\Yulor" }
if ($dir -eq "~") { $dir = $homeDir }
elseif ($dir.StartsWith("~\\") -or $dir.StartsWith("~/")) { $dir = Join-Path $homeDir $dir.Substring(2).Replace("/", "\\") }

New-Item -ItemType Directory -Force -Path $dir | Out-Null
$dirItem = Get-Item -LiteralPath $dir -Force
if ($dirItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
  $err = @{ ok = $false; error = "目标目录是符号链接或挂载点，已拒绝写入。" } | ConvertTo-Json -Compress
  Write-Output ("${JSON_MARKER}" + $err)
  exit 0
}
$realDir = $dirItem.FullName
$b64 = [Console]::In.ReadToEnd()
$b64 = $b64 -replace "\\s+", ""
$bytes = [Convert]::FromBase64String($b64)

$baseName = [string]$req.safeName
$ext = [System.IO.Path]::GetExtension($baseName)
$stem = if ($ext) { $baseName.Substring(0, $baseName.Length - $ext.Length) } else { $baseName }

$writtenPath = $null
$finalName = $null
for ($i = 0; $i -le 99; $i++) {
  $candName = if ($i -eq 0) { $baseName } else {
    $suffix = " ($i)"
    $maxStem = [Math]::Max(1, 160 - $ext.Length - $suffix.Length)
    $cut = if ($stem.Length -gt $maxStem) { $stem.Substring(0, $maxStem) } else { $stem }
    "$cut$suffix$ext"
  }
  $candPath = Join-Path $realDir $candName
  if ((Split-Path -Parent $candPath) -ne $realDir) {
    $err = @{ ok = $false; error = "invalid_target_path" } | ConvertTo-Json -Compress
    Write-Output ("${JSON_MARKER}" + $err)
    exit 0
  }
  try {
    $fs = [System.IO.File]::Open($candPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
    try {
      $fs.Write($bytes, 0, $bytes.Length)
    } finally {
      $fs.Close()
    }
    $writtenPath = $candPath
    $finalName = $candName
    break
  } catch [System.IO.IOException] {
    if ($i -eq 0 -and (Test-Path -LiteralPath $candPath)) {
      $it = Get-Item -LiteralPath $candPath -Force -ErrorAction SilentlyContinue
      if ($it -and ($it.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
        $err = @{ ok = $false; error = "目标位置存在符号链接，已拒绝覆盖写入。" } | ConvertTo-Json -Compress
        Write-Output ("${JSON_MARKER}" + $err)
        exit 0
      }
      if ($it -and $it.PSIsContainer) {
        $err = @{ ok = $false; error = "目标位置存在同名文件夹，无法写入文件。" } | ConvertTo-Json -Compress
        Write-Output ("${JSON_MARKER}" + $err)
        exit 0
      }
    }
    continue
  }
}

if (-not $writtenPath) {
  $err = @{ ok = $false; error = "目标目录下同名文件过多，请更换保存路径后重试。" } | ConvertTo-Json -Compress
  Write-Output ("${JSON_MARKER}" + $err)
  exit 0
}

$out = [PSCustomObject]@{
  ok = $true
  path = $writtenPath
  dir = $realDir
  name = $finalName
  bytes = $bytes.Length
} | ConvertTo-Json -Compress
Write-Output ("${JSON_MARKER}" + $out)
`;
}

export function buildPosixSaveCommand(params: {
    safeName: string;
    targetDir?: string;
    defaultDownloadDir?: string;
}): string {
    const reqB64 = Buffer.from(
        JSON.stringify({
            safeName: params.safeName,
            targetDir: params.targetDir ?? '',
            defaultDownloadDir: params.defaultDownloadDir ?? '',
        }),
        'utf8',
    ).toString('base64');
    const pyScript = `
import base64, errno, json, os, sys
req = json.loads(base64.b64decode(sys.argv[1]).decode('utf-8'))
home = os.path.expanduser('~')
raw_dir = req.get('targetDir') or req.get('defaultDownloadDir') or os.path.join(home, 'Downloads', 'Yulor')
target_dir = os.path.expanduser(raw_dir)
os.makedirs(target_dir, exist_ok=True)
real_dir = os.path.realpath(target_dir)
raw_b64 = ''.join(sys.stdin.read().split())
buf = base64.b64decode(raw_b64)
base_name = req['safeName']
stem, ext = os.path.splitext(base_name)
flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0)
written_path = None
final_name = None
for i in range(100):
    if i == 0:
        cand_name = base_name
    else:
        suffix = f' ({i})'
        max_stem = max(1, 160 - len(ext) - len(suffix))
        cand_name = f'{stem[:max_stem]}{suffix}{ext}'
    cand_path = os.path.join(real_dir, cand_name)
    if os.path.dirname(cand_path) != real_dir:
        print('${JSON_MARKER}' + json.dumps({'ok': False, 'error': 'invalid_target_path'}))
        sys.exit(0)
    try:
        fd = os.open(cand_path, flags, 0o600)
        try:
            with os.fdopen(fd, 'wb') as f:
                f.write(buf)
        except Exception:
            try: os.close(fd)
            except Exception: pass
            raise
        written_path = cand_path
        final_name = cand_name
        break
    except OSError as e:
        if e.errno == errno.ELOOP:
            print('${JSON_MARKER}' + json.dumps({'ok': False, 'error': '目标位置存在符号链接，已拒绝覆盖写入。'}, ensure_ascii=False))
            sys.exit(0)
        if e.errno == errno.EEXIST:
            if i == 0:
                if os.path.islink(cand_path):
                    print('${JSON_MARKER}' + json.dumps({'ok': False, 'error': '目标位置存在符号链接，已拒绝覆盖写入。'}, ensure_ascii=False))
                    sys.exit(0)
                if os.path.isdir(cand_path):
                    print('${JSON_MARKER}' + json.dumps({'ok': False, 'error': '目标位置存在同名文件夹，无法写入文件。'}, ensure_ascii=False))
                    sys.exit(0)
            continue
        raise
if not written_path:
    print('${JSON_MARKER}' + json.dumps({'ok': False, 'error': '目标目录下同名文件过多，请更换保存路径后重试。'}, ensure_ascii=False))
    sys.exit(0)
print('${JSON_MARKER}' + json.dumps({
    'ok': True, 'path': written_path, 'dir': real_dir, 'name': final_name, 'bytes': len(buf),
}, ensure_ascii=False))
`.trim();
    const pyB64 = Buffer.from(pyScript, 'utf8').toString('base64');
    return `python3 -c "import base64,sys; exec(base64.b64decode('${pyB64}').decode('utf-8'))" '${reqB64}'`;
}

function buildRemoteParentPath(currentPath: string, remotePlatform: NodeJS.Platform): string | null {
    const p = remotePlatform === 'win32' ? path.win32 : path.posix;
    const parent = p.dirname(currentPath);
    return parent === currentPath ? null : parent;
}

function deriveHomeFromPath(samplePath: string, remotePlatform: NodeJS.Platform): string | null {
    if (remotePlatform === 'win32') {
        const m = samplePath.match(/^([A-Za-z]:\\Users\\[^\\]+)/i);
        return m ? m[1] : null;
    }
    const m = samplePath.match(/^(\/(?:Users|home)\/[^/]+)/);
    return m ? m[1] : null;
}

function buildQuickDirs(remoteHome: string | null, defaultDownloadDir: string | undefined, remotePlatform: NodeJS.Platform): MachineBrowseQuickDir[] {
    const p = remotePlatform === 'win32' ? path.win32 : path.posix;
    const out: MachineBrowseQuickDir[] = [];
    const seen = new Set<string>();
    const push = (id: string, label: string, dirPath: string | null | undefined) => {
        if (!dirPath) return;
        const key = remotePlatform === 'win32' ? dirPath.toLowerCase() : dirPath;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ id, label, path: dirPath });
    };
    const effectiveDefault = defaultDownloadDir || (remoteHome ? p.join(remoteHome, 'Downloads', 'Yulor') : undefined);
    push('default-download', '默认下载', effectiveDefault);
    if (remoteHome) {
        push('downloads', '下载', p.join(remoteHome, 'Downloads'));
        push('desktop', '桌面', p.join(remoteHome, 'Desktop'));
        push('documents', '文档', p.join(remoteHome, 'Documents'));
        push('home', '主目录', remoteHome);
    }
    return out;
}

function pickDisambiguatedName(baseName: string, existingNames: Set<string>, caseInsensitive: boolean): string | null {
    const norm = (s: string) => (caseInsensitive ? s.toLowerCase() : s);
    const ext = path.posix.extname(baseName);
    const stem = ext ? baseName.slice(0, -ext.length) : baseName;
    for (let i = 0; i <= 99; i += 1) {
        const cand = i === 0
            ? baseName
            : `${stem.slice(0, Math.max(1, 160 - ext.length - ` (${i})`.length))} (${i})${ext}`;
        if (!existingNames.has(norm(cand))) return cand;
    }
    return null;
}

async function triggerRemoteOpenViaCompanion(opts: {
    userSshDir: string;
    alias: string;
    osKind: SharedLanDeviceEntry['os'];
    filePath: string;
    dirPath: string;
    mode: LocalFileOpenMode;
}): Promise<{ ok: boolean; notice?: string }> {
    if (opts.mode === 'save') return { ok: true };
    const reveal = opts.mode === 'reveal';
    let command: string;
    if (opts.osKind === 'windows') {
        const pathB64 = Buffer.from(opts.filePath, 'utf8').toString('base64');
        const ps = reveal
            ? `$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("${pathB64}")); Start-Process explorer.exe -ArgumentList @('/select,' + $p)`
            : `$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("${pathB64}")); Start-Process -FilePath $p`;
        command = `powershell.exe -NoProfile -NonInteractive -EncodedCommand ${encodePowerShellCommand(ps)}`;
    } else if (opts.osKind === 'macos') {
        const escaped = `'${opts.filePath.replace(/'/g, `'\\''`)}'`;
        command = reveal ? `open -R ${escaped}` : `open ${escaped}`;
    } else {
        const target = reveal ? opts.dirPath : opts.filePath;
        const escaped = `'${target.replace(/'/g, `'\\''`)}'`;
        command = `xdg-open ${escaped}`;
    }
    const res = await invokeLanCompanionAction({
        userSshDir: opts.userSshDir,
        alias: opts.alias,
        action: 'exec',
        params: { command },
        timeoutMs: 12_000,
    });
    if (res.ok) return { ok: true };
    return {
        ok: false,
        notice: '文件已保存，但该设备当前未允许自动打开文件夹或应用，请在设备上手动查看。',
    };
}

export async function browseBoundLanDeviceDirectories(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    alias: string;
    path?: string;
    defaultDownloadDir?: string;
}): Promise<LanDeviceBrowseResult> {
    const resolved = resolveMemberLanDevice(opts);
    if (!resolved.ok) return resolved;
    const { sshInfo, device } = resolved;
    const remotePlatform = resolveRemotePlatform(device.os);
    const requestedPath = typeof opts.path === 'string' && opts.path.trim() ? opts.path.trim() : '';
    const customDefault = typeof opts.defaultDownloadDir === 'string' && opts.defaultDownloadDir.trim()
        ? opts.defaultDownloadDir.trim()
        : undefined;

    if (requestedPath) {
        const checked = normalizeDownloadDirInput(requestedPath, remotePlatform === 'win32' ? 'C:\\Users\\user' : '/home/user', remotePlatform);
        if (!checked.ok) return checked;
    }

    // 1. Companion fast path when installed.
    if (device.companion?.installed && device.companion.authToken) {
        const tryPaths = requestedPath
            ? [requestedPath]
            : [...(customDefault ? [customDefault] : []), '~/Downloads', '~'];
        for (const p of tryPaths) {
            const res = await invokeLanCompanionAction({
                userSshDir: sshInfo.sshDir,
                alias: device.alias,
                action: 'fs_list',
                params: { path: p, limit: 200 },
                timeoutMs: 12_000,
            });
            if (res.ok && res.data && typeof res.data.path === 'string') {
                const cur = res.data.path;
                const rawItems = Array.isArray(res.data.items) ? (res.data.items as Array<Record<string, unknown>>) : [];
                const dirs: MachineBrowseDirectoryEntry[] = rawItems
                    .filter((it) => it.type === 'dir' && typeof it.name === 'string' && typeof it.path === 'string')
                    .map((it) => ({ name: String(it.name), path: String(it.path) }));
                const remoteHome = deriveHomeFromPath(cur, remotePlatform);
                const effDefault = customDefault ?? (remoteHome ? resolveMachineDefaultDownloadDir(undefined, remoteHome, remotePlatform) : cur);
                return {
                    ok: true,
                    currentPath: cur,
                    parentPath: buildRemoteParentPath(cur, remotePlatform),
                    quickDirs: buildQuickDirs(remoteHome, effDefault, remotePlatform),
                    dirs,
                    truncated: res.data.truncated === true,
                    transport: 'companion',
                    defaultDownloadDir: effDefault,
                };
            }
            // If member's Companion policy explicitly blocked this directory, surface immediately.
            if (res.error && /allowedRoots|self-protection|disabled by device security policy/i.test(res.error)) {
                return { ok: false, blocked: true, error: res.error };
            }
            // If Companion transport itself failed, break to SSH fallback instead of looping.
            if (res.error && /Failed to establish Companion transport|ECONNREFUSED|timeout/i.test(res.error)) {
                break;
            }
        }
    }

    // 2. Direct SSH fallback (works on SSH-only devices and when Companion is paused/offline).
    const remoteCommand = device.os === 'windows'
        ? `powershell.exe -NoProfile -NonInteractive -EncodedCommand ${encodePowerShellCommand(buildWindowsBrowseScript({ targetPath: requestedPath || undefined, defaultDownloadDir: customDefault }))}`
        : buildPosixBrowseCommand({ targetPath: requestedPath || undefined, defaultDownloadDir: customDefault });

    const sshRes = await runSshCommand({
        configPath: sshInfo.configPath,
        alias: device.alias,
        remoteCommand,
        timeoutMs: 15_000,
    });
    if (sshRes.timedOut) {
        return { ok: false, error: `连接个人电脑「${device.alias}」超时，请确认设备在线且网络连通` };
    }
    const parsed = parseMarkedJson(sshRes.stdout);
    if (!parsed) {
        return {
            ok: false,
            error: sshRes.stderr.trim().split(/\r?\n/)[0] || `无法浏览「${device.alias}」目录，请确认 SSH 连接正常`,
        };
    }
    if (parsed.ok !== true || typeof parsed.currentPath !== 'string') {
        return { ok: false, error: typeof parsed.error === 'string' ? parsed.error : '目录读取失败' };
    }
    return {
        ok: true,
        currentPath: parsed.currentPath,
        parentPath: typeof parsed.parentPath === 'string' ? parsed.parentPath : null,
        quickDirs: Array.isArray(parsed.quickDirs) ? (parsed.quickDirs as MachineBrowseQuickDir[]) : [],
        dirs: Array.isArray(parsed.dirs) ? (parsed.dirs as MachineBrowseDirectoryEntry[]) : [],
        truncated: parsed.truncated === true,
        transport: 'ssh',
        defaultDownloadDir: typeof parsed.defaultDownloadDir === 'string' ? parsed.defaultDownloadDir : parsed.currentPath,
    };
}

export async function fetchRelayFileBase64(opts: {
    ticket: string;
    deviceToken: string;
    serverUrl?: string;
}): Promise<{ ok: true; buf: Buffer; contentBase64: string } | { ok: false; error: string }> {
    const baseUrl = (opts.serverUrl || configuration.serverUrl).replace(/\/+$/, '');
    try {
        const res = await axios.get<ArrayBuffer>(
            `${baseUrl}/v1/lmc/ssh/relay-file/${encodeURIComponent(opts.ticket)}`,
            {
                responseType: 'arraybuffer',
                headers: { Authorization: `Bearer ${opts.deviceToken}` },
                timeout: 45_000,
                maxContentLength: MAX_LOCAL_OPEN_BYTES + 1024 * 1024,
                maxBodyLength: MAX_LOCAL_OPEN_BYTES + 1024 * 1024,
            },
        );
        const buf = Buffer.from(res.data);
        if (buf.length > MAX_LOCAL_OPEN_BYTES) {
            return { ok: false, error: '文件超过 48 MB 传输上限，请改用「下载到此设备」。' };
        }
        return { ok: true, buf, contentBase64: buf.toString('base64') };
    } catch (err) {
        return {
            ok: false,
            error: err instanceof Error ? `拉取待保存文件失败：${err.message}` : '拉取待保存文件失败',
        };
    }
}

export async function saveFileToBoundLanDevice(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    alias: string;
    name: string;
    contentBase64?: string;
    downloadTicket?: string;
    deviceToken?: string;
    targetDir?: string;
    defaultDownloadDir?: string;
    mode?: unknown;
    reveal?: unknown;
}): Promise<LanDeviceSaveResult> {
    const resolved = resolveMemberLanDevice(opts);
    if (!resolved.ok) return resolved;
    const { sshInfo, device } = resolved;
    const remotePlatform = resolveRemotePlatform(device.os);

    const safeName = sanitizeLocalFileName(opts.name);
    const mode = resolveMode(opts.mode, opts.reveal);
    if (mode === 'open' && isBlockedLocalOpenExtension(safeName)) {
        const ext = path.extname(safeName).toLowerCase();
        return {
            ok: false,
            blocked: true,
            error: `为防误执行，暂不允许直接用默认软件启动 ${ext} 文件，请改用「仅保存」或「保存并打开文件夹」。`,
        };
    }

    const rawTargetDir = typeof opts.targetDir === 'string' && opts.targetDir.trim() ? opts.targetDir.trim() : undefined;
    const rawDefaultDir = typeof opts.defaultDownloadDir === 'string' && opts.defaultDownloadDir.trim() ? opts.defaultDownloadDir.trim() : undefined;
    const checkSampleHome = remotePlatform === 'win32' ? 'C:\\Users\\user' : '/home/user';
    if (rawTargetDir) {
        const checked = normalizeDownloadDirInput(rawTargetDir, checkSampleHome, remotePlatform);
        if (!checked.ok) return checked;
    }
    if (rawDefaultDir) {
        const checked = normalizeDownloadDirInput(rawDefaultDir, checkSampleHome, remotePlatform);
        if (!checked.ok) return checked;
    }

    let buf: Buffer;
    let contentBase64: string;
    if (typeof opts.downloadTicket === 'string' && opts.downloadTicket.trim()) {
        if (!opts.deviceToken) {
            return { ok: false, error: '宿主机缺少设备令牌，无法拉取中转文件' };
        }
        const fetched = await fetchRelayFileBase64({
            ticket: opts.downloadTicket.trim(),
            deviceToken: opts.deviceToken,
        });
        if (!fetched.ok) return fetched;
        buf = fetched.buf;
        contentBase64 = fetched.contentBase64;
    } else if (typeof opts.contentBase64 === 'string' && opts.contentBase64.trim()) {
        const est = Math.floor((opts.contentBase64.length * 3) / 4);
        if (est > MAX_LOCAL_OPEN_BYTES + 1024) {
            return { ok: false, error: '文件超过 48 MB 传输上限，请改用「下载到此设备」。' };
        }
        buf = Buffer.from(opts.contentBase64, 'base64');
        if (buf.length > MAX_LOCAL_OPEN_BYTES) {
            return { ok: false, error: '文件超过 48 MB 传输上限，请改用「下载到此设备」。' };
        }
        contentBase64 = opts.contentBase64;
    } else {
        return { ok: false, error: 'missing_content' };
    }

    const effectiveDirHint = rawTargetDir ?? rawDefaultDir ?? '~/Downloads/Yulor';
    const pathLib = remotePlatform === 'win32' ? path.win32 : path.posix;

    // 1. Companion fast path for <= 3.8 MB files (preserves member security guardrails & interactive desktop open/reveal).
    if (device.companion?.installed && device.companion.authToken && buf.length <= COMPANION_INLINE_WRITE_MAX_BYTES) {
        const existingRes = await invokeLanCompanionAction({
            userSshDir: sshInfo.sshDir,
            alias: device.alias,
            action: 'fs_list',
            params: { path: effectiveDirHint, limit: 500, includeHidden: true },
            timeoutMs: 10_000,
        });
        if (existingRes.error && /allowedRoots|self-protection|disabled by device security policy/i.test(existingRes.error)) {
            return { ok: false, blocked: true, error: existingRes.error };
        }
        const existingNames = new Set<string>();
        let exactConflict: 'symlink' | 'dir' | null = null;
        if (existingRes.ok && existingRes.data && Array.isArray(existingRes.data.items)) {
            const caseInsensitive = remotePlatform === 'win32' || remotePlatform === 'darwin';
            for (const rawItem of existingRes.data.items as Array<Record<string, unknown>>) {
                const nm = typeof rawItem.name === 'string' ? rawItem.name : '';
                if (!nm) continue;
                existingNames.add(caseInsensitive ? nm.toLowerCase() : nm);
                const matchesExact = caseInsensitive ? nm.toLowerCase() === safeName.toLowerCase() : nm === safeName;
                if (matchesExact) {
                    if (rawItem.type === 'symlink') exactConflict = 'symlink';
                    else if (rawItem.type === 'dir') exactConflict = 'dir';
                }
            }
        }
        if (exactConflict === 'symlink') {
            return { ok: false, error: '目标位置存在符号链接，已拒绝覆盖写入。' };
        }
        if (exactConflict === 'dir') {
            return { ok: false, error: '目标位置存在同名文件夹，无法写入文件。' };
        }
        const candidateName = pickDisambiguatedName(safeName, existingNames, remotePlatform === 'win32' || remotePlatform === 'darwin');
        if (!candidateName) {
            return { ok: false, error: '目标目录下同名文件过多，请更换保存路径后重试。' };
        }
        const resolvedDirHint = existingRes.ok && typeof existingRes.data?.path === 'string'
            ? existingRes.data.path
            : effectiveDirHint;
        const remoteFilePath = pathLib.join(resolvedDirHint, candidateName);
        const writeRes = await invokeLanCompanionAction({
            userSshDir: sshInfo.sshDir,
            alias: device.alias,
            action: 'fs_write',
            params: {
                path: remoteFilePath,
                content: contentBase64,
                encoding: 'base64',
                overwrite: false,
            },
            timeoutMs: 25_000,
        });
        if (writeRes.ok && writeRes.data && typeof writeRes.data.path === 'string') {
            const finalPath = writeRes.data.path;
            const finalDir = pathLib.dirname(finalPath);
            const finalName = pathLib.basename(finalPath);
            const actionRes = await triggerRemoteOpenViaCompanion({
                userSshDir: sshInfo.sshDir,
                alias: device.alias,
                osKind: device.os,
                filePath: finalPath,
                dirPath: finalDir,
                mode,
            });
            return {
                ok: true,
                path: finalPath,
                dir: finalDir,
                name: finalName,
                bytes: buf.length,
                mode,
                transport: 'companion',
                actionApplied: mode === 'save' ? true : actionRes.ok,
                ...(actionRes.notice ? { notice: actionRes.notice } : {}),
            };
        }
        if (writeRes.error && /allowedRoots|disabled by device security policy|sensitive credential/i.test(writeRes.error)) {
            return { ok: false, blocked: true, error: writeRes.error };
        }
    }

    // 2. SSH atomic write path (handles > 3.8 MB files up to 48 MB & SSH-only bound PCs).
    const remoteCommand = device.os === 'windows'
        ? `powershell.exe -NoProfile -NonInteractive -EncodedCommand ${encodePowerShellCommand(buildWindowsSaveScript({ safeName, targetDir: rawTargetDir, defaultDownloadDir: rawDefaultDir }))}`
        : buildPosixSaveCommand({ safeName, targetDir: rawTargetDir, defaultDownloadDir: rawDefaultDir });

    const sshRes = await runSshCommand({
        configPath: sshInfo.configPath,
        alias: device.alias,
        remoteCommand,
        stdinText: contentBase64,
        timeoutMs: 60_000,
    });
    if (sshRes.timedOut) {
        return { ok: false, error: `向「${device.alias}」传输文件超时，请检查局域网连接后重试` };
    }
    const parsed = parseMarkedJson(sshRes.stdout);
    if (!parsed) {
        return {
            ok: false,
            error: sshRes.stderr.trim().split(/\r?\n/)[0] || `保存到「${device.alias}」失败，请确认 SSH 连接正常`,
        };
    }
    if (parsed.ok !== true || typeof parsed.path !== 'string') {
        return { ok: false, error: typeof parsed.error === 'string' ? parsed.error : '文件保存失败' };
    }

    const finalPath = parsed.path;
    const finalDir = typeof parsed.dir === 'string' ? parsed.dir : pathLib.dirname(finalPath);
    const finalName = typeof parsed.name === 'string' ? parsed.name : safeName;

    let actionApplied = mode === 'save';
    let notice: string | undefined;
    if (mode !== 'save') {
        if (device.companion?.installed && device.companion.authToken) {
            const actionRes = await triggerRemoteOpenViaCompanion({
                userSshDir: sshInfo.sshDir,
                alias: device.alias,
                osKind: device.os,
                filePath: finalPath,
                dirPath: finalDir,
                mode,
            });
            actionApplied = actionRes.ok;
            notice = actionRes.notice;
        } else if (device.os === 'macos') {
            const escaped = `'${finalPath.replace(/'/g, `'\\''`)}'`;
            const openCmd = mode === 'reveal' ? `open -R ${escaped}` : `open ${escaped}`;
            const openRes = await runSshCommand({
                configPath: sshInfo.configPath,
                alias: device.alias,
                remoteCommand: openCmd,
                timeoutMs: 10_000,
            });
            actionApplied = openRes.code === 0 && !openRes.timedOut;
            if (!actionApplied) {
                notice = '文件已保存到 Mac，但当前 SSH 会话无法直接弹出窗口，请手动打开目录查看。';
            }
        } else {
            actionApplied = false;
            notice = '文件已通过 SSH 安全保存；如需保存后自动打开文件夹或默认软件，可在设置中安装 Yulor 增强组件（Companion）。';
        }
    }

    return {
        ok: true,
        path: finalPath,
        dir: finalDir,
        name: finalName,
        bytes: buf.length,
        mode,
        transport: 'ssh',
        actionApplied,
        ...(notice ? { notice } : {}),
    };
}
