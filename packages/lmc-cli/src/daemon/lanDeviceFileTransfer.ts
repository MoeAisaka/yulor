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
    pinnedSshHostArgs,
    validateLanSshTarget,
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

async function runDeviceSshCommand(
    account: { accountId: string; lmcHomeDir: string },
    device: SharedLanDeviceEntry,
    command: Omit<Parameters<typeof runSshCommand>[0], 'target' | 'alias'>,
) {
    const check = await validateLanSshTarget({ ...device, accountId: account.accountId, lmcHomeDir: account.lmcHomeDir });
    if (!check.ok || !check.resolvedIp) {
        return { code: 255, stdout: '', stderr: check.ok ? 'Missing verified SSH address' : check.error, timedOut: false };
    }
    return runSshCommand({ ...command, alias: check.alias, target: { host: check.host, port: check.port, resolvedIp: check.resolvedIp } });
}

export function runSshCommand(opts: {
    target: { host: string; port: number; resolvedIp: string };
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
            ...pinnedSshHostArgs(opts.target, opts.target.resolvedIp),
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
    lmcHomeDir?: string;
    accountId?: string;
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
        lmcHomeDir: opts.lmcHomeDir,
        accountId: opts.accountId,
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
                lmcHomeDir: opts.lmcHomeDir,
                accountId: opts.accountId,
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

    const sshRes = await runDeviceSshCommand(opts, device, {
        configPath: sshInfo.configPath,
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
                timeout: 120_000,
                maxContentLength: MAX_LOCAL_OPEN_BYTES + 1024 * 1024,
                maxBodyLength: MAX_LOCAL_OPEN_BYTES + 1024 * 1024,
            },
        );
        const buf = Buffer.from(res.data);
        if (buf.length > MAX_LOCAL_OPEN_BYTES) {
            return { ok: false, error: '文件超过 100 MB 传输上限，请改用「下载到此设备」。' };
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
            return { ok: false, error: '文件超过 100 MB 传输上限，请改用「下载到此设备」。' };
        }
        buf = Buffer.from(opts.contentBase64, 'base64');
        if (buf.length > MAX_LOCAL_OPEN_BYTES) {
            return { ok: false, error: '文件超过 100 MB 传输上限，请改用「下载到此设备」。' };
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
            lmcHomeDir: opts.lmcHomeDir,
            accountId: opts.accountId,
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
            lmcHomeDir: opts.lmcHomeDir,
            accountId: opts.accountId,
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
                lmcHomeDir: opts.lmcHomeDir,
                accountId: opts.accountId,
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

    // 2. SSH atomic write path (handles > 3.8 MB files up to 100 MB & SSH-only bound PCs).
    const remoteCommand = device.os === 'windows'
        ? `powershell.exe -NoProfile -NonInteractive -EncodedCommand ${encodePowerShellCommand(buildWindowsSaveScript({ safeName, targetDir: rawTargetDir, defaultDownloadDir: rawDefaultDir }))}`
        : buildPosixSaveCommand({ safeName, targetDir: rawTargetDir, defaultDownloadDir: rawDefaultDir });

    const sshRes = await runDeviceSshCommand(opts, device, {
        configPath: sshInfo.configPath,
        remoteCommand,
        stdinText: contentBase64,
        timeoutMs: 120_000,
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
                lmcHomeDir: opts.lmcHomeDir,
                accountId: opts.accountId,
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
            const openRes = await runDeviceSshCommand(opts, device, {
                configPath: sshInfo.configPath,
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

export interface WorkspaceSkillItem {
    name: string;
    description: string;
    source: 'claude-skill' | 'claude-command' | 'agents-skill' | 'codex-skill' | 'cursor-skill';
    path: string;
    relativePath: string;
}

export type LanDeviceScanWorkspaceSkillsResult =
    | {
        ok: true;
        alias: string;
        workspacePath: string;
        skills: WorkspaceSkillItem[];
        truncated: boolean;
        transport: 'companion' | 'ssh';
        scannedAt: string;
    }
    | {
        ok: false;
        error: string;
        blocked?: boolean;
    };

function normalizePathForRootCompare(raw: string, isWin: boolean): string {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    const resolved = isWin
        ? path.win32.resolve(trimmed.replace(/\//g, '\\'))
        : path.posix.resolve(trimmed.replace(/\\/g, '/'));
    const stripped = resolved.replace(/[\\/]+$/, '');
    return isWin ? stripped.toLowerCase() : stripped;
}

function isPathAllowedByConfiguredRoots(targetPath: string, allowedRoots: string[] | undefined, isWin: boolean): boolean {
    if (!allowedRoots || allowedRoots.length === 0) return true;
    // Reject explicit parent traversal segments before root comparison.
    if (/(?:^|[\\/])\.\.(?:$|[\\/])/.test(targetPath)) return false;
    const normTarget = normalizePathForRootCompare(targetPath, isWin);
    if (!normTarget) return false;
    const sepChar = isWin ? '\\' : '/';
    return allowedRoots.some((root) => {
        const normRoot = normalizePathForRootCompare(root, isWin);
        if (!normRoot) return false;
        return normTarget === normRoot || normTarget.startsWith(normRoot + sepChar);
    });
}

function buildWindowsSkillScanScript(opts: { workspacePath: string; maxSkills: number }): string {
    const targetB64 = Buffer.from(opts.workspacePath, 'utf8').toString('base64');
    return [
        '$ErrorActionPreference = "Stop"',
        'try { $OutputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}',
        `$rawPath = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${targetB64}'))`,
        `$maxSkills = ${opts.maxSkills}`,
        'if ($rawPath -eq "~") { $rawPath = $env:USERPROFILE }',
        'elseif ($rawPath.StartsWith("~/") -or $rawPath.StartsWith("~\\")) { $rawPath = Join-Path $env:USERPROFILE $rawPath.Substring(2) }',
        'if (-not (Test-Path -LiteralPath $rawPath -PathType Container)) {',
        `  Write-Output ('${JSON_MARKER}' + (@{ ok = $false; error = ('Workspace directory does not exist: ' + $rawPath) } | ConvertTo-Json -Compress))`,
        '  exit 0',
        '}',
        '$rootItem = Get-Item -LiteralPath $rawPath',
        '$rootFull = $rootItem.FullName.TrimEnd("\\")',
        '$rootLower = $rootFull.ToLowerInvariant()',
        'function Test-InsideRoot([string]$candidate) {',
        '  try {',
        '    $item = Get-Item -LiteralPath $candidate -Force -ErrorAction Stop',
        '    $full = $item.FullName.TrimEnd("\\")',
        '    $fullLower = $full.ToLowerInvariant()',
        '    if (-not ($fullLower -eq $rootLower -or $fullLower.StartsWith($rootLower + "\\"))) { return $false }',
        '    $cursor = $full',
        '    while ($true) {',
        '      $ci = Get-Item -LiteralPath $cursor -Force -ErrorAction Stop',
        '      if (($ci.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { return $false }',
        '      if ($cursor.ToLowerInvariant() -eq $rootLower) { break }',
        '      $parent = [System.IO.Path]::GetDirectoryName($cursor)',
        '      if (-not $parent -or $parent -eq $cursor) { return $false }',
        '      $cursor = $parent.TrimEnd("\\")',
        '    }',
        '    return $true',
        '  } catch { return $false }',
        '}',
        'function Parse-SkillHead([string]$filePath, [string]$fallbackName) {',
        '  $fs = [System.IO.File]::Open($filePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)',
        '  try {',
        '    $buf = New-Object byte[] 4096',
        '    $n = $fs.Read($buf, 0, $buf.Length)',
        '    if ($n -le 0) { return @{ name = $fallbackName; description = "" } }',
        '    $text = [System.Text.Encoding]::UTF8.GetString($buf, 0, $n)',
        '  } finally { $fs.Dispose() }',
        '  if ($text.IndexOf([char]0) -ge 0) { return $null }',
        '  $text = $text.TrimStart([char]0xFEFF)',
        '  $lines = $text -split "`r?`n"',
        '  $fmName = ""; $fmDesc = ""; $bodyStart = 0',
        '  if ($lines.Length -gt 0 -and $lines[0].Trim() -eq "---") {',
        '    $closeIdx = -1',
        '    for ($i = 1; $i -lt $lines.Length; $i++) { if ($lines[$i].Trim() -eq "---") { $closeIdx = $i; break } }',
        '    if ($closeIdx -gt 0) {',
        '      $bodyStart = $closeIdx + 1',
        '      for ($i = 1; $i -lt $closeIdx; $i++) {',
        '        if ($lines[$i] -match "^([a-zA-Z0-9_-]+)\\s*:\\s*(.*)$") {',
        '          $k = $Matches[1].ToLowerInvariant(); $v = $Matches[2].Trim()',
        '          if (($v.StartsWith(\'"\') -and $v.EndsWith(\'"\')) -or ($v.StartsWith("\'") -and $v.EndsWith("\'"))) { $v = $v.Substring(1, $v.Length - 2).Trim() }',
        '          if ($k -eq "name" -and -not $fmName) { $fmName = $v }',
        '          elseif ($k -eq "description" -and -not $fmDesc -and $v -ne "|" -and $v -ne ">" -and $v -ne "|-" -and $v -ne ">-") { $fmDesc = $v }',
        '        }',
        '      }',
        '    }',
        '  }',
        '  if (-not $fmDesc) {',
        '    for ($i = $bodyStart; $i -lt $lines.Length; $i++) {',
        '      $t = $lines[$i].Trim()',
        '      if (-not $t -or $t.StartsWith("#") -or $t.StartsWith("```") -or $t -eq "---") { continue }',
        '      $fmDesc = ($t -replace "^[-*>]\\s+", "")',
        '      break',
        '    }',
        '  }',
        '  $rawName = if ($fmName) { $fmName } else { $fallbackName }',
        '  $cleanName = ($rawName -replace "^/+", "" -replace "\\s+", "-").Trim()',
        '  if ($cleanName.Length -gt 80) { $cleanName = $cleanName.Substring(0, 80) }',
        '  $cleanDesc = ($fmDesc -replace "\\s+", " ").Trim()',
        '  if ($cleanDesc.Length -gt 160) { $cleanDesc = $cleanDesc.Substring(0, 160) }',
        '  return @{ name = $cleanName; description = $cleanDesc }',
        '}',
        '$skills = New-Object System.Collections.ArrayList',
        '$seen = @{}',
        '$truncated = $false',
        'function Add-Skill([string]$fp, [string]$src, [string]$fallback) {',
        '  if ($skills.Count -ge $maxSkills) { $script:truncated = $true; return }',
        '  if (-not (Test-InsideRoot $fp)) { return }',
        '  $p = Parse-SkillHead $fp $fallback',
        '  if (-not $p -or -not $p.name) { return }',
        '  $k = $p.name.ToLowerInvariant()',
        '  if ($seen.ContainsKey($k)) { return }',
        '  $seen[$k] = $true',
        '  $rel = $fp.Substring($rootFull.Length).TrimStart("\\").Replace("\\", "/")',
        '  [void]$skills.Add(@{ name = $p.name; description = $p.description; source = $src; path = $fp; relativePath = $rel })',
        '}',
        'function Scan-SkillDir([string]$relSub, [string]$src) {',
        '  $d = Join-Path $rootFull $relSub',
        '  if (-not (Test-Path -LiteralPath $d -PathType Container) -or -not (Test-InsideRoot $d)) { return }',
        '  foreach ($sub in (Get-ChildItem -LiteralPath $d -Directory -ErrorAction SilentlyContinue | Sort-Object Name)) {',
        '    if ($sub.Name.StartsWith(".")) { continue }',
        '    if (-not (Test-InsideRoot $sub.FullName)) { continue }',
        '    $sf = Join-Path $sub.FullName "SKILL.md"',
        '    if (Test-Path -LiteralPath $sf -PathType Leaf) { Add-Skill $sf $src $sub.Name }',
        '  }',
        '}',
        'Scan-SkillDir ".claude\\skills" "claude-skill"',
        '$cmdDir = Join-Path $rootFull ".claude\\commands"',
        'if ((Test-Path -LiteralPath $cmdDir -PathType Container) -and (Test-InsideRoot $cmdDir)) {',
        '  foreach ($it in (Get-ChildItem -LiteralPath $cmdDir -ErrorAction SilentlyContinue | Sort-Object Name)) {',
        '    if ($it.Name.StartsWith(".")) { continue }',
        '    if (-not (Test-InsideRoot $it.FullName)) { continue }',
        '    if (-not $it.PSIsContainer -and $it.Name.ToLowerInvariant().EndsWith(".md")) {',
        '      Add-Skill $it.FullName "claude-command" $it.BaseName',
        '    } elseif ($it.PSIsContainer) {',
        '      foreach ($sub in (Get-ChildItem -LiteralPath $it.FullName -File -ErrorAction SilentlyContinue | Sort-Object Name)) {',
        '        if ($sub.Name.StartsWith(".") -or -not $sub.Name.ToLowerInvariant().EndsWith(".md")) { continue }',
        '        Add-Skill $sub.FullName "claude-command" ($it.Name + ":" + $sub.BaseName)',
        '      }',
        '    }',
        '  }',
        '}',
        'Scan-SkillDir ".agents\\skills" "agents-skill"',
        'Scan-SkillDir ".codex\\skills" "codex-skill"',
        'Scan-SkillDir ".cursor\\skills" "cursor-skill"',
        `$out = @{ ok = $true; workspacePath = $rootFull; skills = @($skills); truncated = $truncated; scannedAt = [DateTime]::UtcNow.ToString('o') }`,
        `Write-Output ('${JSON_MARKER}' + ($out | ConvertTo-Json -Depth 5 -Compress))`,
    ].join('\n');
}

function buildPosixSkillScanCommand(opts: { workspacePath: string; maxSkills: number }): string {
    const targetB64 = Buffer.from(opts.workspacePath, 'utf8').toString('base64');
    const nodeCode = `
const fs=require('fs'),path=require('path'),os=require('os');
let raw=Buffer.from(${JSON.stringify(targetB64)},'base64').toString('utf8').trim();
if(raw==='~') raw=os.homedir();
else if(raw.startsWith('~/')) raw=path.join(os.homedir(),raw.slice(2));
const root=path.resolve(raw);
if(!fs.existsSync(root)||!fs.statSync(root).isDirectory()){console.log(${JSON.stringify(JSON_MARKER)}+JSON.stringify({ok:false,error:'Workspace directory does not exist: '+root}));process.exit(0);}
const canonRoot=fs.realpathSync(root);
const inside=(p)=>{try{const c=fs.realpathSync(p);return c===canonRoot||c.startsWith(canonRoot+path.sep);}catch{return false;}};
const maxSkills=${opts.maxSkills};
const skills=[],seen=new Set();let truncated=false;
const parse=(fp,fb)=>{const fd=fs.openSync(fp,'r');let text='';try{const b=Buffer.allocUnsafe(4096);const n=fs.readSync(fd,b,0,4096,0);text=b.subarray(0,n).toString('utf8');}finally{fs.closeSync(fd);}if(text.includes('\\0'))return null;text=text.replace(/^\\uFEFF/,'');const ls=text.split(/\\r?\\n/);let nm='',ds='',bs=0;if(ls[0]&&ls[0].trim()==='---'){const ci=ls.slice(1).findIndex(l=>l.trim()==='---');if(ci>=0){bs=ci+2;for(let i=1;i<=ci;i++){const m=/^([a-zA-Z0-9_-]+)\\s*:\\s*(.*)$/.exec(ls[i]);if(!m)continue;const k=m[1].toLowerCase();let v=m[2].trim();if((v.startsWith('"')&&v.endsWith('"'))||(v.startsWith("'")&&v.endsWith("'")))v=v.slice(1,-1).trim();if(k==='name'&&!nm)nm=v;if(k==='description'&&!ds&&!/^[|>]-?$/.test(v))ds=v;}}}if(!ds){for(let i=bs;i<ls.length;i++){const t=ls[i].trim();if(!t||t.startsWith('#')||t.startsWith('\`\`\`')||t==='---')continue;ds=t.replace(/^[-*>]\\s+/,'');break;}}const name=(nm||fb).trim().replace(/^\\/+/, '').replace(/\\s+/g,'-').slice(0,80);return{name,description:ds.replace(/\\s+/g,' ').trim().slice(0,160)};};
const add=(fp,src,fb)=>{if(skills.length>=maxSkills){truncated=true;return;}if(!inside(fp))return;let st;try{st=fs.statSync(fp);}catch{return;}if(!st.isFile())return;const p=parse(fp,fb);if(!p||!p.name)return;const k=p.name.toLowerCase();if(seen.has(k))return;seen.add(k);skills.push({name:p.name,description:p.description,source:src,path:fp,relativePath:path.relative(root,fp).split(path.sep).join('/')});};
const scan=(sub,src)=>{const d=path.join(root,...sub.split('/'));if(!fs.existsSync(d)||!inside(d))return;for(const e of fs.readdirSync(d,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){if(e.name.startsWith('.'))continue;const sd=path.join(d,e.name);if(!inside(sd))continue;let isD=e.isDirectory();if(!isD&&e.isSymbolicLink()){try{isD=fs.statSync(sd).isDirectory();}catch{isD=false;}}if(!isD)continue;const sf=path.join(sd,'SKILL.md');if(fs.existsSync(sf))add(sf,src,e.name);}};
scan('.claude/skills','claude-skill');
const cd=path.join(root,'.claude','commands');
if(fs.existsSync(cd)&&inside(cd)){for(const e of fs.readdirSync(cd,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){if(e.name.startsWith('.'))continue;const fp=path.join(cd,e.name);if(!inside(fp))continue;if(e.isFile()&&e.name.toLowerCase().endsWith('.md'))add(fp,'claude-command',e.name.slice(0,-3));else if(e.isDirectory()){for(const s of fs.readdirSync(fp,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){if(s.name.startsWith('.')||!s.isFile()||!s.name.toLowerCase().endsWith('.md'))continue;add(path.join(fp,s.name),'claude-command',e.name+':'+s.name.slice(0,-3));}}}}
scan('.agents/skills','agents-skill');scan('.codex/skills','codex-skill');scan('.cursor/skills','cursor-skill');
console.log(${JSON.stringify(JSON_MARKER)}+JSON.stringify({ok:true,workspacePath:root,skills,truncated,scannedAt:new Date().toISOString()}));
`.trim();
    const codeB64 = Buffer.from(nodeCode, 'utf8').toString('base64');
    return `sh -c 'NODE_BIN=""; for c in "$(command -v node 2>/dev/null || true)" /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do [ -n "$c" ] && [ -x "$c" ] && NODE_BIN="$c" && break; done; if [ -n "$NODE_BIN" ]; then "$NODE_BIN" -e "$(printf %s "${codeB64}" | base64 -d)"; else printf "%s\\n" "${JSON_MARKER}{\\"ok\\":false,\\"error\\":\\"Node.js is required on this computer to scan workspace skills over SSH\\"}"; fi'`;
}

export async function scanBoundLanDeviceWorkspaceSkills(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    alias: string;
    path: string;
    maxSkills?: number;
}): Promise<LanDeviceScanWorkspaceSkillsResult> {
    const resolved = resolveMemberLanDevice(opts);
    if (!resolved.ok) return resolved;
    const { sshInfo, device } = resolved;
    const rawPath = String(opts.path || '').trim();
    if (!rawPath || rawPath.length > 1024 || rawPath.includes('\0')) {
        return { ok: false, error: '无效的工作区目录路径' };
    }
    const maxSkills = Math.min(100, Math.max(1, Number(opts.maxSkills) || 64));

    // 1. Prefer Yulor Companion fast RPC when installed.
    if (device.companion?.installed && device.companion.authToken) {
        const res = await invokeLanCompanionAction({
            userSshDir: sshInfo.sshDir,
            lmcHomeDir: opts.lmcHomeDir,
            accountId: opts.accountId,
            alias: device.alias,
            action: 'skills_scan',
            params: { path: rawPath, maxSkills },
            timeoutMs: 12_000,
        });
        if (res.ok && res.data && Array.isArray(res.data.skills)) {
            return {
                ok: true,
                alias: device.alias,
                workspacePath: typeof res.data.workspacePath === 'string' ? res.data.workspacePath : rawPath,
                skills: res.data.skills as WorkspaceSkillItem[],
                truncated: res.data.truncated === true,
                transport: 'companion',
                scannedAt: typeof res.data.scannedAt === 'string' ? res.data.scannedAt : new Date().toISOString(),
            };
        }
        // Never bypass Companion security policy / allowedRoots / paused kill-switch via raw SSH.
        if (res.error && /allowedRoots|sensitive|paused|blocked|Forbidden|self-protection/i.test(res.error)) {
            return { ok: false, blocked: true, error: res.error };
        }
        const isLegacyUnsupportedEndpoint = Boolean(res.error && /Unknown companion RPC endpoint|HTTP 404/i.test(res.error));
        if (device.companion.policy?.allowedRoots && device.companion.policy.allowedRoots.length > 0) {
            if (!isLegacyUnsupportedEndpoint) {
                return { ok: false, blocked: true, error: res.error || 'Companion unavailable under configured allowedRoots policy; refusing raw SSH fallback.' };
            }
            if (!isPathAllowedByConfiguredRoots(rawPath, device.companion.policy.allowedRoots, device.os === 'windows')) {
                return { ok: false, blocked: true, error: 'Path is outside configured companion allowedRoots: ' + rawPath };
            }
        }
        // If Companion returned a clear non-404 directory error, surface it directly.
        if (res.error && /does not exist|not a directory/i.test(res.error)) {
            return { ok: false, error: res.error };
        }
    }

    // 2. Fallback read-only bounded SSH scan (for pure-SSH PCs or pre-v1.5.0 Companion).
    const remoteCommand = device.os === 'windows'
        ? `powershell.exe -NoProfile -NonInteractive -EncodedCommand ${encodePowerShellCommand(buildWindowsSkillScanScript({ workspacePath: rawPath, maxSkills }))}`
        : buildPosixSkillScanCommand({ workspacePath: rawPath, maxSkills });

    const sshRes = await runDeviceSshCommand(opts, device, {
        configPath: sshInfo.configPath,
        remoteCommand,
        timeoutMs: 20_000,
    });
    if (sshRes.timedOut) {
        return { ok: false, error: `扫描「${device.alias}」工作区 Skill 超时，请检查网络连接后重试` };
    }
    const parsed = parseMarkedJson(sshRes.stdout);
    if (!parsed) {
        return {
            ok: false,
            error: sshRes.stderr.trim().split(/\r?\n/)[0] || `扫描「${device.alias}」工作区 Skill 失败`,
        };
    }
    if (parsed.ok !== true || !Array.isArray(parsed.skills)) {
        return { ok: false, error: typeof parsed.error === 'string' ? parsed.error : '工作区 Skill 扫描失败' };
    }
    return {
        ok: true,
        alias: device.alias,
        workspacePath: typeof parsed.workspacePath === 'string' ? parsed.workspacePath : rawPath,
        skills: parsed.skills as WorkspaceSkillItem[],
        truncated: parsed.truncated === true,
        transport: 'ssh',
        scannedAt: typeof parsed.scannedAt === 'string' ? parsed.scannedAt : new Date().toISOString(),
    };
}
