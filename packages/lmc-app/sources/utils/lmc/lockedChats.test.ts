import { describe, expect, it } from 'vitest';
import {
    hashLockPin,
    isSessionLocked,
    isValidLockPin,
    sha256Hex,
    toggleLockedSessionId,
    verifyLockPin,
} from './lockedChats';

describe('lockedChats crypto and helpers', () => {
    it('matches standard SHA-256 test vector', () => {
        expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    });

    it('validates 4-6 digit PINs only', () => {
        expect(isValidLockPin('123')).toBe(false);
        expect(isValidLockPin('1234')).toBe(true);
        expect(isValidLockPin('123456')).toBe(true);
        expect(isValidLockPin('1234567')).toBe(false);
        expect(isValidLockPin('12ab')).toBe(false);
    });

    it('hashes PIN with salt (never plaintext) and verifies correctly', () => {
        const hash = hashLockPin('2580', 'deadbeef');
        expect(hash.startsWith('sha256:v1:deadbeef:')).toBe(true);
        expect(hash).not.toContain('2580');
        expect(verifyLockPin('2580', hash)).toBe(true);
        expect(verifyLockPin('2581', hash)).toBe(false);
        expect(verifyLockPin('2580', null)).toBe(false);
    });

    it('toggles locked session membership immutably', () => {
        const added = toggleLockedSessionId(['s1'], 's2');
        expect(added).toEqual(['s1', 's2']);
        expect(isSessionLocked('s2', added)).toBe(true);
        const removed = toggleLockedSessionId(added, 's1');
        expect(removed).toEqual(['s2']);
    });
});
