import os from 'node:os';
import { db } from '@/storage/db';
import { lmcAuth } from '../auth';
import { clusterStore } from './clusterStore';
import { decryptResourceJson } from './resourceCrypto';
import { portableSshStore } from './portableSsh';
import { canonicalizePrivateIpv4 } from '../marketplace/probe';

const MAX_FORBIDDEN_TARGETS = 512;
const MAX_ALLOWED_PERSONAL_PRIVATE_IPS = 32;

export function normalizeBlockedTargetToken(raw: string): string {
    const lower = raw.trim().toLowerCase().replace(/^\[|\]$/g, '');
    const zoneIdx = lower.indexOf('%');
    const noZone = zoneIdx >= 0 ? lower.slice(0, zoneIdx) : lower;
    if (noZone.startsWith('::ffff:')) {
        const tail = noZone.slice('::ffff:'.length);
        const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
        if (hexMatch) {
            const hi = parseInt(hexMatch[1], 16);
            const lo = parseInt(hexMatch[2], 16);
            return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        }
        return tail;
    }
    return noZone;
}

/** Local interface addresses of the Yulor control-plane server itself (never reachable via personal MCP). */
export function collectServerLocalIps(): Set<string> {
    const own = new Set<string>(['localhost', '127.0.0.1', '::1', '0.0.0.0', '::']);
    try {
        const interfaces = os.networkInterfaces();
        for (const entries of Object.values(interfaces)) {
            if (!entries) continue;
            for (const iface of entries) {
                if (iface?.address) {
                    const clean = normalizeBlockedTargetToken(iface.address);
                    if (clean) own.add(clean);
                }
            }
        }
    } catch {
        // Best-effort interface enumeration
    }
    return own;
}

/**
 * Collects hostnames and IP addresses belonging to shared cluster-mode hosts and admin/co-admin-owned
 * Yulor Agent hosts (excluding machines owned by `actorUserId`, and excluding ordinary members' own
 * laptops so cross-member LAN IP reuse does not cause false positives).
 */
export async function collectRegisteredAgentHostTargets(actorUserId?: string): Promise<string[]> {
    const targets = collectServerLocalIps();
    if (process.env.LMC_PUBLIC_ORIGIN) {
        try {
            const host = normalizeBlockedTargetToken(new URL(process.env.LMC_PUBLIC_ORIGIN).hostname);
            if (host) targets.add(host);
        } catch { /* A malformed origin must not suppress the remaining protections. */ }
    }
    for (const raw of (process.env.LMC_AGENT_HOST_BLOCKLIST ?? '').split(/[\s,;]+/)) {
        const clean = normalizeBlockedTargetToken(raw);
        if (clean) targets.add(clean);
    }
    try {
        const [machines, adminAccounts] = await Promise.all([
            db.machine.findMany({
                where: actorUserId ? { accountId: { not: actorUserId } } : undefined,
                select: { id: true, accountId: true, metadata: true, dataEncryptionKey: true },
                orderBy: { updatedAt: 'desc' },
                take: 512,
            }),
            db.account.findMany({
                where: { role: { in: ['admin', 'co_admin'] } },
                select: { id: true },
                take: 128,
            }),
        ]);
        const adminIds = new Set(adminAccounts.map((a) => a.id));
        const clusterModes = clusterStore.listMachineModes(machines.map((m) => m.id));
        const agentHostMachines = machines
            .filter((m) => clusterModes[m.id] === 'cluster' || adminIds.has(m.accountId))
            .sort((a, b) => {
                const score = (m: { id: string; accountId: string }) =>
                    (clusterModes[m.id] === 'cluster' ? 2 : 0) + (adminIds.has(m.accountId) ? 1 : 0);
                return score(b) - score(a);
            });
        const ipRe = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
        for (const m of agentHostMachines) {
            if (!m.dataEncryptionKey || !m.metadata) continue;
            try {
                const meta = await db.$transaction((tx) => lmcAuth.withResourceKey(
                    tx,
                    { accountId: m.accountId, ownerKey: m.dataEncryptionKey!, keyMode: 'sealed' },
                    (key) => decryptResourceJson(key, m.metadata),
                )) as Record<string, unknown> | null;
                if (!meta || typeof meta !== 'object') continue;
                for (const field of [meta.host, meta.displayName, meta.hostname, meta.lanIp, meta.tailscaleIp]) {
                    if (typeof field === 'string' && field.trim()) {
                        const clean = normalizeBlockedTargetToken(field);
                        if (!clean) continue;
                        targets.add(clean);
                        const short = clean.split('.')[0];
                        if (short && short.length >= 2 && !/^\d+$/.test(short)) {
                            targets.add(short);
                            targets.add(`${short}.local`);
                        }
                    }
                }
                for (const list of [meta.lanAddresses, meta.ipAddresses]) {
                    if (!Array.isArray(list)) continue;
                    for (const ip of list) {
                        if (typeof ip === 'string' && ip.trim()) {
                            const cleanIp = normalizeBlockedTargetToken(ip);
                            if (cleanIp) targets.add(cleanIp);
                        }
                    }
                }
                const metaStr = JSON.stringify(meta);
                for (const match of metaStr.matchAll(ipRe)) {
                    targets.add(match[0]);
                }
            } catch {
                // Skip unreadable machine metadata
            }
        }
    } catch {
        // Best-effort DB scan
    }
    return [...targets].slice(0, MAX_FORBIDDEN_TARGETS);
}

export function isTrustedAttestingMachineRecord(
    machine: { id: string; accountId: string } | null | undefined,
    owner: { role: string; enabled: boolean } | null | undefined,
    actorUserId: string,
    machineClusterMode?: string | null,
): boolean {
    if (!machine || !owner || !owner.enabled) return false;
    // Never accept self-attestation from a machine owned by the non-admin caller.
    if (machine.accountId === actorUserId) return false;
    return machineClusterMode === 'cluster' || owner.role === 'admin';
}

/**
 * Verifies that `machineId` is a server-trusted shared host (cluster-managed node or owned by an
 * enabled full administrator, and never owned by the caller) before recording a server-side SSH
 * host attestation that unlocks personal-MCP private-IP access on server probes and shared hosts.
 */
export async function isTrustedAttestingMachine(machineId: string, actorUserId: string): Promise<boolean> {
    if (!machineId || !actorUserId) return false;
    try {
        const machine = await db.machine.findUnique({
            where: { id: machineId },
            select: { id: true, accountId: true },
        });
        if (!machine || machine.accountId === actorUserId) return false;
        const owner = await db.account.findUnique({
            where: { id: machine.accountId },
            select: { role: true, enabled: true },
        });
        const mode = clusterStore.listMachineModes([machine.id])[machine.id] ?? null;
        return isTrustedAttestingMachineRecord(machine, owner, actorUserId, mode);
    } catch {
        return false;
    }
}

/**
 * Returns the canonical RFC1918 IPv4 addresses of personal LAN PCs that have a live, unexpired
 * **server-owned SSH attestation** (`portableSshStore.listServerVerifiedHosts`) matching the
 * member's current SSH keypair fingerprint and stored device entries, excluding loopback,
 * link-local, metadata, Yulor server interfaces, and every registered Yulor Agent/cluster host.
 *
 * Strictly ignores client/host-supplied `verifiedAt` / `lastTestStatus` flags from `lan-devices.json`
 * so editing `.ssh/lan-devices.json` can never forge allowlist membership.
 */
export function resolveAllowedPersonalPrivateIps(
    accountId: string,
    forbiddenTargets: Iterable<string> = [],
    extraBlockedIps: Iterable<string> = collectServerLocalIps(),
    nowMs = Date.now(),
): string[] {
    const attested = portableSshStore.listServerVerifiedHosts(accountId, nowMs);
    if (attested.length === 0) {
        return [];
    }
    const blocked = new Set<string>();
    for (const raw of forbiddenTargets) {
        const clean = normalizeBlockedTargetToken(String(raw ?? ''));
        if (clean) blocked.add(clean);
    }
    for (const raw of extraBlockedIps) {
        const clean = normalizeBlockedTargetToken(String(raw ?? ''));
        if (clean) blocked.add(clean);
    }

    const allowed = new Set<string>();
    for (const entry of attested) {
        const canonical = canonicalizePrivateIpv4(entry.host ?? '');
        if (!canonical) continue;
        if (blocked.has(canonical)) continue;
        allowed.add(canonical);
        if (allowed.size >= MAX_ALLOWED_PERSONAL_PRIVATE_IPS) break;
    }
    return [...allowed].sort();
}
