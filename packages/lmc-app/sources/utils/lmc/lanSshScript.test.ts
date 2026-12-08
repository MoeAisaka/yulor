import { describe, expect, it } from 'vitest';
import {
    buildLanSshSetupScript,
    buildLanSshStrictTunnelLockScript,
    buildLanSshUnlockTunnelScript,
    buildLanSshWindowsCmdCommand,
} from './lanSshScript';

describe('buildLanSshSetupScript', () => {
    const sampleKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMockTestKeyBlob1234567890 yulor-alice';

    it('builds Windows PowerShell script supporting missing sshd WSUS/winget fallback, admin/standard keys, and locale-safe icacls SIDs', () => {
        const script = buildLanSshSetupScript(sampleKey, 'windows');
        expect(script).toContain('OpenSSH.Server~~~~0.0.1.0');
        expect(script).toContain('Microsoft.OpenSSH.Beta');
        expect(script).toContain('Win32-OpenSSH/releases');
        expect(script).toContain('administrators_authorized_keys');
        expect(script).toContain('icacls.exe');
        expect(script).toContain('*S-1-5-32-544:F');
        expect(script).toContain('*S-1-5-18:F');
        expect(script).toContain(sampleKey);
        expect(script).toContain('$env:USERNAME');
        // Keep encoded CMD one-liner well inside Windows cmd.exe 8191-char limit
        expect(buildLanSshWindowsCmdCommand(sampleKey).length).toBeLessThan(7000);
    });

    it('wraps Windows script into a CMD/PowerShell-safe single-line EncodedCommand', () => {
        const cmd = buildLanSshWindowsCmdCommand(sampleKey);
        expect(cmd.startsWith('powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand ')).toBe(true);
        const b64 = cmd.slice(cmd.lastIndexOf(' ') + 1);
        const decoded = Buffer.from(b64, 'base64').toString('utf16le');
        expect(decoded).toBe(buildLanSshSetupScript(sampleKey, 'windows'));
        expect(buildLanSshWindowsCmdCommand('   ')).toBe('');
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

    it('builds strict SSH tunnel lock & unlock scripts for Windows, macOS, and Linux and rejects invalid ports/keys', () => {
        const winLock = buildLanSshStrictTunnelLockScript(sampleKey, 'windows', 39240);
        expect(winLock).toContain('restrict,port-forwarding,permitopen="127.0.0.1:39240"');
        expect(winLock).toContain('administrators_authorized_keys');
        expect(winLock).toContain('icacls.exe');

        const macLock = buildLanSshStrictTunnelLockScript(sampleKey, 'macos', 39240);
        expect(macLock).toContain('restrict,port-forwarding,permitopen="127.0.0.1:39240"');
        expect(macLock).toContain('chmod 600 "$TMP"');

        const winUnlock = buildLanSshUnlockTunnelScript(sampleKey, 'windows');
        expect(winUnlock).toContain(`$pubKey = '${sampleKey}'`);
        expect(winUnlock).not.toContain('permitopen=');

        const linuxUnlock = buildLanSshUnlockTunnelScript(sampleKey, 'linux');
        expect(linuxUnlock).toContain(`PUBKEY='${sampleKey}'`);

        expect(buildLanSshStrictTunnelLockScript(sampleKey, 'macos', 80)).toBe('');
        expect(buildLanSshStrictTunnelLockScript(`${sampleKey}'\nid`, 'macos', 39240)).toBe('');
        expect(buildLanSshUnlockTunnelScript('   ', 'linux')).toBe('');
    });
});
