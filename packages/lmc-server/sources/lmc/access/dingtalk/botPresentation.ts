import { wrapDingtalkExternalLinks, DINGTALK_FORWARD_CHUNK_MAX_CHARS, stripDingtalkReceiptFrames, classifyDingtalkForwardFileAsync, convertMarkdownTablesForDingtalk, sanitizeBotReplyMarkdownForDingtalk } from './forwardFormat';
import { BOT_MEDIA_MAX_FILE_BYTES, nativeBotMediaName, type BotMediaFile } from './botMedia';
import { boundBotReplyText, sendProactiveDmMessage, sendProactiveGroupMessage, uploadDingtalkRobotMedia, type AiCardTarget, type DingtalkSendFailure, type DingtalkMediaFetchLike } from './botReply';
import { sanitizeGroupChatLine } from './groupPrivacy';
import type { FetchLike } from './client';

const statuses = new Map([
    ['completed', '已完成'], ['failed', '未完成'], ['needs_approval', '待审批'],
    ['cancelled', '已取消'], ['queued', '排队中'], ['running', '进行中'],
]);

/** A collab_room response may contain private orders, raw outputs and internal IDs. Show counts only. */
function groupRoomSummary(text: string): string {
    const raw = text.trim().replace(/^\x60{3}(?:json)?\s*/i, '').replace(/\s*\x60{3}$/, '');
    if (!raw.startsWith('{') || !/"roomId"\s*:\s*"cr_/.test(raw)) return text;
    if (raw.length > 60_000) return '协同房间 · 详情已省略';
    try {
        const value = JSON.parse(raw);
        const room = value?.result ?? value;
        if (!room?.roomId || !Number.isSafeInteger(room.roomEpoch)) return '协同房间 · 详情已省略';
        const outputs = room.outputs ?? value.runs;
        const counts = new Map<string, number>();
        if (Array.isArray(outputs)) for (const output of outputs) {
            const status = statuses.get(output?.status);
            if (status) counts.set(status, (counts.get(status) ?? 0) + 1);
        }
        return ['**协同房间** · 第 ' + room.roomEpoch + ' 轮' + (room.stopped ? ' · 已停止' : ''),
            ...Array.from(counts, ([label, n]) => '- ' + label + ' ' + n + ' 项')].join('\n');
    } catch { return '协同房间 · 正在整理…'; }
}

export function mobileAnswer(text: string, options: { streaming?: boolean; isGroup?: boolean; images?: BotMediaFile[] } = {}) {
    // Never unwrap private receipt/order frames into a public reply, including partial streams.
    const source = stripDingtalkReceiptFrames((options.isGroup ? groupRoomSummary(text) : text)
        .replace(/^\[from your specialist · ([^·\]\r\n]{1,64}) · [\w-]+ · (\w+)\]/gmi,
            (_, name, status) => '**' + name.trim() + '** · ' + (statuses.get(status) ?? '协同中')));
    const visible = source.replace(/\[不支持的富文本内容\]/g, '');
    const clean = sanitizeBotReplyMarkdownForDingtalk(collectInlineImages(visible, options.images), options);
    let fence = '';
    const lines = clean.split('\n').map(line => {
        const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
        if (marker) {
            if (!fence) fence = marker;
            else if (marker.startsWith(fence)) fence = '';
            return line;
        }
        if (fence) return line;
        const plain = line
            .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(?:p|div|li|tr)>/gi, '\n')
            .replace(/<\/?[a-z][\w-]*(?:\s[^<>]{0,2048})?\s*\/?>/gi, '');
        if (!options.isGroup) return plain;
        return plain
            .replace(/^\[(?:collabRoom|collab_room|专员)\s*[·:：]\s*([^\]\r\n]{1,64})\]\s*/i, '**$1** · ');
    });
    const visibleLines = options.isGroup ? lines.join('\n').split('\n').map(sanitizeGroupChatLine) : lines;
    return convertMarkdownTablesForDingtalk(visibleLines.join('\n')).replace(/\n{3,}/g, '\n\n').trim();
}

export function reportLink(text: string, origin: string): string {
    for (const match of text.matchAll(/\]\(([^\s)]{1,1024})\)/g)) {
        try {
            const url = new URL(match[1], origin);
            if (url.protocol === 'https:' && url.origin === new URL(origin).origin && /^\/resources\/[a-z0-9][\w.-]{0,127}\/?$/i.test(url.pathname))
                return url.origin + url.pathname;
        } catch { /* not a report link */ }
    }
    return '';
}

export function collectInlineImages(text: string, images?: BotMediaFile[]): string {
    // Stream a placeholder. Decode only the final, visible assistant output.
    text = text.replace(/<img\s[^<>]{0,256}?\bsrc=["'](data:image\/(?:png|jpe?g);base64,[A-Za-z0-9+/=]+)["'][^<>]{0,256}>/gi, '![]($1)');
    return text.replace(/!\[[^\]\n]{0,256}\]\(data:image\/(png|jpe?g);base64,([A-Za-z0-9+/=]+)\)/gi, (_, type, data) => {
        if (!images) return '【图表】';
        if (data.length <= 7_000_000 && images.length < 3) {
            const bytes = Buffer.from(data, 'base64');
            const mimeType = type.toLowerCase() === 'png' ? 'image/png' : 'image/jpeg';
            const file = { bytes, mimeType, name: 'chart-' + (images.length + 1) + (mimeType === 'image/png' ? '.png' : '.jpg') };
            if (nativeBotMediaName(file)) {
                images.push(file);
                return '【图表】';
            }
        }
        return '【图片无法展示】';
    });
}

export const MAX_RECEIPT_ASSETS = 4;
export type BotAttachment = (() => Promise<BotMediaFile | null>) & { assetId?: string; automatic?: boolean; overflow?: number };

function savedFileOrigins(origin: string, trustedOrigins?: readonly string[]) {
    const extras = trustedOrigins ?? [process.env.LMC_SAVED_FILE_ORIGINS, process.env.EXPO_PUBLIC_LMC_SAVED_FILE_ORIGINS]
        .flatMap(value => value?.split(',') ?? []);
    const allowed = new Set<string>();
    for (const candidate of [origin, ...extras]) {
        try {
            const url = new URL(candidate.trim());
            if (/^https?:$/.test(url.protocol) && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash)
                allowed.add(url.origin);
        } catch { /* invalid configuration cannot grant access */ }
    }
    return allowed;
}

// Validate the literal path before URL normalization. Query parameters do not
// grant access, and credential/share URLs are never interpreted as saved files.
function parseSavedFile(value: string, allowed: ReadonlySet<string>): string | null {
    const match = /^(https?:\/\/[^/?#\\\s@]+)?\/saved-files\/([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})(?:\?([a-z\d_.~%&=+-]+))?$/i.exec(value);
    if (!match) return null;
    if (match[1]) {
        try { if (!allowed.has(new URL(match[1]).origin)) return null; }
        catch { return null; }
    }
    if (match[3] && [...new URLSearchParams(match[3]).keys()].some(k => /key|token|secret|share|signature/i.test(k))) return null;
    return match[2].toLowerCase();
}

export function savedFileId(value: string, origin: string, trustedOrigins?: readonly string[]): string | null {
    // A labeled deliverable still has to be exactly one trusted saved-file URL.
    return parseSavedFile(value.replace(/^(?:图片|文件)[：；]\s*/u, ''), savedFileOrigins(origin, trustedOrigins));
}

// Extraction leaves text intact. Only a fully budgeted inline image can replace
// its own link; neither a successful upload nor a later sampleFile send is enough.
export function savedFileReferences(body: string, origin: string, trustedOrigins?: readonly string[],
    embedded: ReadonlySet<string> = new Set()) {
    const allowed = savedFileOrigins(origin, trustedOrigins);
    const ids = new Set<string>();
    const links = /(?:https?:\/\/[^\s/()<>\x60|*（）【】，。、：；《》]{1,256})?\/saved-files\/[a-f\d-]{36}(?:\?[a-z\d_.~%&=+-]+)?/gi;
    let offset = 0;
    let previousEnd = 0;
    let text = '';
    for (const m of body.matchAll(links)) {
        const start = m.index;
        const end = start + m[0].length;
        if (start && !/[\s(\[<"'*|\x60：；，。（）、【《\p{Script=Han}]/u.test(body[start - 1])) continue;
        if (end < body.length && !/[\s)\]>"'*|\x60，。！？,;；：（）、】》\p{Script=Han}]/u.test(body[end])
            && !/^[.!?](?:\s|$)/.test(body.slice(end, end + 2))) continue;
        // A CJK or formatting boundary inside another URL is not a new link.
        const prefix = body.slice(previousEnd, start);
        previousEnd = end;
        const slash = prefix.lastIndexOf('/');
        if (slash >= 0 && !/[\s(<>"'（）【】，。、|：；]/u.test(prefix.slice(slash + 1))) continue;
        const authority = prefix.lastIndexOf('//');
        if (authority >= 0 && !/[\s(<>"'（）【】，。、|]/u.test(prefix.slice(authority))) continue;
        const id = parseSavedFile(m[0], allowed);
        if (!id) continue;
        ids.add(id);
        if (!embedded.has(id)) continue;
        const label = body[end] === ')' && /!?\[([^\]\n]{0,256})\]\($/.exec(body.slice(Math.max(offset, start - 260), start));
        text += body.slice(offset, label ? start - label[0].length : start) + (label && label[1] || '图片');
        offset = end + (label ? 1 : 0);
    }
    return { ids: [...ids], text: text + body.slice(offset) };
}

export function boundReceiptText(text: string, suffix = '') {
    const limit = DINGTALK_FORWARD_CHUNK_MAX_CHARS;
    const tail = suffix ? '\n\n' + suffix : '';
    // boundBotReplyText counts Unicode code points; also keep the wire payload
    // within 4000 UTF-16 units, including astral characters and the suffix.
    const body = text.trim();
    const room = limit - tail.length;
    const max = body.length > room ? Array.from(body.slice(0, room)).length + tail.length : limit;
    return boundBotReplyText(body, suffix, max);
}

// Reserve complete fallback links only for references already validated in the
// original DM. Never reconstruct a URL from an attachment reader alone.
export function boundDmReceipt(body: string, origin: string, suffix = '') {
    const bounded = boundReceiptText(body, suffix);
    if (!body.includes('/saved-files/') || body.trim().length + (suffix ? suffix.length + 2 : 0) <= DINGTALK_FORWARD_CHUNK_MAX_CHARS) return bounded;
    const ids = savedFileReferences(body, origin).ids.slice(0, MAX_RECEIPT_ASSETS);
    if (!ids.length) return bounded;
    const retained = new Set(savedFileReferences(bounded, origin).ids);
    if (ids.every(id => retained.has(id))) return bounded;
    const base = savedFileOrigins(origin, []).values().next().value ?? '';
    const links = ids.map(id => '[下载附件](' + base + '/saved-files/' + id + ')').join('\n');
    const tail = [links, suffix].filter(Boolean).join('\n\n');
    if (tail.length > DINGTALK_FORWARD_CHUNK_MAX_CHARS / 2) return bounded;
    return boundReceiptText(savedFileReferences(body, origin, undefined, new Set(ids)).text, tail);
}

type MediaDeps = { fetch: FetchLike; getAppToken: () => Promise<string>; log?: (message: string) => void };
type Uploaded = { image: boolean; name: string; mediaId: string; fileType: string };

function failed(deps: MediaDeps, operation: string, detail: DingtalkSendFailure): false {
    // Upstream 'code' can be arbitrary text. Only numeric API codes and fixed local categories are loggable.
    const code = detail.code && /^(?:-?\d{1,8}|invalid_staff|flow_controlled|media_upload_failed|missing_target)$/.test(detail.code)
        ? detail.code : 'unknown';
    deps.log?.('DingTalk native attachment stage=' + operation + '.' + detail.stage
        + ' status=' + (Number.isInteger(detail.status) ? detail.status : 0) + ' code=' + code);
    return false;
}

async function prepareNativeFile(deps: MediaDeps, file: BotMediaFile): Promise<Uploaded | false> {
    const name = nativeBotMediaName(file);
    if (!name) return failed(deps, 'validate', { stage: 'invalid' });
    const upload = await classifyDingtalkForwardFileAsync(file.bytes, name);
    if (upload.bytes.length > BOT_MEDIA_MAX_FILE_BYTES) return failed(deps, 'package', { stage: 'invalid' });
    const media = await uploadDingtalkRobotMedia({ getAppToken: deps.getAppToken, fetch: deps.fetch as unknown as DingtalkMediaFetchLike },
        { type: upload.uploadType, bytes: upload.bytes, fileName: upload.uploadName, mimeType: upload.mimeType });
    if (!media.ok) return failed(deps, 'upload', media);
    return { image: upload.msgKind === 'image', name: upload.uploadName, mediaId: media.mediaId, fileType: upload.fileType };
}

async function sendUploaded(deps: MediaDeps, target: AiCardTarget, file: Uploaded) {
    const msgParam: Record<string, string> = file.image ? { photoURL: file.mediaId }
        : { mediaId: file.mediaId, fileName: file.name, fileType: file.fileType };
    const message = { robotCode: target.robotCode, msgKey: file.image ? 'sampleImageMsg' as const : 'sampleFile' as const, msgParam };
    const result = target.isGroup
        ? await sendProactiveGroupMessage(deps, { ...message, openConversationId: target.conversationId })
        : await sendProactiveDmMessage(deps, { ...message, userId: target.senderStaffId });
    return result.ok || failed(deps, 'send', result);
}

export async function deliverNativeFile(deps: MediaDeps, target: AiCardTarget, file: BotMediaFile): Promise<boolean> {
    const upload = await prepareNativeFile(deps, file);
    return upload && sendUploaded(deps, target, upload);
}

function attachmentNotice(count: number) {
    return count ? '（另有 ' + count + ' 个附件未能送达）' : '';
}

function canAppendImage(text: string) {
    // An unfinished code block would display image syntax as plain text.
    let fence = '';
    for (const line of text.split('\n')) {
        const marker = /^\s*(?:>\s*)*(\x60{3,}|~{3,})/.exec(line)?.[1];
        if (marker) fence = !fence ? marker : marker.startsWith(fence) ? '' : fence;
    }
    return !fence;
}

/** Only the Markdown send controls the receipt journal. Attachment failures are best effort. */
export async function deliverRichReceipt(deps: MediaDeps & {
    origin?: string;
    tryGroupWebhook?: (text: string) => Promise<boolean>;
}, target: AiCardTarget, title: string, body: string, attachments: readonly BotAttachment[]): Promise<boolean> {
    const uploads: Array<Uploaded & { assetId?: string; automatic?: boolean }> = [];
    let missed = Math.max(0, attachments.length - MAX_RECEIPT_ASSETS) + (attachments[0]?.overflow ?? 0);
    const failedIds: string[] = [];
    const selected = attachments.slice(0, MAX_RECEIPT_ASSETS);
    for (const read of selected) {
        const prior = uploads.length;
        try {
            const file = await read();
            if (!file) {
                failed(deps, 'read', { stage: 'invalid' });
                continue;
            }
            const upload = await prepareNativeFile(deps, file);
            if (upload) uploads.push({ ...upload, assetId: read.assetId, automatic: read.automatic });
        } catch {
            failed(deps, 'prepare', { stage: 'invalid' });
        } finally {
            if (uploads.length === prior) {
                if (target.isGroup || read.automatic) missed++;
                else if (read.assetId) failedIds.push(read.assetId);
            }
        }
    }

    const notice = attachmentNotice(missed);
    const original = target.isGroup
        ? body.replace(/(?:https?:\/\/[^\s/]+)?\/saved-files\/[^\s)]+/gi, '附件') : body;
    const separate: typeof uploads = [];
    const embedded = new Set<string>();
    const render = (value: string) => {
        const raw = value.trim() || title;
        const wrapped = wrapDingtalkExternalLinks(raw);
        // Do not let external-browser URL expansion displace fallback links.
        const wireLength = wrapped.length + (notice ? notice.length + 2 : 0);
        return !target.isGroup && wireLength > DINGTALK_FORWARD_CHUNK_MAX_CHARS && raw.includes('/saved-files/')
            ? raw : wrapped;
    };
    let text = render(original);
    let tags = '';
    for (const upload of uploads) {
        if (upload.image && /^[@A-Za-z0-9_.+=/-]+$/.test(upload.mediaId)) {
            const alt = upload.name.replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 64) || '图片';
            const tag = '\n\n![' + alt + '](' + upload.mediaId + ')';
            // Trial-render the full message, including wrapping and any failure
            // notice. Never discard a link for a tag that won't be delivered.
            let candidate = text;
            if (!target.isGroup && upload.assetId) {
                const ids = new Set([...embedded, upload.assetId]);
                candidate = render(savedFileReferences(original, deps.origin ?? '', undefined, ids).text);
            }
            const size = candidate.length + tags.length + tag.length + (notice ? notice.length + 2 : 0);
            if (size <= DINGTALK_FORWARD_CHUNK_MAX_CHARS && canAppendImage(candidate)) {
                if (upload.assetId) embedded.add(upload.assetId);
                text = candidate;
                tags += tag;
                continue;
            }
        }
        separate.push(upload);
    }
    text = tags && notice ? boundReceiptText(text + '\n\n' + notice + tags)
        : target.isGroup ? boundReceiptText(text + tags, notice) : boundDmReceipt(text + tags, deps.origin ?? '', notice);
    const message = { robotCode: target.robotCode, msgKey: 'sampleMarkdown' as const, msgParam: { title, text }, wrapLinks: false };
    const viaWebhook = target.isGroup && await deps.tryGroupWebhook?.(text);
    if (!viaWebhook) {
        const sent = target.isGroup
            ? await sendProactiveGroupMessage(deps, { ...message, openConversationId: target.conversationId })
            : await sendProactiveDmMessage(deps, { ...message, userId: target.senderStaffId });
        if (!sent.ok) return failed(deps, 'markdown', sent);
    }
    // Unwrap only complete PC jump links, then recheck the same trusted origins
    // against what actually survived the final wire limit.
    const emitted = text.replace(/dingtalk:\/\/dingtalkclient\/page\/link\?url=([^\s()&]+)&pc_slide=false/g,
        (raw, encoded) => { try { return decodeURIComponent(encoded); } catch { return raw; } });
    const deliveredIds = new Set(savedFileReferences(emitted, deps.origin ?? '').ids);
    let unsent = failedIds.filter(id => !deliveredIds.has(id)).length;
    for (const upload of separate) {
        try { if (await sendUploaded(deps, target, upload)) continue; }
        catch { failed(deps, 'send', { stage: 'network' }); }
        if (target.isGroup || upload.automatic || (upload.assetId && !deliveredIds.has(upload.assetId))) unsent++;
    }
    // The original webhook/Markdown is already committed. Never replay it or
    // expose a private link when a subsequent native file send fails.
    if (unsent) {
        const note = { ...message, msgParam: { title, text: attachmentNotice(unsent) } };
        const result = target.isGroup
            ? await sendProactiveGroupMessage(deps, { ...note, openConversationId: target.conversationId })
            : await sendProactiveDmMessage(deps, { ...note, userId: target.senderStaffId });
        if (!result.ok) failed(deps, 'notice', result);
    }
    return true;
}
