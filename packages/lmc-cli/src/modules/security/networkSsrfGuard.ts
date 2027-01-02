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
    if (w[0] === 0x2001 && w[1] === 0x0002 && w[2] === 0x0000) return 'reserved'; // RFC 5180 IPv6 benchmarking (also TUN fake-ip6)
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
 * Canonicalizes an IPv4 or IPv4-mapped/compatible IPv6 literal strictly when it falls inside
 * RFC1918 private LAN space (`10/8`, `172.16/12`, `192.168/16`). Returns `null` for everything
 * else (public, loopback, link-local, metadata, CGNAT, ULA, reserved, or hostname).
 */
export function normalizePrivateRfc1918Ip(address: string): string | null {
    const clean = address.trim().replace(/^\[|\]$/g, '');
    if (!clean) return null;
    const v4 = parseIpv4Octets(clean);
    if (v4) {
        return classifyIpv4(v4) === 'private' ? `${v4[0]}.${v4[1]}.${v4[2]}.${v4[3]}` : null;
    }
    const v6 = expandIpv6Words(clean);
    if (!v6) return null;
    const firstFiveZero = v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0;
    const isMapped = firstFiveZero && v6[5] === 0xffff;
    const isCompat = firstFiveZero && v6[5] === 0 && (v6[6] !== 0 || v6[7] > 1);
    if (!isMapped && !isCompat) return null;
    const embedded = wordsToIpv4(v6[6], v6[7]);
    return classifyIpv4(embedded) === 'private'
        ? `${embedded[0]}.${embedded[1]}.${embedded[2]}.${embedded[3]}`
        : null;
}

/**
 * Sanitizes a list of server-supplied verified personal-PC private IPs on the Agent side as
 * defense-in-depth: keeps only canonical RFC1918 IPv4 literals and drops any address matching
 * `blockedTargets` (the host's own NICs and any forbidden Yulor Agent/cluster host).
 */
export function sanitizeAllowedPrivateIps(
    raw: readonly string[] | undefined,
    blockedTargets?: Iterable<string>,
): ReadonlySet<string> | undefined {
    if (!Array.isArray(raw) || raw.length === 0) return undefined;
    const blocked = new Set<string>();
    if (blockedTargets) {
        for (const item of blockedTargets) {
            const norm = normalizePrivateRfc1918Ip(String(item ?? ''));
            if (norm) blocked.add(norm);
        }
    }
    const out = new Set<string>();
    for (const item of raw) {
        const norm = normalizePrivateRfc1918Ip(String(item ?? ''));
        if (!norm || blocked.has(norm)) continue;
        out.add(norm);
        if (out.size >= 32) break;
    }
    return out.size > 0 ? out : undefined;
}

/**
 * Allows strictly globally routable public IPs, plus (when provided) canonical RFC1918 IPv4
 * addresses explicitly belonging to the member's own SSH-verified bound personal PCs.
 */
export function isAllowedPersonalMcpIp(
    address: string,
    allowedPrivateIps?: ReadonlySet<string>,
): boolean {
    if (isStrictlyPublicIp(address)) return true;
    if (!allowedPrivateIps || allowedPrivateIps.size === 0) return false;
    const norm = normalizePrivateRfc1918Ip(address);
    return Boolean(norm && allowedPrivateIps.has(norm));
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

const LOCAL_ONLY_DOMAIN_SUFFIXES = [
    '.local',
    '.localhost',
    '.internal',
    '.lan',
    '.home',
    '.home.arpa',
    '.arpa',
    '.corp',
    '.intranet',
    '.localdomain',
    '.private',
] as const;

/**
 * True only for RFC 2544 (`198.18.0.0/15`) and RFC 5180 (`2001:2::/48`) benchmark ranges
 * commonly synthesized by local Clash/Mihomo/Surge TUN fake-ip DNS resolvers.
 */
export function isTunFakeIpAddress(raw: string): boolean {
    const clean = raw.trim().replace(/^\[|\]$/g, '');
    if (!clean) return false;
    const v4 = parseIpv4Octets(clean);
    if (v4) return v4[0] === 198 && (v4[1] === 18 || v4[1] === 19);
    const v6 = expandIpv6Words(clean);
    if (v6) {
        const firstFiveZero = v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0;
        if (firstFiveZero && (v6[5] === 0xffff || v6[5] === 0)) {
            const inner = wordsToIpv4(v6[6], v6[7]);
            return inner[0] === 198 && (inner[1] === 18 || inner[1] === 19);
        }
        return v6[0] === 0x2001 && v6[1] === 0x0002 && v6[2] === 0x0000;
    }
    return false;
}

/** True only for multi-label external FQDNs (never IP literals, localhost, or private/local suffixes). */
export function isPublicFqdnCandidate(hostname: string): boolean {
    const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!clean || net.isIP(clean) !== 0) return false;
    if (isBlockedHostnameLiteral(clean)) return false;
    if (!clean.includes('.')) return false;
    for (const suffix of LOCAL_ONLY_DOMAIN_SUFFIXES) {
        if (clean.endsWith(suffix)) return false;
    }
    return true;
}

const DOH_CACHE_TTL_MS = 30_000;
const DOH_CACHE_MAX_ENTRIES = 256;
const MAX_DOH_RESPONSE_BYTES = 65_536;
const dohCache = new Map<string, { expiresAt: number; addresses: ResolvedAddress[] }>();

export function resetDohCacheForTest(): void {
    dohCache.clear();
}

const LITERAL_IP_DOH_PROVIDERS: ReadonlyArray<{ buildUrl: (hostname: string, rrType: 'A' | 'AAAA') => string }> = [
    { buildUrl: (h, t) => `https://1.1.1.1/dns-query?name=${encodeURIComponent(h)}&type=${t}` },
    { buildUrl: (h, t) => `https://8.8.8.8/resolve?name=${encodeURIComponent(h)}&type=${t}` },
    { buildUrl: (h, t) => `https://1.0.0.1/dns-query?name=${encodeURIComponent(h)}&type=${t}` },
];

async function readResponseTextCapped(res: Response, maxBytes: number): Promise<string> {
    const contentLengthHeader = res.headers?.get?.('content-length');
    if (contentLengthHeader) {
        const declared = Number(contentLengthHeader);
        if (Number.isFinite(declared) && declared > maxBytes) {
            throw new Error(`DoH response too large (${declared} bytes)`);
        }
    }
    if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (!value) continue;
                total += value.byteLength;
                if (total > maxBytes) {
                    await reader.cancel().catch(() => {});
                    throw new Error(`DoH response too large (> ${maxBytes} bytes)`);
                }
                chunks.push(value);
            }
        } finally {
            reader.releaseLock();
        }
        return Buffer.concat(chunks, total).toString('utf8');
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) {
        throw new Error(`DoH response too large (${buf.byteLength} bytes)`);
    }
    return buf.toString('utf8');
}

async function queryLiteralIpDohProvider(
    provider: { buildUrl: (hostname: string, rrType: 'A' | 'AAAA') => string },
    hostname: string,
    signal: AbortSignal,
    fetchImpl: typeof fetch,
): Promise<ResolvedAddress[]> {
    const queryOne = async (rrType: 'A' | 'AAAA', expectedCode: 1 | 28, expectedFamily: 4 | 6): Promise<{ status: number; ips: ResolvedAddress[] }> => {
        const res = await fetchImpl(provider.buildUrl(hostname, rrType), {
            method: 'GET',
            headers: { Accept: 'application/dns-json' },
            signal,
        });
        if (!res.ok) throw new Error(`DoH HTTP ${res.status}`);
        const text = await readResponseTextCapped(res, MAX_DOH_RESPONSE_BYTES);
        const json = JSON.parse(text) as { Status?: unknown; Answer?: Array<{ type?: unknown; data?: unknown }> };
        const status = typeof json?.Status === 'number' ? json.Status : -1;
        if (status !== 0) return { status, ips: [] };
        const ips: ResolvedAddress[] = [];
        for (const ans of Array.isArray(json.Answer) ? json.Answer : []) {
            if (ans?.type !== expectedCode || typeof ans.data !== 'string') continue;
            const addr = ans.data.trim();
            if (net.isIP(addr) === expectedFamily) {
                ips.push({ address: addr, family: expectedFamily });
            }
        }
        return { status, ips };
    };

    const [aRes, aaaaRes] = await Promise.all([
        queryOne('A', 1, 4),
        queryOne('AAAA', 28, 6),
    ]);
    if (aRes.status !== 0 || aaaaRes.status !== 0) {
        throw new Error(`DoH non-zero DNS status (A=${aRes.status}, AAAA=${aaaaRes.status})`);
    }
    const merged: ResolvedAddress[] = [];
    const seen = new Set<string>();
    for (const entry of [...aRes.ips, ...aaaaRes.ips]) {
        if (!seen.has(entry.address)) {
            seen.add(entry.address);
            merged.push(entry);
        }
    }
    if (merged.length === 0) {
        throw new Error(`DoH returned no A/AAAA records for ${hostname}`);
    }
    return merged;
}

/**
 * Resolves a public FQDN via literal-IP DNS-over-HTTPS (Cloudflare and Google) so hosts
 * running TUN fake-ip DNS interception can still verify and pin the real authoritative public
 * IP addresses without ever connecting through an unverified `198.18.0.0/15` synthetic IP.
 *
 * Security invariant: callers passing this as `fakeIpFallbackLookup` to `resolveAndPinHost`
 * MUST pin the outbound socket directly to the returned `address` (`createPinnedLookup` or
 * explicit IP connect host) and never reconnect via the unpinned hostname.
 */
export async function resolvePublicHostViaDoh(
    hostname: string,
    opts?: { timeoutMs?: number; fetchImpl?: typeof fetch; useCache?: boolean },
): Promise<ResolvedAddress[]> {
    const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!isPublicFqdnCandidate(clean)) {
        throw new Error(`Host ${hostname} is not eligible for public DoH verification`);
    }
    const cacheEnabled = opts?.useCache ?? !opts?.fetchImpl;
    const now = Date.now();
    if (cacheEnabled) {
        const cached = dohCache.get(clean);
        if (cached && cached.expiresAt > now) {
            return cached.addresses;
        }
    }
    const timeoutMs = opts?.timeoutMs ?? 2500;
    const fetchImpl = opts?.fetchImpl ?? fetch;
    const raceController = new AbortController();
    const timer = setTimeout(() => raceController.abort(new Error('DoH request timed out')), timeoutMs);
    timer.unref?.();
    let addresses: ResolvedAddress[];
    try {
        addresses = await Promise.any(
            LITERAL_IP_DOH_PROVIDERS.map((provider) => queryLiteralIpDohProvider(provider, clean, raceController.signal, fetchImpl)),
        );
    } finally {
        clearTimeout(timer);
        raceController.abort();
    }
    if (cacheEnabled) {
        if (dohCache.size >= DOH_CACHE_MAX_ENTRIES) {
            const oldestKey = dohCache.keys().next().value;
            if (oldestKey !== undefined) dohCache.delete(oldestKey);
        }
        dohCache.set(clean, { expiresAt: Date.now() + DOH_CACHE_TTL_MS, addresses });
    }
    return addresses;
}

const defaultLookup: HostLookup = async (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

function parseRawLookupAddresses(
    host: string,
    raw: Array<{ address: string; family?: number }>,
): { ok: true; addresses: ResolvedAddress[] } | { ok: false; reason: 'blocked_address' | 'dns_failed'; detail: string } {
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
    return { ok: true, addresses };
}

/**
 * Resolves `hostname` once and returns one address to pin the connection to. Every resolved
 * address must pass `isAllowed`, otherwise the whole host is refused (an attacker controlling
 * DNS could otherwise mix a public and an internal answer).
 *
 * When `fakeIpFallbackLookup` is provided and the system resolver returned ONLY TUN fake-ip
 * addresses (`198.18.0.0/15` or `2001:2::/48`) for a public FQDN, resolves the real
 * authoritative records via `fakeIpFallbackLookup`, validates EVERY record against `isAllowed`
 * (refusing any fake-ip or private record), and pins the connection directly to the verified
 * real public IP.
 */
export async function resolveAndPinHost(
    hostname: string,
    opts: { isAllowed: (address: string) => boolean; lookup?: HostLookup; fakeIpFallbackLookup?: HostLookup },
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
    const parsed = parseRawLookupAddresses(host, raw);
    if (!parsed.ok) return parsed;
    const { addresses } = parsed;

    const bad = addresses.find((entry) => !opts.isAllowed(entry.address));
    if (bad) {
        if (
            opts.fakeIpFallbackLookup
            && isPublicFqdnCandidate(host)
            && addresses.every((entry) => isTunFakeIpAddress(entry.address))
        ) {
            let fallbackRaw: Array<{ address: string; family?: number }>;
            try {
                fallbackRaw = await opts.fakeIpFallbackLookup(host);
            } catch (error) {
                return {
                    ok: false,
                    reason: 'dns_failed',
                    detail: `TUN fake-ip fallback failed for ${host}: ${error instanceof Error ? error.message : String(error)}`,
                };
            }
            const fallbackParsed = parseRawLookupAddresses(host, fallbackRaw);
            if (!fallbackParsed.ok) return fallbackParsed;
            const badFallback = fallbackParsed.addresses.find(
                (entry) => isTunFakeIpAddress(entry.address) || !opts.isAllowed(entry.address),
            );
            if (badFallback) {
                return {
                    ok: false,
                    reason: 'blocked_address',
                    detail: `Host ${host} resolved via DoH to a disallowed address ${badFallback.address}`,
                };
            }
            const preferred = fallbackParsed.addresses.find((entry) => entry.family === 4) ?? fallbackParsed.addresses[0];
            return { ok: true, address: preferred.address, family: preferred.family, addresses: fallbackParsed.addresses };
        }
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
