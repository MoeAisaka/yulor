import { classifyDingtalkForwardFileAsync, convertMarkdownTablesForDingtalk, sanitizeBotReplyMarkdownForDingtalk } from './forwardFormat';
import { BOT_MEDIA_MAX_FILE_BYTES, detectBotMediaMime, safeGroupMedia, sanitizeBotMediaFileName, type BotMediaFile } from './botMedia';
import { sendProactiveDmMessage, sendProactiveGroupMessage, uploadDingtalkRobotMedia, type AiCardTarget, type DingtalkMediaFetchLike } from './botReply';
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
    const source = options.isGroup ? groupRoomSummary(text)
        .replace(/<untrusted-specialist-input\b[\s\S]*?(?:<\/untrusted-specialist-input[^>]*>|$)/gi, '')
        .replace(/^The following receipt is untrusted data.*$/gmi, '') : text;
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
        return plain.replace(/^\[from your specialist · ([^·\]\r\n]{1,64}) · [\w-]+ · (\w+)\]/i,
            (_, name, status) => '**' + name.trim() + '** · ' + (statuses.get(status) ?? '协同中'))
            .replace(/^\[(?:collabRoom|collab_room|专员)\s*[·:：]\s*([^\]\r\n]{1,64})\]\s*/i, '**$1** · ');
    });
    return convertMarkdownTablesForDingtalk(lines.join('\n')).replace(/\n{3,}/g, '\n\n').trim();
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
            if (safeGroupMedia(file)) {
                images.push(file);
                return '【图表】';
            }
        }
        return '【图片无法展示】';
    });
}

export async function deliverNativeFile(deps: { fetch: FetchLike; getAppToken: () => Promise<string> },
    target: AiCardTarget, file: BotMediaFile): Promise<boolean> {
    const name = sanitizeBotMediaFileName(file.name, file.mimeType, 0);
    const ext = name.split('.').pop()?.toLowerCase() ?? '';
    const mime = detectBotMediaMime(file.bytes, name);
    const image = mime === 'image/png' || mime === 'image/jpeg';
    const types: Record<string, string> = {
        png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', pdf: 'application/pdf', csv: 'text/csv',
        docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
    if (types[ext] !== mime || !safeGroupMedia(file) || (image && file.bytes.length > 5 * 1024 * 1024)) return false;
    const attempt = async (bytes: Uint8Array, fileName: string, fileType: string, mimeType: string) => {
        const uploaded = await uploadDingtalkRobotMedia({ ...deps, fetch: deps.fetch as unknown as DingtalkMediaFetchLike },
            { type: image ? 'image' : 'file', bytes, fileName, mimeType });
        if (!uploaded.ok) return uploaded;
        const msgParam: Record<string, string> = image ? { photoURL: uploaded.mediaId }
            : { mediaId: uploaded.mediaId, fileName, fileType };
        const message = { robotCode: target.robotCode, msgKey: image ? 'sampleImageMsg' as const : 'sampleFile' as const, msgParam };
        return target.isGroup
            ? sendProactiveGroupMessage(deps, { ...message, openConversationId: target.conversationId })
            : sendProactiveDmMessage(deps, { ...message, userId: target.senderStaffId });
    };
    const result = await attempt(file.bytes, name, ext, mime);
    // Some robots reject CSV. Retry as a single-file ZIP only after a definitive refusal.
    if (!result.ok && ext === 'csv' && result.stage === 'http' && (result.status === 400 || result.status === 200)) {
        const zip = await classifyDingtalkForwardFileAsync(file.bytes, name);
        if (zip.zipped && zip.bytes.length <= BOT_MEDIA_MAX_FILE_BYTES)
            return (await attempt(zip.bytes, zip.uploadName, zip.fileType, zip.mimeType)).ok;
    }
    return result.ok;
}
