import { describe, expect, it } from 'vitest';
import { formatMemberUsernameWithNote } from './memberDisplayName';

describe('formatMemberUsernameWithNote', () => {
    it('leads with adminNote, using full-width parentheses for CJK notes and ASCII parentheses for Latin notes', () => {
        expect(formatMemberUsernameWithNote('linmo', '林默')).toBe('林默（linmo）');
        expect(formatMemberUsernameWithNote('linmo', 'Alex')).toBe('Alex (linmo)');
        expect(formatMemberUsernameWithNote('linmo', 'Alex', '', true)).toBe('Alex（linmo）');
        expect(formatMemberUsernameWithNote('linmo', '林默', '', false)).toBe('林默 (linmo)');
    });

    it('trims whitespace, falls back when username is null, and omits redundant or empty notes', () => {
        expect(formatMemberUsernameWithNote('linmo', '  林默  ')).toBe('林默（linmo）');
        expect(formatMemberUsernameWithNote('linmo', '   ')).toBe('linmo');
        expect(formatMemberUsernameWithNote('linmo', null)).toBe('linmo');
        expect(formatMemberUsernameWithNote('linmo', 'linmo')).toBe('linmo');
        expect(formatMemberUsernameWithNote(null, '林默', 'acc-1')).toBe('林默（acc-1）');
    });
});
