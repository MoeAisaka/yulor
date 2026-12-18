import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
    classifyIpAddress,
    createPinnedLookup,
    isRestrictedInternalIp,
    isStrictlyPublicIp,
    resolveAndPinHost,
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
});
