import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { registerAccountRoutes } from './routes';

describe('registerAccountRoutes bodyless & malformed JSON handling', () => {
    it('accepts bodyless POST /v1/lmc/invitations and DELETE /v1/lmc/invitations/:id even with Content-Type: application/json', async () => {
        const invite = vi.fn().mockResolvedValue({
            id: 'inv-1',
            createdById: 'admin-1',
            expiresAt: new Date('2099-01-01T00:00:00Z'),
            consumedAt: null,
            revokedAt: null,
            token: 't'.repeat(43),
        });
        const revokeInvitation = vi.fn().mockResolvedValue(undefined);
        const setMemberNote = vi.fn().mockResolvedValue({ accountId: 'u-2', adminNote: '小铁' });

        const app = Fastify();
        registerAccountRoutes(app, {
            enabled: () => true,
            origin: 'https://lmc.example',
            accounts: { invite, revokeInvitation, setMemberNote } as any,
            verifyToken: async () => ({ userId: 'admin-1', kind: 'web' }),
        });
        await app.ready();

        try {
            const putNote = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/accounts/u-2/note',
                headers: {
                    authorization: 'Bearer valid',
                    origin: 'https://lmc.example',
                    'content-type': 'application/json',
                },
                payload: JSON.stringify({ note: '小铁' }),
            });
            expect(putNote.statusCode).toBe(200);
            expect(setMemberNote).toHaveBeenCalledWith('admin-1', 'u-2', '小铁');
            expect(putNote.json()).toEqual({ accountId: 'u-2', adminNote: '小铁' });

            const postEmptyJson = await app.inject({
                method: 'POST',
                url: '/v1/lmc/invitations',
                headers: {
                    authorization: 'Bearer valid',
                    origin: 'https://lmc.example',
                    'content-type': 'application/json',
                },
                payload: '',
            });
            expect(postEmptyJson.statusCode).toBe(200);
            expect(invite).toHaveBeenCalledWith('admin-1');

            const deleteEmptyJson = await app.inject({
                method: 'DELETE',
                url: '/v1/lmc/invitations/inv-1',
                headers: {
                    authorization: 'Bearer valid',
                    origin: 'https://lmc.example',
                    'content-type': 'application/json',
                },
                payload: '',
            });
            expect(deleteEmptyJson.statusCode).toBe(200);
            expect(revokeInvitation).toHaveBeenCalledWith('admin-1', 'inv-1');

            const badJson = await app.inject({
                method: 'PATCH',
                url: '/v1/lmc/accounts/u-2',
                headers: {
                    authorization: 'Bearer valid',
                    origin: 'https://lmc.example',
                    'content-type': 'application/json',
                },
                payload: '{broken',
            });
            expect(badJson.statusCode).toBe(400);
            expect(badJson.json()).toEqual({ error: '输入无效', code: 'invalid_input' });
        } finally {
            await app.close();
        }
    });
});

describe('POST /v1/lmc/accounts/:id/approve contract', () => {
    it('passes only the strict body through and requires a web login', async () => {
        const approveMember = vi.fn().mockResolvedValue({ accountId: 'u-2', approvalPending: false, machines: 0, extensions: 0, policyApplied: false });
        const app = Fastify();
        registerAccountRoutes(app, {
            enabled: () => true,
            origin: 'https://lmc.example',
            accounts: { approveMember } as any,
            verifyToken: async (token) => (token === 'valid' ? { userId: 'admin-1', kind: 'web' } : token === 'device' ? { userId: 'admin-1', kind: 'device' } : null),
        });
        await app.ready();
        const post = (token: string | null, payload: string) => app.inject({
            method: 'POST',
            url: '/v1/lmc/accounts/u-2/approve',
            headers: { origin: 'https://lmc.example', 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
            payload,
        });
        try {
            expect((await post(null, '{}')).statusCode).toBe(401);
            expect((await post('device', '{}')).statusCode).toBe(401);
            expect((await post('valid', JSON.stringify({ useDefaultPreset: true, extra: 1 }))).statusCode).toBe(400);
            expect((await post('valid', JSON.stringify({ extensions: ['a', 'a'] }))).statusCode).toBe(400);
            expect(approveMember).not.toHaveBeenCalled();
            const ok = await post('valid', JSON.stringify({ useDefaultPreset: true, adminNote: null }));
            expect(ok.statusCode).toBe(200);
            expect(approveMember).toHaveBeenCalledWith('admin-1', 'u-2', { useDefaultPreset: true, adminNote: null });
            expect((await post('valid', '')).statusCode).toBe(200);
            expect(approveMember).toHaveBeenLastCalledWith('admin-1', 'u-2', {});
        } finally {
            await app.close();
        }
    });
});
