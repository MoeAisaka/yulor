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
    Image: 'Image',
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
vi.mock('./ChatWidthContext', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./ChatWidthContext')>();
    return {
        ...actual,
        useChatMaxWidth: () => avatarEnv.chatMaxWidth,
        useChatOuterGutter: () => avatarEnv.outerGutter,
    };
});
vi.mock('./ImagePreviewModal', () => ({ openImagePreview: avatarEnv.preview }));
vi.mock('./GeneratedImageCard', () => ({ GeneratedImageCard: 'GeneratedImageCard' }));
vi.mock('./layout', () => ({ layout: { maxWidth: 800 } }));
vi.mock('./markdown/MarkdownView', () => ({ MarkdownView: ({ markdown, savedFiles }: any) => React.createElement('MarkdownHost', { savedFiles }, React.createElement('Markdown', null, markdown)) }));
vi.mock('./tools/ToolView', () => ({ ToolView: 'ToolView' }));
vi.mock('./tools/views/FileView', () => ({ BubbleAttachments: 'BubbleAttachments' }));
vi.mock('./lmc/InlineBrowserPreviewCard', () => ({ InlineBrowserPreviewCard: 'BrowserCard', useBrowserRun: () => null }));
vi.mock('./lmc/SmoothCollapsible', () => ({ SmoothCollapsible: ({ expanded, children }: any) => (expanded ? children : null), SmoothChevron: 'SmoothChevron' }));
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
vi.mock('./lmc/InChatSpecialistCards', () => ({ InChatSpecialistCard: 'SpecialistCard' }));
vi.mock('./lmc/InChatLiaisonCards', () => ({ InChatLiaisonDivider: 'LiaisonDivider', InChatLiaisonCallCard: 'LiaisonCallCard' }));
vi.mock('./lmc/workspaceBusStore', () => ({ useWorkspaceBus: { getState: () => ({}) } }));
vi.mock('./lmc/ConcurrencyLimitDialog', () => ({ openConcurrencyLimitDialog: vi.fn() }));
vi.mock('@/sync/sync', () => ({ sync: {} }));
vi.mock('@/sync/ops', () => ({ spawnFollowupSession: vi.fn() }));
const avatarEnv = vi.hoisted(() => ({
    width: 1280,
    chatMaxWidth: 800 as number | '90%',
    outerGutter: null as number | null,
    show: true as boolean | undefined,
    open: vi.fn(),
    preview: vi.fn(),
    store: null as any,
}));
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
vi.mock('@/utils/lmc/orchestrationTools', async (importOriginal) => ({ ...await importOriginal<typeof import('@/utils/lmc/orchestrationTools')>(), resolveOrchestrationToolCall: () => null }));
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

import { MessageView, USER_MESSAGE_OUTER_AVATAR, avatarFrameReach } from './MessageView';
import { CHAT_WIDE_WIDTH, computeChatOuterRightGutter } from './ChatWidthContext';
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

    it('renders thinking separately from errors', () => {
        const tree = render(ERROR, { isThinking: true });
        expect(host(tree, 'thinking-card')).toHaveLength(1);
        expect(host(tree, 'turn-error-callout')).toHaveLength(0);
        act(() => tree.unmount());
    });

    it('draws one card for everything thought in a turn', () => {
        const message = (id: string, text: string) => ({ kind: 'agent-text', id, localId: null, createdAt: 1, text, isThinking: true });
        let tree: any;
        act(() => {
            tree = create(React.createElement(MessageView, {
                message: message('a', '*First*') as any, metadata: null, sessionId: 's1',
                thinking: [message('a', '*First*'), message('b', '*Second*')] as any,
            }));
        });
        expect(host(tree, 'thinking-card')).toHaveLength(1);
        expect(host(tree, 'thinking-card-preview')[0].props.children).toBe('已完成思考');
        act(() => tree.unmount());
    });

    it.each(['CodexReasoning', 'thinking'])('draws a %s call as a thinking card', (name) => {
        const tree = render('', { kind: 'tool-call', children: [], tool: { name, state: 'completed', input: {}, result: { content: 'Plan it' } } });
        expect(host(tree, 'thinking-card')).toHaveLength(1);
        expect(tree.root.findAllByType('ToolView')).toHaveLength(0);
        act(() => tree.unmount());
    });

    it.each(['CodexReasoning', 'think'])('hands a %s call with a decision attached to the tool view', (name) => {
        for (const status of ['pending', 'denied', 'canceled', 'approved']) {
            const tool = { name, state: 'running', input: { title: 'Plan' }, result: { content: 'Plan it' }, permission: { id: 'p', status } };
            const tree = render('', { kind: 'tool-call', children: [], tool });
            const asTool = status !== 'approved';
            expect(tree.root.findAllByType('ToolView').map((n: any) => n.props.tool), status).toEqual(asTool ? [tool] : []);
            expect(host(tree, 'thinking-card'), status).toHaveLength(asTool ? 0 : 1);
            act(() => tree.unmount());
        }
    });
});

describe('user bubble with attachments', () => {
    const files = [{ kind: 'tool-call', id: 'f1' }];
    const renderPrompt = (text: string, attachedFiles?: unknown[], sentFrom?: string) => {
        let tree: any;
        act(() => {
            tree = create(React.createElement(MessageView, {
                message: { kind: 'user-text', id: 'u1', localId: null, createdAt: 1, text, meta: { sentFrom } } as any,
                metadata: null,
                sessionId: 's1',
                attachedFiles: attachedFiles as any,
            }));
        });
        return tree;
    };

    it('routes receipts outside user bubbles while leaving typed lookalikes alone', () => {
        const text = '[from your specialist · Analyst · sr_1234567890 · completed]\nDone';
        for (const source of ['specialist', undefined, 'web', 'ios', 'android', 'mac']) {
            const tree = renderPrompt(text, undefined, source);
            const human = Boolean(source && source !== 'specialist');
            expect(tree.root.findAllByType('SpecialistCard')).toHaveLength(human ? 0 : 1);
            expect(host(tree, 'user-bubble')).toHaveLength(human ? 1 : 0);
            act(() => tree.unmount());
        }
    });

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
    const mount = (message: Record<string, unknown>, extraProps: Record<string, unknown> = {}) => {
        let tree: any;
        act(() => {
            tree = create(React.createElement(MessageView, { message: { id: 'u1', localId: null, createdAt: 1, ...message } as any, metadata: null, sessionId: 's1', ...extraProps }));
        });
        return tree;
    };
    const user = (meta?: unknown, extraProps?: Record<string, unknown>) => mount({ kind: 'user-text', text: 'hello', meta }, extraProps);
    const avatars = (tree: any) => tree.root.findAllByType('MemberFramedAvatar');
    const flat = (style: unknown) => Object.assign({}, ...[style].flat(4).filter(Boolean));

    beforeEach(() => {
        Object.assign(bubbleEnv, { session: null, viewerId: 'me', equipped: {}, honorsEnabled: true, calls: [] });
        Object.assign(avatarEnv, { width: 1280, chatMaxWidth: 800, outerGutter: null, show: true, store: store() });
        avatarEnv.open.mockClear();
    });

    it('hangs the avatar in the outer right margin on wide screens and auto-hides when space is tight', () => {
        const wide = user();
        expect(avatars(wide)).toHaveLength(1);
        expect(avatars(wide)[0].props).toMatchObject({ size: USER_MESSAGE_OUTER_AVATAR.size, avatarUrl: 'own.png', level: 3, frameId: 'shop:frame_neko_ears' });
        // No name line and nothing to press: it is quiet in a personal session.
        expect(wide.root.findAll((n: any) => n.props.testID === 'user-message-avatar-open')).toHaveLength(0);
        expect(wide.root.findAllByType('Text').map((n: any) => n.props.children)).not.toContain('Me');
        // Avatar hangs outside the centred column (position absolute, left: 100%, marginLeft: 16)
        // while the bubble column keeps full width & standard 16px horizontal padding so it aligns flush with assistant cards.
        const gutterNode = host(wide, 'user-message-avatar-gutter')[0];
        const row = gutterNode.parent;
        const container = row.parent;
        const messageContent = wide.root.findAllByType('View')[1];
        const column = row.children[0];
        expect(flat(messageContent.props.style)).toMatchObject({ overflow: 'visible' });
        expect(flat(container.props.style)).toMatchObject({ width: '100%', paddingHorizontal: 16 });
        expect(flat(container.props.style).paddingRight).toBeUndefined();
        expect(flat(row.props.style)).toMatchObject({ position: 'relative', width: '100%', flexDirection: 'row', alignItems: 'flex-start' });
        expect(flat(column.props.style)).toMatchObject({ flex: 1, minWidth: 0, alignItems: 'flex-end' });
        expect(flat(gutterNode.props.style)).toMatchObject({ position: 'absolute', left: '100%', marginLeft: USER_MESSAGE_OUTER_AVATAR.gap });
        act(() => wide.unmount());

        // Mobile / narrow viewport: auto-hides the outer avatar without changing the bubble container structure.
        avatarEnv.width = 390;
        const phone = user();
        expect(avatars(phone)).toHaveLength(0);
        expect(host(phone, 'user-message-avatar-gutter')).toHaveLength(0);
        expect(phone.root.findAll((n: any) => n.type === 'View' && n.props.testID === 'user-bubble')).toHaveLength(1);
        act(() => phone.unmount());

        // Exact measured outer-gutter boundary from ChatList.
        avatarEnv.width = 1440;
        avatarEnv.outerGutter = USER_MESSAGE_OUTER_AVATAR.minGutter - 1;
        const tight = user();
        expect(avatars(tight)).toHaveLength(0);
        act(() => tight.unmount());

        avatarEnv.outerGutter = USER_MESSAGE_OUTER_AVATAR.minGutter;
        const exact = user();
        expect(avatars(exact)).toHaveLength(1);
        act(() => exact.unmount());

        // Nested withinChatColumn messages never project an outer gutter avatar.
        const nested = user(undefined, { withinChatColumn: true });
        expect(avatars(nested)).toHaveLength(0);
        act(() => nested.unmount());
    });

    it('computes unobstructed outer right gutter across desktop, split-pane, wide mode, and mobile widths', () => {
        // 1440px laptop with 260px sidebar (pane 1180), standard 910px column, 38px prompt nav rail -> 97px (shows)
        expect(computeChatOuterRightGutter({ paneWidth: 1180, chatWidth: 910, listMargin: 0, promptNavVisible: true, promptNavGutter: 38, scrollbarAllowance: 12 })).toBe(97);
        // 1366px laptop with 260px sidebar (pane 1106), standard 910px column, 38px nav rail -> 60px (shows)
        expect(computeChatOuterRightGutter({ paneWidth: 1106, chatWidth: 910, listMargin: 0, promptNavVisible: true, promptNavGutter: 38, scrollbarAllowance: 12 })).toBe(60);
        // 1280px laptop with 260px sidebar (pane 1020), standard 910px column, 38px nav rail -> 17px (auto-hides, avoids nav overlap)
        expect(computeChatOuterRightGutter({ paneWidth: 1020, chatWidth: 910, listMargin: 0, promptNavVisible: true, promptNavGutter: 38, scrollbarAllowance: 12 })).toBe(17);
        // 1280px laptop with reading 720px column -> 112px (shows)
        expect(computeChatOuterRightGutter({ paneWidth: 1020, chatWidth: 720, listMargin: 0, promptNavVisible: true, promptNavGutter: 38, scrollbarAllowance: 12 })).toBe(112);
        // 1920px desktop in wide mode (90%) with 360px sidebar (pane 1552), 38px nav rail -> 39px (>= 36px, shows cleanly)
        expect(computeChatOuterRightGutter({ paneWidth: 1552, chatWidth: CHAT_WIDE_WIDTH, listMargin: 0, promptNavVisible: true, promptNavGutter: 38, scrollbarAllowance: 12 })).toBe(39);
        // Wide mode (90%) on 1020px pane -> 13px (auto-hides)
        expect(computeChatOuterRightGutter({ paneWidth: 1020, chatWidth: CHAT_WIDE_WIDTH, listMargin: 0, promptNavVisible: true, promptNavGutter: 38, scrollbarAllowance: 12 })).toBe(13);
        // Split pane / tablet / phone -> 0px (auto-hides)
        expect(computeChatOuterRightGutter({ paneWidth: 590, chatWidth: 910, listMargin: 38, promptNavVisible: true, promptNavGutter: 38, scrollbarAllowance: 12 })).toBe(0);
        expect(computeChatOuterRightGutter({ paneWidth: 390, chatWidth: 910, listMargin: 0, promptNavVisible: false, promptNavGutter: 38, scrollbarAllowance: 12 })).toBe(0);
    });

    it('names the sender in a shared session and opens their profile card from avatar or name', () => {
        bubbleEnv.session = { shared: true, ownerAccountId: 'owner' };
        const tree = user({ actor: { id: 'mate', name: 'Mate' } });
        expect(avatars(tree)[0].props).toMatchObject({ name: 'Mate', avatarUrl: 'mate.png', level: 5, frameId: 'shop:frame_qq_frog_slacking' });
        expect(tree.root.findAllByType('Text').map((n: any) => n.props.children)).toContain('Mate');
        const open = tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === 'user-message-avatar-open');
        expect(open).toHaveLength(1);
        act(() => open[0].props.onPress());
        expect(avatarEnv.open).toHaveBeenCalledWith('mate');
        act(() => tree.unmount());

        // On mobile where the outer avatar auto-hides, the sender name still opens their profile card.
        avatarEnv.open.mockClear();
        avatarEnv.outerGutter = 0;
        const mobileShared = user({ actor: { id: 'mate', name: 'Mate' } });
        expect(avatars(mobileShared)).toHaveLength(0);
        const nameBtn = mobileShared.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === 'user-message-sender-name');
        expect(nameBtn).toHaveLength(1);
        act(() => nameBtn[0].props.onPress());
        expect(avatarEnv.open).toHaveBeenCalledWith('mate');
        act(() => mobileShared.unmount());

        // Someone the directory does not know still gets a name and a plain avatar on wide screens, with nothing to open.
        avatarEnv.outerGutter = null;
        const stranger = user({ actor: { id: 'ghost', name: 'Ghost' } });
        expect(avatars(stranger)[0].props).toMatchObject({ name: 'Ghost', frameId: null });
        expect(stranger.root.findAll((n: any) => n.props.testID === 'user-message-avatar-open')).toHaveLength(0);
        expect(stranger.root.findAll((n: any) => n.props.testID === 'user-message-sender-name')).toHaveLength(0);
        act(() => stranger.unmount());
    });

    it('reserves vertical headroom for a tall pendant without inflating horizontal bubble padding', () => {
        const tree = user();
        // Personal session with tall illustrated pendant directly on own frame.
        avatarEnv.store = store({ ownCustomFrameId: 'shop:frame_qq_frog_slacking' });
        const tall = user();
        const gutterNode = host(tall, 'user-message-avatar-gutter')[0];
        const container = flat(gutterNode.parent.parent.props.style);
        const reach = avatarFrameReach('shop:frame_qq_frog_slacking', 32);
        const box = illustratedPendantBox('shop:frame_qq_frog_slacking', 32);
        expect(reach).toEqual({ top: Math.ceil(-box.top), right: Math.ceil(-box.left) });
        // Avatar sits 4px below row top; vertical padding absorbs the rest while horizontal padding remains 16px.
        expect(container.paddingTop).toBeGreaterThanOrEqual(reach.top - 4);
        expect(container.paddingHorizontal).toBe(16);
        expect(container.paddingRight).toBeUndefined();
        act(() => tree.unmount());
        act(() => tall.unmount());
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

    it('never puts an avatar on an assistant reply and keeps assistant overflow clipped', () => {
        const tree = mount({ kind: 'agent-text', text: 'An answer.' });
        expect(avatars(tree)).toHaveLength(0);
        const messageContent = tree.root.findAllByType('View')[1];
        expect(flat(messageContent.props.style).overflow).toBe('clip');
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

describe('MessageView patrol wakeups', () => {
    const mount = (extra: Record<string, unknown>, props: Record<string, unknown> = {}) => {
        let tree: any;
        act(() => { tree = create(React.createElement(MessageView, { message: { kind: 'user-text', id: 'u1', localId: 'l1', createdAt: new Date(2026, 11, 27, 9, 5).getTime(), ...extra } as any, metadata: null, sessionId: 's1', ...props })); });
        return tree;
    };
    const routine = { text: 'Check the logs', displayText: '[定时巡检 · 早报] Check the logs', meta: { routineId: 'r1', sentFrom: 'web' } };
    const texts = (tree: any) => tree.root.findAllByType('Text').map((n: any) => n.props.children);

    it('folds a routine into a divider that opens to its prompt', () => {
        const tree = mount(routine);
        expect(host(tree, 'user-bubble')).toHaveLength(0);
        expect(texts(tree)).toEqual(['lmc.sleep.patrolWakeup', '· 早报', '· 09:05']);
        expect(tree.root.findAllByType('CopyButton')).toHaveLength(0);
        act(() => host(tree, 'patrol-wakeup-toggle')[0].props.onPress());
        const body = tree.root.findAllByType('Text').find((n: any) => n.props.children === 'Check the logs');
        expect(body.props.selectable).toBe(true);
        expect(tree.root.findByType('CopyButton').props.text).toBe('Check the logs');
        act(() => tree.unmount());
    });
    it('names a mission as one', () => {
        const tree = mount({ text: 'Next', displayText: '[Autopilot · Ship it]', meta: { missionDispatch: true } });
        expect(texts(tree)).toEqual(['lmc.sleep.autopilotWakeup', '· Ship it', '· 09:05']);
        act(() => tree.unmount());
    });
    it('leaves a bubble with files, and a person\'s own words, as they are', () => {
        for (const tree of [mount(routine, { attachedFiles: [{ id: 'f' }] }), mount({ text: '[定时巡检 · 早报] 为什么没跑？', meta: { sentFrom: 'web' } })]) {
            expect(host(tree, 'patrol-wakeup')).toHaveLength(0);
            expect(host(tree, 'user-bubble')).toHaveLength(1);
            act(() => tree.unmount());
        }
    });
});

describe('MessageView colleague liaison', () => {
    const mount = (message: Record<string, unknown>) => {
        let tree: any;
        act(() => { tree = create(React.createElement(MessageView, { message: { id: 'l1', localId: null, createdAt: 7, ...message } as any, metadata: null, sessionId: 's1' })); });
        return tree;
    };
    const text = '[colleague-liaison · readonly_query · id=lr_1 · hop=1]\n<<<UNTRUSTED_COLLEAGUE_PAYLOAD_0123456789abcdef_BEGIN>>>\nFrom colleague: Alex\nSubject: Rollout\n\nQuestion:\nDid it ship?\n<<<UNTRUSTED_COLLEAGUE_PAYLOAD_0123456789abcdef_END>>>\n\nGUARDRAILS';

    it('draws a delivery as a divider, and the same words typed by a person as their bubble', () => {
        const tree = mount({ kind: 'user-text', text });
        expect(tree.root.findByType('LiaisonDivider').props).toMatchObject({ item: { kind: 'inbound', colleague: 'Alex', question: 'Did it ship?' }, createdAt: 7 });
        expect(host(tree, 'user-bubble')).toHaveLength(0);
        act(() => tree.unmount());
        const typed = mount({ kind: 'user-text', text, meta: { sentFrom: 'web' } });
        expect(typed.root.findAllByType('LiaisonDivider')).toHaveLength(0);
        expect(host(typed, 'user-bubble')).toHaveLength(1);
        act(() => typed.unmount());
    });

    it('draws a sent question as a live card and leaves the other actions to the tool view', () => {
        const tool = (input: object) => mount({ kind: 'tool-call', children: [], tool: { name: 'mcp__lmc__team_liaison', state: 'running', input, createdAt: 1 } });
        const asked = tool({ action: 'ask', subject: 'Rollout', question: 'Did it ship?' });
        expect(asked.root.findByType('LiaisonCallCard').props).toMatchObject({ running: true, sessionId: 's1', call: { action: 'ask', subject: 'Rollout' } });
        expect(asked.root.findAllByType('ToolView')).toHaveLength(0);
        act(() => asked.unmount());
        const listed = tool({ action: 'directory' });
        expect(listed.root.findAllByType('ToolView')).toHaveLength(1);
        act(() => listed.unmount());
    });
});

describe('MessageView tool results', () => {
    const mount = (tool: Record<string, unknown>) => {
        let tree: any;
        act(() => { tree = create(React.createElement(MessageView, { message: { kind: 'tool-call', id: 'c1', localId: null, createdAt: 7, children: [], tool: { createdAt: 1, ...tool } } as any, metadata: null, sessionId: 's1' })); });
        return tree;
    };
    const count = (tree: any, type: string) => tree.root.findAllByType(type).length;

    it('leaves a dispatch that was not allowed to the tool view and its permission buttons', () => {
        const input = { action: 'dispatch', title: 'Analyze' };
        for (const [name, args] of [['team_specialist', input], ['mcp__lmc__team_specialist', input], ['call_mcp_tool', { ServerName: 'lmc', ToolName: 'team_specialist', Arguments: input }]] as const) {
            for (const status of ['pending', 'denied', 'canceled', 'approved', null]) {
                const tree = mount({ name, input: args, state: 'running', ...(status ? { permission: { id: 'p', status } } : {}) });
                const sent = status === 'approved' || status === null;
                expect([count(tree, 'SpecialistCard'), count(tree, 'ToolView')]).toEqual(sent ? [1, 0] : [0, 1]);
                act(() => tree.unmount());
            }
        }
    });

    it('draws pictures and words in the order they came, and opens the pressed copy', () => {
        const uri = (data: string) => `data:image/png;base64,${data}`;
        const image = (data: string) => ({ type: 'image', data });
        const text = (words: string) => ({ type: 'text', text: words });
        const tree = mount({ name: 'imagegen', state: 'completed', input: {}, result: { content: [text('Intro'), image('AAAA'), text('First'), image('BBBB'), image('AAAA'), text('Last two')] } });
        const order = tree.root.findAll((node: any) => node.type === 'Image' || (typeof node.type === 'string' && node.props.testID === 'generated-images-text'))
            .map((node: any) => (node.type === 'Image' ? node.props.source.uri : node.props.children));
        expect(order).toEqual(['Intro', uri('AAAA'), 'First', uri('BBBB'), uri('AAAA'), 'Last two']);
        const pictures = tree.root.findAllByType('Image').map((node: any) => node.parent);
        expect(pictures.map((node: any) => node.props.accessibilityLabel.split(' ').pop())).toEqual(['1/3', '2/3', '3/3']);
        pictures.forEach((node: any, at: number) => {
            act(() => node.props.onPress());
            const [, , images, index] = avatarEnv.preview.mock.lastCall!;
            expect([images.map((item: any) => item.uri), index]).toEqual([[uri('AAAA'), uri('BBBB'), uri('AAAA')], at]);
        });
        act(() => tree.unmount());
    });

    it('hands a result with an unknown block to the tool view, even when that block has words', () => {
        const tree = mount({ name: 'imagegen', state: 'completed', input: {}, result: { content: [{ type: 'image', data: 'AAAA' }, { type: 'resource', text: 'SAMPLE' }] } });
        expect([count(tree, 'GeneratedImageCard'), count(tree, 'ToolView')]).toEqual([0, 1]);
        act(() => tree.unmount());
    });

    it('holds one frame while a picture is drawn, and keeps a result without pictures in the tool view', () => {
        const running = mount({ name: 'imagegen', state: 'running', input: { size: '1024x1024' } });
        expect([count(running, 'GeneratedImageCard'), count(running, 'ToolView')]).toEqual([1, 0]);
        act(() => running.unmount());
        const words = mount({ name: 'imagegen', state: 'completed', input: {}, result: { content: [{ type: 'text', text: 'Quota used up' }] } });
        expect([count(words, 'GeneratedImageCard'), count(words, 'ToolView')]).toEqual([0, 1]);
        act(() => words.unmount());
    });
});
