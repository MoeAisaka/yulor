import { describe, expect, it, vi } from 'vitest';
import { recoverSpecialistReuse } from './continuation';

describe('specialist continuation recovery', () => {
    const prior = { id: 'session', accountId: 'svc', tag: 'specialist:old', metadata: 'original', metadataVersion: 4 };
    const setup = () => {
        const status = vi.fn(async (): Promise<{ ok: boolean; exited?: boolean; delivered?: boolean }> => ({ ok: true, exited: true }));
        const stillQueued = vi.fn(() => true);
        const revoke = vi.fn(async () => {});
        const restore = vi.fn(async () => ({ count: 1 }));
        return { status, stillQueued, revoke, restore,
            recover: () => recoverSpecialistReuse(prior, 'new', 'delivery failed', { status, stillQueued, revoke, restore }) };
    };

    it('restores by order tag even if the wrapper already advanced metadataVersion', async () => {
        const h = setup();
        expect(await h.recover()).toMatchObject({ ok: false, retryCold: true });
        expect(h.revoke).toHaveBeenCalledOnce();
        expect(h.restore).toHaveBeenCalledWith({
            where: { id: 'session', accountId: 'svc', tag: 'specialist:new' },
            data: { tag: 'specialist:old', metadata: 'original', metadataVersion: { increment: 1 } },
        });
    });

    it.each(['zero', 'multiple', 'active', 'timeout', 'revocation', 'write'])('prevents duplicate cold dispatch on %s', async scenario => {
        const h = setup();
        if (scenario === 'zero' || scenario === 'multiple') h.restore.mockResolvedValue({ count: scenario === 'zero' ? 0 : 2 });
        if (scenario === 'active') h.status.mockResolvedValue({ ok: true, exited: false });
        if (scenario === 'timeout') h.status.mockRejectedValue(new Error('timeout'));
        if (scenario === 'revocation') h.revoke.mockRejectedValue(new Error('failed'));
        if (scenario === 'write') h.restore.mockRejectedValue(new Error('failed'));
        const result = await h.recover();
        expect(result.ok).toBe(false);
        expect(result.retryCold).not.toBe(true);
        expect(h.restore).toHaveBeenCalledOnce();
    });

    it('keeps an acknowledged prompt or a concurrently settled order intact', async () => {
        const h = setup();
        h.status.mockResolvedValueOnce({ ok: true, delivered: true });
        expect(await h.recover()).toEqual({ ok: true });
        expect(h.revoke).not.toHaveBeenCalled();
        h.stillQueued.mockReturnValueOnce(true).mockReturnValueOnce(false);
        expect((await h.recover()).retryCold).not.toBe(true);
        expect(h.restore).not.toHaveBeenCalled();
    });
});
