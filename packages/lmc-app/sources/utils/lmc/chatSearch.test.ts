import { describe, expect, it } from 'vitest';
import type { DisplayItem } from '@/hooks/useGroupedMessages';
import { findMatchingDisplayItemIndices } from './chatSearch';

describe('chatSearch', () => {
    const items: DisplayItem[] = [
        {
            type: 'message',
            id: 'm1',
            message: { kind: 'agent-text', id: 'm1', localId: null, createdAt: 3, text: 'Deploy v466 to NAS', isThinking: false },
        },
        {
            type: 'message',
            id: 'm2',
            message: { kind: 'agent-text', id: 'm2', localId: null, createdAt: 2, text: 'secret thinking nas', isThinking: true },
        },
        {
            type: 'message',
            id: 'm3',
            message: { kind: 'user-text', id: 'm3', localId: null, createdAt: 1, text: 'Check nas status' },
        },
    ];

    it('matches case-insensitively and skips thinking blocks', () => {
        expect(findMatchingDisplayItemIndices(items, 'NAS')).toEqual([0, 2]);
        expect(findMatchingDisplayItemIndices(items, '   ')).toEqual([]);
        expect(findMatchingDisplayItemIndices(items, 'notfound')).toEqual([]);
    });

    it('finds a merged prompt by the names of its attachments', () => {
        const merged = [{ ...items[2], attachedFiles: [{ tool: { name: 'file', input: { name: 'Quarterly-Plan.pdf' } } }] }] as unknown as DisplayItem[];
        expect(findMatchingDisplayItemIndices(merged, 'quarterly-plan')).toEqual([0]);
    });
});
