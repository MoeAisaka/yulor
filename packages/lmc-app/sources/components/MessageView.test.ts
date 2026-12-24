import '@/components/lmc/honors/bundledImageTestSetup';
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
    useWindowDimensions: () => ({ width: avatarEnv.width, height: 800 }),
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
vi.mock('./markdown/MarkdownView', () => ({ MarkdownView: ({ markdown, savedFiles }: any) => React.createElement('MarkdownHost', { savedFiles }, React.createElement('Markdown', null, markdown)) }));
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
const avatarEnv = vi.hoisted(() => ({ width: 1280, show: true as boolean | undefined, open: vi.fn(), store: null as any }));
const bubbleEnv = vi.hoisted(() => ({ session: null as any, viewerId: 'me', equipped: {} as Record<string, unknown>, honorsEnabled: true, calls: [] as unknown[][] }));
vi.mock('@/sync/storage', () => ({
    useSetting: (key: string) => (key === 'userMessageBubbleColor' ? 'purple' : key === 'personalization' ? { accent: 'rose' } : key === 'showUserMessageAvatar' ? avatarEnv.show : null),
    useSession: () => bubbleEnv.session,
    useSessionMessages: () => ({ messages: [] }),
    storage: { getState: () => ({}) },
}));
vi.mock('./lmc/honors/MemberFramedAvatar', () => ({ MemberFramedAvatar: 'MemberFramedAvatar' }));
vi.mock('./lmc/honors/MemberIdentityChip', () => ({ openMemberMiniProfile: avatarEnv.open }));
vi.mock('./lmc/settings/holidayFrameState', () => ({ useOwnTierAvatar: () => ({ avatarUrl: 'own.png', fallbackInitial: 'M', fallbackBg: 'blue', tier: null }) }));
vi.mock('@/sync/useMemberHonors', () => ({
    useHonorDirectory: () => avatarEnv.store ?? { directory: null, myHonors: null, communityConfig: { honorsEnabled: bubbleEnv.honorsEnabled, holidayFramesEnabled: true }, ownCustomFrameId: null },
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

import { MessageView, USER_MESSAGE_AVATAR_SIZE, avatarFrameReach } from './MessageView';
import { ILLUSTRATED_PENDANT_SPECS, illustratedPendantBox } from './lmc/honors/honorIllustratedAssets';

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

describe('the sender avatar beside a user bubble', () => {
    const store = (extra: Record<string, unknown> = {}) => ({
        directory: {
            viewer: { accountId: 'me' },
            members: {
                me: { accountId: 'me', displayName: 'Me', avatarUrl: 'me.png', highestTierLevel: 3, equippedFrameId: 'shop:frame_neko_ears' },
                mate: { accountId: 'mate', displayName: 'Mate', avatarUrl: 'mate.png', highestTierLevel: 5, equippedFrameId: 'shop:frame_qq_frog_slacking' },
            },
        },
        myHonors: { accountId: 'me' },
        communityConfig: { honorsEnabled: true, holidayFramesEnabled: true },
        ownCustomFrameId: null,
        ...extra,
    });
    const mount = (message: Record<string, unknown>) => {
        let tree: any;
        act(() => {
            tree = create(React.createElement(MessageView, { message: { id: 'u1', localId: null, createdAt: 1, ...message } as any, metadata: null, sessionId: 's1' }));
        });
        return tree;
    };
    const user = (meta?: unknown) => mount({ kind: 'user-text', text: 'hello', meta });
    const avatars = (tree: any) => tree.root.findAllByType('MemberFramedAvatar');
    const flat = (style: unknown) => Object.assign({}, ...[style].flat(4).filter(Boolean));

    beforeEach(() => {
        Object.assign(bubbleEnv, { session: null, viewerId: 'me', equipped: {}, honorsEnabled: true, calls: [] });
        Object.assign(avatarEnv, { width: 1280, show: true, store: store() });
        avatarEnv.open.mockClear();
    });

    it('shows your avatar alone in your own session: 32px on desktop, 26px on a narrow window', () => {
        const wide = user();
        expect(avatars(wide)).toHaveLength(1);
        expect(avatars(wide)[0].props).toMatchObject({ size: USER_MESSAGE_AVATAR_SIZE.wide, avatarUrl: 'own.png', level: 3, frameId: 'shop:frame_neko_ears' });
        // No name line and nothing to press: it is quiet in a personal session.
        expect(wide.root.findAll((n: any) => n.props.testID === 'user-message-avatar-open')).toHaveLength(0);
        expect(wide.root.findAllByType('Text').map((n: any) => n.props.children)).not.toContain('Me');
        // The avatar sits to the right of the bubble, in a full-width top-aligned row whose
        // bubble column stretches (`flex: 1`) so inner `maxWidth: '88%'` resolves against the
        // transcript width rather than shrinking short bubbles or clipping images.
        const row = avatars(wide)[0].parent.parent;
        const container = row.parent;
        const column = row.children[0];
        expect(flat(container.props.style)).toMatchObject({ width: '100%' });
        expect(flat(row.props.style)).toMatchObject({ width: '100%', flexDirection: 'row', alignItems: 'flex-start', gap: 10 });
        expect(flat(column.props.style)).toMatchObject({ flex: 1, minWidth: 0, alignItems: 'flex-end' });
        expect(row.children.at(-1)).toBe(avatars(wide)[0].parent);
        act(() => wide.unmount());

        avatarEnv.width = 639;
        const narrow = user();
        expect(avatars(narrow)[0].props.size).toBe(USER_MESSAGE_AVATAR_SIZE.narrow);
        act(() => narrow.unmount());
        avatarEnv.width = 640;
        const edge = user();
        expect(avatars(edge)[0].props.size).toBe(USER_MESSAGE_AVATAR_SIZE.wide);
        act(() => edge.unmount());
    });

    it('names the sender in a shared session and opens their profile card from the avatar', () => {
        bubbleEnv.session = { shared: true, ownerAccountId: 'owner' };
        const tree = user({ actor: { id: 'mate', name: 'Mate' } });
        expect(avatars(tree)[0].props).toMatchObject({ name: 'Mate', avatarUrl: 'mate.png', level: 5, frameId: 'shop:frame_qq_frog_slacking' });
        expect(tree.root.findAllByType('Text').map((n: any) => n.props.children)).toContain('Mate');
        const open = tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === 'user-message-avatar-open');
        expect(open).toHaveLength(1);
        act(() => open[0].props.onPress());
        expect(avatarEnv.open).toHaveBeenCalledWith('mate');
        act(() => tree.unmount());

        // Someone the directory does not know still gets a name and a plain avatar, with nothing to open.
        const stranger = user({ actor: { id: 'ghost', name: 'Ghost' } });
        expect(avatars(stranger)[0].props).toMatchObject({ name: 'Ghost', frameId: null });
        expect(stranger.root.findAll((n: any) => n.props.testID === 'user-message-avatar-open')).toHaveLength(0);
        act(() => stranger.unmount());
    });

    it('leaves room for a tall pendant so the transcript column never clips it', () => {
        bubbleEnv.session = { shared: true, ownerAccountId: 'owner' };
        const tree = user({ actor: { id: 'mate', name: 'Mate' } });
        const container = flat(avatars(tree)[0].parent.parent.parent.props.style);
        const reach = avatarFrameReach('shop:frame_qq_frog_slacking', 32);
        const box = illustratedPendantBox('shop:frame_qq_frog_slacking', 32);
        expect(reach).toEqual({ top: Math.ceil(-box.top), right: Math.ceil(-box.left) });
        // The avatar starts 4px below the row's top; the rest of the pendant's reach is padding.
        expect(container.paddingTop).toBeGreaterThanOrEqual(reach.top - 4);
        expect(container.paddingRight).toBeGreaterThanOrEqual(reach.right);
        act(() => tree.unmount());
        for (const id of Object.keys(ILLUSTRATED_PENDANT_SPECS)) for (const size of [26, 32]) {
            const r = avatarFrameReach(id, size);
            expect(r.top, id).toBeGreaterThan(0);
            expect(r.right, id).toBeGreaterThan(0);
        }
        expect(avatarFrameReach(null, 32)).toEqual({ top: 0, right: 0 });
    });

    it('hides the avatar when the setting is off, and keeps the bubble and the shared name', () => {
        avatarEnv.show = false;
        bubbleEnv.session = { shared: true, ownerAccountId: 'owner' };
        const tree = user({ actor: { id: 'mate', name: 'Mate' } });
        expect(avatars(tree)).toHaveLength(0);
        expect(tree.root.findAll((n: any) => n.type === 'View' && n.props.testID === 'user-bubble')).toHaveLength(1);
        expect(tree.root.findAllByType('Text').map((n: any) => n.props.children)).toContain('Mate');
        act(() => tree.unmount());
        // An account that never stored the setting gets the default: on.
        avatarEnv.show = undefined;
        const fresh = user();
        expect(avatars(fresh)).toHaveLength(1);
        act(() => fresh.unmount());
    });

    it('never puts an avatar on an assistant reply', () => {
        const tree = mount({ kind: 'agent-text', text: 'An answer.' });
        expect(avatars(tree)).toHaveLength(0);
        act(() => tree.unmount());
    });

    it('hands a reply its published files', () => {
        const files = new Map([['f1', { id: 'f1', name: 'a.pdf', size: 1, messageId: 't1' }]]);
        let tree: any;
        act(() => {
            tree = create(React.createElement(MessageView, { message: { kind: 'agent-text', id: 'm1', localId: null, createdAt: 1, text: 'See the file.' } as any, metadata: null, sessionId: 's1', savedFiles: files }));
        });
        expect(tree.root.findByType('Markdown').parent.props.savedFiles).toBe(files);
        act(() => tree.unmount());
    });
});
