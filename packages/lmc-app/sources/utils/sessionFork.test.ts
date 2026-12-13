import { describe, expect, it } from 'vitest';

import { getSessionForkSource, supportsRewindDuplicate } from './sessionFork';

describe('getSessionForkSource', () => {
    it('returns a Claude fork source when the session has a Claude session id', () => {
        const source = getSessionForkSource({
            id: 'happy-claude',
            metadata: {
                flavor: 'claude',
                machineId: 'machine-1',
                path: '/tmp/project',
                claudeSessionId: '93a9705e-bc6a-406d-8dce-8acc014dedbd',
            },
        } as any);
        expect(source).toEqual({
            kind: 'claude',
            sessionId: 'happy-claude',
            machineId: 'machine-1',
            directory: '/tmp/project',
            claudeSessionId: '93a9705e-bc6a-406d-8dce-8acc014dedbd',
        });
        expect(supportsRewindDuplicate(source)).toBe(true);
    });

    it('returns a Codex fork source when the session has a Codex thread id', () => {
        const source = getSessionForkSource({
            id: 'happy-codex',
            metadata: {
                flavor: 'codex',
                machineId: 'machine-1',
                path: '/tmp/project',
                codexThreadId: '019ccca5-726b-7c61-b914-16de27dfab6e',
            },
        } as any);
        expect(source).toEqual({
            kind: 'codex',
            sessionId: 'happy-codex',
            machineId: 'machine-1',
            directory: '/tmp/project',
            codexThreadId: '019ccca5-726b-7c61-b914-16de27dfab6e',
        });
        expect(supportsRewindDuplicate(source)).toBe(true);
    });

    it('returns an Antigravity fork source when the session has an agyConversationId (with per-turn rewind duplicate, agy 1.5.28+)', () => {
        const source = getSessionForkSource({
            id: 'happy-agy',
            metadata: {
                flavor: 'agy',
                machineId: 'machine-1',
                path: '/tmp/project',
                agyConversationId: '559066af-90dd-4c18-b2f9-9fb39d48957c',
            },
        } as any);
        expect(source).toEqual({
            kind: 'agy',
            sessionId: 'happy-agy',
            machineId: 'machine-1',
            directory: '/tmp/project',
            agyConversationId: '559066af-90dd-4c18-b2f9-9fb39d48957c',
        });
        expect(supportsRewindDuplicate(source)).toBe(true);

        const sharedAgy = getSessionForkSource({
            id: 'shared-agy',
            metadata: {
                flavor: 'agy',
                machineId: 'machine-1',
                path: '/tmp/project',
                agyConversationId: '559066af-90dd-4c18-b2f9-9fb39d48957c',
                sharedDevice: true,
            },
        } as any);
        expect(sharedAgy?.kind).toBe('agy');
        expect(supportsRewindDuplicate(sharedAgy)).toBe(false);
    });

    it('returns null when required fork metadata is missing', () => {
        expect(getSessionForkSource({
            id: 'missing',
            metadata: {
                flavor: 'codex',
                machineId: 'machine-1',
                path: '/tmp/project',
            },
        } as any)).toBeNull();
        expect(getSessionForkSource({
            id: 'missing-agy',
            metadata: {
                flavor: 'agy',
                machineId: 'machine-1',
                path: '/tmp/project',
            },
        } as any)).toBeNull();
    });
});
