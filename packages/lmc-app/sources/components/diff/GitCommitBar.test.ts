import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
    draftSessionGitCommit,
    commitSessionGitChanges,
    pushSessionGitBranch,
    previewSessionGitPr,
    createSessionGitPr,
    modalConfirm,
    modalAlert,
    openExternalUrl,
    showToast,
    machineSpawnNewSession,
    sendMessage,
} = vi.hoisted(() => ({
    draftSessionGitCommit: vi.fn(),
    commitSessionGitChanges: vi.fn(),
    pushSessionGitBranch: vi.fn(),
    previewSessionGitPr: vi.fn(),
    createSessionGitPr: vi.fn(),
    modalConfirm: vi.fn(),
    modalAlert: vi.fn(),
    openExternalUrl: vi.fn(),
    showToast: vi.fn(),
    machineSpawnNewSession: vi.fn(),
    sendMessage: vi.fn(),
}));

vi.mock('react-native', () => ({
    View: 'View',
    TextInput: 'TextInput',
    ActivityIndicator: 'ActivityIndicator',
    Platform: { OS: 'web' },
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#fff',
                surfaceHigh: '#f8fafc',
                divider: '#e2e8f0',
                text: '#0f172a',
                textSecondary: '#64748b',
                switch: { track: { active: '#2563eb', inactive: '#cbd5e1' }, thumb: { active: '#fff' } },
            },
        },
    }),
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/components/lmc/lmcColors', () => ({ lmcColors: () => ({ brand: '#2563eb', onBrand: '#fff' }) }));
vi.mock('@/components/lmc/Toast', () => ({ showToast }));
vi.mock('@/modal', () => ({ Modal: { confirm: modalConfirm, alert: modalAlert } }));
vi.mock('@/utils/openExternalUrl', () => ({ openExternalUrl }));
vi.mock('@/sync/workspaceFeatures', () => ({
    draftSessionGitCommit,
    commitSessionGitChanges,
    pushSessionGitBranch,
    previewSessionGitPr,
    createSessionGitPr,
}));
vi.mock('@/sync/ops', () => ({ machineSpawnNewSession }));
vi.mock('@/sync/sync', () => ({ sync: { sendMessage } }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('@/sync/storage', () => ({
    storage: {
        getState: () => ({
            sessions: {
                s1: { id: 's1', metadata: { machineId: 'm1', path: '/repo/demo', flavor: 'claude' } },
            },
        }),
    },
    useSessionMessages: () => ({ messages: [] }),
}));

import { GitCommitBar } from './GitCommitBar';
import { CrossModelReviewBar } from './CrossModelReviewBar';

describe('GitCommitBar & CrossModelReviewBar contracts', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('uses CLI suggestedMessage for Draft, confirms protected Push, and opens fallback PR URLs with baseBranch', async () => {
        draftSessionGitCommit.mockResolvedValue({
            ok: true,
            branch: 'main',
            isProtectedBranch: true,
            stagedFiles: ['a.ts'],
            stagedSummary: 'a.ts | 2 ++',
            suggestedMessage: 'feat: add demo',
            truncated: false,
        });
        pushSessionGitBranch
            .mockResolvedValueOnce({ ok: false, error: 'protected', requiresProtectedConfirm: true })
            .mockResolvedValueOnce({ ok: true, remote: 'origin', branch: 'main', output: 'ok' });
        previewSessionGitPr.mockResolvedValue({
            ok: true,
            provider: 'gitlab',
            branch: 'feat/demo',
            baseBranch: 'develop',
            remoteUrl: 'https://gitlab.example.org/team/app',
            canCreateViaGh: false,
            createUrl: 'https://gitlab.example.org/team/app/-/merge_requests/new',
            suggestedTitle: 'feat: demo PR',
            suggestedBody: '## Changes\n- abc',
        });
        createSessionGitPr.mockResolvedValue({
            ok: true,
            url: 'https://gitlab.example.org/team/app/-/merge_requests/new',
            provider: 'gitlab',
            fallbackOnly: true,
        });
        modalConfirm.mockResolvedValue(true);

        const onRefresh = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(GitCommitBar, {
                sessionId: 's1',
                branch: 'main',
                stagedCount: 1,
                shared: false,
                onRefresh,
            }));
        });

        // 1. Draft populates suggestedMessage
        const draftBtn = tree.root.findByProps({ testID: 'git-draft-button' });
        await act(async () => { await draftBtn.props.onPress(); });
        const msgInput = tree.root.findByProps({ testID: 'git-commit-message-input' });
        expect(msgInput.props.value).toBe('feat: add demo');

        // 2. Push prompts second confirmation when requiresProtectedConfirm is true
        const pushBtn = tree.root.findByProps({ testID: 'git-push-button' });
        await act(async () => { await pushBtn.props.onPress(); });
        expect(pushSessionGitBranch).toHaveBeenNthCalledWith(1, 's1');
        expect(pushSessionGitBranch).toHaveBeenNthCalledWith(2, 's1', { confirmProtectedBranch: true });

        // 3. Create PR uses suggestedTitle/baseBranch/suggestedBody and opens returned URL
        const prBtn = tree.root.findByProps({ testID: 'git-pr-button' });
        await act(async () => { await prBtn.props.onPress(); });
        expect(tree.root.findByProps({ testID: 'git-pr-title-input' }).props.value).toBe('feat: demo PR');
        expect(tree.root.findByProps({ testID: 'git-pr-base-input' }).props.value).toBe('develop');
        const prSubmit = tree.root.findByProps({ testID: 'git-pr-submit-button' });
        await act(async () => { await prSubmit.props.onPress(); });
        expect(createSessionGitPr).toHaveBeenCalledWith('s1', {
            title: 'feat: demo PR',
            baseBranch: 'develop',
            body: '## Changes\n- abc',
        });
        expect(openExternalUrl).toHaveBeenCalledWith('https://gitlab.example.org/team/app/-/merge_requests/new');
    });

    it('launches a separate read-only heterogeneous review session instead of self-reviewing in the current session', async () => {
        machineSpawnNewSession.mockResolvedValue({ type: 'success', sessionId: 'review-s2' });
        sendMessage.mockResolvedValue(undefined);
        const onSend = vi.fn();

        let tree: any;
        await act(async () => {
            tree = create(React.createElement(CrossModelReviewBar, {
                sessionId: 's1',
                branch: 'feat/demo',
                findings: [],
                selectedIds: new Set<string>(),
                onFindingsChange: vi.fn(),
                onToggleFinding: vi.fn(),
                onSend,
            }));
        });

        const launchBtn = tree.root.findByProps({ testID: 'cross-review-launch-button' });
        await act(async () => { await launchBtn.props.onPress(); });
        expect(machineSpawnNewSession).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'm1',
            directory: '/repo/demo',
            agent: 'codex', // distinct from current session flavor 'claude'
            permissionMode: 'plan',
            isSideChat: true,
            parentSessionId: 's1',
        }));
        expect(sendMessage).toHaveBeenCalledWith('review-s2', expect.stringContaining('"findings"'));
        expect(onSend).not.toHaveBeenCalled();
    });
});
