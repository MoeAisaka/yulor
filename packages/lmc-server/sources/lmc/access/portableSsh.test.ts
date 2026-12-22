import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    isPortableSshHostRole,
    machineRoleStore,
    resolveEffectiveMachineRole,
} from './machineRoles';
import { LATEST_PORTABLE_COMPANION_VERSION, portableSshStore, resolvePortableSshTier } from './portableSsh';

const SAMPLE_PRIVATE_KEY = [
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW',
    'QyNTUxOQAAACBtestKeyMaterialForUnitTestingOnly1234567890ABCDEF',
    '-----END OPENSSH PRIVATE KEY-----',
].join('\n');

const SAMPLE_PUBLIC_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIG1vY2tQdWJsaWNLZXlNYXRlcmlhbEZvclRlc3QxMjM0 lmc-member@host';

describe('machineRoles & portableSsh stores', () => {
    let dir: string;
    const prevDataDir = process.env.DATA_DIR;
    const prevMasterKey = process.env.LMC_MASTER_KEY;

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'lmc-portable-ssh-'));
        process.env.DATA_DIR = dir;
        process.env.LMC_MASTER_KEY = 'a'.repeat(64);
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        if (prevMasterKey === undefined) delete process.env.LMC_MASTER_KEY;
        else process.env.LMC_MASTER_KEY = prevMasterKey;
        rmSync(dir, { recursive: true, force: true });
    });

    it('persists machine device roles and resolves sensible defaults for existing shared vs personal hosts', () => {
        expect(machineRoleStore.getExplicitRole('machine-1')).toBeNull();
        expect(resolveEffectiveMachineRole(null, false)).toBe('personal');
        expect(resolveEffectiveMachineRole(null, true)).toBe('shared');

        expect(machineRoleStore.setRole('machine-1', 'work', 'admin-1')).toBe('work');
        expect(machineRoleStore.setRole('machine-2', 'shared', 'admin-1')).toBe('shared');
        expect(machineRoleStore.setRole('machine-3', 'personal', 'admin-1')).toBe('personal');

        expect(machineRoleStore.getAllExplicitRoles()).toEqual({
            'machine-1': 'work',
            'machine-2': 'shared',
            'machine-3': 'personal',
        });
        expect(isPortableSshHostRole('work')).toBe(true);
        expect(isPortableSshHostRole('shared')).toBe(true);
        expect(isPortableSshHostRole('personal')).toBe(false);
    });

    it('seals private keys and Companion tokens at rest while sanitizing client reads and tracking synced hosts', () => {
        const token = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
        const saved = portableSshStore.saveProfileSnapshot(
            'acct-member-1',
            {
                privateKeyPem: SAMPLE_PRIVATE_KEY,
                publicKey: SAMPLE_PUBLIC_KEY,
                fingerprint: 'SHA256:testfp',
                devices: [
                    {
                        alias: 'office-pc',
                        host: '192.168.1.88',
                        port: 22,
                        username: 'alice',
                        os: 'windows',
                        verifiedAt: '2026-12-08T03:00:00.000Z',
                        lastTestStatus: 'ok',
                        companion: {
                            installed: true,
                            version: '1.1.1',
                            port: 49210,
                            transport: 'ssh_tunnel',
                            authToken: token,
                            installedAt: '2026-12-08T03:00:00.000Z',
                            desktopAvailable: true,
                            browserAvailable: true,
                            policy: {
                                preset: 'custom',
                                allowExec: true,
                                execMode: 'argv-allowlist',
                                allowedExecBinaries: ['FFMPEG.exe', 'pandoc', 'ffmpeg', '../bad'],
                                blockDangerousCommands: false,
                                allowFsWrite: true,
                                allowDesktop: false,
                                allowClipboard: true,
                                allowBrowser: true,
                                auditLog: true,
                                allowedRoots: ['D:\\Work'],
                                customDenyPatterns: ['git push --force'],
                                customAllowPatterns: ['curl https://internal.local/health'],
                                allowedLocalPorts: [4224, 8000, 80, 4224],
                                defaultWorkspaces: ['D:\\Work\\app', 'D:\\Work\\app'],
                            },
                            policyLocked: false,
                            auditLogPath: 'C:\\Users\\alice\\.yulor-companion\\audit.jsonl',
                        },
                    },
                ],
            },
            'host-work-1',
        );

        expect(saved.version).toBe(1);
        expect(saved.syncedHostVersions['host-work-1']).toBe(1);

        // Disk file must never contain plaintext private key or Companion authToken
        const diskText = readFileSync(join(dir, 'lmc-portable-ssh.json'), 'utf8');
        expect(diskText).not.toContain('BEGIN OPENSSH PRIVATE KEY');
        expect(diskText).not.toContain(token);

        // Sanitized view omits private key and Companion authToken
        const safe = portableSshStore.getSanitizedProfile('acct-member-1');
        expect(safe).not.toBeNull();
        expect(safe?.publicKey).toBe(SAMPLE_PUBLIC_KEY);
        expect(safe?.syncedHostIds).toEqual(['host-work-1']);
        expect(safe?.devices[0]?.alias).toBe('office-pc');
        expect((safe?.devices[0]?.companion as Record<string, unknown> | undefined)?.authToken).toBeUndefined();
        expect(safe?.devices[0]?.companion?.policy).toEqual({
            preset: 'custom',
            allowExec: true,
            execMode: 'argv-allowlist',
            allowedExecBinaries: ['ffmpeg', 'pandoc'],
            blockDangerousCommands: false,
            allowFsWrite: true,
            allowDesktop: false,
            allowClipboard: true,
            allowBrowser: true,
            showVisualOverlay: true,
            auditLog: true,
            allowedRoots: ['D:\\Work'],
            customDenyPatterns: ['git push --force'],
            customAllowPatterns: ['curl https://internal.local/health'],
            allowedLocalPorts: [4224, 8000],
            defaultWorkspaces: ['D:\\Work\\app'],
        });
        expect(safe?.devices[0]?.companion?.policyLocked).toBe(false);
        expect(safe?.devices[0]?.companion?.auditLogPath).toBe('C:\\Users\\alice\\.yulor-companion\\audit.jsonl');

        // Full profile roundtrips intact for E2E-encrypted machine RPC sync
        const full = portableSshStore.getProfile('acct-member-1');
        expect(full?.privateKeyPem.trim()).toBe(SAMPLE_PRIVATE_KEY);
        expect(full?.devices[0]?.companion?.authToken).toBe(token);
        expect(full?.devices[0]?.companion?.policy?.preset).toBe('custom');
        expect(full?.devices[0]?.companion?.policy?.allowDesktop).toBe(false);

        // Mark second host synced and verify version bump invalidates stale sync markers
        portableSshStore.markHostSynced('acct-member-1', 'host-shared-2', 1);
        expect(portableSshStore.getSanitizedProfile('acct-member-1')?.syncedHostIds.sort()).toEqual([
            'host-shared-2',
            'host-work-1',
        ]);

        const updated = portableSshStore.saveProfileSnapshot(
            'acct-member-1',
            {
                privateKeyPem: SAMPLE_PRIVATE_KEY,
                publicKey: SAMPLE_PUBLIC_KEY,
                fingerprint: 'SHA256:testfp',
                devices: [
                    ...saved.devices,
                    {
                        alias: 'home-mac',
                        host: '192.168.1.25',
                        port: 22,
                        username: 'alice',
                        os: 'macos',
                    },
                ],
            },
            'host-shared-2',
        );
        expect(updated.version).toBe(2);
        expect(portableSshStore.getSanitizedProfile('acct-member-1')?.syncedHostIds).toEqual(['host-shared-2']);
    });

    it('summarizes member Yulor tiers without decrypting secrets and requires all bound PCs to have Companion for pro', () => {
        const token = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
        // Partial Companion coverage (1 of 2 PCs) -> stays plus
        portableSshStore.saveProfileSnapshot(
            'acct-partial',
            {
                privateKeyPem: SAMPLE_PRIVATE_KEY,
                publicKey: SAMPLE_PUBLIC_KEY,
                fingerprint: 'SHA256:fp-partial',
                devices: [
                    { alias: 'pc-1', host: '192.168.1.10', port: 22, username: 'alice', os: 'windows' },
                    {
                        alias: 'pc-2',
                        host: '192.168.1.11',
                        port: 22,
                        username: 'alice',
                        os: 'macos',
                        companion: {
                            installed: true,
                            version: LATEST_PORTABLE_COMPANION_VERSION,
                            port: 49210,
                            authToken: token,
                            installedAt: '2026-12-15T00:00:00.000Z',
                        },
                    },
                ],
            },
            'host-1',
        );
        // Full Companion coverage (2 of 2 PCs, 1 outdated) -> pro with outdated count
        portableSshStore.saveProfileSnapshot(
            'acct-pro',
            {
                privateKeyPem: SAMPLE_PRIVATE_KEY,
                publicKey: SAMPLE_PUBLIC_KEY,
                fingerprint: 'SHA256:fp-pro',
                devices: [
                    {
                        alias: 'pc-a',
                        host: '192.168.1.12',
                        port: 22,
                        username: 'bob',
                        os: 'windows',
                        companion: {
                            installed: true,
                            version: LATEST_PORTABLE_COMPANION_VERSION,
                            port: 49211,
                            authToken: token,
                            installedAt: '2026-12-15T00:00:00.000Z',
                        },
                    },
                    {
                        alias: 'pc-b',
                        host: '192.168.1.13',
                        port: 22,
                        username: 'bob',
                        os: 'linux',
                        companion: {
                            installed: true,
                            version: '1.3.9',
                            port: 49212,
                            authToken: token,
                            installedAt: '2026-12-15T00:00:00.000Z',
                        },
                    },
                ],
            },
            'host-1',
        );

        // Even without LMC_MASTER_KEY, summarizeTiers must succeed (zero secret decryption)
        delete process.env.LMC_MASTER_KEY;
        const tiers = portableSshStore.summarizeTiers(['acct-basic', 'acct-partial', 'acct-pro', '__proto__']);
        expect(tiers['acct-basic']).toEqual({
            tier: 'basic',
            boundDeviceCount: 0,
            companionDeviceCount: 0,
            outdatedCompanionCount: 0,
        });
        expect(tiers['acct-partial']).toEqual({
            tier: 'plus',
            boundDeviceCount: 2,
            companionDeviceCount: 1,
            outdatedCompanionCount: 0,
        });
        expect(tiers['acct-pro']).toEqual({
            tier: 'pro',
            boundDeviceCount: 2,
            companionDeviceCount: 2,
            outdatedCompanionCount: 1,
        });
        expect(tiers['__proto__']).toEqual(resolvePortableSshTier(null));
    });
});
