import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import dns from 'node:dns/promises';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { configuration } from '@/configuration';

const execFileAsync = promisify(execFile);

const SAFE_ALIAS_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/;
const SAFE_HOST_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,252}$/;
const SAFE_USERNAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._\\-]{0,63}$/;

export type PersonalLanDeviceOs = 'windows' | 'macos' | 'linux';

export interface PersonalLanDeviceEntry {
    alias: string;
    host: string;
    port: number;
    username: string;
    os: PersonalLanDeviceOs;
    verifiedAt: string;
    lastTestStatus: 'ok';
}

export interface PersonalLanSshInfo {
    sshDir: string;
    privateKeyPath: string;
    publicKeyPath: string;
    knownHostsPath: string;
    configPath: string;
    devicesPath: string;
    publicKey: string;
    fingerprint: string;
    keyGenerated: boolean;
    devices: PersonalLanDeviceEntry[];
}

export interface PersonalLanSshStatus {
    publicKey: string;
    fingerprint: string;
    keyGenerated: boolean;
    hostPlatform: NodeJS.Platform;
    hostName: string;
    sshConfigPath: string;
    devices: PersonalLanDeviceEntry[];
}

export interface PersonalLanSshTestResult {
    ok: boolean;
    device?: PersonalLanDeviceEntry;
    devices: PersonalLanDeviceEntry[];
    sshConfigPath?: string;
    error?: string;
    detail?: string;
    latencyMs: number;
}

function safeChmod(targetPath: string, mode: number): void {
    if (process.platform === 'win32') return;
    try { chmodSync(targetPath, mode); } catch { /* Ignore on filesystems without POSIX modes. */ }
}

function escapeSshConfigValue(value: string): string {
    return `"${value.replace(/\\/g, '/').replace(/"/g, '\\"')}"`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function resolveSystemOpenSshBinary(
    name: 'ssh' | 'scp' | 'sftp' | 'ssh-keygen',
    platform: NodeJS.Platform = process.platform,
): string {
    if (platform === 'win32') {
        const systemRoot = process.env.SystemRoot || 'C:\\Windows';
        const candidate = join(systemRoot, 'System32', 'OpenSSH', `${name}.exe`);
        return existsSync(candidate) ? candidate : `${name}.exe`;
    }
    for (const candidate of [`/usr/bin/${name}`, `/usr/local/bin/${name}`, `/opt/homebrew/bin/${name}`]) {
        if (existsSync(candidate)) return candidate;
    }
    return name;
}

export function computeSshPublicKeyFingerprint(publicKeyLine: string): string {
    const parts = publicKeyLine.trim().split(/\s+/);
    if (parts.length < 2) return '';
    try {
        const blob = Buffer.from(parts[1], 'base64');
        if (blob.length === 0) return '';
        const digest = createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
        return `SHA256:${digest}`;
    } catch {
        return '';
    }
}

function normalizeLanDeviceEntry(raw: unknown): PersonalLanDeviceEntry | null {
    if (!isPlainRecord(raw)) return null;
    const alias = typeof raw.alias === 'string' ? raw.alias.trim() : '';
    const host = typeof raw.host === 'string' ? raw.host.trim() : '';
    const username = typeof raw.username === 'string' ? raw.username.trim() : '';
    const port = typeof raw.port === 'number' && Number.isInteger(raw.port) && raw.port >= 1 && raw.port <= 65535
        ? raw.port
        : 22;
    const osRaw: PersonalLanDeviceOs = raw.os === 'windows' || raw.os === 'macos' || raw.os === 'linux' ? raw.os : 'linux';
    const verifiedAt = typeof raw.verifiedAt === 'string' && raw.verifiedAt.trim()
        ? raw.verifiedAt.trim()
        : new Date(0).toISOString();
    if (!SAFE_ALIAS_RE.test(alias) || !host || !SAFE_USERNAME_RE.test(username)) return null;
    return { alias, host, port, username, os: osRaw, verifiedAt, lastTestStatus: 'ok' };
}

export function readPersonalLanDevices(devicesPath: string): PersonalLanDeviceEntry[] {
    if (!existsSync(devicesPath)) return [];
    try {
        const parsed = JSON.parse(readFileSync(devicesPath, 'utf8'));
        const list = Array.isArray(parsed)
            ? parsed
            : (isPlainRecord(parsed) && Array.isArray(parsed.devices) ? parsed.devices : []);
        const out: PersonalLanDeviceEntry[] = [];
        const seen = new Set<string>();
        for (const item of list) {
            const normalized = normalizeLanDeviceEntry(item);
            if (!normalized) continue;
            const key = normalized.alias.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            out.push(normalized);
        }
        return out;
    } catch {
        return [];
    }
}

function writePersonalLanDevices(devicesPath: string, devices: PersonalLanDeviceEntry[]): void {
    mkdirSync(dirname(devicesPath), { recursive: true, mode: 0o700 });
    writeFileSync(devicesPath, JSON.stringify({ schemaVersion: 1, devices }, null, 2) + '\n', { mode: 0o600 });
    safeChmod(devicesPath, 0o600);
}

export function renderPersonalSshConfig(opts: {
    privateKeyPath: string;
    knownHostsPath: string;
    devices: PersonalLanDeviceEntry[];
}): string {
    const lines = [
        '# Managed by Yulor — personal LAN SSH configuration.',
        'Host *',
        '  IdentitiesOnly yes',
        '  IdentityAgent none',
        '  ForwardAgent no',
        `  IdentityFile ${escapeSshConfigValue(opts.privateKeyPath)}`,
        `  UserKnownHostsFile ${escapeSshConfigValue(opts.knownHostsPath)}`,
        '  StrictHostKeyChecking accept-new',
        '  ServerAliveInterval 30',
        '  ServerAliveCountMax 3',
        '',
    ];
    for (const dev of opts.devices) {
        lines.push(`Host ${dev.alias}`, `  HostName ${dev.host}`, `  User ${dev.username}`, `  Port ${dev.port}`, '');
    }
    return lines.join('\n');
}

export function ensurePersonalLanSsh(opts: {
    lmcHomeDir?: string;
    platform?: NodeJS.Platform;
    skipKeygen?: boolean;
} = {}): PersonalLanSshInfo {
    const platform = opts.platform ?? process.platform;
    const sshDir = join(resolve(opts.lmcHomeDir ?? configuration.lmcHomeDir), 'lan-ssh');
    const privateKeyPath = join(sshDir, 'id_ed25519');
    const publicKeyPath = join(sshDir, 'id_ed25519.pub');
    const knownHostsPath = join(sshDir, 'known_hosts');
    const configPath = join(sshDir, 'config');
    const devicesPath = join(sshDir, 'devices.json');

    mkdirSync(sshDir, { recursive: true, mode: 0o700 });
    safeChmod(sshDir, 0o700);

    let keyGenerated = false;
    if (!opts.skipKeygen && (!existsSync(privateKeyPath) || !existsSync(publicKeyPath))) {
        const keygenBin = resolveSystemOpenSshBinary('ssh-keygen', platform);
        execFileSync(keygenBin, ['-t', 'ed25519', '-N', '', '-C', 'yulor-lan-ssh', '-f', privateKeyPath], {
            stdio: 'pipe',
            windowsHide: true,
        });
        keyGenerated = true;
    }

    if (existsSync(privateKeyPath)) safeChmod(privateKeyPath, 0o600);
    if (existsSync(publicKeyPath)) safeChmod(publicKeyPath, 0o644);
    if (!existsSync(knownHostsPath)) writeFileSync(knownHostsPath, '', { mode: 0o600 });
    safeChmod(knownHostsPath, 0o600);

    const devices = readPersonalLanDevices(devicesPath);
    writeFileSync(configPath, renderPersonalSshConfig({ privateKeyPath, knownHostsPath, devices }), { mode: 0o600 });
    safeChmod(configPath, 0o600);

    const publicKey = existsSync(publicKeyPath) ? readFileSync(publicKeyPath, 'utf8').trim() : '';
    const fingerprint = publicKey ? computeSshPublicKeyFingerprint(publicKey) : '';

    return {
        sshDir,
        privateKeyPath,
        publicKeyPath,
        knownHostsPath,
        configPath,
        devicesPath,
        publicKey,
        fingerprint,
        keyGenerated,
        devices,
    };
}

export function getPersonalLanSshStatus(opts: {
    lmcHomeDir?: string;
    platform?: NodeJS.Platform;
    skipKeygen?: boolean;
} = {}): PersonalLanSshStatus {
    const info = ensurePersonalLanSsh(opts);
    return {
        publicKey: info.publicKey,
        fingerprint: info.fingerprint,
        keyGenerated: info.keyGenerated,
        hostPlatform: opts.platform ?? process.platform,
        hostName: os.hostname(),
        sshConfigPath: info.configPath,
        devices: info.devices,
    };
}

function normalizeIpString(raw: string): string {
    const lower = raw.trim().toLowerCase().replace(/^\[|\]$/g, '');
    const zoneIdx = lower.indexOf('%');
    const noZone = zoneIdx >= 0 ? lower.slice(0, zoneIdx) : lower;
    if (noZone.startsWith('::ffff:')) {
        const mapped = noZone.slice('::ffff:'.length);
        if (net.isIPv4(mapped)) return mapped;
    }
    return noZone;
}

function buildBlockedIpList(hostOwnIps: Set<string>): net.BlockList {
    const blocked = new net.BlockList();
    blocked.addSubnet('127.0.0.0', 8, 'ipv4');
    blocked.addSubnet('0.0.0.0', 8, 'ipv4');
    blocked.addSubnet('169.254.0.0', 16, 'ipv4');
    blocked.addAddress('::1', 'ipv6');
    blocked.addAddress('::', 'ipv6');
    blocked.addSubnet('fe80::', 10, 'ipv6');
    blocked.addSubnet('::ffff:127.0.0.0', 104, 'ipv6');
    blocked.addSubnet('::ffff:0.0.0.0', 104, 'ipv6');
    blocked.addSubnet('::ffff:169.254.0.0', 112, 'ipv6');
    blocked.addSubnet('::127.0.0.0', 104, 'ipv6');
    blocked.addSubnet('::0.0.0.0', 104, 'ipv6');
    blocked.addSubnet('::169.254.0.0', 112, 'ipv6');
    for (const raw of hostOwnIps) {
        const normalized = normalizeIpString(raw);
        if (!normalized) continue;
        try {
            if (net.isIPv4(normalized)) {
                blocked.addAddress(normalized, 'ipv4');
                blocked.addAddress(`::ffff:${normalized}`, 'ipv6');
                blocked.addAddress(`::${normalized}`, 'ipv6');
            } else if (net.isIPv6(normalized)) {
                blocked.addAddress(normalized, 'ipv6');
            }
        } catch { /* Ignore malformed interface addresses. */ }
    }
    return blocked;
}

function isForbiddenTargetIp(ipRaw: string, hostOwnIps: Set<string>): string | null {
    const ip = normalizeIpString(ipRaw);
    if (!ip) return '目标地址不能为空';
    if (hostOwnIps.has(ip)) return '不能配置宿主机自身 IP 作为个人局域网设备';
    const blocked = buildBlockedIpList(hostOwnIps);
    if (net.isIPv4(ip) && blocked.check(ip, 'ipv4')) {
        return '不能配置回环、链路本地或宿主机自身地址';
    }
    if (net.isIPv6(ip) && blocked.check(ip, 'ipv6')) {
        return '不能配置 IPv6 回环、链路本地、IPv4 映射回环或宿主机自身地址';
    }
    return null;
}

export function collectHostLocalIps(): Set<string> {
    const own = new Set<string>(['127.0.0.1', '::1', '0.0.0.0', '::']);
    for (const entries of Object.values(os.networkInterfaces())) {
        if (!entries) continue;
        for (const iface of entries) {
            if (iface.address) own.add(normalizeIpString(iface.address));
        }
    }
    return own;
}

export async function validateLanSshTarget(input: {
    alias: string;
    host: string;
    port?: number;
    username: string;
    os?: PersonalLanDeviceOs;
    hostOwnIps?: Set<string>;
    hostName?: string;
    skipDnsCheck?: boolean;
}): Promise<
    | { ok: true; alias: string; host: string; resolvedIp?: string; port: number; username: string; os: PersonalLanDeviceOs }
    | { ok: false; error: string }
> {
    const alias = input.alias.trim();
    const host = input.host.trim();
    const username = input.username.trim();
    const port = input.port ?? 22;
    const targetOs: PersonalLanDeviceOs = input.os === 'windows' || input.os === 'macos' || input.os === 'linux'
        ? input.os
        : 'windows';

    if (!SAFE_ALIAS_RE.test(alias) || alias.toLowerCase() === 'localhost') {
        return { ok: false, error: '设备别名仅支持字母、数字、点、短横线和下划线（1–32 位）' };
    }
    if (!SAFE_USERNAME_RE.test(username)) {
        return { ok: false, error: '登录用户名格式无效（不能包含空格或特殊符号）' };
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return { ok: false, error: 'SSH 端口必须是 1–65535 之间的整数' };
    }

    const hostLower = host.toLowerCase();
    const hostShort = (input.hostName ?? os.hostname()).trim().toLowerCase();
    const hostShortBase = hostShort.split('.')[0];
    if (
        !host || host.startsWith('-')
        || hostLower === 'localhost' || hostLower.endsWith('.localhost')
        || hostLower === hostShort || hostLower === hostShortBase || hostLower === `${hostShortBase}.local`
    ) {
        return { ok: false, error: '不能将宿主机自身或 localhost 配置为目标局域网设备' };
    }

    const normalizedIp = normalizeIpString(host);
    const isLiteralIp = net.isIP(normalizedIp) !== 0;
    if (!isLiteralIp && !SAFE_HOST_RE.test(host)) {
        return { ok: false, error: '局域网 IP 或主机名格式无效' };
    }

    const ownIps = input.hostOwnIps ?? collectHostLocalIps();
    let resolvedIp: string | undefined;
    if (isLiteralIp) {
        const ipErr = isForbiddenTargetIp(normalizedIp, ownIps);
        if (ipErr) return { ok: false, error: ipErr };
        resolvedIp = normalizedIp;
    } else if (!input.skipDnsCheck) {
        let resolved: Array<{ address: string }>;
        try {
            resolved = await dns.lookup(host, { all: true });
        } catch {
            return { ok: false, error: '无法解析主机名：请优先填写局域网 IP（如 192.168.x.x）。' };
        }
        if (!resolved || resolved.length === 0) {
            return { ok: false, error: '无法解析主机名：请优先填写局域网 IP（如 192.168.x.x）。' };
        }
        for (const item of resolved) {
            const ipErr = isForbiddenTargetIp(item.address, ownIps);
            if (ipErr) return { ok: false, error: `主机名解析到了受限地址（${ipErr}）` };
        }
        resolvedIp = resolved[0].address;
    }

    return { ok: true, alias, host, ...(resolvedIp ? { resolvedIp } : {}), port, username, os: targetOs };
}

function classifySshFailure(stderr: string, message: string): string {
    const combined = `${stderr}\n${message}`.toLowerCase();
    if (combined.includes('permission denied')) {
        return '免密认证未通过（Permission denied）：请确认已将公钥写入目标电脑的 authorized_keys（Windows 管理员账号需写入 C:\\ProgramData\\ssh\\administrators_authorized_keys）并检查文件权限。';
    }
    if (combined.includes('connection refused')) {
        return '目标电脑拒绝连接（Connection refused）：请确认目标电脑已启动 OpenSSH Server 并放行防火墙端口。';
    }
    if (combined.includes('timed out') || combined.includes('timeout') || combined.includes('no route to host') || combined.includes('network is unreachable')) {
        return '连接超时或网络不可达：请确认两台设备在同一局域网、IP 填写正确且防火墙已放行 22 端口。';
    }
    if (combined.includes('could not resolve hostname') || combined.includes('nodename nor servname')) {
        return '无法解析主机名：请优先填写局域网 IP（如 192.168.x.x）。';
    }
    if (combined.includes('host key verification failed')) {
        return '目标主机指纹发生变化，请核对局域网 IP 是否正确或清理旧主机记录。';
    }
    return 'SSH 连通性测试失败，请检查目标 IP、端口、用户名以及 OpenSSH 服务状态。';
}

export async function testAndSavePersonalLanDevice(opts: {
    lmcHomeDir?: string;
    alias: string;
    host: string;
    port?: number;
    username: string;
    os?: PersonalLanDeviceOs;
    platform?: NodeJS.Platform;
}): Promise<PersonalLanSshTestResult> {
    const startedAt = Date.now();
    const sshInfo = ensurePersonalLanSsh({ lmcHomeDir: opts.lmcHomeDir, platform: opts.platform });
    const validation = await validateLanSshTarget({
        alias: opts.alias,
        host: opts.host,
        port: opts.port,
        username: opts.username,
        os: opts.os,
    });
    if (!validation.ok) {
        return { ok: false, devices: sshInfo.devices, sshConfigPath: sshInfo.configPath, error: validation.error, latencyMs: Date.now() - startedAt };
    }
    if (!existsSync(sshInfo.privateKeyPath) || !sshInfo.publicKey) {
        return {
            ok: false,
            devices: sshInfo.devices,
            sshConfigPath: sshInfo.configPath,
            error: '当前主机未能生成 SSH 密钥（缺少 ssh-keygen），请检查 OpenSSH 环境。',
            latencyMs: Date.now() - startedAt,
        };
    }

    const connectHost = validation.resolvedIp ?? validation.host;
    const sshBin = resolveSystemOpenSshBinary('ssh', opts.platform);
    const sshArgs = [
        '-F', os.devNull,
        '-i', sshInfo.privateKeyPath,
        '-o', 'IdentitiesOnly=yes',
        '-o', 'IdentityAgent=none',
        '-o', 'ForwardAgent=no',
        '-o', 'BatchMode=yes',
        '-o', 'StrictHostKeyChecking=accept-new',
        '-o', `UserKnownHostsFile=${sshInfo.knownHostsPath}`,
        ...(connectHost !== validation.host ? ['-o', `HostKeyAlias=${validation.host}`] : []),
        '-o', 'ConnectTimeout=8',
        '-p', String(validation.port),
        `${validation.username}@${connectHost}`,
        'echo YULOR_SSH_OK',
    ];

    try {
        const { stdout, stderr } = await execFileAsync(sshBin, sshArgs, {
            timeout: 15_000,
            maxBuffer: 256 * 1024,
            env: { ...process.env, SSH_AUTH_SOCK: '', SSH_AGENT_PID: '' },
            windowsHide: true,
        });
        if (!String(stdout).includes('YULOR_SSH_OK')) {
            return {
                ok: false,
                devices: sshInfo.devices,
                sshConfigPath: sshInfo.configPath,
                error: '已建立 SSH 连接，但未收到预期回显（YULOR_SSH_OK），请检查目标账号默认 Shell 是否正常输出。',
                detail: String(stderr || stdout).trim().slice(0, 400),
                latencyMs: Date.now() - startedAt,
            };
        }
    } catch (error) {
        const execErr = error as Error & { stderr?: string; stdout?: string };
        const stderr = String(execErr.stderr ?? '').trim();
        const message = execErr.message || '';
        return {
            ok: false,
            devices: sshInfo.devices,
            sshConfigPath: sshInfo.configPath,
            error: classifySshFailure(stderr, message),
            detail: (stderr || message).slice(0, 400),
            latencyMs: Date.now() - startedAt,
        };
    }

    const entry: PersonalLanDeviceEntry = {
        alias: validation.alias,
        host: validation.host,
        port: validation.port,
        username: validation.username,
        os: validation.os,
        verifiedAt: new Date().toISOString(),
        lastTestStatus: 'ok',
    };
    const nextDevices = [
        ...sshInfo.devices.filter((d) => d.alias.toLowerCase() !== entry.alias.toLowerCase()),
        entry,
    ].sort((a, b) => a.alias.localeCompare(b.alias));

    writePersonalLanDevices(sshInfo.devicesPath, nextDevices);
    writeFileSync(
        sshInfo.configPath,
        renderPersonalSshConfig({ privateKeyPath: sshInfo.privateKeyPath, knownHostsPath: sshInfo.knownHostsPath, devices: nextDevices }),
        { mode: 0o600 },
    );
    safeChmod(sshInfo.configPath, 0o600);

    return { ok: true, device: entry, devices: nextDevices, sshConfigPath: sshInfo.configPath, latencyMs: Date.now() - startedAt };
}

export function removePersonalLanDevice(opts: {
    lmcHomeDir?: string;
    alias: string;
    platform?: NodeJS.Platform;
}): { removed: boolean; devices: PersonalLanDeviceEntry[] } {
    const sshInfo = ensurePersonalLanSsh({ lmcHomeDir: opts.lmcHomeDir, platform: opts.platform });
    const targetLower = opts.alias.trim().toLowerCase();
    const nextDevices = sshInfo.devices.filter((d) => d.alias.toLowerCase() !== targetLower);
    const removed = nextDevices.length !== sshInfo.devices.length;
    if (removed) {
        writePersonalLanDevices(sshInfo.devicesPath, nextDevices);
        writeFileSync(
            sshInfo.configPath,
            renderPersonalSshConfig({ privateKeyPath: sshInfo.privateKeyPath, knownHostsPath: sshInfo.knownHostsPath, devices: nextDevices }),
            { mode: 0o600 },
        );
        safeChmod(sshInfo.configPath, 0o600);
    }
    return { removed, devices: nextDevices };
}

export function personalLanSshHandler(lmcHomeDir?: string) {
    return async (input: unknown) => {
        const value = (input && typeof input === 'object' ? input : {}) as {
            action?: unknown;
            alias?: unknown;
            host?: unknown;
            port?: unknown;
            username?: unknown;
            os?: unknown;
        };
        const action = typeof value.action === 'string' ? value.action : 'status';
        const resolvedHome = lmcHomeDir ?? configuration.lmcHomeDir;

        if (action === 'status') {
            return getPersonalLanSshStatus({ lmcHomeDir: resolvedHome });
        }

        if (action === 'test-and-save') {
            if (typeof value.alias !== 'string' || typeof value.host !== 'string' || typeof value.username !== 'string') {
                throw new Error('Invalid LAN SSH test payload');
            }
            const port = typeof value.port === 'number' ? value.port : undefined;
            const targetOs: PersonalLanDeviceOs | undefined =
                value.os === 'windows' || value.os === 'macos' || value.os === 'linux' ? value.os : undefined;
            return testAndSavePersonalLanDevice({
                lmcHomeDir: resolvedHome,
                alias: value.alias,
                host: value.host,
                port,
                username: value.username,
                os: targetOs,
            });
        }

        if (action === 'remove') {
            if (typeof value.alias !== 'string' || !value.alias.trim()) {
                throw new Error('Invalid LAN SSH remove payload');
            }
            return removePersonalLanDevice({ lmcHomeDir: resolvedHome, alias: value.alias });
        }

        throw new Error('Unsupported personal SSH action');
    };
}
