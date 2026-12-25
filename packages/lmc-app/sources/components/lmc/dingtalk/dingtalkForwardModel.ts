import {
    decryptAndUploadSavedFileForDingtalk,
    getDingtalkForwardReceipts,
    sendDingtalkForward,
    upsertSessionDingtalkReceipt,
    type DingtalkForwardChannel,
    type DingtalkForwardContentMode,
    type DingtalkForwardReceipt,
    type DingtalkForwardRecipientResult,
    type DingtalkForwardTargetKind,
    type DingtalkForwardTargetsResponse,
    type ForwardableFileItem,
    type SendDingtalkForwardRequest,
} from '@/sync/apiDingtalkForward';
import type { SavedFileMeta } from '@/utils/lmc/turnSavedFiles';
import { currentSavedFileId } from '@/utils/lmc/savedFileLink';
import { t } from '@/text';

/** The server's own caps, checked here so a person hears about them before anything is uploaded. */
export const FORWARD_MAX_CHARS = 36_000;
/** Past this the server's splitter may drop the end of the message. */
export const FORWARD_COMFORTABLE_CHARS = 14_000;
export const FORWARD_NOTE_MAX = 500;
/** Upload tokens live 15 minutes on the server; one is reused only while it is clearly still good. */
const TOKEN_REUSE_MS = 12 * 60_000;

export interface ForwardRecipient {
    kind: DingtalkForwardTargetKind;
    id: string;
    channel: DingtalkForwardChannel;
    label: string;
}

export interface ForwardDialogRequest {
    sessionId: string;
    messageId: string;
    fullText: string;
    savedFiles?: ReadonlyMap<string, SavedFileMeta> | null;
    initialMode?: DingtalkForwardContentMode;
    initialExcerpt?: string;
    initialRecipients?: ForwardRecipient[];
    initialNote?: string;
    initialFileIds?: string[];
    /** Recipients that already hold the text and only miss files, by `recipientKey`. */
    initialTextDelivered?: string[];
}

export const recipientKey = (r: { kind: string; id: string; channel?: string }) => `${r.kind}:${r.channel ?? 'company'}:${r.id}`;

export function toRecipient(r: ForwardRecipient): ForwardRecipient {
    return { kind: r.kind, id: r.id, channel: r.channel, label: r.label };
}

/** Case-insensitive; every word must match somewhere. */
export function matchesQuery(query: string, ...fields: Array<string | null | undefined>): boolean {
    const haystack = fields.filter(Boolean).join(' ').toLowerCase();
    return query.trim().toLowerCase().split(/\s+/).every((word) => haystack.includes(word));
}

/** Drops people and groups that are no longer reachable, so a retry never carries a dead recipient. */
export function reachableRecipients(wanted: readonly ForwardRecipient[], targets: DingtalkForwardTargetsResponse): ForwardRecipient[] {
    const known = new Set([
        ...targets.colleagues.map(recipientKey),
        ...targets.groups.map(recipientKey),
        ...(targets.sender.selfTarget ? [recipientKey(targets.sender.selfTarget)] : []),
    ]);
    return wanted.filter((r) => known.has(recipientKey(r))).slice(0, targets.limits.maxRecipients);
}

type Paragraph = { id: string; text: string };

const joined = (paragraphs: readonly Paragraph[], ids: ReadonlySet<string>) =>
    paragraphs.filter((p) => ids.has(p.id)).map((p) => p.text).join('\n\n');

/**
 * Ticks or unticks one paragraph. Untouched picks stay in the reply's own order; once the
 * excerpt was edited by hand, a tick only appends and an untick only takes its own text out.
 */
export function toggleParagraph(excerpt: string, paragraphs: readonly Paragraph[], picked: ReadonlySet<string>, id: string): { excerpt: string; picked: Set<string> } {
    const next = new Set(picked);
    const adding = !next.delete(id);
    if (adding) next.add(id);
    if (excerpt.trim() === joined(paragraphs, picked)) return { excerpt: joined(paragraphs, next), picked: next };
    const text = paragraphs.find((p) => p.id === id)?.text ?? '';
    return {
        excerpt: adding
            ? [excerpt.trim(), text].filter(Boolean).join('\n\n')
            : excerpt.replace(text, () => '').replace(/\n{3,}/g, '\n\n').trim(),
        picked: next,
    };
}

/** The first files that fit the per-file, count and total limits. A size of 0 means unknown. */
export function filesWithinLimits(files: readonly ForwardableFileItem[], limits: DingtalkForwardTargetsResponse['limits']): string[] {
    const out: string[] = [];
    let total = 0;
    for (const file of files) {
        if (out.length >= limits.maxFiles) break;
        if (file.size > limits.maxFileBytes || total + file.size > limits.maxTotalFileBytes) continue;
        total += file.size;
        out.push(file.id);
    }
    return out;
}

export function formatFileSize(bytes: number): string {
    if (!(bytes > 0)) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
    const mb = bytes / 1024 ** 2;
    return `${mb >= 10 || Number.isInteger(mb) ? Math.round(mb) : mb.toFixed(1)} MB`;
}

const DIRECT_EXTENSIONS = /\.(?:docx?|xlsx?|pptx?|pdf|zip|rar|png|jpe?g|gif|bmp|webp)$/i;
export const willBeZipped = (name: string) => /\.[a-z0-9]{1,10}$/i.test(name) && !DIRECT_EXTENSIONS.test(name);

const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((cell) => cell.trim());

/** DingTalk has no tables, so each row becomes one list entry, as the server does it. */
function tablesAsLists(markdown: string): string {
    const lines = markdown.split('\n');
    const out: string[] = [];
    let fenced = false;
    for (let i = 0; i < lines.length; i++) {
        if (/^\s*(`{3,}|~{3,})/.test(lines[i])) fenced = !fenced;
        if (fenced || !lines[i].includes('|') || !/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '')) {
            out.push(lines[i]);
            continue;
        }
        const headers = cells(lines[i]);
        i += 1;
        while (i + 1 < lines.length && lines[i + 1].includes('|')) {
            i += 1;
            const [first, ...rest] = cells(lines[i]);
            const details = rest.map((cell, index) => (cell ? `${headers[index + 1] ?? ''}: ${cell}` : '')).filter(Boolean);
            out.push(`- **${first}**${details.length > 0 ? ` · ${details.join(' · ')}` : ''}`);
        }
    }
    return out.join('\n');
}

/**
 * What the message will look like in DingTalk. The server owns the real formatting and always
 * writes its header in Chinese, so the preview does too whatever language the app is in.
 */
export function buildForwardPreview(input: {
    senderName: string;
    department: string | null;
    note: string;
    mode: DingtalkForwardContentMode;
    markdown: string;
    files: readonly ForwardableFileItem[];
}): string {
    const header = [`> **${input.senderName}${input.department ? ` · ${input.department}` : ''}** 通过 Yulor 转发`];
    if (input.note.trim()) header.push(`> 留言：${input.note.trim().replace(/\n+/g, ' ')}`);
    const list = input.files.map((file) => `- ${file.name}`).join('\n');
    if (input.mode === 'files_only') return `${header.join('\n')}\n\n---\n\n已转发 ${input.files.length} 个文件：\n${list}`;
    const names = new Map(input.files.map((file) => [file.id.toLowerCase(), file.name]));
    let body = tablesAsLists(input.markdown)
        .replace(/!?\[([^\]]*)\]\(([^)\s]*\/saved-files\/[^)\s]+)\)/g, (_all, label: string, url: string) => {
            const id = currentSavedFileId(url)?.toLowerCase() ?? /saved-files\/([0-9a-f-]{36})/i.exec(url)?.[1].toLowerCase();
            return `📎 附件《${(id && names.get(id)) || label}》`;
        });
    if (list && !body.includes('📎 附件《')) body = `${body}\n\n---\n**随消息发送的文件**\n${list}`;
    return body.trim() ? `${header.join('\n')}\n\n---\n\n${body}` : header.join('\n');
}

/** The scanner reports fixed Chinese labels; anything it learns later still shows as it came. */
export function sensitiveHintLabel(label: string): string {
    if (label.includes('保密')) return t('dingtalk.forward.hintRestricted');
    if (label.includes('凭据')) return t('dingtalk.forward.hintCredential');
    if (label.includes('薪酬')) return t('dingtalk.forward.hintFinance');
    if (label.includes('手机号')) return t('dingtalk.forward.hintPersonal');
    return label;
}

export function recipientFailure(result: DingtalkForwardRecipientResult): string {
    if (result.textSent && result.filesFailedCount > 0) return t('dingtalk.forward.errFiles', { count: result.filesFailedCount });
    switch (result.errorCode) {
        case 'recipient_unavailable':
        case 'dingtalk_invalid_staff': return t('dingtalk.forward.errUnavailable');
        case 'dingtalk_flow_controlled': return t('dingtalk.forward.errRate');
        case 'outcome_unknown': return t('dingtalk.forward.errUnknown');
        case 'group_not_allowed': return t('dingtalk.forward.errGroup');
        case 'dingtalk_network_error':
        case 'dingtalk_token_failed': return t('dingtalk.forward.errNetwork');
        default: return result.errorCode?.startsWith('dingtalk_') ? t('dingtalk.forward.errDelivery') : t('dingtalk.forward.errGeneric');
    }
}

export class ForwardUploadError extends Error {
    constructor(readonly fileName: string, readonly cause: unknown) {
        super(fileName);
    }
}

const codeOf = (error: unknown) => (error as { code?: unknown } | null)?.code;

export function forwardFailure(error: unknown): string {
    const cause = error instanceof ForwardUploadError ? error.cause : error;
    const reason = (() => {
        switch (codeOf(cause)) {
            case 'outcome_unknown': return t('dingtalk.forward.errUnknown');
            case 'rate_limit': return t('dingtalk.forward.errRate');
            case 'not_found': return t('dingtalk.forward.errNoAccess');
            case 'dingtalk_not_bound': return t('dingtalk.forward.notBound');
            case 'company_bot_not_allowed': return t('dingtalk.forward.notAllowed');
            case 'bot_not_enabled':
            case 'not_enabled': return t('dingtalk.forward.notEnabled');
            default: return '';
        }
    })();
    if (error instanceof ForwardUploadError) return `${t('dingtalk.forward.errUpload', { name: error.fileName })}${reason ? ` ${reason}` : ''}`;
    return reason || t('dingtalk.forward.errGeneric');
}

export type ForwardProgress = { stage: 'uploading'; current: number; total: number } | { stage: 'sending' };
export type UploadTokens = Map<string, { token: string; at: number }>;

export interface ForwardRun {
    sessionId: string;
    messageId: string;
    mode: DingtalkForwardContentMode;
    markdown: string;
    note: string;
    recipients: readonly ForwardRecipient[];
    files: readonly ForwardableFileItem[];
    maxFileBytes: number;
    /** Recipients that already have the text: they get the files alone, not the reply a second time. */
    textDelivered?: ReadonlySet<string>;
    /** Kept between a send and its retry, so nothing is uploaded twice. */
    tokens: UploadTokens;
    /** Kept like the tokens: a batch whose outcome was never learned is sent again under its old id. */
    requestIds?: Map<string, string>;
    /** Receipts this message had before the send, to recognise the new one if the answer gets lost. */
    knownReceiptIds?: ReadonlySet<string>;
    onProgress: (progress: ForwardProgress) => void;
}

// What was written in an excerpt is not kept in the receipt, so a retry later in this tab reads it here.
const sentText = new Map<string, string>();
export const sentTextOf = (receiptId: string) => sentText.get(receiptId);
function rememberSentText(receiptId: string, text: string) {
    sentText.set(receiptId, text);
    if (sentText.size > 40) sentText.delete(sentText.keys().next().value!);
}

function newRequestId(): string {
    const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    return `dtreq_${random}`;
}

const RECEIPT_POLL_MS = 3_000;
const RECEIPT_POLLS = 20;

/**
 * The request can be cut off while the server is still working through ten recipients.
 * Calling that a failure would invite a second copy, so the receipt decides.
 */
async function sendAndSettle(payload: SendDingtalkForwardRequest, known: ReadonlySet<string>): Promise<DingtalkForwardReceipt> {
    try {
        return (await sendDingtalkForward(payload)).receipt;
    } catch (error) {
        if (typeof (error as { status?: unknown } | null)?.status === 'number') throw error;
        const wanted = payload.recipients.map(recipientKey).sort().join('|');
        for (let i = 0; i < RECEIPT_POLLS; i++) {
            await new Promise((resolve) => setTimeout(resolve, RECEIPT_POLL_MS));
            const { receipts } = await getDingtalkForwardReceipts(payload.sessionId).catch(() => ({ receipts: [] }));
            const found = receipts.find((r) => r.messageId === payload.messageId && !known.has(r.id)
                && r.contentMode === payload.contentMode && r.recipients.map(recipientKey).sort().join('|') === wanted);
            if (found) {
                upsertSessionDingtalkReceipt(found);
                return found;
            }
        }
        throw Object.assign(new Error('outcome unknown'), { code: 'outcome_unknown' });
    }
}

/** Uploads each file once per robot that needs it, then sends. Throws only when nobody was reached. */
export async function runForward(run: ForwardRun): Promise<DingtalkForwardRecipientResult[]> {
    const ids = run.files.map((file) => file.id);
    const filesAlone = (r: ForwardRecipient) => run.mode !== 'files_only' && ids.length > 0 && Boolean(run.textDelivered?.has(recipientKey(r)));
    const batches = [
        { mode: run.mode, recipients: run.recipients.filter((r) => !filesAlone(r)) },
        { mode: 'files_only' as const, recipients: run.recipients.filter(filesAlone) },
    ].filter((batch) => batch.recipients.length > 0);

    const upload = async () => {
        const channels = [...new Set(run.recipients.map((r) => r.channel))];
        const missing = channels.flatMap((channel) => run.files.map((file) => ({ channel, file, key: `${channel}:${file.id}` })))
            .filter(({ key }) => Date.now() - (run.tokens.get(key)?.at ?? 0) > TOKEN_REUSE_MS);
        for (const [index, { channel, file, key }] of missing.entries()) {
            run.onProgress({ stage: 'uploading', current: index + 1, total: missing.length });
            try {
                const done = await decryptAndUploadSavedFileForDingtalk({ sessionId: run.sessionId, fileId: file.id, channel, maxBytes: run.maxFileBytes });
                run.tokens.set(key, { token: done.uploadToken, at: Date.now() });
            } catch (error) {
                throw new ForwardUploadError(file.name, error);
            }
        }
        run.onProgress({ stage: 'sending' });
    };
    const send = async (batch: typeof batches[number]): Promise<DingtalkForwardReceipt> => {
        const channels = [...new Set(batch.recipients.map((r) => r.channel))];
        const note = run.note.trim();
        const payload: SendDingtalkForwardRequest = {
            sessionId: run.sessionId,
            messageId: run.messageId,
            contentMode: batch.mode,
            ...(batch.mode !== 'files_only' ? { markdown: run.markdown.trim() } : {}),
            ...(note ? { note } : {}),
            recipients: batch.recipients.map(({ kind, id, channel }) => ({ kind, id, channel })),
            ...(ids.length > 0 ? { uploads: channels.flatMap((channel) => ids.map((assetId) => ({ uploadToken: run.tokens.get(`${channel}:${assetId}`)!.token, assetId }))) } : {}),
        };
        // The server delivers one id once. The id belongs to exactly this content: another message,
        // other recipients or fresh upload tokens are a new batch.
        const batchKey = JSON.stringify(payload);
        const requestId = requestIds.get(batchKey) ?? newRequestId();
        requestIds.set(batchKey, requestId);
        const receipt = await sendAndSettle({ ...payload, requestId }, known).catch((error) => {
            if (codeOf(error) !== 'outcome_unknown') requestIds.delete(batchKey);
            throw error;
        });
        requestIds.delete(batchKey);
        known.add(receipt.id);
        if (batch.mode !== 'files_only') rememberSentText(receipt.id, run.markdown.trim());
        return receipt;
    };

    const known = new Set(run.knownReceiptIds);
    const requestIds = run.requestIds ?? new Map<string, string>();
    await upload();
    const results: DingtalkForwardRecipientResult[] = [];
    let reached = false;
    let lastError: unknown = null;
    for (const batch of batches) {
        try {
            let receipt: DingtalkForwardReceipt;
            try {
                receipt = await send(batch);
            } catch (error) {
                if (codeOf(error) !== 'upload_token_invalid') throw error;
                run.tokens.clear();
                await upload();
                receipt = await send(batch);
            }
            reached = true;
            results.push(...receipt.recipients);
        } catch (error) {
            lastError = error;
            results.push(...batch.recipients.map((r) => ({
                ...r, status: 'failed' as const, errorCode: typeof codeOf(error) === 'string' ? String(codeOf(error)) : undefined,
                textSent: batch.mode === 'files_only' && run.mode !== 'files_only', filesSentCount: 0, filesFailedCount: ids.length,
            })));
        }
    }
    if (!reached) throw lastError;
    return results;
}

/** Later answers win, so a retry turns its own rows green and leaves the others alone. */
export function mergeResults(previous: readonly DingtalkForwardRecipientResult[], next: readonly DingtalkForwardRecipientResult[]): DingtalkForwardRecipientResult[] {
    const byKey = new Map(next.map((r) => [recipientKey(r), r]));
    const merged = previous.map((r) => byKey.get(recipientKey(r)) ?? r);
    const known = new Set(previous.map(recipientKey));
    return [...merged, ...next.filter((r) => !known.has(recipientKey(r)))];
}

/** One line per person or group: how the most recent attempt to reach them ended. Receipts come newest first. */
export function latestDeliveries(receipts: readonly DingtalkForwardReceipt[]): Array<DingtalkForwardRecipientResult & { sentAt: number }> {
    const seen = new Map<string, DingtalkForwardRecipientResult & { sentAt: number }>();
    for (const receipt of receipts) {
        for (const r of receipt.recipients) if (!seen.has(recipientKey(r))) seen.set(recipientKey(r), { ...r, sentAt: receipt.sentAt });
    }
    return [...seen.values()];
}

/** Who in this receipt still has not been reached by it or by anything sent later. */
export function openFailures(receipt: DingtalkForwardReceipt, receipts: readonly DingtalkForwardReceipt[]): DingtalkForwardRecipientResult[] {
    const latest = new Map(latestDeliveries(receipts).map((r) => [recipientKey(r), r]));
    return receipt.recipients.filter((r) => r.status === 'failed'
        && latest.get(recipientKey(r))?.status === 'failed' && latest.get(recipientKey(r))?.sentAt === receipt.sentAt);
}
