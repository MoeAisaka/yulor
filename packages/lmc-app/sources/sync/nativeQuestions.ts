import type { Message } from './typesMessage';
import type { Session } from './storageTypes';
import type { MessageMeta } from './typesMessageMeta';
import { compareDisplayMessages } from './messageDisplayOrder';

export type NativeQuestionAnswers = NonNullable<MessageMeta['nativeQuestionAnswer']>['answers'];
export interface NativeQuestion {
    id: string;
    header: string;
    question: string;
    options: { label: string }[];
    multiSelect: boolean;
}

/** Antigravity sends string choices, unlike Claude's label/description objects. */
export function normalizeNativeQuestions(callId: string, input: unknown): NativeQuestion[] {
    const rows = (input as { questions?: unknown } | null)?.questions;
    if (!callId || !Array.isArray(rows) || rows.length === 0) return [];
    if (rows.some(row => !row || typeof row.question !== 'string' || !row.question.trim()
        || !Array.isArray(row.options) || row.options.length === 0
        || row.options.some((option: unknown) => typeof option !== 'string' || !option.trim())
        || new Set(row.options).size !== row.options.length
        || (row.is_multi_select !== undefined && typeof row.is_multi_select !== 'boolean'))) return [];
    return rows.map((row, index) => ({
        id: `${callId}:${index}`,
        header: typeof row.header === 'string' && row.header.trim() ? row.header : `${index + 1}`,
        question: row.question,
        options: row.options.map((label: string) => ({ label })),
        multiSelect: row.is_multi_select === true,
    }));
}

export function formatNativeQuestionAnswer(questions: NativeQuestion[], answers: NativeQuestionAnswers): string {
    if (questions.length === 0 || Object.keys(answers).some(id => !questions.some(question => question.id === id))) {
        throw new Error('Invalid question answer');
    }
    return questions.map(question => {
        const selected = answers[question.id];
        if (!Array.isArray(selected) || selected.length === 0 || (!question.multiSelect && selected.length !== 1)
            || new Set(selected).size !== selected.length
            || selected.some(label => !question.options.some(option => option.label === label))) {
            throw new Error('Invalid question answer');
        }
        return `${question.question}\n${selected.join('\n')}`;
    }).join('\n\n');
}

type NativeQuestionState =
    | { status: 'pending' | 'superseded' | 'unavailable'; answers?: never }
    | { status: 'answered'; answers: NativeQuestionAnswers };

/** Antigravity can replay the answered form as the first activity of the
 * reply turn, with a new call ID — whether the user clicked the card's
 * Submit button (`meta.nativeQuestionAnswer`) or typed a manual text reply.
 * Compare the full normalized form against the explicitly answered call or the
 * immediately preceding unanswered `ask_question`.
 */
export function getReplayedNativeQuestionIds(messages: readonly Message[]): Set<string> {
    const replayed = new Set<string>();
    const calls = new Map<string, { input: unknown; seq: number }>();
    for (const message of messages) {
        if (message.kind === 'tool-call' && message.tool.name === 'ask_question'
            && message.tool.callId && message.serverSeq !== undefined) {
            calls.set(message.tool.callId, { input: message.tool.input, seq: message.serverSeq });
        }
    }
    if (calls.size === 0) return replayed;

    const ordered = messages
        .filter((message) => message.serverSeq !== undefined)
        .sort((a, b) => (a.serverSeq! - b.serverSeq!) || (a.createdAt - b.createdAt));

    let lastPendingQuestion: { callId: string; form: string } | null = null;
    let expected: { callId: string; form: string } | null = null;

    for (const message of ordered) {
        if (message.kind === 'user-text') {
            expected = null;
            const answer = message.meta?.nativeQuestionAnswer;
            if (answer) {
                const original = calls.get(answer.toolCallId);
                if (original && original.seq < message.serverSeq!) {
                    const questions = normalizeNativeQuestions(answer.toolCallId, original.input);
                    if (questions.length) expected = { callId: answer.toolCallId, form: JSON.stringify(questions) };
                }
            } else if (lastPendingQuestion) {
                expected = lastPendingQuestion;
            }
            lastPendingQuestion = null;
            continue;
        }
        if (message.kind === 'agent-event'
            && (message.event.type === 'queue-released' || message.event.type === 'ready' || message.event.type === 'engine-switch-cancelled')) {
            continue;
        }
        if (message.kind === 'agent-text' && (message.isThinking || message.text.trim().length === 0)) {
            continue;
        }
        if (message.kind === 'tool-call' && message.tool.name === 'ask_question' && message.tool.callId) {
            if (expected
                && message.tool.callId !== expected.callId
                && JSON.stringify(normalizeNativeQuestions(expected.callId, message.tool.input)) === expected.form) {
                replayed.add(message.id);
                continue;
            }
            const questions = normalizeNativeQuestions(message.tool.callId, message.tool.input);
            lastPendingQuestion = questions.length
                ? { callId: message.tool.callId, form: JSON.stringify(questions) }
                : null;
            expected = null;
            continue;
        }
        expected = null;
    }
    return replayed;
}

/** A native ask_question has no communication RPC. A reply starts the next turn. */
export function getNativeQuestionState(messages: Message[], callId: string): NativeQuestionState {
    const question = messages.find(message => message.kind === 'tool-call'
        && message.tool.name === 'ask_question' && message.tool.callId === callId);
    // Only root transcript calls can accept a normal reply to this session.
    if (!question || question.serverSeq === undefined) return { status: 'unavailable' };
    const later = messages.filter(message => message.serverSeq !== undefined
        && compareDisplayMessages(message, question) < 0).sort(compareDisplayMessages);
    const reply = later.find(message => message.kind === 'user-text'
        && message.meta?.nativeQuestionAnswer?.toolCallId === callId);
    if (reply?.meta?.nativeQuestionAnswer) {
        return { status: 'answered', answers: reply.meta.nativeQuestionAnswer.answers };
    }
    if (later.some(message => message.kind === 'user-text'
        || (message.kind === 'tool-call' && message.tool.name === 'ask_question'))) return { status: 'superseded' };
    if (getReplayedNativeQuestionIds(messages).has(question.id)) return { status: 'superseded' };
    return { status: 'pending' };
}

interface QuestionTextShape {
    question: string;
    options: Array<{ label: string; description?: string }>;
}

function extractInteractiveQuestionShapes(toolName: string, callId: string, input: unknown): QuestionTextShape[] {
    if (toolName === 'ask_question') {
        return normalizeNativeQuestions(callId, input).map((item) => ({
            question: item.question,
            options: item.options,
        }));
    }
    if (toolName !== 'AskUserQuestion' && toolName !== 'request_user_input') {
        return [];
    }
    const rows = (input as { questions?: unknown } | null)?.questions;
    if (!Array.isArray(rows) || rows.length === 0) return [];
    const shapes: QuestionTextShape[] = [];
    for (const row of rows) {
        if (!row || typeof row !== 'object') return [];
        const q = (row as { question?: unknown }).question;
        const opts = (row as { options?: unknown }).options;
        if (typeof q !== 'string' || !q.trim() || !Array.isArray(opts) || opts.length === 0) return [];
        const normalizedOpts: Array<{ label: string; description?: string }> = [];
        for (const opt of opts) {
            if (typeof opt === 'string' && opt.trim()) {
                normalizedOpts.push({ label: opt });
            } else if (opt && typeof opt === 'object' && typeof (opt as { label?: unknown }).label === 'string' && (opt as { label: string }).label.trim()) {
                const desc = (opt as { description?: unknown }).description;
                normalizedOpts.push({
                    label: (opt as { label: string }).label,
                    description: typeof desc === 'string' && desc.trim() ? desc : undefined,
                });
            } else {
                return [];
            }
        }
        shapes.push({ question: q, options: normalizedOpts });
    }
    return shapes;
}

function normalizeInlineWhitespace(value: string): string {
    return value.trim().replace(/\s+/g, ' ');
}

function normalizeQuestionLine(value: string): string {
    let text = normalizeInlineWhitespace(value)
        .replace(/^#{1,6}\s+/, '')
        .replace(/^(?:Q\d+[.:：]\s*|\d+[.)、]\s*)/i, '');
    if (text.startsWith('**') && text.endsWith('**') && text.length > 4) {
        text = text.slice(2, -2).trim();
    }
    text = text.replace(/\s*[(（](?:select all that apply|multiple choice|multi-?select|可多选|多选)[)）]\s*$/i, '');
    return normalizeInlineWhitespace(text).replace(/[?？]+$/, '?');
}

function stripOptionLine(line: string, expectedIndex: number): string | null {
    let text = normalizeInlineWhitespace(line).replace(/^[-*•]\s+/, '');
    const bracketMatch = /^\[(\d+)\]\s*(.*)$/.exec(text);
    if (bracketMatch) {
        if (Number(bracketMatch[1]) !== expectedIndex) return null;
        text = bracketMatch[2];
    } else {
        const numberMatch = /^(\d+)[.)、]\s*(.*)$/.exec(text);
        if (numberMatch) {
            if (Number(numberMatch[1]) !== expectedIndex) return null;
            text = numberMatch[2];
        }
    }
    if (text.startsWith('**') && text.endsWith('**') && text.length > 4) {
        text = text.slice(2, -2).trim();
    }
    return normalizeInlineWhitespace(text);
}

function optionMatchesLine(line: string, expectedIndex: number, option: { label: string; description?: string }): boolean {
    const stripped = stripOptionLine(line, expectedIndex);
    if (stripped === null) return false;
    const expectedLabel = normalizeInlineWhitespace(option.label);
    if (stripped === expectedLabel) return true;
    if (option.description) {
        const expectedDesc = normalizeInlineWhitespace(option.description);
        if (
            stripped === `${expectedLabel} - ${expectedDesc}`
            || stripped === `${expectedLabel} — ${expectedDesc}`
            || stripped === `${expectedLabel}: ${expectedDesc}`
            || stripped === `${expectedLabel}：${expectedDesc}`
        ) {
            return true;
        }
    }
    return false;
}

/**
 * Antigravity ACP emits a plain-text bulleted fallback (`- [1] ...`) after an
 * `ask_question` tool call so non-interactive clients still show the choices.
 * When our UI already renders the interactive card, match that exact echo
 * verbatim so we never duplicate the prompt below the card — and never hide
 * messages that contain additional prose.
 */
export function isDuplicateQuestionEchoText(text: string, questions: readonly QuestionTextShape[]): boolean {
    if (questions.length === 0) return false;
    const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (lines.length === 0) return false;

    let cursor = 0;
    for (const item of questions) {
        if (cursor >= lines.length) return false;
        if (normalizeQuestionLine(lines[cursor]) !== normalizeQuestionLine(item.question)) {
            return false;
        }
        cursor += 1;
        for (let optIdx = 0; optIdx < item.options.length; optIdx += 1) {
            if (cursor >= lines.length) return false;
            if (!optionMatchesLine(lines[cursor], optIdx + 1, item.options[optIdx])) {
                return false;
            }
            cursor += 1;
        }
        if (cursor < lines.length) {
            const extraOption = stripOptionLine(lines[cursor], item.options.length + 1);
            if (extraOption !== null && /^(?:other|其他|其它)(?:\s*[:：].*)?$/i.test(extraOption)) {
                cursor += 1;
            }
        }
    }
    return cursor === lines.length;
}

/**
 * Find assistant text messages that are pure verbatim echoes of an interactive
 * question card emitted earlier in the same turn. Input is newest-first.
 */
export function getDuplicateQuestionTextIds(
    messages: readonly Message[],
    excludedToolIds?: ReadonlySet<string>,
): Set<string> {
    const duplicates = new Set<string>();
    let activeQuestions: QuestionTextShape[] | null = null;

    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index];
        if (message.kind === 'user-text') {
            activeQuestions = null;
            continue;
        }
        if (message.kind === 'tool-call') {
            if (excludedToolIds?.has(message.id)) continue;
            const callId = message.tool.callId ?? message.id;
            const shapes = extractInteractiveQuestionShapes(message.tool.name, callId, message.tool.input);
            if (shapes.length > 0) {
                activeQuestions = shapes;
            }
            continue;
        }
        if (message.kind === 'agent-text' && !message.isThinking && message.text.trim().length > 0 && activeQuestions) {
            if (isDuplicateQuestionEchoText(message.text, activeQuestions)) {
                duplicates.add(message.id);
                activeQuestions = null;
            }
        }
    }
    return duplicates;
}

export function canAnswerNativeQuestion(session: Session | null | undefined): boolean {
    return !!session && session.metadata?.flavor === 'agy'
        && !['archived', 'archiveRequested'].includes(session.metadata.lifecycleState ?? '')
        && (!session.shared || !!session.accessActions?.includes('send'));
}
