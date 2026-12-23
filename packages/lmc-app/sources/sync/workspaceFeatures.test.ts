import { describe, expect, it, vi } from 'vitest';

const mockSessionRPC = vi.fn();
const mockSendMessage = vi.fn(async (..._args: any[]) => {});

vi.mock('./apiSocket', () => ({ apiSocket: { sessionRPC: (...args: any[]) => mockSessionRPC(...args) } }));
vi.mock('./sync', () => ({ sync: { sendMessage: (...args: any[]) => mockSendMessage(...args) } }));

import {
    extractSingleHunkPatch,
    fetchWorktreeStatus,
    findElementAtPoint,
    formatInteractiveActionMessage,
    formatPlanReviewMessage,
    formatPreviewFeedbackMessage,
    invalidateWorktreeStatusCache,
    mergeSessionWorktree,
    parseAnsiSpans,
    submitInteractiveAction,
    submitPlanReview,
} from './workspaceFeatures';

describe('workspaceFeatures', () => {
    it('delivers UI action directly via RPC when agent is awaiting, without sending a duplicate chat message', async () => {
        mockSessionRPC.mockReset().mockResolvedValueOnce({ ok: true, awaited: true });
        mockSendMessage.mockClear();

        const res = await submitInteractiveAction('sess-1', {
            panelId: 'checklist',
            action: 'approve',
            label: 'Confirm 3 items',
            payload: { selected: ['a', 'b'] },
        });

        expect(res).toEqual({ delivered: true, channel: 'rpc-awaited' });
        expect(mockSessionRPC).toHaveBeenCalledWith('sess-1', 'ui-action-submit', expect.objectContaining({ action: 'approve' }));
        expect(mockSendMessage).not.toHaveBeenCalled();
    });

    it('falls back to a structured turn message when agent is idle (not awaiting)', async () => {
        mockSessionRPC.mockReset().mockResolvedValueOnce({ ok: true, awaited: false });
        mockSendMessage.mockClear();

        const res = await submitInteractiveAction('sess-1', {
            panelId: 'checklist',
            action: 'deploy',
            payload: { target: 'staging' },
        });

        expect(res).toEqual({ delivered: true, channel: 'message' });
        expect(mockSendMessage).toHaveBeenCalledTimes(1);
        expect(mockSendMessage.mock.calls[0][1]).toContain('[ui-action panel=checklist action=deploy]');
        expect(mockSendMessage.mock.calls[0][1]).toContain('"target": "staging"');
    });

    it('formats and delivers structured plan review decisions with inline annotations', async () => {
        mockSessionRPC.mockReset().mockResolvedValueOnce({ ok: true, awaited: false });
        mockSendMessage.mockClear();

        const res = await submitPlanReview('sess-2', {
            planId: 'plan-1',
            version: 2,
            decision: 'changes_requested',
            note: 'Keep backward compatibility',
            annotations: [
                { id: 'a1', targetId: 'step-2', targetTitle: 'Schema migration', comment: 'Make column nullable first', createdAt: 1 },
            ],
        });

        expect(res).toEqual({ delivered: true, channel: 'message' });
        expect(mockSendMessage).toHaveBeenCalledTimes(1);
        const sent = mockSendMessage.mock.calls[0][1] as string;
        expect(sent).toContain('[plan-review id=plan-1 v2 decision=changes_requested]');
        expect(sent).toContain('[step-2 (Schema migration)] Make column nullable first');
    });

    it('formats clean compact messages', () => {
        expect(formatInteractiveActionMessage({ panelId: 'p', action: 'ok', payload: null })).toBe('[ui-action panel=p action=ok]');
        expect(formatPlanReviewMessage({ planId: 'p', version: 1, decision: 'approved', annotations: [] })).toContain('decision=approved');
    });

    it('extracts standalone single-hunk unified patches preserving file headers', () => {
        const multiHunk = [
            'diff --git a/demo.ts b/demo.ts',
            'index 1111111..2222222 100644',
            '--- a/demo.ts',
            '+++ b/demo.ts',
            '@@ -1,3 +1,3 @@',
            ' line1',
            '-line2',
            '+line2_new',
            ' line3',
            '@@ -20,3 +20,3 @@',
            ' line20',
            '-line21',
            '+line21_new',
            ' line22',
            '',
        ].join('\n');

        const first = extractSingleHunkPatch(multiHunk, 0);
        expect(first).toContain('diff --git a/demo.ts b/demo.ts');
        expect(first).toContain('+line2_new');
        expect(first).not.toContain('+line21_new');

        const second = extractSingleHunkPatch(multiHunk, 1);
        expect(second).toContain('diff --git a/demo.ts b/demo.ts');
        expect(second).toContain('+line21_new');
        expect(second).not.toContain('+line2_new');

        expect(extractSingleHunkPatch(multiHunk, 2)).toBeNull();
        expect(extractSingleHunkPatch(multiHunk, -1)).toBeNull();
    });

    it('matches the innermost DOM element at click coordinates and formats visual preview feedback', () => {
        const elements = [
            { id: 'e1', selector: 'main.page', tag: 'main', text: '', rect: { x: 0, y: 0, width: 1200, height: 800 } },
            { id: 'e2', selector: '#save-btn', tag: 'button', text: 'Save', rect: { x: 100, y: 50, width: 90, height: 36 } },
        ];
        const hit = findElementAtPoint(elements, 140, 68);
        expect(hit?.selector).toBe('#save-btn');
        const msg = formatPreviewFeedbackMessage({
            previewId: 'preview-main',
            url: 'http://127.0.0.1:3000/',
            comment: 'Align button right',
            x: 140,
            y: 68,
            viewport: { width: 1280, height: 800, preset: 'desktop' },
            element: hit,
        });
        expect(msg).toContain('`#save-btn`');
        expect(msg).toContain('Align button right');
    });

    it('parses SGR ANSI color escapes into clean styled spans', () => {
        const spans = parseAnsiSpans('\u001b[1;32mOK\u001b[0m plain \u001b[31mERR\u001b[0m');
        expect(spans).toEqual([
            { text: 'OK', color: '#3FB950', bold: true },
            { text: ' plain ' },
            { text: 'ERR', color: '#F85149' },
        ]);
    });

    it('coalesces concurrent fetchWorktreeStatus RPCs and caches non-null snapshots until invalidated', async () => {
        invalidateWorktreeStatusCache();
        let resolveRpc!: (v: any) => void;
        mockSessionRPC.mockReset().mockImplementationOnce(() => new Promise((r) => { resolveRpc = r; }));

        const p1 = fetchWorktreeStatus('sess-wt');
        const p2 = fetchWorktreeStatus('sess-wt');
        expect(mockSessionRPC).toHaveBeenCalledTimes(1);
        resolveRpc({ isGitRepo: true, isWorktree: false, branch: 'main' });
        const [r1, r2] = await Promise.all([p1, p2]);
        expect(r1).toEqual({ isGitRepo: true, isWorktree: false, branch: 'main' });
        expect(r2).toEqual(r1);

        // Warm cache hit does not trigger another RPC
        const r3 = await fetchWorktreeStatus('sess-wt');
        expect(r3).toEqual(r1);
        expect(mockSessionRPC).toHaveBeenCalledTimes(1);

        // Merge invalidates cache so next fetch hits RPC
        mockSessionRPC.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ isGitRepo: true, isWorktree: false, branch: 'main' });
        await mergeSessionWorktree('sess-wt', 'merge');
        await fetchWorktreeStatus('sess-wt');
        expect(mockSessionRPC).toHaveBeenCalledTimes(3);

        // Stale in-flight response that started before invalidation must NOT repopulate cache
        invalidateWorktreeStatusCache('sess-wt-race');
        let resolveStale!: (v: any) => void;
        mockSessionRPC.mockImplementationOnce(() => new Promise((r) => { resolveStale = r; }));
        const stalePromise = fetchWorktreeStatus('sess-wt-race');
        invalidateWorktreeStatusCache('sess-wt-race');
        resolveStale({ isGitRepo: true, isWorktree: true, branch: 'stale-wt' });
        await stalePromise;
        mockSessionRPC.mockResolvedValueOnce({ isGitRepo: true, isWorktree: false, branch: 'fresh-main' });
        const fresh = await fetchWorktreeStatus('sess-wt-race');
        expect(fresh?.branch).toBe('fresh-main');
        invalidateWorktreeStatusCache();
    });
});
