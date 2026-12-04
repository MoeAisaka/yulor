import { describe, expect, it } from 'vitest';
import { buildLanSshSetupScript } from './lanSshScript';

describe('buildLanSshSetupScript', () => {
    const sampleKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMockTestKeyBlob1234567890 yulor-alice';

    it('builds Windows PowerShell script supporting both admin and standard authorized_keys with icacls', () => {
        const script = buildLanSshSetupScript(sampleKey, 'windows');
        expect(script).toContain('OpenSSH.Server~~~~0.0.1.0');
        expect(script).toContain('administrators_authorized_keys');
        expect(script).toContain('icacls.exe');
        expect(script).toContain(sampleKey);
        expect(script).toContain('$env:USERNAME');
    });

    it('builds macOS and Linux scripts with strict permissions and rejects dirty/injected keys', () => {
        const macScript = buildLanSshSetupScript(sampleKey, 'macos');
        const linuxScript = buildLanSshSetupScript(sampleKey, 'linux');
        expect(macScript).toContain('chmod 700 ~/.ssh');
        expect(macScript).toContain('chmod 600 ~/.ssh/authorized_keys');
        expect(macScript.split('\n')[0]).toBe(`PUBKEY='${sampleKey}'`);
        expect(linuxScript).toContain('hostname -I');

        const dirtyKey = `${sampleKey}'\nrm -rf /`;
        expect(buildLanSshSetupScript(dirtyKey, 'macos')).toBe('');
        expect(buildLanSshSetupScript(dirtyKey, 'linux')).toBe('');
        expect(buildLanSshSetupScript(dirtyKey, 'windows')).toBe('');
    });

    it('returns empty string when public key is blank', () => {
        expect(buildLanSshSetupScript('   ', 'windows')).toBe('');
    });
});
