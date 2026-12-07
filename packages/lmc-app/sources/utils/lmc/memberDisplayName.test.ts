import { describe, expect, it } from 'vitest';
import { formatMemberUsernameWithNote } from './memberDisplayName';

describe('formatMemberUsernameWithNote', () => {
    it('appends adminNote in full-width parentheses for CJK notes and ASCII parentheses for Latin notes', () => {
        expect(formatMemberUsernameWithNote('maotiezhu', '小铁')).toBe('maotiezhu（小铁）');
        expect(formatMemberUsernameWithNote('maotiezhu', 'Alex')).toBe('maotiezhu (Alex)');
        expect(formatMemberUsernameWithNote('maotiezhu', 'Alex', '', true)).toBe('maotiezhu（Alex）');
        expect(formatMemberUsernameWithNote('maotiezhu', '小铁', '', false)).toBe('maotiezhu (小铁)');
    });

    it('trims whitespace, falls back when username is null, and omits redundant or empty notes', () => {
        expect(formatMemberUsernameWithNote('maotiezhu', '  小铁  ')).toBe('maotiezhu（小铁）');
        expect(formatMemberUsernameWithNote('maotiezhu', '   ')).toBe('maotiezhu');
        expect(formatMemberUsernameWithNote('maotiezhu', null)).toBe('maotiezhu');
        expect(formatMemberUsernameWithNote('maotiezhu', 'maotiezhu')).toBe('maotiezhu');
        expect(formatMemberUsernameWithNote(null, '小铁', 'acc-1')).toBe('acc-1（小铁）');
    });
});
