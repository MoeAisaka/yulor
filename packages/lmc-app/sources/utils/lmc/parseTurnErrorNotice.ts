/**
 * Recognises the one-line notice an engine runner leaves in the transcript when
 * a turn fails, e.g. `Antigravity: Antigravity did not complete the turn: ...`,
 * so it can be drawn as a status card instead of as an answer.
 *
 * Precision over recall: the text has to be nothing but the notice, and it has
 * to open with a known failure shape. An answer that merely talks about an
 * engine, a quota or a timeout must fall through and render as Markdown.
 */

export type TurnErrorKind = 'model' | 'quota' | 'auth' | 'timeout' | 'generic';

export interface TurnErrorNotice {
    engine: string;
    kind: TurnErrorKind;
    /** Technical detail with the engine name and the lead phrase removed; empty when there is none. */
    detail: string;
    /** The notice exactly as the engine wrote it, for copying into a bug report. */
    raw: string;
}

export interface TurnErrorCopy {
    /** Single-sentence calm muted notice shown directly in the transcript. */
    summary: string;
    title: string;
    hint: string;
}

const MAX_NOTICE_LENGTH = 800;
const ENGINE = 'Antigravity|Codex|Claude Code|Claude|Gemini|OpenClaw';

/** `Engine: ` or `Engine error: `, which runners put in front of a failure. */
const ENGINE_LABEL_RE = new RegExp(`^(${ENGINE})(?: error)?:\\s+`);
const ENGINE_NAME_RE = new RegExp(`^(${ENGINE})\\s+`);

/**
 * Sentences a runner writes with the engine as subject. `lead` matches from the
 * start of what follows the engine name, and includes the punctuation that sets
 * the notice apart from prose ("did not complete the turn because ..." is prose).
 */
const ENGINE_SENTENCES: ReadonlyArray<{ lead: RegExp; kind?: TurnErrorKind; keepLead?: boolean }> = [
    { lead: /^did not complete the turn:\s*/ },
    // The runner's fixed fallback names login, model and quota as things to
    // check; none of them is the diagnosis.
    { lead: /^did not complete the turn; (?=check Google login\b)/, kind: 'generic' },
    { lead: /^did not complete the turn\.?$/, kind: 'generic' },
    { lead: /^quota or rate limit reached(?::\s*|\.?$)/, kind: 'quota' },
    { lead: /^turn timed out(?::\s*|\.?$)/, kind: 'timeout' },
    { lead: /^OAuth token expired(?= mid-turn \(|\s*\(|:|\.?$)/, kind: 'auth', keepLead: true },
    { lead: /^Authentication required(?=\s*\(|:|\.?$)/, kind: 'auth', keepLead: true },
    { lead: /^model is not in this machine['’]s native catalog:\s*(?=\S+$)/, kind: 'model', keepLead: true },
    { lead: /^does not advertise effort (?=(?:variants|\S+) for \S+$)/, kind: 'model', keepLead: true },
    { lead: /^could not load the model catalog during session startup(?= \(|:|\.?$)/, kind: 'timeout', keepLead: true },
    { lead: /^conversation not found on this machine or belongs to another app(?= \(|:|\.?$)/, kind: 'generic', keepLead: true },
];

/** Failures that need no engine subject, accepted only behind an `Engine:` label. */
const LABELLED_FAILURES: ReadonlyArray<{ lead: RegExp; kind: TurnErrorKind }> = [
    { lead: /^Unknown model ID:\s*\S+$/i, kind: 'model' },
    { lead: /^RESOURCE_EXHAUSTED\b/, kind: 'quota' },
    { lead: /^(?:HTTP )?429(?: Too Many Requests)?(?::|$)/i, kind: 'quota' },
    { lead: /^(?:usage limit|rate limit|quota) (?:reached|exceeded)\b/i, kind: 'quota' },
    { lead: /^UNAUTHENTICATED\b/, kind: 'auth' },
    { lead: /^(?:HTTP )?401(?: Unauthorized)?(?::|$)/i, kind: 'auth' },
    { lead: /^unexpected status \d{3}\b/i, kind: 'generic' },
    { lead: /^(?:request|turn) timed out(?::|\.?$)/i, kind: 'timeout' },
];

/** Someone explaining a failure, rather than the failure itself. */
const CONVERSATIONAL_RE = /\b(?:I(?!\/)|let me|let's|we)\b|\*\*|`|[㐀-鿿]/;

function classifyDetail(detail: string): TurnErrorKind {
    if (/\bUnknown model ID\b|\bnative catalog\b|\bdoes not advertise effort\b|\b(?:model[_ ]not[_ ]found|unsupported model)\b/i.test(detail)) return 'model';
    if (/\bUNAUTHENTICATED\b|\b401\b|\bAuthentication required\b|\bauth_required\b|\bOAuth token expired\b/i.test(detail)) return 'auth';
    if (/\bRESOURCE_EXHAUSTED\b|\b429\b|\bquota\b|\b(?:rate|usage)[ _-]?limit/i.test(detail)) return 'quota';
    if (/\btimed[ -]?out\b|\btime-?out\b|\bDEADLINE_EXCEEDED\b/i.test(detail)) return 'timeout';
    return 'generic';
}

export function parseTurnErrorNotice(text: string | null | undefined): TurnErrorNotice | null {
    const raw = typeof text === 'string' ? text.trim() : '';
    if (!raw || raw.length > MAX_NOTICE_LENGTH || /[\r\n]/.test(raw)) return null;

    const label = ENGINE_LABEL_RE.exec(raw);
    const labelled = label ? raw.slice(label[0].length) : raw;
    const subject = ENGINE_NAME_RE.exec(labelled);
    const engine = label?.[1] ?? subject?.[1];
    if (!engine) return null;

    if (subject) {
        const sentence = labelled.slice(subject[0].length);
        for (const { lead, kind, keepLead } of ENGINE_SENTENCES) {
            const match = lead.exec(sentence);
            if (!match) continue;
            const tail = sentence.slice(match[0].length).trim();
            // Without the runner's label the sentence could open an explanation.
            if (!label && kind !== 'auth' && CONVERSATIONAL_RE.test(tail)) return null;
            return { engine, kind: kind ?? classifyDetail(tail), detail: keepLead ? sentence.trim() : tail, raw };
        }
        // `Antigravity: Antigravity ...` is only ever the runner relaying an
        // error; nobody writes the name twice. A cancelled turn is not a failure.
        if (label && label[1] === subject[1] && !/^turn cancelled\b/i.test(sentence)) {
            return { engine, kind: classifyDetail(sentence), detail: sentence.trim(), raw };
        }
        return null;
    }

    for (const { lead, kind } of LABELLED_FAILURES) {
        if (!lead.test(labelled) || CONVERSATIONAL_RE.test(labelled)) continue;
        return { engine, kind: kind === 'generic' ? classifyDetail(labelled) : kind, detail: labelled, raw };
    }
    return null;
}

const COPY: Record<'zh' | 'en', Record<TurnErrorKind, TurnErrorCopy>> = {
    zh: {
        model: {
            summary: '当前模型暂不可用，可在下方切换其他模型或思考强度后重试。',
            title: '当前模型暂不可用',
            hint: '请在下方输入框切换其他模型或思考强度，再重新发送。',
        },
        quota: {
            summary: '模型额度或频率受限，可稍后重试或切换其他模型。',
            title: '模型额度或频率受限',
            hint: '请稍后重试，或在下方输入框切换其他模型。',
        },
        auth: {
            summary: '账号授权已过期，请在运行本会话的设备上重新登录后重试。',
            title: '账号授权需要刷新',
            hint: '请在运行本会话的设备上重新登录该引擎，再重新发送。',
        },
        timeout: {
            summary: '本轮响应超时，可直接重新发送，或拆分任务后再试。',
            title: '本轮响应超时',
            hint: '可直接重新发送；任务较大时建议拆分后再试。',
        },
        generic: {
            summary: '本轮执行未完成，可直接重新发送重试。',
            title: '本轮执行未完成',
            hint: '可重新发送；若反复出现，请复制诊断信息反馈。',
        },
    },
    en: {
        model: {
            summary: 'Current model is unavailable. Switch model or effort below and try again.',
            title: 'Model unavailable on this host',
            hint: 'Switch to another model or effort in the composer below, then resend.',
        },
        quota: {
            summary: 'Model quota or rate limit reached. Try again later or switch models.',
            title: 'Quota or rate limit reached',
            hint: 'Try again later, or switch to another model in the composer below.',
        },
        auth: {
            summary: 'Engine authorization expired. Sign in again on the host device and retry.',
            title: 'Engine authorization expired',
            hint: 'Sign in to this engine again on the device running the session, then resend.',
        },
        timeout: {
            summary: 'This turn timed out. Resend to try again, or split into smaller steps.',
            title: 'Turn timed out',
            hint: 'Resend to try again, or split a large task into smaller steps.',
        },
        generic: {
            summary: 'Turn did not complete. Resend to try again.',
            title: 'Turn did not complete',
            hint: 'Resend to try again. If it keeps happening, copy the diagnostic and report it.',
        },
    },
};

export function turnErrorCopy(kind: TurnErrorKind, zh: boolean): TurnErrorCopy {
    return COPY[zh ? 'zh' : 'en'][kind];
}
