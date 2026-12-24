import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';

const mocks = vi.hoisted(() => ({ zh: true }));
const theme = vi.hoisted(() => ({
    dark: false,
    colors: new Proxy({ input: { text: '#111' } } as Record<string, any>, { get: (target, key) => (key in target ? target[key as string] : '#111') }),
}));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (obj: any) => obj.web ?? obj.default },
    View: 'View',
}));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme }),
    StyleSheet: { hairlineWidth: 1, create: (input: any) => (typeof input === 'function' ? input(theme) : input) },
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/constants/PersonalizationStyles', () => ({ conversationMessagePadding: () => 0 }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('./ChatWidthContext', () => ({ useChatMaxWidth: () => 800 }));
vi.mock('./layout', () => ({ layout: { maxWidth: 800 } }));
vi.mock('./markdown/MarkdownView', () => ({ MarkdownView: ({ markdown }: any) => React.createElement('Markdown', null, markdown) }));
vi.mock('./tools/ToolView', () => ({ ToolView: 'ToolView' }));
vi.mock('./tools/views/FileView', () => ({ BubbleAttachments: 'BubbleAttachments' }));
vi.mock('./lmc/InlineBrowserPreviewCard', () => ({ InlineBrowserPreviewCard: 'BrowserCard', useBrowserRun: () => null }));
vi.mock('./lmc/SmoothCollapsible', () => ({ SmoothChevron: 'Chevron', SmoothCollapsible: 'Collapsible' }));
vi.mock('./lmc/settings/settingsPrimitives', () => ({
    useSettingsTokens: () => ({ tones: { warning: { fg: '#b45309', bg: '#fffbeb' }, danger: { fg: '#dc2626', bg: '#fef2f2' } } }),
}));
vi.mock('./LongPressCopyable', () => ({ LongPressCopyable: 'LongPressCopyable' }));
vi.mock('./MessageCopyButton', () => ({ MessageCopyButton: ({ text }: any) => React.createElement('CopyButton', { text }) }));
vi.mock('./MessageRichTextCopyButton', () => ({ MessageRichTextCopyButton: () => React.createElement('RichCopyButton') }));
vi.mock('./MessageImageCopyButton', () => ({ MessageImageCopyButton: () => React.createElement('ImageCopyButton') }));
vi.mock('./MessageEngineContext', () => ({ useMessageFlavor: () => 'agy' }));
vi.mock('./lmc/EngineSwitchCard', () => ({ EngineSwitchCard: 'EngineSwitchCard' }));
vi.mock('./lmc/OrchestrationCards', () => ({ EnvelopeCard: 'EnvelopeCard', MailBlock: 'MailBlock', WorkerPlumbingLine: 'WorkerPlumbingLine' }));
vi.mock('./lmc/workspaceBusStore', () => ({ useWorkspaceBus: { getState: () => ({}) } }));
vi.mock('./lmc/ConcurrencyLimitDialog', () => ({ openConcurrencyLimitDialog: vi.fn() }));
vi.mock('@/sync/sync', () => ({ sync: {} }));
vi.mock('@/sync/ops', () => ({ spawnFollowupSession: vi.fn() }));
const bubbleEnv = vi.hoisted(() => ({ session: null as any, viewerId: 'me', equipped: {} as Record<string, unknown>, honorsEnabled: true, calls: [] as unknown[][] }));
vi.mock('@/sync/storage', () => ({
    useSetting: (key: string) => (key === 'userMessageBubbleColor' ? 'purple' : key === 'personalization' ? { accent: 'rose' } : null),
    useSession: () => bubbleEnv.session,
    useSessionMessages: () => ({ messages: [] }),
    storage: { getState: () => ({}) },
}));
vi.mock('@/sync/useMemberHonors', () => ({
    useMemberHonorBubble: (accountId: string | null, isSelf: boolean) => {
        bubbleEnv.calls.push([accountId, isSelf]);
        const isSelfSender = isSelf || accountId === bubbleEnv.viewerId;
        return { bubble: bubbleEnv.equipped[isSelfSender ? bubbleEnv.viewerId : accountId ?? ''] ?? null, isSelfSender, honorsEnabled: bubbleEnv.honorsEnabled };
    },
}));
vi.mock('./lmc/honors/UserMessageBubbleShell', () => ({
    UserMessageBubbleShell: ({ children, dataSet, style, testID, ...look }: any) => React.createElement('View', { dataSet, style, testID, look }, children),
}));
vi.mock('@/sync/engineHandoff', () => ({ isHandoffDelivery: () => false }));
vi.mock('@/sync/engineSwitchProgress', () => ({ isEngineSwitchRequest: () => false, switchDurationEndingAt: () => null }));
vi.mock('@/sync/orchestrationTasks', () => ({ isMailDelivery: () => false }));
vi.mock('@/sync/orchestrationEnvelope', () => ({ parseEnvelope: () => null }));
vi.mock('@/utils/lmc/orchestrationTools', () => ({ resolveOrchestrationToolCall: () => null }));
vi.mock('@/utils/sessionUtils', () => ({ getSessionName: () => 'session' }));
vi.mock('@/utils/stoppedByUserNotice', () => ({ isAbortedByUserEventMessage: () => false }));
vi.mock('@/utils/lmc/messageBranch', () => ({ buildBranchContextPrompt: vi.fn() }));
vi.mock('@/utils/lmc/sessionConcurrency', () => ({ parseConcurrencyLimitError: () => null }));
vi.mock('@/hooks/useNavigateToSession', () => ({ useNavigateToSession: () => vi.fn() }));
vi.mock('@/modal', () => ({ Modal: {} }));
vi.mock('@/text', () => ({
    t: (key: string) => key,
    getDateLocale: () => (mocks.zh ? 'zh-CN' : 'en-US'),
    getCurrentLanguage: () => (mocks.zh ? 'zh-Hans' : 'en'),
    isChineseLanguage: (language: string) => language.startsWith('zh'),
}));

import { MessageView } from './MessageView';

const ERROR = 'Antigravity: Antigravity did not complete the turn: Unknown model ID: example-model-medium';

function render(text: string, extra: Record<string, unknown> = {}, copyText: string | undefined = text) {
    let tree: any;
    act(() => {
        tree = create(React.createElement(MessageView, {
            message: { kind: 'agent-text', id: 'm1', localId: null, createdAt: 1_700_000_000_000, text, ...extra } as any,
            metadata: null,
            sessionId: 's1',
            copyText,
        }));
    });
    return tree;
}
const host = (tree: any, testID: string) => tree.root.findAll((n: any) => typeof n.type === 'string' && n.props?.testID === testID);

describe('MessageView engine turn errors', () => {
    beforeEach(() => { mocks.zh = true; });

    it('draws a turn failure as quiet muted inline text with diagnostic collapsed by default', () => {
        const tree = render(ERROR, {}, `Earlier answer\n\n${ERROR}`);
        expect(host(tree, 'turn-error-callout')).toHaveLength(1);
        expect(host(tree, 'turn-error-title')[0].props.children).toBe('当前模型暂不可用，可在下方切换其他模型或思考强度后重试。');
        expect(host(tree, 'turn-error-detail')).toHaveLength(0);
        expect(host(tree, 'message-response-time')).toHaveLength(1);
        expect(tree.root.findAllByType('CopyButton').map((n: any) => n.props.text)).toEqual([ERROR]);
        for (const type of ['Markdown', 'RichCopyButton', 'ImageCopyButton']) expect(tree.root.findAllByType(type)).toHaveLength(0);
        expect(host(tree, 'message-branch-button')).toHaveLength(0);
        act(() => tree.unmount());
    });

    it('reveals the monospace diagnostic line when Details is pressed', () => {
        const tree = render(ERROR);
        expect(host(tree, 'turn-error-detail')).toHaveLength(0);
        act(() => host(tree, 'turn-error-detail-toggle')[0].props.onPress());
        expect(host(tree, 'turn-error-detail')).toHaveLength(1);
        expect(host(tree, 'turn-error-detail')[0].props.children).toBe('Unknown model ID: example-model-medium');
        expect(host(tree, 'turn-error-detail-toggle')[0].props.accessibilityState).toEqual({ expanded: true });
        act(() => tree.unmount());
    });

    it('localises the inline error notice to English without CJK', () => {
        mocks.zh = false;
        const tree = render(ERROR);
        expect(host(tree, 'turn-error-title')[0].props.children).toBe('Current model is unavailable. Switch model or effort below and try again.');
        expect(JSON.stringify(tree.toJSON())).not.toMatch(/[㐀-鿿]/);
        act(() => tree.unmount());
    });

    it('keeps Markdown and every action for an answer that only mentions the failure', () => {
        const tree = render('Antigravity did not complete the turn because the model ID was wrong.');
        expect(host(tree, 'turn-error-callout')).toHaveLength(0);
        for (const type of ['Markdown', 'CopyButton', 'RichCopyButton', 'ImageCopyButton']) expect(tree.root.findAllByType(type)).toHaveLength(1);
        expect(host(tree, 'message-branch-button')).toHaveLength(1);
        expect(host(tree, 'message-response-time')).toHaveLength(1);
        act(() => tree.unmount());
    });

    it('still hides thinking text', () => {
        const tree = render(ERROR, { isThinking: true });
        expect(host(tree, 'turn-error-callout')).toHaveLength(0);
        act(() => tree.unmount());
    });
});

describe('user bubble with attachments', () => {
    const files = [{ kind: 'tool-call', id: 'f1' }];
    const renderPrompt = (text: string, attachedFiles?: unknown[]) => {
        let tree: any;
        act(() => {
            tree = create(React.createElement(MessageView, {
                message: { kind: 'user-text', id: 'u1', localId: null, createdAt: 1, text } as any,
                metadata: null,
                sessionId: 's1',
                attachedFiles: attachedFiles as any,
            }));
        });
        return tree;
    };

    it('draws files above the text in one bubble with a single copy button', () => {
        const tree = renderPrompt('look at this', files);
        const bubbles = tree.root.findAll((node: any) => node.type === 'View' && node.props.dataSet?.lmcPromptBubble === 'true');
        expect(bubbles).toHaveLength(1);
        const order = bubbles[0].findAll((node: any) => node.type === 'BubbleAttachments' || node.type === 'Markdown').map((node: any) => node.type);
        expect(order).toEqual(['BubbleAttachments', 'Markdown']);
        expect(tree.root.findAllByType('CopyButton')).toHaveLength(1);
        act(() => tree.unmount());
    });

    it('keeps an attachment-only send as a bubble with no text and no copy button', () => {
        const tree = renderPrompt('', files);
        expect(tree.root.findAllByType('BubbleAttachments')).toHaveLength(1);
        expect(tree.root.findAllByType('Markdown')).toHaveLength(0);
        expect(tree.root.findAllByType('CopyButton')).toHaveLength(0);
        act(() => tree.unmount());
        const blank = renderPrompt('');
        expect(blank.toJSON()).toBeNull();
        act(() => blank.unmount());
    });
});

describe('whose bubble a prompt wears', () => {
    const prompt = (meta?: unknown, text = 'hello') => {
        let tree: any;
        act(() => {
            tree = create(React.createElement(MessageView, { message: { kind: 'user-text', id: 'u1', localId: null, createdAt: 1, text, meta } as any, metadata: null, sessionId: 's1' }));
        });
        const look = tree.root.findAll((node: any) => node.type === 'View' && node.props.testID === 'user-bubble')[0].props.look;
        act(() => tree.unmount());
        return look;
    };
    const aurora = { bubbleId: 'bubble:shop_aurora_glass' };

    beforeEach(() => {
        Object.assign(bubbleEnv, { session: null, viewerId: 'me', equipped: {}, honorsEnabled: true, calls: [] });
    });

    it('takes your free base theme and accent in your own session', () => {
        expect(prompt()).toEqual({ bubble: null, baseTheme: 'purple', accent: 'rose' });
        expect(bubbleEnv.calls.at(-1)).toEqual([null, true]);
    });

    it('lets an equipped community bubble win, unless honors are off', () => {
        bubbleEnv.equipped = { me: aurora };
        expect(prompt().bubble).toEqual(aurora);
        bubbleEnv.honorsEnabled = false;
        expect(prompt()).toMatchObject({ bubble: null, baseTheme: 'purple' });
    });

    it('attributes a shared session to the actor, then to the owner', () => {
        bubbleEnv.session = { shared: true, ownerAccountId: 'owner' };
        bubbleEnv.equipped = { mate: aurora };
        expect(prompt({ actor: { id: 'mate', name: 'Mate' } })).toMatchObject({ bubble: aurora });
        expect(bubbleEnv.calls.at(-1)).toEqual(['mate', false]);
        // A teammate without a community bubble stays neutral: your color is not theirs.
        expect(prompt({ actor: { id: 'other', name: 'Other' } })).toEqual({ bubble: null, baseTheme: 'gray', accent: 'rose' });
        expect(prompt()).toMatchObject({ baseTheme: 'gray' });
        expect(bubbleEnv.calls.at(-1)).toEqual(['owner', false]);
        // You, acting in someone's shared session, keep your own theme.
        expect(prompt({ actor: { id: 'me', name: 'Me' } })).toMatchObject({ bubble: null, baseTheme: 'purple' });
    });

    it('dresses the command chip and its argument bubble alike', () => {
        bubbleEnv.equipped = { me: aurora };
        let tree: any;
        act(() => {
            tree = create(React.createElement(MessageView, { message: { kind: 'user-text', id: 'u1', localId: null, createdAt: 1, text: '<command-name>/review</command-name><command-args>the diff</command-args>' } as any, metadata: null, sessionId: 's1' }));
        });
        const looks = tree.root.findAll((node: any) => node.type === 'View' && /^user-bubble/.test(node.props.testID ?? '')).map((node: any) => node.props.look.bubble);
        expect(looks.length).toBeGreaterThan(0);
        for (const look of looks) expect(look).toEqual(aurora);
        act(() => tree.unmount());
    });
});
