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

describe('workspaceHub mutating/exec tool gate', () => {
    const MUTATING_CALLS: Array<[string, (hub: ReturnType<typeof createWorkspaceSessionHub>) => Promise<{ text: string; isError: boolean }>]> = [
        ['preview_start', (hub) => hub.previewStart({ port: 3000, command: 'npm run dev' })],
        ['preview_stop', (hub) => hub.previewStop({})],
        ['request_terminal_handoff', (hub) => hub.requestTerminalHandoff({ command: 'echo hi', wait_for_handoff: false })],
        ['terminal_send', (hub) => hub.terminalSend({ input: 'ls\n' })],
        ['terminal_close', (hub) => hub.terminalClose({})],
        ['manage_worktree', (hub) => hub.manageWorktree({ action: 'status' } as any)],
        ['create_checkpoint', (hub) => hub.createCheckpoint({ label: 'x' })],
        ['restore_checkpoint', (hub) => hub.restoreCheckpoint({ id: 'cp-1' })],
        ['request_browser_handoff', (hub) => hub.requestBrowserHandoff({ url: 'https://example.com', wait_for_handoff: false })],
        ['browser_inspect_diagnostics', (hub) => hub.browserInspectDiagnostics({})],
    ];

    function makeGatedHub(options: { isGroupBot?: boolean; getPermissionMode?: () => string | undefined }) {
        const dir = mkdtempSync(join(tmpdir(), 'lmc-ws-gate-'));
        let metadata: any = { path: dir };
        const hub = createWorkspaceSessionHub({
            sessionId: 'sess-gate-test',
            getMetadata: () => metadata,
            updateMetadata: async (updater: (m: any) => any) => { metadata = updater(metadata); },
        }, dir, { storageRoot: dir, ...options });
        return { hub, cleanup: () => { hub.dispose(); rmSync(dir, { recursive: true, force: true }); } };
    }

    it('fails closed on every mutating/exec tool in a group-bot sandbox, whatever the permission mode', async () => {
        const { hub, cleanup } = makeGatedHub({ isGroupBot: true, getPermissionMode: () => 'bypassPermissions' });
        try {
            for (const [name, call] of MUTATING_CALLS) {
                const res = await call(hub);
                expect(res.isError, name).toBe(true);
                expect(res.text, name).toContain('read-only group chat sandbox');
            }
            // Read-only / UI tools stay available.
            const status = await hub.previewStatus();
            expect(status.isError).toBe(false);
            const listed = await hub.listCheckpoints({});
            expect(listed.isError).toBe(false);
        } finally {
            cleanup();
        }
    });

    it('refuses mutating/exec tools while the live permission mode is plan and allows them once it changes', async () => {
        let mode: string | undefined = 'plan';
        const { hub, cleanup } = makeGatedHub({ getPermissionMode: () => mode });
        try {
            for (const [name, call] of MUTATING_CALLS) {
                const res = await call(hub);
                expect(res.isError, name).toBe(true);
                expect(res.text, name).toContain('plan mode');
            }
            mode = 'default';
            const stopped = await hub.previewStop({});
            expect(stopped.isError).toBe(false);
            mode = 'bypassPermissions';
            const closed = await hub.terminalClose({});
            expect(closed.text).not.toContain('Refused');
        } finally {
            cleanup();
        }
    });

    it('refuses mutating/exec tools while a Codex session is in read-only mode', async () => {
        let mode: string | undefined = 'read-only';
        const { hub, cleanup } = makeGatedHub({ getPermissionMode: () => mode });
        try {
            for (const [name, call] of MUTATING_CALLS) {
                const res = await call(hub);
                expect(res.isError, name).toBe(true);
                expect(res.text, name).toContain('read-only mode');
            }
            expect((await hub.previewStatus()).isError).toBe(false);
            mode = 'safe-yolo';
            expect((await hub.previewStop({})).isError).toBe(false);
        } finally {
            cleanup();
        }
    });

    it('leaves owner sessions without group-bot or plan flags unchanged', async () => {
        const { hub, cleanup } = makeGatedHub({});
        try {
            const stopped = await hub.previewStop({});
            expect(stopped.isError).toBe(false);
            const refusedCmd = await hub.previewStart({ port: 3000, command: 'npm run dev; rm -rf ~' });
            expect(refusedCmd.isError).toBe(true);
            expect(refusedCmd.text).not.toContain('Refused:');
        } finally {
            cleanup();
        }
    });

    it('guards user workspace write RPCs against group-bot and shared push while keeping manual user revert usable in plan mode', async () => {
        // Group-bot must refuse all write RPCs (both existing and new Git workflow RPCs).
        const groupDir = mkdtempSync(join(tmpdir(), 'lmc-ws-group-rpc-'));
        const groupHandlers = new Map<string, (p: any) => Promise<any>>();
        const groupHub = createWorkspaceSessionHub(
            {
                sessionId: 'sess-group-rpc',
                getMetadata: () => ({ path: groupDir } as any),
                updateMetadata: async () => {},
                rpcHandlerManager: { registerHandler: (n, fn) => { groupHandlers.set(n, fn); } },
            },
            groupDir,
            { storageRoot: groupDir, isGroupBot: true },
        );
        try {
            for (const method of ['checkpoint-restore', 'git-revert-file', 'git-revert-hunk', 'git-stage-file', 'git-commit', 'git-push', 'git-pr-create']) {
                const res = await groupHandlers.get(method)!({ id: 'cp1', path: 'a.txt', patch: 'p', message: 'm', title: 't' });
                expect(res.ok, method).toBe(false);
                expect(res.error, method).toContain('group chat sandbox');
            }
        } finally {
            groupHub.dispose();
            rmSync(groupDir, { recursive: true, force: true });
        }

        // Shared non-owner session must refuse git-push / git-pr-create / checkpoint-restore.
        const sharedDir = mkdtempSync(join(tmpdir(), 'lmc-ws-shared-rpc-'));
        const sharedHandlers = new Map<string, (p: any) => Promise<any>>();
        const sharedHub = createWorkspaceSessionHub(
            {
                sessionId: 'sess-shared-rpc',
                getMetadata: () => ({ path: sharedDir, sharedDevice: true } as any),
                updateMetadata: async () => {},
                rpcHandlerManager: { registerHandler: (n, fn) => { sharedHandlers.set(n, fn); } },
            },
            sharedDir,
            { storageRoot: sharedDir },
        );
        try {
            for (const method of ['git-push', 'git-pr-create', 'checkpoint-restore']) {
                const res = await sharedHandlers.get(method)!({ id: 'cp1', title: 't' });
                expect(res.ok, method).toBe(false);
                expect(res.error, method).toContain('shared device sessions');
            }
        } finally {
            sharedHub.dispose();
            rmSync(sharedDir, { recursive: true, force: true });
        }

        // Owner session in Agent `plan` mode: manual UI RPC `git-revert-file` must NOT be blocked by Agent plan mode.
        const planDir = mkdtempSync(join(tmpdir(), 'lmc-ws-plan-rpc-'));
        const planHandlers = new Map<string, (p: any) => Promise<any>>();
        const planHub = createWorkspaceSessionHub(
            {
                sessionId: 'sess-plan-rpc',
                getMetadata: () => ({ path: planDir } as any),
                updateMetadata: async () => {},
                rpcHandlerManager: { registerHandler: (n, fn) => { planHandlers.set(n, fn); } },
            },
            planDir,
            { storageRoot: planDir, getPermissionMode: () => 'plan' },
        );
        try {
            const res = await planHandlers.get('git-revert-file')!({ path: 'missing.txt' });
            expect(res.error ?? '').not.toContain('plan mode');
        } finally {
            planHub.dispose();
            rmSync(planDir, { recursive: true, force: true });
        }
    });
});
