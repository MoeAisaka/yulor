import { describe, expect, it, vi } from 'vitest';
import { startDaemonControlServer } from './controlServer';

const startServer = (onSessionActivity: (report: { sessionId: string; pid: number; thinking: boolean }) => boolean) =>
    startDaemonControlServer({ getChildren: () => [], stopSession: () => false,
        spawnSession: async () => ({ type: 'error', errorMessage: 'fixture' }), requestShutdown: () => {},
        onHappySessionWebhook: () => {}, onSessionActivity });

describe('POST /session-activity', () => {
    it('requires the control token and a strict body, and lets the daemon decide which sessions count', async () => {
        const onSessionActivity = vi.fn((report: { sessionId: string; pid: number }) => report.sessionId === 'known' && report.pid === 42);
        const server = await startServer(onSessionActivity);
        const post = (body: unknown, headers: Record<string, string> = { Authorization: `Bearer ${server.controlToken}` }) =>
            fetch(`http://127.0.0.1:${server.port}/session-activity`, {
                method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
        try {
            expect((await post({ sessionId: 'known', pid: 42, thinking: true }, {})).status).toBe(401);
            expect((await post({ sessionId: 'known', pid: 42, thinking: true }, { Authorization: 'Bearer wrong' })).status).toBe(401);
            expect((await post({ sessionId: 'known', pid: 42, thinking: true },
                { Authorization: `Bearer ${server.controlToken}`, Origin: 'https://evil.example' })).status).toBe(403);
            // A client cannot name its engine, account or role.
            expect((await post({ sessionId: 'known', pid: 42, thinking: true, engine: 'claude' })).status).toBe(400);
            expect((await post({ sessionId: 'known', pid: 42, thinking: true, role: 'owner' })).status).toBe(400);
            expect((await post({ sessionId: 'known', pid: 42, thinking: 'yes' })).status).toBe(400);
            expect((await post({ sessionId: '', pid: 42, thinking: true })).status).toBe(400);
            expect((await post({ sessionId: 'known', pid: -1, thinking: true })).status).toBe(400);
            expect((await post({ sessionId: 'known', pid: 1.5, thinking: true })).status).toBe(400);
            expect(onSessionActivity).not.toHaveBeenCalled();

            expect((await post({ sessionId: 'other', pid: 42, thinking: true })).status).toBe(404);
            const ok = await post({ sessionId: 'known', pid: 42, thinking: true });
            expect(ok.status).toBe(200);
            expect(await ok.json()).toEqual({ status: 'ok' });
            expect(onSessionActivity).toHaveBeenLastCalledWith({ sessionId: 'known', pid: 42, thinking: true });
        } finally { await server.stop(); }
    });

    it('answers 404 when the daemon has no activity handler', async () => {
        const server = await startDaemonControlServer({ getChildren: () => [], stopSession: () => false,
            spawnSession: async () => ({ type: 'error', errorMessage: 'fixture' }), requestShutdown: () => {},
            onHappySessionWebhook: () => {} });
        try {
            const response = await fetch(`http://127.0.0.1:${server.port}/session-activity`, {
                method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${server.controlToken}` },
                body: JSON.stringify({ sessionId: 's', pid: 1, thinking: false }) });
            expect(response.status).toBe(404);
        } finally { await server.stop(); }
    });
});
