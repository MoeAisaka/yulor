import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import {
    computeSshPublicKeyFingerprint,
    ensurePersonalLanSsh,
    getPersonalLanSshStatus,
    personalLanSshHandler,
    removePersonalLanDevice,
    renderPersonalSshConfig,
    validateLanSshTarget,
} from './personalLanSsh';

describe('personalLanSsh', () => {
    const tempDirs: string[] = [];

    const makeTempDir = (prefix: string): string => {
        const dir = mkdtempSync(join(os.tmpdir(), prefix));
        tempDirs.push(dir);
        return dir;
    };

    afterEach(() => {
        while (tempDirs.length > 0) {
            rmSync(tempDirs.pop()!, { recursive: true, force: true });
        }
    });

    it('generates dedicated Ed25519 keypair and rendered config under <lmcHomeDir>/lan-ssh idempotently', () => {
        const lmcHome = makeTempDir('lmc-personal-ssh-');
        const first = ensurePersonalLanSsh({ lmcHomeDir: lmcHome });

        expect(first.keyGenerated).toBe(true);
        expect(first.sshDir).toBe(join(lmcHome, 'lan-ssh'));
        expect(first.devicesPath).toBe(join(lmcHome, 'lan-ssh', 'devices.json'));
        expect(first.publicKey).toMatch(/^ssh-ed25519\s+[A-Za-z0-9+/=]+\s+yulor-lan-ssh$/);
        expect(first.fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]+$/);
        expect(computeSshPublicKeyFingerprint(first.publicKey)).toBe(first.fingerprint);
        expect(existsSync(first.privateKeyPath)).toBe(true);

        const cfg = readFileSync(first.configPath, 'utf8');
        expect(cfg).toContain('IdentitiesOnly yes');
        expect(cfg).toContain('IdentityAgent none');
        expect(cfg).toContain('ForwardAgent no');
        expect(cfg).toContain(first.privateKeyPath.replace(/\\/g, '/'));

        const second = ensurePersonalLanSsh({ lmcHomeDir: lmcHome });
        expect(second.keyGenerated).toBe(false);
        expect(second.publicKey).toBe(first.publicKey);
        expect(second.fingerprint).toBe(first.fingerprint);
    });

    it('rejects IPv4/IPv6 loopback, link-local, mapped loopback, and host-local targets', async () => {
        const ownIps = new Set(['127.0.0.1', '::1', '192.0.2.50', '198.51.100.12']);
        for (const badHost of [
            'localhost',
            'sub.localhost',
            '127.0.0.1',
            '127.0.1.1',
            '::1',
            '0::1',
            '::0:1',
            '::ffff:7f00:1',
            '::127.0.0.1',
            '::ffff:192.0.2.50',
            'fe80::1',
            '0.0.0.0',
            '169.254.1.2',
            '192.0.2.50',
            'my-host',
            'my-host.local',
        ]) {
            const res = await validateLanSshTarget({
                alias: 'my-pc',
                host: badHost,
                username: 'alice',
                hostOwnIps: ownIps,
                hostName: 'my-host',
                skipDnsCheck: true,
            });
            expect(res.ok, `expected ${badHost} to be rejected`).toBe(false);
        }

        const okRes = await validateLanSshTarget({
            alias: 'work-pc',
            host: '192.0.2.99',
            port: 2222,
            username: 'alice',
            os: 'windows',
            hostOwnIps: ownIps,
            hostName: 'my-host',
            skipDnsCheck: true,
        });
        expect(okRes).toEqual({
            ok: true,
            alias: 'work-pc',
            host: '192.0.2.99',
            resolvedIp: '192.0.2.99',
            port: 2222,
            username: 'alice',
            os: 'windows',
        });
    });

    it('reads status, removes saved devices, re-renders config, and validates handler payloads', async () => {
        const lmcHome = makeTempDir('lmc-personal-ssh-rpc-');
        const sshDir = join(lmcHome, 'lan-ssh');
        mkdirSync(sshDir, { recursive: true });
        writeFileSync(
            join(sshDir, 'devices.json'),
            JSON.stringify({
                schemaVersion: 1,
                devices: [
                    {
                        alias: 'office-win',
                        host: '192.0.2.42',
                        port: 22,
                        username: 'dev',
                        os: 'windows',
                        verifiedAt: '2026-12-04T00:00:00.000Z',
                        lastTestStatus: 'ok',
                    },
                ],
            }),
        );

        const status = getPersonalLanSshStatus({ lmcHomeDir: lmcHome });
        expect(status.devices).toHaveLength(1);
        expect(status.devices[0].alias).toBe('office-win');
        expect(readFileSync(status.sshConfigPath, 'utf8')).toContain('Host office-win');

        const handler = personalLanSshHandler(lmcHome);
        const rpcStatus = await handler({ action: 'status' }) as any;
        expect(rpcStatus.publicKey).toBe(status.publicKey);
        expect(rpcStatus.devices).toHaveLength(1);

        const missing = removePersonalLanDevice({ lmcHomeDir: lmcHome, alias: 'nonexistent' });
        expect(missing.removed).toBe(false);

        const removed = await handler({ action: 'remove', alias: 'office-win' }) as any;
        expect(removed.removed).toBe(true);
        expect(removed.devices).toEqual([]);
        expect(readFileSync(status.sshConfigPath, 'utf8')).not.toContain('Host office-win');

        await expect(handler({ action: 'test-and-save', alias: 'only-alias' })).rejects.toThrow('Invalid LAN SSH test payload');
        await expect(handler({ action: 'remove' })).rejects.toThrow('Invalid LAN SSH remove payload');
        await expect(handler({ action: 'unknown' })).rejects.toThrow('Unsupported personal SSH action');

        const rendered = renderPersonalSshConfig({
            privateKeyPath: '/tmp/key',
            knownHostsPath: '/tmp/known_hosts',
            devices: [],
        });
        expect(rendered).toContain('StrictHostKeyChecking accept-new');
    });
});
