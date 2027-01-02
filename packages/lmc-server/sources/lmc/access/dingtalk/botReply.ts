/**
 * Outbound replies of the DingTalk robot.
 *
 * Two channels, chosen per turn:
 *   - AI Card (when a card template is configured): one card, updated in place while the agent writes.
 *   - `sessionWebhook` Markdown: one message at the end. Used when no template is configured and as
 *     the automatic fallback whenever the card cannot be created or updated.
 *
 * Safety rules:
 *   - `sessionWebhook` arrives inside an inbound message, so it is treated as untrusted: only an
 *     https URL on DingTalk's own API hosts is ever called.
 *   - Errors never carry tokens, URLs or response bodies.
 */

import { randomUUID } from 'node:crypto';
import { DINGTALK_API_BASE, DINGTALK_OAPI_BASE, type FetchLike } from './client';
import { wrapDingtalkExternalLinks } from './forwardFormat';

export const DINGTALK_CARD_CREATE_URL = `${DINGTALK_API_BASE}/v1.0/card/instances/createAndDeliver`;
export const DINGTALK_CARD_STREAM_URL = `${DINGTALK_API_BASE}/v1.0/card/streaming`;
export const DINGTALK_CARD_UPDATE_URL = `${DINGTALK_API_BASE}/v1.0/card/instances`;
export const DINGTALK_PROACTIVE_DM_URL = `${DINGTALK_API_BASE}/v1.0/robot/oToMessages/batchSend`;
export const DINGTALK_GROUP_SEND_URL = `${DINGTALK_API_BASE}/v1.0/robot/groupMessages/send`;
export const DINGTALK_MEDIA_UPLOAD_URL = `${DINGTALK_OAPI_BASE}/media/upload`;
export const BOT_REPLY_MAX_CHARS = 12_000;
/** A single-chat answer longer than one message is split into at most this many messages. */
export const BOT_REPLY_MAX_CHUNKS = 4;
export const BOT_REPLY_THROTTLE_MS = 450;
const WEBHOOK_HOSTS = new Set(['oapi.dingtalk.com', 'api.dingtalk.com']);
const TRUNCATION_NOTE = '\n\n…（内容较长，已截断）';

export type BotReplyTimers = {
    setTimeout: (fn: () => void, ms: number) => unknown;
    clearTimeout: (handle: unknown) => void;
};

/** Returns the URL when it is a plain https URL on a DingTalk API host, otherwise null. */
export function validateDingtalkWebhookUrl(url: unknown): string | null {
    if (typeof url !== 'string' || url.length === 0 || url.length > 2048) return null;
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return null;
    }
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.port && parsed.port !== '443') return null;
    if (!WEBHOOK_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    return parsed.toString();
}

/** Keeps a reply within the channel limit and always leaves room for the suffix (the web link). */
export function boundBotReplyText(text: string, suffix = '', maxChars = BOT_REPLY_MAX_CHARS): string {
    const body = text.trim();
    const tail = suffix ? `\n\n${suffix}` : '';
    if (Array.from(body).length + tail.length <= maxChars) return body + tail;
    const room = Math.max(0, maxChars - tail.length - TRUNCATION_NOTE.length);
    return Array.from(body).slice(0, room).join('').trimEnd() + TRUNCATION_NOTE + tail;
}

/**
 * Splits a long answer into at most `maxChunks` messages of at most `maxChars` characters each,
 * cutting at a paragraph break when one is in reach, then at a line break, and only then mid-line.
 * What does not fit in the last message is cut off with the truncation note. `suffix` (the web
 * link) always ends the last message.
 */
export function splitBotReplyChunks(text: string, suffix = '', maxChars = BOT_REPLY_MAX_CHARS, maxChunks = BOT_REPLY_MAX_CHUNKS): string[] {
    const tail = suffix ? `\n\n${suffix}` : '';
    let rest = Array.from(text.trim());
    const chunks: string[] = [];
    while (chunks.length < maxChunks - 1 && rest.length + tail.length > maxChars) {
        const window = rest.slice(0, maxChars).join('');
        // A break in the second half of the window keeps messages reasonably full.
        const floor = Math.floor(window.length / 2);
        const paragraph = window.lastIndexOf('\n\n');
        const line = window.lastIndexOf('\n');
        let cutAt = paragraph >= floor ? paragraph : line >= floor ? line : -1;
        // Never slice through the middle of a `[label](url)` link or between `!` and `[` on a mid-line fallback cut.
        if (cutAt < 0) {
            const lastOpen = window.lastIndexOf('[');
            const lastClose = window.lastIndexOf(')');
            if (lastOpen >= Math.floor(floor / 2) && lastOpen > lastClose) {
                cutAt = lastOpen > 0 && window[lastOpen - 1] === '!' ? lastOpen - 1 : lastOpen;
            }
        }
        const head = cutAt >= 0 ? window.slice(0, cutAt) : window;
        chunks.push(head.trimEnd());
        rest = Array.from(rest.join('').slice(head.length).trimStart());
    }
    chunks.push(boundBotReplyText(rest.join(''), suffix, maxChars));
    return chunks.filter((chunk) => chunk.length > 0);
}

async function postJson(
    fetchImpl: FetchLike,
    url: string,
    method: 'POST' | 'PUT',
    body: unknown,
    headers: Record<string, string>,
    timeoutMs: number,
): Promise<{ status: number; body: unknown } | null> {
    try {
        const response = await fetchImpl(url, {
            method,
            headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...headers },
            body: JSON.stringify(body),
            redirect: 'error',
            signal: AbortSignal.timeout(timeoutMs),
        });
        let parsed: unknown = null;
        try {
            parsed = await response.json();
        } catch {
            parsed = null;
        }
        return { status: response.status, body: parsed };
    } catch {
        return null;
    }
}

export async function sessionWebhookResult(deps: { fetch: FetchLike; timeoutMs?: number }, input: {
    sessionWebhook: unknown;
    title: string;
    text: string;
    isGroup: boolean;
    senderStaffId?: string | null;
    wrapLinks?: boolean;
}): Promise<DingtalkSendResult> {
    const url = validateDingtalkWebhookUrl(input.sessionWebhook);
    if (!url) return { ok: false, stage: 'invalid' };
    const finalText = input.wrapLinks === false ? input.text : wrapDingtalkExternalLinks(input.text);
    const result = await postJson(deps.fetch, url, 'POST', {
        msgtype: 'markdown',
        markdown: { title: input.title, text: finalText },
        ...(input.isGroup && input.senderStaffId ? { at: { atUserIds: [input.senderStaffId] } } : {}),
    }, {}, deps.timeoutMs ?? 8_000);
    return parseDingtalkSendResponse(result);
}

export async function replyViaSessionWebhook(...args: Parameters<typeof sessionWebhookResult>): Promise<boolean> {
    return (await sessionWebhookResult(...args)).ok;
}

export type DingtalkSendMsgKey = 'sampleMarkdown' | 'sampleImageMsg' | 'sampleFile' | 'sampleAudio';
export type DingtalkSendFailure = {
    stage: 'token' | 'http' | 'network' | 'invalid';
    status?: number;
    code?: string;
};
export type DingtalkSendResult = { ok: true } | ({ ok: false } & DingtalkSendFailure);

function parseDingtalkSendResponse(
    result: { status: number; body: unknown } | null,
    opts?: { checkDmStaffLists?: boolean },
): DingtalkSendResult {
    if (!result) return { ok: false, stage: 'network' };
    const body = result.body as {
        code?: unknown;
        success?: unknown;
        errcode?: unknown;
        invalidStaffIdList?: unknown;
        flowControlledStaffIdList?: unknown;
    } | null;
    const errcode = body?.errcode;
    const hasErrcodeFailure = errcode !== undefined && errcode !== null && errcode !== 0 && errcode !== '0';
    if (result.status !== 200 || body?.success === false || hasErrcodeFailure) {
        const rawCode = typeof body?.code === 'string'
            ? body.code
            : (hasErrcodeFailure ? String(errcode) : undefined);
        return {
            ok: false,
            stage: 'http',
            status: result.status,
            ...(rawCode ? { code: rawCode.slice(0, 64) } : {}),
        };
    }
    if (opts?.checkDmStaffLists) {
        if (Array.isArray(body?.invalidStaffIdList) && body.invalidStaffIdList.length > 0) {
            return { ok: false, stage: 'http', status: result.status, code: 'invalid_staff' };
        }
        if (Array.isArray(body?.flowControlledStaffIdList) && body.flowControlledStaffIdList.length > 0) {
            return { ok: false, stage: 'http', status: result.status, code: 'flow_controlled' };
        }
    }
    return { ok: true };
}

export type DingtalkMediaFetchLike = (input: string, init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string | FormData;
    signal?: AbortSignal;
    redirect?: 'error' | 'follow' | 'manual';
}) => ReturnType<FetchLike>;

/**
 * Uploads one image or file via DingTalk's media upload API so robot messages can deliver
 * external-network-readable attachments (`sampleImageMsg` / `sampleFile`).
 * Never leaks tokens, URLs, or raw upstream bodies.
 */
export async function uploadDingtalkRobotMedia(
    deps: {
        fetch: DingtalkMediaFetchLike;
        getAppToken: () => Promise<string>;
        timeoutMs?: number;
    },
    input: {
        type: 'image' | 'file' | 'voice';
        fileName: string;
        mimeType: string;
        bytes: Uint8Array;
    },
): Promise<{ ok: true; mediaId: string } | ({ ok: false } & DingtalkSendFailure)> {
    if (!input.fileName || input.bytes.byteLength === 0) {
        return { ok: false, stage: 'invalid', code: 'empty_media' };
    }
    let token: string;
    try {
        token = await deps.getAppToken();
    } catch {
        return { ok: false, stage: 'token' };
    }
    const form = new FormData();
    const copy = new Uint8Array(input.bytes.byteLength);
    copy.set(input.bytes);
    const blob = new Blob([copy], { type: input.mimeType || 'application/octet-stream' });
    form.append('media', blob, input.fileName);
    const url = `${DINGTALK_MEDIA_UPLOAD_URL}?access_token=${encodeURIComponent(token)}&type=${encodeURIComponent(input.type)}`;
    let response;
    try {
        response = await deps.fetch(url, {
            method: 'POST',
            headers: { Accept: 'application/json' },
            body: form,
            redirect: 'error',
            signal: AbortSignal.timeout(deps.timeoutMs ?? 25_000),
        });
    } catch {
        return { ok: false, stage: 'network' };
    }
    let parsed: unknown = null;
    try {
        parsed = await response.json();
    } catch {
        parsed = null;
    }
    const body = parsed as { errcode?: unknown; media_id?: unknown; code?: unknown } | null;
    const errcode = body?.errcode;
    const okErrcode = errcode === 0 || errcode === '0';
    const mediaId = typeof body?.media_id === 'string' && body.media_id.trim().length > 0 && body.media_id.trim().length <= 512
        ? body.media_id.trim()
        : null;
    if (response.status !== 200 || !okErrcode || !mediaId) {
        const rawCode = typeof body?.code === 'string'
            ? body.code
            : (errcode !== undefined && errcode !== null && !okErrcode ? String(errcode) : 'media_upload_failed');
        return {
            ok: false,
            stage: 'http',
            status: response.status,
            code: rawCode.slice(0, 64),
        };
    }
    return { ok: true, mediaId };
}

/** Sends one robot message (`sampleMarkdown` / `sampleImageMsg` / `sampleFile`) to one user in single chat. */
export async function sendProactiveDmMessage(
    deps: {
        fetch: FetchLike;
        getAppToken: () => Promise<string>;
        timeoutMs?: number;
        onFailure?: (detail: { stage: 'token' | 'http' | 'network'; status?: number; code?: string }) => void;
    },
    input: {
        robotCode: string;
        userId: string;
        msgKey: DingtalkSendMsgKey;
        msgParam: Record<string, string>;
        wrapLinks?: boolean;
    },
): Promise<DingtalkSendResult> {
    if (!input.robotCode || !input.userId) return { ok: false, stage: 'invalid', code: 'missing_target' };
    let token: string;
    try {
        token = await deps.getAppToken();
    } catch {
        deps.onFailure?.({ stage: 'token' });
        return { ok: false, stage: 'token' };
    }
    const msgParam = input.wrapLinks !== false && input.msgKey === 'sampleMarkdown' && typeof input.msgParam.text === 'string'
        ? { ...input.msgParam, text: wrapDingtalkExternalLinks(input.msgParam.text) }
        : input.msgParam;
    const result = await postJson(deps.fetch, DINGTALK_PROACTIVE_DM_URL, 'POST', {
        robotCode: input.robotCode,
        userIds: [input.userId],
        msgKey: input.msgKey,
        msgParam: JSON.stringify(msgParam),
    }, { 'x-acs-dingtalk-access-token': token }, deps.timeoutMs ?? 8_000);
    const parsed = parseDingtalkSendResponse(result, { checkDmStaffLists: true });
    if (!parsed.ok && parsed.stage !== 'invalid') {
        deps.onFailure?.({
            stage: parsed.stage,
            ...(parsed.status !== undefined ? { status: parsed.status } : {}),
            ...(parsed.code ? { code: parsed.code } : {}),
        });
    }
    return parsed;
}

/** Sends one robot message (`sampleMarkdown` / `sampleImageMsg` / `sampleFile`) to an allowlisted group chat. */
export async function sendProactiveGroupMessage(
    deps: {
        fetch: FetchLike;
        getAppToken: () => Promise<string>;
        timeoutMs?: number;
        onFailure?: (detail: { stage: 'token' | 'http' | 'network'; status?: number; code?: string }) => void;
    },
    input: {
        robotCode: string;
        openConversationId: string;
        msgKey: DingtalkSendMsgKey;
        msgParam: Record<string, string>;
        wrapLinks?: boolean;
    },
): Promise<DingtalkSendResult> {
    if (!input.robotCode || !input.openConversationId) return { ok: false, stage: 'invalid', code: 'missing_target' };
    let token: string;
    try {
        token = await deps.getAppToken();
    } catch {
        deps.onFailure?.({ stage: 'token' });
        return { ok: false, stage: 'token' };
    }
    const msgParam = input.wrapLinks !== false && input.msgKey === 'sampleMarkdown' && typeof input.msgParam.text === 'string'
        ? { ...input.msgParam, text: wrapDingtalkExternalLinks(input.msgParam.text) }
        : input.msgParam;
    const result = await postJson(deps.fetch, DINGTALK_GROUP_SEND_URL, 'POST', {
        robotCode: input.robotCode,
        openConversationId: input.openConversationId,
        msgKey: input.msgKey,
        msgParam: JSON.stringify(msgParam),
    }, { 'x-acs-dingtalk-access-token': token }, deps.timeoutMs ?? 8_000);
    const parsed = parseDingtalkSendResponse(result, { checkDmStaffLists: true });
    if (!parsed.ok && parsed.stage !== 'invalid') {
        deps.onFailure?.({
            stage: parsed.stage,
            ...(parsed.status !== undefined ? { status: parsed.status } : {}),
            ...(parsed.code ? { code: parsed.code } : {}),
        });
    }
    return parsed;
}

/**
 * One Markdown message sent by the robot to one member in single chat, without a `sessionWebhook`.
 * It is the way out when a turn outlives its webhook, and it carries every message after the first
 * of a long answer. Single chat only: nothing here can address a group.
 */
export async function sendProactiveDmMarkdown(
    deps: {
        fetch: FetchLike;
        getAppToken: () => Promise<string>;
        timeoutMs?: number;
        onFailure?: (detail: { stage: 'token' | 'http' | 'network'; status?: number; code?: string }) => void;
    },
    input: {
        robotCode: string;
        userId: string;
        title: string;
        text: string;
        wrapLinks?: boolean;
    },
): Promise<boolean> {
    const result = await sendProactiveDmMessage(deps, {
        robotCode: input.robotCode,
        userId: input.userId,
        msgKey: 'sampleMarkdown',
        msgParam: { title: input.title, text: input.text },
        wrapLinks: input.wrapLinks,
    });
    return result.ok;
}

/** Sends one playable `sampleAudio` voice message to a single-chat user via DingTalk's robot API. */
export async function sendProactiveDmAudio(
    deps: {
        fetch: FetchLike;
        getAppToken: () => Promise<string>;
        timeoutMs?: number;
        onFailure?: (detail: { stage: 'token' | 'http' | 'network'; status?: number; code?: string }) => void;
    },
    input: {
        robotCode: string;
        userId: string;
        mediaId: string;
        durationMs: number;
    },
): Promise<boolean> {
    const cleanMediaId = input.mediaId.trim();
    if (!cleanMediaId) return false;
    const boundedDurationMs = Math.max(1_000, Math.min(600_000, Math.round(Number.isFinite(input.durationMs) ? input.durationMs : 1_000)));
    const result = await sendProactiveDmMessage(deps, {
        robotCode: input.robotCode,
        userId: input.userId,
        msgKey: 'sampleAudio',
        msgParam: {
            mediaId: cleanMediaId,
            duration: String(boundedDurationMs),
        },
        wrapLinks: false,
    });
    return result.ok;
}

export type AiCardTarget = { isGroup: boolean; conversationId: string; senderStaffId: string; robotCode: string };

/** Creates and delivers one streaming AI Card. Returns its `outTrackId`, or null when DingTalk refuses. */
export async function createAndDeliverAiCard(deps: { fetch: FetchLike; getAppToken: () => Promise<string>; timeoutMs?: number }, input: {
    cardTemplateId: string;
    contentKey: string;
    initialText: string;
    target: AiCardTarget;
    outTrackId?: string;
    /**
     * More template fields, e.g. `{ dmBar: '1' }` for the single-chat quick-action bar. They never
     * replace the streamed content field, and a group card always gets `dmBar: '0'`.
     */
    extraParams?: Record<string, string>;
}): Promise<string | null> {
    let token: string;
    try {
        token = await deps.getAppToken();
    } catch {
        return null;
    }
    const outTrackId = input.outTrackId ?? randomUUID();
    const result = await postJson(deps.fetch, DINGTALK_CARD_CREATE_URL, 'POST', {
        cardTemplateId: input.cardTemplateId,
        outTrackId,
        cardData: {
            cardParamMap: {
                ...(input.extraParams ?? {}),
                ...(input.target.isGroup ? { dmBar: '0' } : {}),
                [input.contentKey]: wrapDingtalkExternalLinks(input.initialText, { streaming: true }),
            },
        },
        callbackType: 'STREAM',
        userIdType: 1,
        ...(input.target.isGroup
            ? {
                openSpaceId: `dtv1.card//IM_GROUP.${input.target.conversationId}`,
                imGroupOpenSpaceModel: { supportForward: true },
                imGroupOpenDeliverModel: { robotCode: input.target.robotCode },
            }
            : {
                openSpaceId: `dtv1.card//IM_ROBOT.${input.target.senderStaffId}`,
                imRobotOpenSpaceModel: { supportForward: true },
                imRobotOpenDeliverModel: { spaceType: 'IM_ROBOT', robotCode: input.target.robotCode },
            }),
    }, { 'x-acs-dingtalk-access-token': token }, deps.timeoutMs ?? 8_000);
    return parseDingtalkSendResponse(result).ok ? outTrackId : null;
}

/** Run controls may also target the authenticated, allowlisted group. */
export async function createAndDeliverInteractiveCard(deps: { fetch: FetchLike; getAppToken: () => Promise<string>; timeoutMs?: number }, input: {
    cardTemplateId: string;
    cardParamMap: Record<string, string>;
    target: { senderStaffId: string; robotCode: string; groupId?: string; privateCard?: boolean };
    outTrackId?: string;
}): Promise<string | null> {
    if (!input.target.senderStaffId || !input.target.robotCode) return null;
    let token: string;
    try {
        token = await deps.getAppToken();
    } catch {
        return null;
    }
    const outTrackId = input.outTrackId ?? randomUUID();
    const cardParamMap = typeof input.cardParamMap.body === 'string'
        ? { ...input.cardParamMap, body: wrapDingtalkExternalLinks(input.cardParamMap.body) }
        : input.cardParamMap;
    const result = await postJson(deps.fetch, DINGTALK_CARD_CREATE_URL, 'POST', {
        cardTemplateId: input.cardTemplateId,
        outTrackId,
        cardData: { cardParamMap },
        callbackType: 'STREAM',
        userIdType: 1,
        ...(input.target.groupId ? {
            openSpaceId: 'dtv1.card//IM_GROUP.' + input.target.groupId,
            imGroupOpenSpaceModel: { supportForward: false },
            imGroupOpenDeliverModel: { robotCode: input.target.robotCode },
        } : {
            openSpaceId: 'dtv1.card//IM_ROBOT.' + input.target.senderStaffId,
            imRobotOpenSpaceModel: { supportForward: !input.target.privateCard },
            imRobotOpenDeliverModel: { spaceType: 'IM_ROBOT', robotCode: input.target.robotCode },
        }),
    }, { 'x-acs-dingtalk-access-token': token }, deps.timeoutMs ?? 8_000);
    return parseDingtalkSendResponse(result).ok ? outTrackId : null;
}

/** Rewrites the given fields of a delivered interactive card in place. */
export async function updateInteractiveCard(deps: { fetch: FetchLike; getAppToken: () => Promise<string>; timeoutMs?: number }, input: {
    outTrackId: string;
    cardParamMap: Record<string, string>;
}): Promise<boolean> {
    let token: string;
    try {
        token = await deps.getAppToken();
    } catch {
        return false;
    }
    const cardParamMap = typeof input.cardParamMap.body === 'string'
        ? { ...input.cardParamMap, body: wrapDingtalkExternalLinks(input.cardParamMap.body) }
        : input.cardParamMap;
    const result = await postJson(deps.fetch, DINGTALK_CARD_UPDATE_URL, 'PUT', {
        outTrackId: input.outTrackId,
        userIdType: 1,
        cardData: { cardParamMap },
        cardUpdateOptions: { updateCardDataByKey: true },
    }, { 'x-acs-dingtalk-access-token': token }, deps.timeoutMs ?? 8_000);
    return parseDingtalkSendResponse(result).ok;
}

/** Replaces the card's streamed field with `content` (always the full text so far). */
export async function streamAiCard(deps: { fetch: FetchLike; getAppToken: () => Promise<string>; timeoutMs?: number }, input: {
    outTrackId: string;
    contentKey: string;
    content: string;
    isFinalize: boolean;
    isError?: boolean;
    wrapLinks?: boolean;
}): Promise<boolean> {
    let token: string;
    try {
        token = await deps.getAppToken();
    } catch {
        return false;
    }
    const content = input.wrapLinks === false
        ? input.content
        : wrapDingtalkExternalLinks(input.content, { streaming: !input.isFinalize });
    const result = await postJson(deps.fetch, DINGTALK_CARD_STREAM_URL, 'PUT', {
        outTrackId: input.outTrackId,
        guid: randomUUID(),
        key: input.contentKey,
        content,
        isFull: true,
        isFinalize: input.isFinalize,
        // DingTalk replaces the entire final text with a generic error when this is true.
        isError: input.isError === true && !(input.isFinalize && content.trim()),
    }, { 'x-acs-dingtalk-access-token': token }, deps.timeoutMs ?? 8_000);
    return parseDingtalkSendResponse(result).ok;
}

export type BotReplySession = ReturnType<typeof createBotReplySession>;

/**
 * One reply for one turn. `start` opens the card (if any), `update` streams the text so far
 * (throttled, card only) and `finish` always delivers the final text exactly once: on the card
 * when it is healthy, otherwise as one Markdown message.
 */
export function createBotReplySession(deps: {
    fetch: FetchLike;
    getAppToken: () => Promise<string>;
    timers?: BotReplyTimers;
    now?: () => number;
    throttleMs?: number;
    timeoutMs?: number;
    log?: (message: string) => void;
    /** Re-evaluate at the actual network boundary, including after token refresh. */
    allowGroupSend?: () => boolean;
}, input: {
    sessionWebhook: unknown;
    title: string;
    isGroup: boolean;
    conversationId: string;
    senderStaffId: string;
    robotCode: string;
    cardTemplateId: string | null;
    cardContentKey: string;
    /** Appended to every text that is shown (the web link). */
    suffix?: string;
    /** Extra AI Card template fields (`{ dmBar: '1' }` in single chat). Ignored without a card; forced off in a group. */
    extraParams?: Record<string, string>;
}) {
    const timers: BotReplyTimers = deps.timers ?? {
        setTimeout: (fn, ms) => {
            const handle = setTimeout(fn, ms);
            handle.unref?.();
            return handle;
        },
        clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    };
    const now = deps.now ?? Date.now;
    const throttleMs = deps.throttleMs ?? BOT_REPLY_THROTTLE_MS;
    const fetchReply: FetchLike = (url, init) => {
        if (input.isGroup && deps.allowGroupSend && !deps.allowGroupSend()) throw new Error('群聊已停用');
        return deps.fetch(url, init);
    };
    const card = { fetch: fetchReply, getAppToken: deps.getAppToken, timeoutMs: deps.timeoutMs };

    let mode: 'card' | 'markdown' = 'markdown';
    let outTrackId: string | null = null;
    let finished = false;
    /** Set as soon as `finish` begins, so a late `update` cannot queue behind the final text. */
    let closing = false;
    let phase = input.extraParams?.progressHeader ?? '';
    let sentPhase = phase;
    let pendingText: string | null = null;
    let lastSentText: string | null = null;
    let lastSentAt = 0;
    let timer: unknown = null;
    /** Card writes run one after another so an older text can never overwrite a newer one. */
    let chain: Promise<void> = Promise.resolve();

    let wrappedSuffix = input.suffix ? wrapDingtalkExternalLinks(input.suffix) : '';
    let suffixReserve = wrappedSuffix ? Array.from(wrappedSuffix).length + 2 : 0;
    const boundOneMessage = (rawText: string, streaming: boolean): string => {
        const wrapped = wrapDingtalkExternalLinks(rawText, { streaming });
        // If wrapping links would force truncation while raw text fits intact, keep raw text (suffix stays wrapped).
        if (
            Array.from(wrapped.trim()).length + suffixReserve > BOT_REPLY_MAX_CHARS
            && Array.from(rawText.trim()).length + suffixReserve <= BOT_REPLY_MAX_CHARS
        ) {
            return boundBotReplyText(rawText, wrappedSuffix);
        }
        return boundBotReplyText(wrapped, wrappedSuffix);
    };
    const boundStream = (rawText: string) => boundOneMessage(rawText, true);

    function degradeToMarkdown(): void {
        mode = 'markdown';
        if (timer !== null) timers.clearTimeout(timer);
        timer = null;
        pendingText = null;
    }

    function pushPending(): void {
        timer = null;
        if (finished || mode !== 'card' || pendingText === null || !outTrackId) return;
        const raw = pendingText;
        pendingText = null;
        // Wrap links AFTER throttling so intermediate progress events dropped by the throttle cost zero CPU.
        const header = phase;
        // The streamed prefix also works with older templates that only bind the content key.
        const text = boundStream(header ? '> ' + header + (raw ? '\n\n' + raw : '') : raw);
        if (text === lastSentText) return;
        lastSentText = text;
        lastSentAt = now();
        const trackId = outTrackId;
        chain = chain.then(async () => {
            if (finished || mode !== 'card') return;
            if (header !== sentPhase && input.cardContentKey !== 'progressHeader') {
                sentPhase = header;
                await updateInteractiveCard(card, { outTrackId: trackId, cardParamMap: { progressHeader: header } });
            }
            const ok = await streamAiCard(card, { outTrackId: trackId, contentKey: input.cardContentKey, content: text, isFinalize: false, wrapLinks: false });
            if (!ok) degradeToMarkdown();
        });
    }

    return {
        mode: () => mode,
        setSuffix(suffix: string) {
            wrappedSuffix = wrapDingtalkExternalLinks(suffix);
            suffixReserve = wrappedSuffix ? Array.from(wrappedSuffix).length + 2 : 0;
        },
        /** The delivered AI Card, or null when the reply runs on Markdown. */
        outTrackId: () => outTrackId,
        async start(initialText: string): Promise<void> {
            if (!input.cardTemplateId) return;
            outTrackId = await createAndDeliverAiCard(card, {
                cardTemplateId: input.cardTemplateId,
                contentKey: input.cardContentKey,
                initialText,
                target: { isGroup: input.isGroup, conversationId: input.conversationId, senderStaffId: input.senderStaffId, robotCode: input.robotCode },
                ...(input.extraParams ? { extraParams: input.extraParams } : {}),
            });
            if (outTrackId) {
                mode = 'card';
                lastSentText = initialText;
                lastSentAt = now();
            }
        },
        /** Text so far. Card mode only; the Markdown channel cannot edit a sent message. */
        update(text: string, progressHeader?: string): void {
            if (finished || closing || mode !== 'card') return;
            if (progressHeader !== undefined) phase = progressHeader;
            pendingText = text;
            if (timer !== null) return;
            const wait = Math.max(0, throttleMs - (now() - lastSentAt));
            if (wait === 0) pushPending();
            else timer = timers.setTimeout(pushPending, wait);
        },
        /**
         * Delivers the final text once. Returns the channel that carried it (its first message), or
         * null when any part could not be delivered.
         *
         * Successful group cards and webhooks stay compact. A verified proactive fallback
         * can carry the entire conclusion in bounded chunks. Single chat gets up to
         * `BOT_REPLY_MAX_CHUNKS` messages: the first on the card or the webhook, the rest sent by the
         * robot itself; and when card and webhook both fail, the robot sends the first one too.
         */
        async finish(finalText: string, options?: { isError?: boolean; footer?: Record<string, string> }): Promise<'card' | 'markdown' | 'proactive' | null> {
            if (finished || closing) return null;
            closing = true;
            if (timer !== null) timers.clearTimeout(timer);
            timer = null;
            pendingText = null;
            await chain.catch(() => {});
            finished = true;
            const wrappedFinal = wrapDingtalkExternalLinks(finalText, { streaming: false });
            let chunks: string[];
            if (input.isGroup) {
                chunks = [boundOneMessage(finalText, false)];
            } else {
                const wrappedChunks = splitBotReplyChunks(wrappedFinal, wrappedSuffix);
                const wrappedTruncated = wrappedChunks.some((c) => c.includes(TRUNCATION_NOTE));
                if (wrappedTruncated) {
                    const rawChunks = splitBotReplyChunks(finalText, wrappedSuffix);
                    chunks = rawChunks.some((c) => c.includes(TRUNCATION_NOTE)) ? wrappedChunks : rawChunks;
                } else {
                    chunks = wrappedChunks;
                }
            }
            const text = chunks[0] ?? boundOneMessage(finalText, false);
            const proactive = async (chunk: string) => {
                if (!input.isGroup) return sendProactiveDmMarkdown(card, {
                    robotCode: input.robotCode, userId: input.senderStaffId, title: input.title, text: chunk, wrapLinks: false,
                });
                if (!deps.allowGroupSend?.()) return false;
                const result = await sendProactiveGroupMessage(card, {
                    robotCode: input.robotCode, openConversationId: input.conversationId, msgKey: 'sampleMarkdown',
                    msgParam: { title: input.title, text: chunk }, wrapLinks: false,
                });
                return result.ok;
            };
            const viaWebhook = (chunk: string) => replyViaSessionWebhook({ fetch: fetchReply, timeoutMs: deps.timeoutMs }, {
                sessionWebhook: input.sessionWebhook,
                title: input.title,
                text: chunk,
                isGroup: input.isGroup,
                senderStaffId: input.senderStaffId,
                wrapLinks: false,
            });
            let channel: 'card' | 'markdown' | 'proactive' | null = null;
            if (mode === 'card' && outTrackId) {
                const ok = await streamAiCard(card, { outTrackId, contentKey: input.cardContentKey, content: text, isFinalize: true, isError: options?.isError === true, wrapLinks: false });
                if (ok) channel = 'card';
            }
            if (outTrackId && (input.extraParams?.progressHeader || options?.footer)) {
                const fields = { progressHeader: '', ...(channel === 'card' ? options?.footer : {}) } as Record<string, string>;
                delete fields[input.cardContentKey];
                await updateInteractiveCard(card, { outTrackId, cardParamMap: fields });
            }
            if (!channel && await viaWebhook(text)) channel = 'markdown';
            if (!channel && input.isGroup && deps.allowGroupSend?.()) {
                chunks = splitBotReplyChunks(wrappedFinal, wrappedSuffix);
            }
            if (!channel && await proactive(chunks[0] ?? text)) channel = 'proactive';
            for (let i = channel ? 1 : 0; i < chunks.length; i++) {
                if (i > 0 && (await proactive(chunks[i]) || (!input.isGroup && await viaWebhook(chunks[i])))) continue;
                deps.log?.(`DingTalk robot stage=reply code=chunk_failed part=${i + 1} total=${chunks.length}`);
                // One short, best-effort notice. Never continue after a gap or replay a delivered part.
                if (i > 0) {
                    const note = boundBotReplyText(`回复未能完整送达（第 ${i + 1}/${chunks.length} 段发送失败），请重新提问或稍后重试。`, wrappedSuffix);
                    if (input.isGroup || !await viaWebhook(note)) await proactive(note);
                }
                return null;
            }
            return channel;
        },
    };
}
