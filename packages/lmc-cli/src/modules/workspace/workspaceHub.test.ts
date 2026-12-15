import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { WorkspaceBrowserHandoffManager } from './browserHandoffTools';
import { createWorkspaceSessionHub } from './workspaceHub';

function makeHarness(overrides: Record<string, any> = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'lmc-ws-hub-'));
    let metadata: any = { path: dir, ...overrides };
    const handlers = new Map<string, (params: any) => Promise<any>>();
    const client = {
        sessionId: 'sess-hub-test',
        getMetadata: () => metadata,
        updateMetadata: async (updater: (m: any) => any) => {
            metadata = updater(metadata);
        },
        rpcHandlerManager: {
            registerHandler: (name: string, fn: (params: any) => Promise<any>) => {
                handlers.set(name, fn);
            },
        },
    };
    const hub = createWorkspaceSessionHub(client, dir, { storageRoot: dir });
    return {
        dir,
        hub,
        handlers,
        getMetadata: () => metadata,
        cleanup: () => {
            hub.dispose();
            rmSync(dir, { recursive: true, force: true });
        },
    };
}

describe('workspaceHub', () => {
    it('opens, updates in-place, resolves HTML via RPC, and delivers bidirectional UI actions', async () => {
        const h = makeHarness();
        try {
            const opened = await h.hub.presentInteractivePanel({
                id: 'deploy-check',
                title: 'Release Checklist',
                html: '<html><body><button onclick="window.lmc.submit(\'approve\', { ok: true })">Go</button></body></html>',
                actions_hint: 'Check items then submit',
            });
            expect(opened.isError).toBe(false);
            expect(h.getMetadata().interactivePanel.revision).toBe(1);
            expect(h.getMetadata().interactivePanel.inlineHtml).toContain('window.lmc.submit');

            // Update increments revision in-place
            const updated = await h.hub.presentInteractivePanel({
                id: 'deploy-check',
                title: 'Release Checklist v2',
                mode: 'update',
                html: '<html><body>v2</body></html>',
            });
            expect(updated.isError).toBe(false);
            expect(h.getMetadata().interactivePanel.revision).toBe(2);

            const fetched = await h.handlers.get('interactive-panel-get')!({ id: 'deploy-check' });
            expect(fetched.ok).toBe(true);
            expect(fetched.panel.html).toContain('v2');

            // Await UI action resolves immediately when Web submits via RPC
            const waiting = h.hub.awaitUiAction({ panel_id: 'deploy-check', timeout_seconds: 5 });
            const submitRes = await h.handlers.get('ui-action-submit')!({
                panelId: 'deploy-check',
                action: 'approve_release',
                label: 'Approve all 3 hosts',
                payload: { hosts: ['a', 'b', 'c'] },
            });
            expect(submitRes.ok).toBe(true);
            expect(submitRes.awaited).toBe(true);

            const awaitedResult = await waiting;
            expect(awaitedResult.isError).toBe(false);
            const parsed = JSON.parse(awaitedResult.text);
            expect(parsed.action).toBe('approve_release');
            expect(parsed.payload.hosts).toEqual(['a', 'b', 'c']);
            expect(h.getMetadata().interactivePanel.status).toBe('submitted');
        } finally {
            h.cleanup();
        }
    });

    it('submits versioned structured plans and receives inline annotations via plan-submit-review RPC', async () => {
        const h = makeHarness();
        try {
            const p1 = await h.hub.submitPlan({
                id: 'arch-plan',
                title: 'API Refactor',
                summary: 'Split handler into read and write paths',
                sections: [
                    { id: 's1', title: 'Add read route', files: ['src/read.ts'], risk: 'low' },
                    { id: 's2', title: 'Migrate write transaction', files: ['src/write.ts'], risk: 'high' },
                ],
                verification: ['npm test'],
            });
            expect(p1.isError).toBe(false);
            expect(h.getMetadata().activePlan.version).toBe(1);
            expect(h.getMetadata().activePlan.status).toBe('pending_review');

            const waitReview = h.hub.awaitPlanReview({ plan_id: 'arch-plan', timeout_seconds: 5 });
            const reviewRpc = await h.handlers.get('plan-submit-review')!({
                planId: 'arch-plan',
                decision: 'changes_requested',
                note: 'Tighten step 2 rollback',
                annotations: [
                    { targetId: 's2', targetTitle: 'Migrate write transaction', comment: 'Add idempotency key' },
                ],
            });
            expect(reviewRpc.ok).toBe(true);
            expect(reviewRpc.awaited).toBe(true);

            const reviewOut = JSON.parse((await waitReview).text);
            expect(reviewOut.decision).toBe('changes_requested');
            expect(reviewOut.annotations).toHaveLength(1);
            expect(reviewOut.annotations[0].comment).toBe('Add idempotency key');
            expect(h.getMetadata().activePlan.status).toBe('changes_requested');

            // Re-submitting same id increments version to 2
            await h.hub.submitPlan({
                id: 'arch-plan',
                title: 'API Refactor v2',
                summary: 'Added idempotency key',
                sections: [{ id: 's2', title: 'Migrate write transaction', risk: 'medium' }],
            });
            expect(h.getMetadata().activePlan.version).toBe(2);
            expect(h.getMetadata().activePlan.status).toBe('pending_review');
        } finally {
            h.cleanup();
        }
    });

    it('blocks manage_worktree on sharedDevice sessions', async () => {
        const h = makeHarness({ sharedDevice: true });
        try {
            const res = await h.hub.manageWorktree({ action: 'list' });
            expect(res.isError).toBe(true);
            expect(res.text).toContain('shared device');
        } finally {
            h.cleanup();
        }
    });

    it('caps requestBrowserHandoff synchronous wait to 50s (default 45s) and returns non-error waitingForUser when user is still signing in', async () => {
        const h = makeHarness();
        const startSpy = vi.spyOn(WorkspaceBrowserHandoffManager.prototype, 'start').mockResolvedValue({
            ok: true,
            meta: {
                id: 'browser-test',
                status: 'awaiting_handoff',
                url: 'https://example.com/login',
                title: 'Login',
                viewport: { width: 1280, height: 800 },
                tabCount: 1,
                updatedAt: Date.now(),
            },
            tabs: [],
        });
        const waitSpy = vi.spyOn(WorkspaceBrowserHandoffManager.prototype, 'waitForHandoff').mockResolvedValue(null);
        const metaSpy = vi.spyOn(WorkspaceBrowserHandoffManager.prototype, 'getMeta').mockReturnValue({
            id: 'browser-test',
            status: 'awaiting_handoff',
            url: 'https://example.com/login',
            title: 'Login',
            viewport: { width: 1280, height: 800 },
            tabCount: 1,
            updatedAt: Date.now(),
        });
        try {
            const defaultRes = await h.hub.requestBrowserHandoff({ url: 'https://example.com/login' });
            expect(defaultRes.isError).toBe(false);
            expect(waitSpy).toHaveBeenLastCalledWith(45);
            const parsedDefault = JSON.parse(defaultRes.text);
            expect(parsedDefault.ok).toBe(true);
            expect(parsedDefault.waitingForUser).toBe(true);
            expect(parsedDefault.status).toBe('awaiting_handoff');
            expect(parsedDefault.waitedSeconds).toBe(45);

            const cappedRes = await h.hub.requestBrowserHandoff({ url: 'https://example.com/login', timeout_seconds: 300 });
            expect(cappedRes.isError).toBe(false);
            expect(waitSpy).toHaveBeenLastCalledWith(50);
            expect(JSON.parse(cappedRes.text).waitedSeconds).toBe(50);
        } finally {
            startSpy.mockRestore();
            waitSpy.mockRestore();
            metaSpy.mockRestore();
            h.cleanup();
        }
    });
});
