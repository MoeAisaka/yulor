import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ sessionRPC: vi.fn(async (..._args: unknown[]) => undefined) }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('./apiSocket', () => ({ apiSocket: { sessionRPC: mocks.sessionRPC } }));
vi.mock('./storage', () => ({ storage: { getState: vi.fn() } }));
vi.mock('./sync', () => ({ sync: {} }));
import { sessionDeny } from './ops';

describe('sessionDeny', () => {
    beforeEach(() => mocks.sessionRPC.mockClear());

    it('keeps the request shape unchanged when no reason is given', async () => {
        await sessionDeny('s1', 'p1');
        expect(mocks.sessionRPC).toHaveBeenCalledWith('s1', 'permission', { id: 'p1', approved: false, mode: undefined, allowTools: undefined, decision: undefined });
        await sessionDeny('s1', 'p2', undefined, undefined, 'abort');
        expect(mocks.sessionRPC).toHaveBeenLastCalledWith('s1', 'permission', { id: 'p2', approved: false, mode: undefined, allowTools: undefined, decision: 'abort' });
    });

    it('forwards a trimmed optional reason and drops a blank one', async () => {
        await sessionDeny('s1', 'p1', undefined, undefined, undefined, '  try rg  ');
        expect(mocks.sessionRPC).toHaveBeenLastCalledWith('s1', 'permission', expect.objectContaining({ id: 'p1', approved: false, reason: 'try rg' }));
        await sessionDeny('s1', 'p1', undefined, undefined, undefined, '   ');
        expect(mocks.sessionRPC.mock.calls.at(-1)?.[2]).not.toHaveProperty('reason');
    });
});
