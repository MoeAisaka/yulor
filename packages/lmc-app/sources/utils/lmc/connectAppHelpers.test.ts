import { describe, expect, it } from 'vitest';
import { connectAppDownloadUrl, detectDesktopOs, formatConnectAppSize, pickConnectApp, resolveSetupMode } from './connectAppHelpers';

const app = { available: true as const, filename: 'YulorConnect-win-x64.exe', path: '/v1/lmc/ssh/connect-app/windows', url: 'http://192.0.2.10:4000/v1/lmc/ssh/connect-app/windows', size: 1, sha256: 'a' };

describe('Yulor Connect helpers', () => {
    it('recognise desktop systems only', () => {
        expect(detectDesktopOs({ userAgentData: { platform: 'macOS' } })).toBe('macos');
        expect(detectDesktopOs({ platform: 'Win32' })).toBe('windows');
        expect(detectDesktopOs({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' })).toBe('linux');
        for (const nav of [undefined, {}, { userAgent: 'Mozilla/5.0 (Linux; Android 16)', platform: 'Linux armv8l' }, { platform: 'MacIntel', maxTouchPoints: 5 }]) expect(detectDesktopOs(nav)).toBeNull();
    });

    it('prefer the app where it can work, and respect a choice', () => {
        const base = { picked: null, app, pairingCode: 'K7M9-P4Q2', loading: false };
        expect(resolveSetupMode(base)).toBe('app');
        expect(resolveSetupMode({ ...base, app: null })).toBe('cli');
        expect(resolveSetupMode({ ...base, pairingCode: undefined })).toBe('cli');
        expect(resolveSetupMode({ ...base, pairingCode: undefined, loading: true })).toBe('app');
        expect(resolveSetupMode({ ...base, picked: 'cli' })).toBe('cli');
        expect(resolveSetupMode({ ...base, picked: 'app', app: null })).toBe('app');
        expect(pickConnectApp('windows', undefined, { windows: app, macos: null, linux: null })).toBe(app);
        expect(pickConnectApp('macos', undefined, null)).toBeNull();
    });

    it('download from where the page reaches the server', () => {
        expect(connectAppDownloadUrl(app, 'https://team.example.com')).toBe('https://team.example.com/v1/lmc/ssh/connect-app/windows');
        expect(connectAppDownloadUrl(app, null)).toBe(app.url);
        for (const path of ['//evil.example/x', 'https://evil.example/x', '/\\evil.example/x', '']) expect(connectAppDownloadUrl({ ...app, path }, 'https://team.example.com'), path).toBe(app.url);
        expect(connectAppDownloadUrl({ path: '', url: 'javascript:alert(1)' }, 'https://team.example.com')).toBeNull();
        expect(connectAppDownloadUrl({ path: '', url: 'nonsense' }, 'nonsense')).toBeNull();
    });

    it('keep sizes short', () => {
        expect([112_640, 16_100, 10, 3_565_158, 0, Number.NaN].map(formatConnectAppSize)).toEqual(['110 KB', '16 KB', '1 KB', '3.4 MB', '', '']);
    });
});
