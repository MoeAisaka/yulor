import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    getFirstRunSetupStatus,
    getOrCreateSetupToken,
    isLoopbackOrigin,
    markFirstRunSetupCompleted,
    resetFirstRunSetupStateForTest,
    verifyFirstRunSetupToken,
} from './firstRunSetup';

describe('firstRunSetup', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        resetFirstRunSetupStateForTest();
    });

    it('detects loopback origins accurately', () => {
        expect(isLoopbackOrigin('http://127.0.0.1:4193')).toBe(true);
        expect(isLoopbackOrigin('http://localhost:4193')).toBe(true);
        expect(isLoopbackOrigin('http://[::1]:4193')).toBe(true);
        expect(isLoopbackOrigin('https://yulor.example.com')).toBe(false);
    });

    it('requires no token on loopback unless LMC_SETUP_TOKEN is explicitly configured', async () => {
        vi.stubEnv('LMC_SETUP_TOKEN', '');
        const status = await getFirstRunSetupStatus('http://localhost:4193', async () => 0);
        expect(status).toEqual({ needsSetup: true, tokenRequired: false });
        expect(verifyFirstRunSetupToken('http://localhost:4193', undefined)).toBe(true);

        vi.stubEnv('LMC_SETUP_TOKEN', 'explicit-token-1234');
        const withEnv = await getFirstRunSetupStatus('http://localhost:4193', async () => 0);
        expect(withEnv).toEqual({ needsSetup: true, tokenRequired: true });
        expect(verifyFirstRunSetupToken('http://localhost:4193', 'wrong')).toBe(false);
        expect(verifyFirstRunSetupToken('http://localhost:4193', 'explicit-token-1234')).toBe(true);
    });

    it('generates and enforces a one-time setup token on public HTTPS origins', async () => {
        vi.stubEnv('LMC_SETUP_TOKEN', '');
        const origin = 'https://yulor.example.com';
        const status = await getFirstRunSetupStatus(origin, async () => 0);
        expect(status).toEqual({ needsSetup: true, tokenRequired: true });

        const token = getOrCreateSetupToken(origin);
        expect(token).toMatch(/^[a-f0-9]{32}$/);
        expect(getOrCreateSetupToken(origin)).toBe(token);
        expect(verifyFirstRunSetupToken(origin, undefined)).toBe(false);
        expect(verifyFirstRunSetupToken(origin, '0'.repeat(32))).toBe(false);
        expect(verifyFirstRunSetupToken(origin, token!)).toBe(true);

        markFirstRunSetupCompleted();
        const after = await getFirstRunSetupStatus(origin, async () => 0);
        expect(after).toEqual({ needsSetup: false, tokenRequired: false });
        expect(getOrCreateSetupToken(origin)).toBeNull();
    });

    it('immediately locks setup once at least one account exists', async () => {
        const status = await getFirstRunSetupStatus('https://yulor.example.com', async () => 1);
        expect(status).toEqual({ needsSetup: false, tokenRequired: false });
        const subsequent = await getFirstRunSetupStatus('https://yulor.example.com', async () => 0);
        expect(subsequent).toEqual({ needsSetup: false, tokenRequired: false });
    });
});
