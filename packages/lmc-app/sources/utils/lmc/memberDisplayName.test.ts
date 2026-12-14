import { describe, expect, it } from 'vitest';
import { formatMemberUsernameWithNote } from './memberDisplayName';

describe('formatMemberUsernameWithNote', () => {
    it('leads with adminNote, using full-width parentheses for CJK notes and ASCII parentheses for Latin notes', () => {
        expect(formatMemberUsernameWithNote('maotiezhu', '小铁')).toBe('小铁（maotiezhu）');
        expect(formatMemberUsernameWithNote('maotiezhu', 'Alex')).toBe('Alex (maotiezhu)');
        expect(formatMemberUsernameWithNote('maotiezhu', 'Alex', '', true)).toBe('Alex（maotiezhu）');
        expect(formatMemberUsernameWithNote('maotiezhu', '小铁', '', false)).toBe('小铁 (maotiezhu)');
    });

    it('trims whitespace, falls back when username is null, and omits redundant or empty notes', () => {
        expect(formatMemberUsernameWithNote('maotiezhu', '  小铁  ')).toBe('小铁（maotiezhu）');
        expect(formatMemberUsernameWithNote('maotiezhu', '   ')).toBe('maotiezhu');
        expect(formatMemberUsernameWithNote('maotiezhu', null)).toBe('maotiezhu');
        expect(formatMemberUsernameWithNote('maotiezhu', 'maotiezhu')).toBe('maotiezhu');
        expect(formatMemberUsernameWithNote(null, '小铁', 'acc-1')).toBe('小铁（acc-1）');
    });
});
