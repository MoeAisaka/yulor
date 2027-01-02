import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
    classifyIpAddress,
    createPinnedLookup,
    isAllowedPersonalMcpIp,
    isPublicFqdnCandidate,
    isRestrictedInternalIp,
    isStrictlyPublicIp,
    isTunFakeIpAddress,
    normalizePrivateRfc1918Ip,
    resetDohCacheForTest,
    resolveAndPinHost,
    resolvePublicHostViaDoh,
    sanitizeAllowedPrivateIps,
} from './networkSsrfGuard';

describe('networkSsrfGuard classification', () => {
    it.each([
        ['8.8.8.8', 'public'],
        ['93.184.216.34', 'public'],
        ['2606:4700:4700::1111', 'public'],
        ['10.1.2.3', 'private'],
        ['172.16.0.1', 'private'],
        ['172.31.255.255', 'private'],
        ['192.168.1.20', 'private'],
        ['100.64.0.10', 'cgnat'],
        ['100.100.100.200', 'metadata'],
        ['169.254.169.254', 'metadata'],
        ['169.254.1.1', 'link-local'],
        ['127.0.0.1', 'loopback'],
        ['127.5.6.7', 'loopback'],
        ['0.0.0.0', 'unspecified'],
        ['0.1.2.3', 'unspecified'],
        ['::', 'unspecified'],
        ['::1', 'loopback'],
        ['[::1]', 'loopback'],
        ['0:0:0:0:0:0:0:1', 'loopback'],
        ['::ffff:127.0.0.1', 'loopback'],
        ['::ffff:7f00:1', 'loopback'],
        ['::ffff:169.254.169.254', 'metadata'],
        ['::ffff:10.0.0.1', 'private'],
        ['::ffff:8.8.8.8', 'public'],
        ['::127.0.0.1', 'loopback'],
        ['fd00:ec2::254', 'metadata'],
        ['fd12:3456::1', 'ula'],
        ['fe80::1', 'link-local'],
        ['fe80::1%en0', 'link-local'],
        ['64:ff9b::7f00:1', 'reserved'],
        ['64:ff9b::127.0.0.1', 'reserved'],
        ['64:ff9b::169.254.169.254', 'reserved'],
        ['64:ff9b:1::a00:1', 'reserved'],
        ['::ffff:0:127.0.0.1', 'reserved'],
        ['2002:a00:1::1', 'reserved'],
        ['2002:7f00:1::1', 'reserved'],
        ['2002:808:808::1', 'public'],
        ['2001:0:4136:e378::1', 'reserved'],
        ['ff02::1', 'reserved'],
        ['224.0.0.1', 'reserved'],
        ['255.255.255.255', 'reserved'],
        ['198.18.0.1', 'reserved'],
        ['2001:2::20', 'reserved'],
        ['example.com', 'invalid'],
        ['999.1.1.1', 'invalid'],
        ['', 'invalid'],
    ])('classifies %s as %s', (address, kind) => {
        expect(classifyIpAddress(address)).toBe(kind);
    });

    it('treats only global unicast as strictly public and only loopback/unspecified/link-local/metadata as restricted', () => {
        expect(isStrictlyPublicIp('8.8.8.8')).toBe(true);
        expect(isStrictlyPublicIp('10.0.0.1')).toBe(false);
        expect(isStrictlyPublicIp('100.64.0.1')).toBe(false);
        expect(isStrictlyPublicIp('fd12::1')).toBe(false);
        expect(isRestrictedInternalIp('10.0.0.1')).toBe(false);
        expect(isRestrictedInternalIp('192.168.1.10')).toBe(false);
        expect(isRestrictedInternalIp('100.64.0.10')).toBe(false);
        expect(isRestrictedInternalIp('fd12::1')).toBe(false);
        expect(isRestrictedInternalIp('127.0.0.1')).toBe(true);
        expect(isRestrictedInternalIp('::ffff:127.0.0.1')).toBe(true);
        expect(isRestrictedInternalIp('169.254.169.254')).toBe(true);
        expect(isRestrictedInternalIp('100.100.100.200')).toBe(true);
        expect(isRestrictedInternalIp('fd00:ec2::254')).toBe(true);
        expect(isRestrictedInternalIp('0.0.0.0')).toBe(true);
    });

    it('treats NAT64, non-public 6to4, Teredo, IPv4-translated, multicast and broadcast as restricted while intranet kinds stay allowed', () => {
        for (const address of [
            '64:ff9b::127.0.0.1',
            '64:ff9b::169.254.169.254',
            '64:ff9b::7f00:1',
            '64:ff9b:1::a00:1',
            '2002:7f00:1::1',
            '2002:a9fe:a9fe::1',
            '2001:0:4136:e378:8000:63bf:3fff:fdd2',
            '::ffff:0:127.0.0.1',
            '::ffff:0:a9fe:a9fe',
            '224.0.0.251',
            'ff02::1',
            '255.255.255.255',
            '198.18.0.1',
        ]) {
            expect(isRestrictedInternalIp(address), address).toBe(true);
            expect(isStrictlyPublicIp(address), address).toBe(false);
        }
        for (const address of ['10.0.0.5', '172.20.1.1', '192.168.1.20', '100.64.0.10', 'fd12:3456::5', '8.8.8.8', '2606:4700:4700::1111', '2002:808:808::1']) {
            expect(isRestrictedInternalIp(address), address).toBe(false);
        }
    });
});

describe('resolveAndPinHost', () => {
    const dns = (table: Record<string, Array<{ address: string; family?: number }>>) => async (host: string) => {
        if (!(host in table)) throw new Error(`ENOTFOUND ${host}`);
        return table[host];
    };

    it('pins the first address when every resolved address is allowed', async () => {
        const res = await resolveAndPinHost('api.example.test', {
            isAllowed: isStrictlyPublicIp,
            lookup: dns({ 'api.example.test': [{ address: '93.184.216.34', family: 4 }, { address: '2606:4700::1', family: 6 }] }),
        });
        expect(res).toMatchObject({ ok: true, address: '93.184.216.34', family: 4 });
    });

    it('refuses the host when any one address is disallowed (mixed public/internal answers)', async () => {
        const res = await resolveAndPinHost('mixed.example.test', {
            isAllowed: isStrictlyPublicIp,
            lookup: dns({ 'mixed.example.test': [{ address: '93.184.216.34' }, { address: '127.0.0.1' }] }),
        });
        expect(res).toMatchObject({ ok: false, reason: 'blocked_address' });
    });

    it('checks IP literals without DNS and refuses blocked hostnames before resolving', async () => {
        let calls = 0;
        const lookup = async () => { calls += 1; return [{ address: '8.8.8.8', family: 4 }]; };
        expect(await resolveAndPinHost('[::1]', { isAllowed: isStrictlyPublicIp, lookup })).toMatchObject({ ok: false, reason: 'blocked_address' });
        expect(await resolveAndPinHost('8.8.8.8', { isAllowed: isStrictlyPublicIp, lookup })).toMatchObject({ ok: true, address: '8.8.8.8', family: 4 });
        expect(await resolveAndPinHost('localhost', { isAllowed: () => true, lookup })).toMatchObject({ ok: false, reason: 'blocked_hostname' });
        expect(await resolveAndPinHost('foo.localhost', { isAllowed: () => true, lookup })).toMatchObject({ ok: false, reason: 'blocked_hostname' });
        expect(await resolveAndPinHost('metadata.google.internal.', { isAllowed: () => true, lookup })).toMatchObject({ ok: false, reason: 'blocked_hostname' });
        expect(calls).toBe(0);
    });

    it('reports DNS failures and empty answers as dns_failed', async () => {
        expect(await resolveAndPinHost('nx.example.test', { isAllowed: () => true, lookup: dns({}) })).toMatchObject({ ok: false, reason: 'dns_failed' });
        expect(await resolveAndPinHost('empty.example.test', { isAllowed: () => true, lookup: dns({ 'empty.example.test': [] }) })).toMatchObject({ ok: false, reason: 'dns_failed' });
    });

    it('detects TUN fake-ip ranges and resolves real public IPs via fallback while failing closed on bypass attempts', async () => {
        expect(isTunFakeIpAddress('198.18.0.32')).toBe(true);
        expect(isTunFakeIpAddress('198.19.255.1')).toBe(true);
        expect(isTunFakeIpAddress('::ffff:198.18.0.32')).toBe(true);
        expect(isTunFakeIpAddress('2001:2::20')).toBe(true);
        expect(isTunFakeIpAddress('203.0.113.10')).toBe(false);
        expect(isTunFakeIpAddress('192.168.1.10')).toBe(false);

        expect(isPublicFqdnCandidate('api.example.com')).toBe(true);
        expect(isPublicFqdnCandidate('198.18.0.32')).toBe(false);
        expect(isPublicFqdnCandidate('localhost')).toBe(false);
        expect(isPublicFqdnCandidate('intranet')).toBe(false);
        expect(isPublicFqdnCandidate('printer.local')).toBe(false);
        expect(isPublicFqdnCandidate('db.corp')).toBe(false);
        expect(isPublicFqdnCandidate('service.internal')).toBe(false);

        // 1. All-fake-ip system DNS for a public FQDN falls back to verified real public IP and pins IPv4 first
        let fallbackCalls = 0;
        const okRes = await resolveAndPinHost('api.example.com', {
            isAllowed: isStrictlyPublicIp,
            lookup: dns({ 'api.example.com': [{ address: '198.18.0.32', family: 4 }, { address: '2001:2::20', family: 6 }] }),
            fakeIpFallbackLookup: async () => {
                fallbackCalls += 1;
                return [
                    { address: '2606:4700:4700::1111', family: 6 },
                    { address: '203.0.113.10', family: 4 },
                ];
            },
        });
        expect(okRes).toMatchObject({ ok: true, address: '203.0.113.10', family: 4 });
        expect(fallbackCalls).toBe(1);

        // 2. Direct literal fake-ip NEVER invokes fallback and stays blocked
        let literalCalls = 0;
        const litRes = await resolveAndPinHost('198.18.0.32', {
            isAllowed: isStrictlyPublicIp,
            fakeIpFallbackLookup: async () => {
                literalCalls += 1;
                return [{ address: '203.0.113.10', family: 4 }];
            },
        });
        expect(litRes).toMatchObject({ ok: false, reason: 'blocked_address' });
        expect(literalCalls).toBe(0);

        // 3. Mixed fake-ip + private IP NEVER invokes fallback and stays blocked
        let mixedCalls = 0;
        const mixedRes = await resolveAndPinHost('mixed.example.com', {
            isAllowed: isStrictlyPublicIp,
            lookup: dns({ 'mixed.example.com': [{ address: '198.18.0.32', family: 4 }, { address: '192.168.1.10', family: 4 }] }),
            fakeIpFallbackLookup: async () => {
                mixedCalls += 1;
                return [{ address: '203.0.113.10', family: 4 }];
            },
        });
        expect(mixedRes).toMatchObject({ ok: false, reason: 'blocked_address' });
        expect(mixedCalls).toBe(0);

        // 4. Local-only domains (.local / single-label) NEVER invoke fallback
        let localCalls = 0;
        const localRes = await resolveAndPinHost('nas.local', {
            isAllowed: isStrictlyPublicIp,
            lookup: dns({ 'nas.local': [{ address: '198.18.0.55', family: 4 }] }),
            fakeIpFallbackLookup: async () => {
                localCalls += 1;
                return [{ address: '203.0.113.10', family: 4 }];
            },
        });
        expect(localRes).toMatchObject({ ok: false, reason: 'blocked_address' });
        expect(localCalls).toBe(0);

        // 5. Fallback returning private, loopback, metadata, or another fake-ip is strictly rejected
        for (const badAnswer of [
            [{ address: '203.0.113.10', family: 4 }, { address: '127.0.0.1', family: 4 }],
            [{ address: '192.168.1.10', family: 4 }],
            [{ address: '169.254.169.254', family: 4 }],
            [{ address: '198.18.0.99', family: 4 }],
            [{ address: '2001:2::99', family: 6 }],
        ]) {
            const rejected = await resolveAndPinHost('evil.example.com', {
                isAllowed: isStrictlyPublicIp,
                lookup: dns({ 'evil.example.com': [{ address: '198.18.0.32', family: 4 }] }),
                fakeIpFallbackLookup: async () => badAnswer,
            });
            expect(rejected, JSON.stringify(badAnswer)).toMatchObject({ ok: false, reason: 'blocked_address' });
        }

        // 6. Fallback errors fail closed as dns_failed
        const errRes = await resolveAndPinHost('offline.example.com', {
            isAllowed: isStrictlyPublicIp,
            lookup: dns({ 'offline.example.com': [{ address: '198.18.0.32', family: 4 }] }),
            fakeIpFallbackLookup: async () => {
                throw new Error('ETIMEDOUT');
            },
        });
        expect(errRes).toMatchObject({ ok: false, reason: 'dns_failed' });
    });

    it('resolvePublicHostViaDoh races literal-IP providers, aborts the loser, caps body size, caches, and fails closed on non-zero status', async () => {
        resetDohCacheForTest();
        const providers = new Set<string>();
        let loserAborted = false;
        let fetchCount = 0;
        const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
            fetchCount += 1;
            const url = String(input);
            providers.add(url.split('?')[0]);
            if (url.startsWith('https://1.1.1.1/')) {
                return await new Promise<Response>((_resolve, reject) => {
                    init?.signal?.addEventListener('abort', () => {
                        loserAborted = true;
                        reject(new Error('aborted'));
                    });
                });
            }
            if (url.includes('type=A&') || url.endsWith('type=A')) {
                return new Response(JSON.stringify({
                    Status: 0,
                    Answer: [
                        { type: 5, data: 'edge.example.com.' },
                        { type: 1, data: '203.0.113.10' },
                    ],
                }), { status: 200 });
            }
            return new Response(JSON.stringify({ Status: 0 }), { status: 200 });
        }) as unknown as typeof fetch;

        const first = await resolvePublicHostViaDoh('api.example.com', { fetchImpl: mockFetch, useCache: true, timeoutMs: 2000 });
        expect(first).toEqual([{ address: '203.0.113.10', family: 4 }]);
        expect(providers).toEqual(new Set(['https://1.1.1.1/dns-query', 'https://8.8.8.8/resolve', 'https://1.0.0.1/dns-query']));
        expect(loserAborted).toBe(true);
        const countAfterFirst = fetchCount;
        // Cached hit skips network calls
        const second = await resolvePublicHostViaDoh('api.example.com', { fetchImpl: mockFetch, useCache: true, timeoutMs: 2000 });
        expect(second).toEqual([{ address: '203.0.113.10', family: 4 }]);
        expect(fetchCount).toBe(countAfterFirst);

        // Non-zero DNS status on AAAA fails closed
        const servfailFetch = (async (input: string | URL | Request) => {
            const url = String(input);
            if (url.endsWith('type=AAAA')) {
                return new Response(JSON.stringify({ Status: 2 }), { status: 200 });
            }
            return new Response(JSON.stringify({ Status: 0, Answer: [{ type: 1, data: '203.0.113.10' }] }), { status: 200 });
        }) as unknown as typeof fetch;
        await expect(resolvePublicHostViaDoh('broken-aaaa.example.com', { fetchImpl: servfailFetch })).rejects.toThrow();

        // Oversized DoH body (> 64 KiB) fails closed via streaming byte cap
        const hugeFetch = (async () => new Response('x'.repeat(70_000), { status: 200 })) as unknown as typeof fetch;
        await expect(resolvePublicHostViaDoh('huge.example.com', { fetchImpl: hugeFetch })).rejects.toThrow();

        // Refuses non-public-FQDN candidates outright
        await expect(resolvePublicHostViaDoh('198.18.0.32', { fetchImpl: mockFetch })).rejects.toThrow();
        await expect(resolvePublicHostViaDoh('printer.local', { fetchImpl: mockFetch })).rejects.toThrow();
        resetDohCacheForTest();
    });
});

describe('createPinnedLookup', () => {
    it('makes http.request connect to the pinned address whatever the hostname resolves to', async () => {
        const server = http.createServer((req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            res.end(`host=${req.headers.host}`);
        });
        await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', () => resolveListen()));
        const port = (server.address() as AddressInfo).port;
        try {
            const body = await new Promise<string>((resolveReq, rejectReq) => {
                const req = http.request({
                    hostname: 'never-resolves.invalid',
                    port,
                    path: '/',
                    method: 'GET',
                    agent: false,
                    lookup: createPinnedLookup('127.0.0.1', 4) as unknown as http.RequestOptions['lookup'],
                }, (res) => {
                    const chunks: Buffer[] = [];
                    res.on('data', (c) => chunks.push(c));
                    res.on('end', () => resolveReq(Buffer.concat(chunks).toString('utf8')));
                });
                req.on('error', rejectReq);
                req.end();
            });
            // The Host header keeps the original name (vhost/TLS identity), the socket goes to the pin.
            expect(body).toBe(`host=never-resolves.invalid:${port}`);
        } finally {
            await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
        }
    });

    it('sanitizes and enforces verified bound-PC private IP allowlist while blocking host/loopback/metadata/other private IPs', async () => {
        expect(normalizePrivateRfc1918Ip('192.168.10.42')).toBe('192.168.10.42');
        expect(normalizePrivateRfc1918Ip('::ffff:192.168.10.42')).toBe('192.168.10.42');
        expect(normalizePrivateRfc1918Ip('127.0.0.1')).toBeNull();
        expect(normalizePrivateRfc1918Ip('169.254.169.254')).toBeNull();
        expect(normalizePrivateRfc1918Ip('100.100.100.200')).toBeNull();
        expect(normalizePrivateRfc1918Ip('100.64.0.10')).toBeNull();
        expect(normalizePrivateRfc1918Ip('8.8.8.8')).toBeNull();

        // Defense-in-depth sanitizer strips non-RFC1918 and blocked host/agent IPs
        const allowed = sanitizeAllowedPrivateIps(
            ['192.168.10.42', '192.168.10.2', '127.0.0.1', '169.254.169.254', '8.8.8.8'],
            ['192.168.10.2'],
        );
        expect(allowed ? [...allowed] : []).toEqual(['192.168.10.42']);

        expect(isAllowedPersonalMcpIp('192.168.10.42', allowed)).toBe(true);
        expect(isAllowedPersonalMcpIp('::ffff:192.168.10.42', allowed)).toBe(true);
        expect(isAllowedPersonalMcpIp('8.8.8.8', allowed)).toBe(true);
        expect(isAllowedPersonalMcpIp('192.168.10.2', allowed)).toBe(false);
        expect(isAllowedPersonalMcpIp('192.168.10.99', allowed)).toBe(false);
        expect(isAllowedPersonalMcpIp('127.0.0.1', allowed)).toBe(false);
        expect(isAllowedPersonalMcpIp('169.254.169.254', allowed)).toBe(false);

        const okPin = await resolveAndPinHost('192.168.10.42', {
            isAllowed: (addr) => isAllowedPersonalMcpIp(addr, allowed),
        });
        expect(okPin).toMatchObject({ ok: true, address: '192.168.10.42', family: 4 });

        const blockedPin = await resolveAndPinHost('192.168.10.99', {
            isAllowed: (addr) => isAllowedPersonalMcpIp(addr, allowed),
        });
        expect(blockedPin).toMatchObject({ ok: false, reason: 'blocked_address' });
    });
});
