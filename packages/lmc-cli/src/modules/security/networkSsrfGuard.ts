/**
 * Runtime SSRF guard for outbound connections the host makes on behalf of a member:
 * classifies IPv4/IPv6 addresses (IPv4-mapped/compatible, NAT64, 6to4, Teredo, CGNAT,
 * cloud metadata), resolves a hostname once, checks EVERY address it resolves to, and
 * hands back one validated address to pin the socket to, so a second DNS answer
 * (DNS rebinding) can never redirect the connection.
 *
 * Mirrors the server-side Marketplace probe classification (lmc-server marketplace/probe.ts).
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import net from 'node:net';

/** What an IP address is, from the point of view of an outbound connection. */
export type IpAddressKind =
    | 'public'
    | 'private'      // RFC1918 10/8, 172.16/12, 192.168/16
    | 'cgnat'        // 100.64.0.0/10 (also Tailscale/overlay networks)
    | 'ula'          // IPv6 unique local fc00::/7
    | 'loopback'
    | 'unspecified'
    | 'link-local'
    | 'metadata'     // cloud instance metadata endpoints
    | 'reserved'     // multicast, broadcast, benchmark, translation prefixes, non-global IPv6
    | 'invalid';

export interface ResolvedAddress {
    address: string;
    family: 4 | 6;
}

export type HostLookup = (hostname: string) => Promise<Array<{ address: string; family?: number }>>;

export type PinnedHostResult =
    | { ok: true; address: string; family: 4 | 6; addresses: ResolvedAddress[] }
    | { ok: false; reason: 'blocked_hostname' | 'blocked_address' | 'dns_failed'; detail: string };

const BLOCKED_HOSTNAMES: ReadonlySet<string> = new Set([
    'localhost',
    'metadata',
    'metadata.google.internal',
    'metadata.goog',
    'metadata.azure.internal',
    'instance-data',
    'instance-data.ec2.internal',
]);

/**
 * Kinds that are never a legitimate target: loopback, unspecified, link-local, metadata, and
 * reserved space (NAT64 / non-public 6to4 / Teredo / IPv4-translated prefixes that can tunnel to an
 * internal IPv4, multicast, broadcast, benchmark). Intranet kinds (private, cgnat, ula) are not here.
 */
const RESTRICTED_INTERNAL_KINDS: ReadonlySet<IpAddressKind> = new Set(['loopback', 'unspecified', 'link-local', 'metadata', 'reserved', 'invalid']);

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
    const parts = ip.split('.');
    if (parts.length !== 4) return null;
    const nums: number[] = [];
    for (const part of parts) {
        if (!/^\d{1,3}$/.test(part)) return null;
        const n = Number(part);
        if (n > 255) return null;
        nums.push(n);
    }
    return [nums[0], nums[1], nums[2], nums[3]];
}

function expandIpv6Words(raw: string): number[] | null {
    let ip = raw.toLowerCase().trim();
    const zoneIdx = ip.indexOf('%');
    if (zoneIdx >= 0) ip = ip.slice(0, zoneIdx);
    if (!ip.includes(':')) return null;
    const lastColon = ip.lastIndexOf(':');
    const tail = ip.slice(lastColon + 1);
    if (tail.includes('.')) {
        const octets = parseIpv4Octets(tail);
        if (!octets) return null;
        ip = `${ip.slice(0, lastColon + 1)}${((octets[0] << 8) | octets[1]).toString(16)}:${((octets[2] << 8) | octets[3]).toString(16)}`;
    }
    const halves = ip.split('::');
    if (halves.length > 2) return null;
    const parseList = (seg: string): number[] | null => {
        if (!seg) return [];
        const out: number[] = [];
        for (const p of seg.split(':')) {
            if (!/^[0-9a-f]{1,4}$/.test(p)) return null;
            out.push(parseInt(p, 16));
        }
        return out;
    };
    if (halves.length === 1) {
        const words = parseList(halves[0]);
        return words && words.length === 8 ? words : null;
    }
    const left = parseList(halves[0]);
    const right = parseList(halves[1]);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function classifyIpv4(octets: [number, number, number, number]): IpAddressKind {
    const [a, b, c, d] = octets;
    if (a === 0) return 'unspecified'; // 0.0.0.0/8 "this network" reaches the local host
    if (a === 127) return 'loopback';
    if (a === 169 && b === 254) return c === 169 && d === 254 ? 'metadata' : 'link-local';
    // Alibaba Cloud metadata sits inside CGNAT space; it is never a legitimate target.
    if (a === 100 && b === 100 && c === 100 && d === 200) return 'metadata';
    if (a === 100 && b >= 64 && b <= 127) return 'cgnat';
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 'private';
    if (a >= 224) return 'reserved';
    if ((a === 198 && (b === 18 || b === 19)) || (a === 192 && b === 0 && c === 0)) return 'reserved';
    return 'public';
}

function wordsToIpv4(hi: number, lo: number): [number, number, number, number] {
    return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
}

function classifyIpv6(w: number[]): IpAddressKind {
    if (w.every((x) => x === 0)) return 'unspecified';
    const firstFiveZero = w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0;
    if (firstFiveZero && w[5] === 0 && w[6] === 0 && w[7] === 1) return 'loopback';
    // IPv4-mapped ::ffff:a.b.c.d and deprecated IPv4-compatible ::a.b.c.d carry an IPv4 target.
    if (firstFiveZero && (w[5] === 0xffff || w[5] === 0)) return classifyIpv4(wordsToIpv4(w[6], w[7]));
    // NAT64 64:ff9b::/96 and 64:ff9b:1::/48 can reach any embedded IPv4, including loopback.
    if (w[0] === 0x0064 && w[1] === 0xff9b) return 'reserved';
    // 6to4 2002::/16 embeds an IPv4 target.
    if (w[0] === 0x2002) {
        const inner = classifyIpv4(wordsToIpv4(w[1], w[2]));
        return inner === 'public' ? 'public' : 'reserved';
    }
    if (w[0] === 0x2001 && w[1] === 0x0000) return 'reserved'; // Teredo
    if (w[0] === 0xfd00 && w[1] === 0x0ec2 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0 && w[6] === 0 && w[7] === 0x0254) {
        return 'metadata'; // AWS IPv6 IMDS fd00:ec2::254
    }
    if ((w[0] & 0xfe00) === 0xfc00) return 'ula';
    if ((w[0] & 0xffc0) === 0xfe80) return 'link-local';
    if ((w[0] & 0xff00) === 0xff00) return 'reserved';
    if ((w[0] & 0xe000) !== 0x2000) return 'reserved';
    return 'public';
}

/** Classifies an IP literal (brackets and IPv6 zone ids allowed). Hostnames are 'invalid'. */
export function classifyIpAddress(raw: string): IpAddressKind {
    const clean = raw.trim().replace(/^\[|\]$/g, '');
    if (!clean) return 'invalid';
    const v4 = parseIpv4Octets(clean);
    if (v4) return classifyIpv4(v4);
    const v6 = expandIpv6Words(clean);
    if (v6) return classifyIpv6(v6);
    return 'invalid';
}

/** True only for globally routable unicast addresses. */
export function isStrictlyPublicIp(address: string): boolean {
    return classifyIpAddress(address) === 'public';
}

/**
 * True for addresses no host-side connector may ever reach for a member: loopback, unspecified,
 * link-local, cloud metadata and reserved/translation prefixes. Intranet ranges (RFC1918, CGNAT,
 * ULA) are NOT restricted here.
 */
export function isRestrictedInternalIp(address: string): boolean {
    return RESTRICTED_INTERNAL_KINDS.has(classifyIpAddress(address));
}

export function isBlockedHostnameLiteral(hostname: string): boolean {
    const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!h) return true;
    return BLOCKED_HOSTNAMES.has(h) || h.endsWith('.localhost');
}

const defaultLookup: HostLookup = async (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

/**
 * Resolves `hostname` once and returns one address to pin the connection to. Every resolved
 * address must pass `isAllowed`, otherwise the whole host is refused (an attacker controlling
 * DNS could otherwise mix a public and an internal answer).
 */
export async function resolveAndPinHost(
    hostname: string,
    opts: { isAllowed: (address: string) => boolean; lookup?: HostLookup },
): Promise<PinnedHostResult> {
    const host = hostname.trim().replace(/^\[|\]$/g, '');
    if (isBlockedHostnameLiteral(host)) {
        return { ok: false, reason: 'blocked_hostname', detail: `Host ${host || '(empty)'} is not allowed` };
    }
    const literalFamily = net.isIP(host);
    if (literalFamily === 4 || literalFamily === 6) {
        if (!opts.isAllowed(host)) {
            return { ok: false, reason: 'blocked_address', detail: `Address ${host} is not allowed` };
        }
        return { ok: true, address: host, family: literalFamily, addresses: [{ address: host, family: literalFamily }] };
    }
    let raw: Array<{ address: string; family?: number }>;
    try {
        raw = await (opts.lookup ?? defaultLookup)(host);
    } catch (error) {
        return { ok: false, reason: 'dns_failed', detail: error instanceof Error ? error.message : String(error) };
    }
    const addresses: ResolvedAddress[] = [];
    for (const entry of Array.isArray(raw) ? raw : []) {
        const address = typeof entry?.address === 'string' ? entry.address.trim() : '';
        const family = net.isIP(address);
        if (family !== 4 && family !== 6) {
            return { ok: false, reason: 'blocked_address', detail: `Host ${host} resolved to an unparsable address` };
        }
        addresses.push({ address, family });
    }
    if (addresses.length === 0) {
        return { ok: false, reason: 'dns_failed', detail: `Host ${host} did not resolve` };
    }
    const bad = addresses.find((entry) => !opts.isAllowed(entry.address));
    if (bad) {
        return { ok: false, reason: 'blocked_address', detail: `Host ${host} resolved to a disallowed address ${bad.address}` };
    }
    return { ok: true, address: addresses[0].address, family: addresses[0].family, addresses };
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | Array<{ address: string; family: number }>, family?: number) => void;

/** A `lookup` for http(s).request / net.connect that always answers with the pinned address. */
export function createPinnedLookup(address: string, family: 4 | 6) {
    return (_hostname: string, optionsOrCb: unknown, maybeCb?: unknown): void => {
        const cb = (typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb) as LookupCallback;
        const all = typeof optionsOrCb === 'object' && optionsOrCb !== null && (optionsOrCb as { all?: boolean }).all === true;
        if (all) cb(null, [{ address, family }]);
        else cb(null, address, family);
    };
}
