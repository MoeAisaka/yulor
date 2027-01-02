import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Modal } from '@/modal';
import { finishComposerSend } from './composerDelivery';
import { sync } from './sync';
import { completeSessionTerminalHandoff, sendPreviewVisualFeedback, submitInteractiveAction, submitPlanReview } from './workspaceFeatures';
import { UnsupportedPermissionModeError } from './messageMeta';

const { request, state, resolveMode } = vi.hoisted(() => ({
    request: vi.fn(), resolveMode: vi.fn(),
    state: {
        sessions: {} as Record<string, any>, settings: { lockedSessionIds: [] }, machines: {}, sharedMachines: [],
        markSessionMessageSent: vi.fn(), removeLocalMessages: vi.fn(), updateSessionDraft: vi.fn(),
    },
}));
vi.mock('@/utils/platform', () => ({}));
vi.mock('./serverConfig', () => ({}));
vi.mock('@/config', () => ({}));
vi.mock('@/log', () => ({}));
vi.mock('./apiAttachments', () => ({}));
vi.mock('@/utils/readFileBytes', () => ({}));
vi.mock('./projects', () => ({}));
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, AppState: { addEventListener: vi.fn() } }));
vi.mock('expo-constants', () => ({ default: {} }));
vi.mock('expo-device', () => ({}));
vi.mock('expo-crypto', () => ({ randomUUID: () => 'file-id' }));
vi.mock('expo-notifications', () => ({}));
vi.mock('@/sync/apiSocket', () => ({ apiSocket: { request, sessionRPC: async () => ({ awaited: false }), setSessionHydrator: vi.fn() }, getCurrentAppState: () => 'active' }));
vi.mock('./storage', () => ({ storage: { getState: () => state } }));
vi.mock('./persistence', () => ({ loadPendingSettings: () => ({}) }));
vi.mock('./ops', () => ({}));
vi.mock('./messageMeta', () => ({ resolveMessageModeMeta: resolveMode, UnsupportedPermissionModeError: class extends Error {} }));
vi.mock('./peerCollaboration', () => ({ resolveOutboundPeerMeta: () => ({}) }));
vi.mock('./accountPolicyContext', () => ({ getSessionPolicyContext: () => ({}) }));
vi.mock('./sessionState', () => ({ resolveSessionSendIntent: () => 'queue' }));
vi.mock('./typesRaw', () => ({ normalizeRawMessage: () => null }));
vi.mock('./attachmentUploadState', () => ({ beginAttachmentUpload: () => ({ finish: vi.fn() }) }));
vi.mock('./attachmentSupport', () => ({
    supportsImageAttachmentsForFlavor: () => true,
    getImageAttachmentSendPlan: () => ({ shouldUseAttachments: true }),
}));
vi.mock('@/utils/sessionCompletionNotifications', () => ({ maybeRequestNotificationPermissionOnUserGesture: vi.fn() }));
vi.mock('@/utils/lmc/v21036Copy', () => ({ getV21036Copy: () => ({ errors: { permissionModeUnsupported: () => 'unsupported' } }) }));
vi.mock('@/utils/lmc/serverErrorText', () => ({ translateLmcServerMessage: () => 'refused' }));
vi.mock('@/components/modelModeOptions', () => ({ UnsupportedCodexEffortError: class extends Error {} }));
vi.mock('@/components/lmc/Toast', () => ({ showToast: vi.fn() }));
vi.mock('@/auth/lmcAuth', () => ({}));
vi.mock('@/utils/time', () => ({ delay: async () => {} }));
vi.mock('@/modal', () => ({ Modal: { alert: vi.fn() } }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('@/track', () => ({ trackMessageSent: vi.fn() }));
vi.mock('./gitStatusSync', () => ({}));
vi.mock('./platformNotice', () => ({}));
vi.mock('@/utils/lmc/webRelease', () => ({}));

describe('composer receipt boundary', () => {
    const internal = sync as any;
    const dismiss = vi.fn(async () => {});
    const restore = vi.fn(() => true);
    beforeEach(() => {
        vi.clearAllMocks();
        request.mockReset();
        resolveMode.mockReset().mockReturnValue({});
        state.sessions.s = { id: 's', metadata: { flavor: 'codex' }, accessActions: ['send', 'configure'] };
        internal.encryption = { getSessionEncryption: () => ({ encryptRaw: JSON.stringify, encryptRawRecord: JSON.stringify }) };
        internal.sessionsSync = { invalidateAndAwait: vi.fn(), invalidate: vi.fn() };
        internal.getSendSync = () => ({ invalidate: vi.fn() });
        internal.applyFetchedMessages = vi.fn(async () => {});
        internal.pendingOutbox.clear();
    });

    const send = (text = 'hello', attachments?: any[], awaitDelivery = true) =>
        sync.sendMessage('s', text, { awaitDelivery, clientMessageId: 'local', attachments, onRejected: restore });

    it.each([true, false])('rejects failed file-only uploads and unsupported modes (shared=%s)', async shared => {
        state.sessions.s.shared = shared;
        internal.uploadAttachmentsForSession = async () => ({ uploaded: [], failed: 1, failedNonImage: 0 });
        expect(await send('', [{ id: 'image' }])).toBe('rejected');
        resolveMode.mockImplementationOnce(() => { throw new UnsupportedPermissionModeError('default', '1'); });
        expect(await send()).toBe('rejected');
        expect(restore).toHaveBeenCalledTimes(2);
        expect(request).not.toHaveBeenCalled();
    });

    it('rejects an unavailable session after the bounded refresh', async () => {
        state.sessions = {};
        expect(await send()).toBe('rejected');
        expect(restore).toHaveBeenCalledOnce();
    });

    it.each(['permission', 'http'])('throws for legacy shared sends but returns typed refusal for the composer (%s)', async failure => {
        state.sessions.s.shared = true;
        if (failure === 'permission') state.sessions.s.accessActions = ['read'];
        request.mockResolvedValue({ ok: false, status: 403, json: async () => ({}) });
        const reason = failure === 'permission' ? 'lmc.sharing.sharedSendForbidden' : 'refused';
        await expect(sync.sendMessage('s', 'comment')).rejects.toThrow(reason);
        expect(Modal.alert).not.toHaveBeenCalled();
        expect(await send()).toBe('rejected');
        expect(Modal.alert).toHaveBeenCalledWith('common.error', reason);
        expect(restore).toHaveBeenCalledOnce();
        expect(request).toHaveBeenCalledTimes(failure === 'permission' ? 0 : 2);
    });

    it('propagates a refused shared command through every workspace fallback', async () => {
        state.sessions.s.shared = true;
        request.mockResolvedValue({ ok: false, status: 403, json: async () => ({}) });
        await expect(submitInteractiveAction('s', { panelId: 'ui', action: 'ok', payload: null })).rejects.toThrow();
        await expect(submitPlanReview('s', { planId: 'plan', version: 1, decision: 'approved', annotations: [] })).rejects.toThrow();
        await expect(sendPreviewVisualFeedback('s', { previewId: 'preview', url: 'https://example.invalid',
            comment: 'Keep me', x: 1, y: 1, viewport: { width: 320, height: 480, preset: 'mobile' } })).rejects.toThrow();
        await expect(completeSessionTerminalHandoff('s')).rejects.toThrow();
        expect(request).toHaveBeenCalledTimes(4);
    });

    it('reports shared acceptance only on a successful command request', async () => {
        state.sessions.s.shared = true;
        request.mockResolvedValueOnce({ ok: false, json: async () => ({}) }).mockResolvedValueOnce({ ok: true });
        expect(await send()).toBe('rejected');
        expect(await send()).toBe('sent');
        expect(JSON.parse(request.mock.calls[1][1].body).requestId).toBe('local');
    });

    it('rejects a permanently dropped batch even when flush resolves', async () => {
        const pending = send();
        await vi.waitFor(() => expect(internal.pendingOutbox.get('s')).toHaveLength(1));
        request.mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({}) });
        await internal.flushOutbox('s');
        expect(await pending).toBe('rejected');
        expect(restore).toHaveBeenCalledOnce();
        expect(state.updateSessionDraft).not.toHaveBeenCalled();
    });

    it('waits for the matching local ID, ignoring incomplete acknowledgements', async () => {
        const pending = send();
        await vi.waitFor(() => expect(internal.pendingOutbox.get('s')).toHaveLength(1));
        const ack = (localId: string) => ({ ok: true, json: async () => ({ messages: [{ localId }] }) });
        request.mockResolvedValueOnce(ack('other')).mockResolvedValueOnce(ack('local'));
        await expect(internal.flushOutbox('s')).rejects.toThrow(/Incomplete/);
        expect(await Promise.race([pending, Promise.resolve('waiting')])).toBe('waiting');
        await internal.flushOutbox('s');
        expect(await pending).toBe('sent');
        expect(await send('later', undefined, false)).toBe('queued');
    });

    it.each(['queued', 'rejected', 'cancelled', 'sent'] as const)('dismisses questions only after confirmation (%s)', async outcome => {
        const result = await finishComposerSend(outcome, restore, ['question'], dismiss);
        expect(result).toBe(outcome === 'sent');
        expect(dismiss).toHaveBeenCalledTimes(outcome === 'sent' ? 1 : 0);
        expect(restore).toHaveBeenCalledTimes(['rejected', 'cancelled'].includes(outcome) ? 1 : 0);
    });
});
