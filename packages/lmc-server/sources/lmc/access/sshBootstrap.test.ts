import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    buildShortBootstrapCommands,
    clearLocalWinNodeZipCacheForTests,
    clearLocalWinOpenSshMsiCacheForTests,
    renderLanSshBootstrapScript,
    resolveLanAssetOrigin,
    resolveLocalWinNodeZip,
    resolveLocalWinOpenSshMsi,
    SshSetupTicketStore,
} from './sshBootstrap';

const tempDirs: string[] = [];
const TEST_PUBKEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleValidPublicKeyMaterial1234567890 user@yulor';

afterEach(() => {
    clearLocalWinOpenSshMsiCacheForTests();
    clearLocalWinNodeZipCacheForTests();
    while (tempDirs.length > 0) {
        const d = tempDirs.pop()!;
        try { rmSync(d, { recursive: true, force: true }); } catch {}
    }
});

describe('sshBootstrap', () => {
    it('validates OLE/MSI magic header, size bounds, non-symlink rule, and caches SHA-256 for local OpenSSH MSI', () => {
        const root = mkdtempSync(join(os.tmpdir(), 'yulor-msi-test-'));
        tempDirs.push(root);
        const msiPath = join(root, 'OpenSSH-Win64.msi');

        // Missing file -> null
        expect(resolveLocalWinOpenSshMsi({ LMC_WIN_OPENSSH_MSI_PATH: msiPath })).toBeNull();

        // Wrong magic header -> null
        writeFileSync(msiPath, Buffer.concat([Buffer.from('NOPE'), Buffer.alloc(128 * 1024, 0x41)]));
        expect(resolveLocalWinOpenSshMsi({ LMC_WIN_OPENSSH_MSI_PATH: msiPath })).toBeNull();

        // Valid OLE/MSI magic + valid size -> returns SHA-256
        const validBuf = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.alloc(128 * 1024, 0x42)]);
        writeFileSync(msiPath, validBuf);
        const info = resolveLocalWinOpenSshMsi({ LMC_WIN_OPENSSH_MSI_PATH: msiPath });
        expect(info).not.toBeNull();
        expect(info!.sha256).toMatch(/^[a-f0-9]{64}$/);
        expect(info!.size).toBe(validBuf.length);

        // Symlinked MSI -> rejected fail-closed
        const linkPath = join(root, 'linked.msi');
        symlinkSync(msiPath, linkPath);
        clearLocalWinOpenSshMsiCacheForTests();
        expect(resolveLocalWinOpenSshMsi({ LMC_WIN_OPENSSH_MSI_PATH: linkPath })).toBeNull();
    });

    it('creates bounded setup tickets, rejects injected keys/origins, and sanitizes auto-report payloads preferring private LAN IPv4', () => {
        const store = new SshSetupTicketStore();
        expect(() => store.create({
            userId: 'u1',
            publicKey: `${TEST_PUBKEY}'; Start-Process calc`,
            targetOs: 'windows',
            origin: 'https://yulor.example.com',
        })).toThrow('invalid_ssh_public_key');

        expect(() => store.create({
            userId: 'u1',
            publicKey: TEST_PUBKEY,
            targetOs: 'windows',
            origin: "https://yulor.example.com/'bad",
        })).toThrow('invalid_bootstrap_origin');

        const ticket = store.create({
            userId: 'u1',
            publicKey: TEST_PUBKEY,
            targetOs: 'windows',
            origin: 'https://yulor.example.com',
            now: 1_000_000,
        });
        const cmds = buildShortBootstrapCommands(ticket);
        expect(cmds.oneLiner).toBe(`irm 'https://yulor.example.com/v1/lmc/ssh/setup/${ticket.token}.ps1' | iex`);
        expect(cmds.cmdOneLiner).toContain("irm 'https://yulor.example.com/v1/lmc/ssh/setup/");

        // Rejects loopback/APIPA-only IP lists
        expect(store.recordReport(ticket.token, {
            username: 'alice',
            ips: ['127.0.0.1', '169.254.1.2'],
            os: 'windows',
        }, 1_001_000)).toBeNull();

        // Prefers RFC1918 private LAN IPv4 over public/IPv6
        const report = store.recordReport(ticket.token, {
            username: 'alice',
            hostname: 'ALICE-PC',
            ips: ['2001:db8::1', '198.51.100.5', '192.168.0.88', '127.0.0.1'],
            os: 'windows',
        }, 1_002_000);
        expect(report).toMatchObject({
            username: 'alice',
            hostname: 'ALICE-PC',
            ips: ['192.168.0.88', '198.51.100.5', '2001:db8::1'],
            os: 'windows',
        });

        // Expired ticket returns null
        expect(store.get(ticket.token, 1_000_000 + 20 * 60_000)).toBeNull();
    });

    it('renders Windows bootstrap script with local SHA-256-pinned MSI priority ahead of winget and Windows Update', () => {
        const store = new SshSetupTicketStore();
        const ticket = store.create({
            userId: 'u1',
            publicKey: TEST_PUBKEY,
            targetOs: 'windows',
            origin: 'https://yulor.example.com',
        });
        const fakeSha = 'a'.repeat(64);
        const script = renderLanSshBootstrapScript(ticket, {
            filePath: '/srv/data/assets/OpenSSH-Win64.msi',
            size: 6_800_000,
            mtimeMs: 1,
            sha256: fakeSha,
        });
        const msiIdx = script.indexOf('/v1/lmc/ssh/assets/openssh-win64.msi');
        const shaIdx = script.indexOf(fakeSha);
        const wingetIdx = script.indexOf('winget install');
        const wuIdx = script.indexOf('Add-WindowsCapability');
        expect(msiIdx).toBeGreaterThan(0);
        expect(shaIdx).toBeGreaterThan(msiIdx);
        expect(wingetIdx).toBeGreaterThan(shaIdx);
        expect(wuIdx).toBeGreaterThan(wingetIdx);
        expect(script).toContain(`/v1/lmc/ssh/setup/${ticket.token}/report`);
    });

    it('validates PK ZIP magic header, size bounds, non-symlink rule, and LAN asset origin override for local Node.js ZIP', () => {
        const root = mkdtempSync(join(os.tmpdir(), 'yulor-nodezip-test-'));
        tempDirs.push(root);
        const zipPath = join(root, 'node-win-x64.zip');

        // Missing -> null
        expect(resolveLocalWinNodeZip({ LMC_WIN_NODE_ZIP_PATH: zipPath })).toBeNull();

        // Wrong magic -> null
        writeFileSync(zipPath, Buffer.concat([Buffer.from('NOPE'), Buffer.alloc(1024 * 1024 + 16, 0x41)]));
        expect(resolveLocalWinNodeZip({ LMC_WIN_NODE_ZIP_PATH: zipPath })).toBeNull();

        // Too small (< 1 MB) -> null
        writeFileSync(zipPath, Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(1024, 0x42)]));
        expect(resolveLocalWinNodeZip({ LMC_WIN_NODE_ZIP_PATH: zipPath })).toBeNull();

        // Valid PK ZIP magic + valid size -> returns SHA-256
        const validBuf = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(1024 * 1024 + 64, 0x43)]);
        writeFileSync(zipPath, validBuf);
        const info = resolveLocalWinNodeZip({ LMC_WIN_NODE_ZIP_PATH: zipPath });
        expect(info).not.toBeNull();
        expect(info!.sha256).toMatch(/^[a-f0-9]{64}$/);
        expect(info!.size).toBe(validBuf.length);

        // Symlink -> rejected fail-closed
        const linkPath = join(root, 'linked.zip');
        symlinkSync(zipPath, linkPath);
        clearLocalWinNodeZipCacheForTests();
        expect(resolveLocalWinNodeZip({ LMC_WIN_NODE_ZIP_PATH: linkPath })).toBeNull();

        // LAN asset origin override honors valid origin and ignores injected origin
        expect(resolveLanAssetOrigin('https://yulor.example.com', { LMC_LAN_ASSET_ORIGIN: 'http://lan-cache.example.local:4193/' }))
            .toBe('http://lan-cache.example.local:4193');
        expect(resolveLanAssetOrigin('https://yulor.example.com', { LMC_LAN_ASSET_ORIGIN: "https://bad/'inject" }))
            .toBe('https://yulor.example.com');
    });
});
