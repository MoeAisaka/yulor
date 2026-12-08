import { describe, expect, it } from 'vitest';
import { canAnswerNativeQuestion, formatNativeQuestionAnswer, getNativeQuestionState, normalizeNativeQuestions } from './nativeQuestions';
import { visibleTranscriptMessages } from './queuedMessageVisibility';
import { compareDisplayMessages } from './messageDisplayOrder';
import { MessageMetaSchema } from './typesMessageMeta';
import type { Message } from './typesMessage';
import type { Session } from './storageTypes';

const longOption = '(Recommended) ' + '保留全部历史记录并等待当前操作完成；'.repeat(8);
const input = { questions: [{ question: '如何处理这批记录？', options: [longOption, '继续观察'], is_multi_select: false }] };
const question = (callId = 'q1', seq = 10): Message => ({
    kind: 'tool-call', id: callId, localId: null, createdAt: 100, serverSeq: seq,
    tool: { callId, name: 'ask_question', input, state: 'completed', createdAt: 100, startedAt: 100, completedAt: 200, description: null }, children: [],
});
const user = (seq = 11): Message => ({ kind: 'user-text', id: 'reply', localId: null, createdAt: 50, serverSeq: seq, text: '继续' });

describe('native ask_question replies', () => {
    it('preserves the real string-array format, long choices, and multi-select without preselecting', () => {
        const questions = normalizeNativeQuestions('q1', input);
        expect(questions).toHaveLength(1);
        expect(questions[0]).toMatchObject({ question: input.questions[0].question, options: [{ label: longOption }, { label: '继续观察' }], multiSelect: false });
        expect(normalizeNativeQuestions('q2', { questions: [{ ...input.questions[0], is_multi_select: true }] })[0].multiSelect).toBe(true);
        expect(normalizeNativeQuestions('q1', { questions: [{ ...input.questions[0], options: [] }] })).toEqual([]);
        expect(normalizeNativeQuestions('q1', { questions: [{ ...input.questions[0], options: [{ label: 'wrong format' }] }] })).toEqual([]);
    });

    it('formats only the selected answers and rejects missing, forged, or extra single selections', () => {
        const questions = normalizeNativeQuestions('q1', input);
        const id = questions[0].id;
        expect(formatNativeQuestionAnswer(questions, { [id]: [longOption] })).toBe(`如何处理这批记录？\n${longOption}`);
        for (const answers of [{}, { [id]: ['forged'] }, { [id]: [longOption, '继续观察'] }]) {
            expect(() => formatNativeQuestionAnswer(questions, answers)).toThrow();
        }
        const multi = normalizeNativeQuestions('q2', { questions: [{ ...input.questions[0], is_multi_select: true }] });
        expect(formatNativeQuestionAnswer(multi, { [multi[0].id]: [longOption, '继续观察'] })).toContain(`${longOption}\n继续观察`);
    });

    it('uses durable sequence order and keeps only the latest unanswered root question interactive', () => {
        expect(getNativeQuestionState([question()], 'q1').status).toBe('pending');
        expect(getNativeQuestionState([user(), question()], 'q1').status).toBe('superseded');
        expect(getNativeQuestionState([question(), question('q2', 12)], 'q1').status).toBe('superseded');
        expect(getNativeQuestionState([question(), { ...user(), serverSeq: undefined }], 'q1').status).toBe('pending');
        expect(getNativeQuestionState([], 'q1').status).toBe('unavailable');
        const parent = question('parent');
        if (parent.kind === 'tool-call') parent.children = [question('nested', 12)];
        expect(getNativeQuestionState([parent], 'nested').status).toBe('unavailable');
    });

    it('restores the exact submitted selection after reload from message metadata', () => {
        const questions = normalizeNativeQuestions('q1', input);
        const answers = { [questions[0].id]: ['继续观察'] };
        const meta = MessageMetaSchema.parse({ nativeQuestionAnswer: { toolCallId: 'q1', answers } });
        expect(meta).toHaveProperty('nativeQuestionAnswer');
        expect(getNativeQuestionState([question(), { ...user(), meta }], 'q1')).toEqual({ status: 'answered', answers });
    });

    it('keeps the answer and original card when Antigravity replays an identical question with a new ID', () => {
        const original = question();
        const answers = { 'q1:0': ['继续观察'] };
        const answer: Message = {
            ...user(17),
            meta: { nativeQuestionAnswer: { toolCallId: 'q1', answers } },
        };
        const release: Message = {
            kind: 'agent-event', id: 'release', createdAt: 160, serverSeq: 18,
            event: { type: 'queue-released', keys: ['reply'] },
        };
        const replay = question('fresh-id', 20);
        const output: Message = { kind: 'agent-text', id: 'output', localId: null, createdAt: 201, serverSeq: 22, text: '收到。' };
        const messages = [output, replay, release, answer, original];
        expect(visibleTranscriptMessages(messages).map(message => message.id)).toEqual(['output', 'reply', 'q1']);
        expect(getNativeQuestionState(messages, 'q1')).toEqual({ status: 'answered', answers });
        expect(getNativeQuestionState(messages, 'fresh-id').status).toBe('superseded');
    });

    it('hides the replayed question card when the user answers manually in the composer', () => {
        const original = question();
        const manualReply = user(17);
        const thinking: Message = {
            kind: 'agent-text', id: 'think', localId: null, createdAt: 180, serverSeq: 18, text: 'analyzing...', isThinking: true,
        };
        const replay = question('fresh-id', 20);
        const output: Message = { kind: 'agent-text', id: 'output', localId: null, createdAt: 201, serverSeq: 22, text: '收到。' };
        const messages = [output, replay, thinking, manualReply, original];
        expect(visibleTranscriptMessages(messages).map(message => message.id)).toEqual(['output', 'think', 'reply', 'q1']);
        expect(getNativeQuestionState(messages, 'q1').status).toBe('superseded');
        expect(getNativeQuestionState(messages, 'fresh-id').status).toBe('superseded');
    });

    it('retains new questions, even with the same wording after substantive output or a different reply', () => {
        const original = question();
        const answer: Message = {
            ...user(17),
            meta: { nativeQuestionAnswer: { toolCallId: 'q1', answers: { 'q1:0': ['继续观察'] } } },
        };
        const fresh = question('fresh-id', 20);
        const changed = question('changed-id', 20);
        if (changed.kind === 'tool-call') changed.tool.input = {
            questions: [{ ...input.questions[0], options: [...input.questions[0].options, '新增选项'] }],
        };
        const nextUser = { ...user(19), id: 'next-user' };
        const output: Message = { kind: 'agent-text', id: 'output', localId: null, createdAt: 201, serverSeq: 19, text: '需要重新确认。' };
        for (const history of [
            [changed, answer, original],
            [changed, user(17), original],
            [fresh, output, answer, original],
            [fresh, output, user(17), original],
            [fresh, nextUser, answer, original],
            [fresh, nextUser, user(17), original],
            [fresh, answer],
        ]) {
            const sorted = history.sort(compareDisplayMessages);
            expect(visibleTranscriptMessages(sorted)).toEqual(sorted);
            const card = sorted.find(m => m.kind === 'tool-call' && m.id !== original.id)!;
            expect(getNativeQuestionState(sorted, card.id).status).toBe('pending');
        }
    });

    it('requires ordinary send access and an unarchived Antigravity session', () => {
        const session = { metadata: { flavor: 'agy' } } as Session;
        expect(canAnswerNativeQuestion(session)).toBe(true);
        expect(canAnswerNativeQuestion({ ...session, shared: true, accessActions: ['approve'] })).toBe(false);
        expect(canAnswerNativeQuestion({ ...session, shared: true, accessActions: ['send'] })).toBe(true);
        expect(canAnswerNativeQuestion({ ...session, metadata: { flavor: 'agy', lifecycleState: 'archived' } as any })).toBe(false);
        expect(canAnswerNativeQuestion({ ...session, metadata: { flavor: 'codex' } as any })).toBe(false);
        expect(canAnswerNativeQuestion(null)).toBe(false);
    });

    it('hides verbatim ACP fallback question text below an ask_question card while preserving real assistant prose', () => {
        const multiInput = {
            questions: [
                {
                    question: '工作流管理器的页面结构怎么调整最贴合大家日常使用？',
                    options: ['(Recommended) 按场景拆成同级子视图', '保留同页但主次反转', '维持一页式'],
                    is_multi_select: false,
                },
                {
                    question: '交互式架构图的默认进入态偏好哪种？',
                    options: ['(Recommended) 默认按当前选中业务域展示', '聚焦选中节点 2 跳上下游'],
                    is_multi_select: false,
                },
            ],
        };
        const askCard: Message = {
            kind: 'tool-call',
            id: 'ask-multi',
            localId: null,
            createdAt: 100,
            serverSeq: 10,
            tool: { callId: 'ask-multi', name: 'ask_question', input: multiInput, state: 'completed', createdAt: 100, startedAt: 100, completedAt: 120, description: null },
            children: [],
        };
        const leadIn: Message = {
            kind: 'agent-text',
            id: 'lead-in',
            localId: null,
            createdAt: 90,
            serverSeq: 9,
            text: '我整理了两个关键问题，先对齐一下：',
        };
        const fallbackEcho: Message = {
            kind: 'agent-text',
            id: 'echo',
            localId: null,
            createdAt: 130,
            serverSeq: 11,
            text: [
                '工作流管理器的页面结构怎么调整最贴合大家日常使用?',
                '',
                '- [1] (Recommended) 按场景拆成同级子视图',
                '- [2] 保留同页但主次反转',
                '- [3] 维持一页式',
                '',
                '交互式架构图的默认进入态偏好哪种?',
                '',
                '- [1] (Recommended) 默认按当前选中业务域展示',
                '- [2] 聚焦选中节点 2 跳上下游',
            ].join('\n'),
        };
        const withExtraProse: Message = {
            ...fallbackEcho,
            id: 'echo-plus-prose',
            text: `${fallbackEcho.text}\n\n补充说明：以上方案都可以回滚。`,
        };

        const newestFirst = [fallbackEcho, askCard, leadIn];
        expect(visibleTranscriptMessages(newestFirst).map((m) => m.id)).toEqual(['ask-multi', 'lead-in']);

        // Never suppress when the message contains additional real prose
        const newestFirstWithProse = [withExtraProse, askCard, leadIn];
        expect(visibleTranscriptMessages(newestFirstWithProse).map((m) => m.id)).toEqual(['echo-plus-prose', 'ask-multi', 'lead-in']);
    });
});
