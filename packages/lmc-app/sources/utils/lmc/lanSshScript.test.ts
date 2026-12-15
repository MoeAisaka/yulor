import { describe, expect, it } from 'vitest';
import { buildLanSshSetupScript, buildLanSshWindowsCmdCommand } from './lanSshScript';

const VALID_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleValidPublicKeyMaterial1234567890 user@yulor';

describe('lanSshScript', () => {
    it('places local SHA-256-verified MSI and winget ahead of slow Windows Update Add-WindowsCapability', () => {
        const sha = 'b'.repeat(64);
        const script = buildLanSshSetupScript(VALID_KEY, 'windows', {
            localMsi: {
                url: 'https://yulor.example.com/v1/lmc/ssh/assets/openssh-win64.msi',
                sha256: sha,
            },
        });
        const instIdx = script.indexOf('install-sshd.ps1');
        const msiIdx = script.indexOf('/v1/lmc/ssh/assets/openssh-win64.msi');
        const hashIdx = script.indexOf('Get-FileHash');
        const wingetIdx = script.indexOf('winget install');
        const wuIdx = script.indexOf('Add-WindowsCapability');
        expect(instIdx).toBeGreaterThan(0);
        expect(msiIdx).toBeGreaterThan(instIdx);
        expect(hashIdx).toBeGreaterThan(msiIdx);
        expect(script).toContain(sha);
        expect(wingetIdx).toBeGreaterThan(hashIdx);
        expect(wuIdx).toBeGreaterThan(wingetIdx);
    });

    it('rejects malformed MSI URLs or checksums and still keeps winget ahead of Windows Update', () => {
        const script = buildLanSshSetupScript(VALID_KEY, 'windows', {
            localMsi: {
                url: "https://yulor.example.com/'; calc.exe",
                sha256: 'not-a-sha',
            },
        });
        expect(script).not.toContain('calc.exe');
        expect(script).not.toContain('Get-FileHash');
        expect(script.indexOf('winget install')).toBeLessThan(script.indexOf('Add-WindowsCapability'));

        const cmd = buildLanSshWindowsCmdCommand(VALID_KEY);
        expect(cmd).toMatch(/^powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand [A-Za-z0-9+/=]+$/);
    });
});
