/**
 * Client API, per-session receipt store, preview formatting, and file helpers
 * for forwarding Yulor replies and E2E-decrypted saved files to DingTalk.
 */

import * as React from 'react';
import { accountRequest } from './apiAccounts';
import { getServerUrl } from './serverConfig';
import { sync } from './sync';
import { fileAssetBlob, getFileAsset } from './apiFileAssets';
import { currentSavedFileId } from '@/utils/lmc/savedFileLink';
import type { SavedFileMeta } from '@/utils/lmc/turnSavedFiles';

export type DingtalkForwardTargetKind = 'user' | 'group';
export type DingtalkForwardChannel = 'company' | 'personal';
export type DingtalkForwardContentMode = 'full' | 'excerpt' | 'files_only';
export type DingtalkForwardDeliveryStatus = 'sent' | 'failed';

export interface DingtalkForwardColleagueTarget {
    kind: 'user';
    id: string;
    channel: 'company';
    label: string;
    username: string | null;
    department: string | null;
    avatarUrl: string | null;
    isSelf: boolean;
}

export interface DingtalkForwardGroupTarget {
    kind: 'group';
    id: string;
    channel: DingtalkForwardChannel;
    label: string;
    isPersonalBot?: boolean;
}

export interface DingtalkForwardRecentTarget {
    kind: DingtalkForwardTargetKind;
    id: string;
    channel: DingtalkForwardChannel;
    label: string;
    department?: string | null;
    isSelf?: boolean;
    isPersonalBot?: boolean;
    lastSentAt: number;
}

export interface DingtalkForwardTargetsResponse {
    available: boolean;
    unavailableCode?: 'dingtalk_not_bound' | 'company_bot_not_allowed' | 'bot_not_enabled';
    sender: {
        accountId: string;
        displayName: string;
        department: string | null;
        selfTarget: {
            kind: 'user';
            id: string;
            channel: 'company';
            label: string;
            department: string | null;
            isSelf: true;
        } | null;
    };
    colleagues: DingtalkForwardColleagueTarget[];
    groups: DingtalkForwardGroupTarget[];
    recent: DingtalkForwardRecentTarget[];
    limits: {
        maxRecipients: number;
        maxFiles: number;
        maxFileBytes: number;
        maxTotalFileBytes: number;
    };
}

export interface DingtalkForwardUploadResponse {
    uploadToken: string;
    channel: DingtalkForwardChannel;
    fileName: string;
    originalName: string;
    fileType: string;
    msgKind: 'image' | 'file';
    zipped: boolean;
    size: number;
}

export interface DingtalkForwardRecipientResult {
    kind: DingtalkForwardTargetKind;
    id: string;
    channel: DingtalkForwardChannel;
    label: string;
    isSelf?: boolean;
    status: DingtalkForwardDeliveryStatus;
    errorCode?: string;
    errorMessage?: string;
    textSent: boolean;
    filesSentCount: number;
    filesFailedCount: number;
}

export interface DingtalkForwardReceipt {
    id: string;
    accountId: string;
    sessionId: string;
    messageId: string;
    contentMode: DingtalkForwardContentMode;
    note: string | null;
    title: string;
    fileNames: string[];
    truncated?: boolean;
    sentAt: number;
    recipients: DingtalkForwardRecipientResult[];
}

export interface SendDingtalkForwardRequest {
    requestId?: string;
    sessionId: string;
    messageId: string;
    contentMode: DingtalkForwardContentMode;
    title?: string;
    markdown?: string;
    note?: string;
    recipients: Array<{
        kind: DingtalkForwardTargetKind;
        id: string;
        channel?: DingtalkForwardChannel;
    }>;
    uploads?: Array<{
        uploadToken: string;
        assetId?: string;
    }>;
}

export const getDingtalkForwardTargets = () =>
    accountRequest<DingtalkForwardTargetsResponse>('/v1/lmc/dingtalk/forward/targets');

export const getDingtalkForwardReceipts = (sessionId: string, limit = 100) =>
    accountRequest<{ receipts: DingtalkForwardReceipt[] }>(
        `/v1/lmc/dingtalk/forward/receipts?sessionId=${encodeURIComponent(sessionId)}&limit=${limit}`,
    );

export async function uploadDingtalkForwardFile(input: {
    sessionId: string;
    fileName: string;
    bytes: Uint8Array | Blob;
    assetId?: string;
    channel?: DingtalkForwardChannel;
}): Promise<DingtalkForwardUploadResponse> {
    const token = sync.getCredentials()?.token;
    if (!token) throw new Error('未登录');
    const params = new URLSearchParams({
        sessionId: input.sessionId,
        name: input.fileName,
        channel: input.channel ?? 'company',
    });
    if (input.assetId) params.set('assetId', input.assetId);
    const body = input.bytes instanceof Blob ? input.bytes : new Blob([input.bytes as BlobPart], { type: 'application/octet-stream' });
    const response = await fetch(`${getServerUrl()}/v1/lmc/dingtalk/forward/upload?${params.toString()}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/octet-stream',
        },
        body,
        signal: AbortSignal.timeout(60_000),
    });
    const text = await response.text();
    let parsed: unknown = null;
    try {
        parsed = text ? JSON.parse(text) : null;
    } catch {
        parsed = null;
    }
    if (!response.ok) {
        const rec = parsed as { error?: string; code?: string } | null;
        throw Object.assign(new Error(rec?.error || '文件上传失败'), {
            status: response.status,
            code: rec?.code,
        });
    }
    return parsed as DingtalkForwardUploadResponse;
}

function generateForwardRequestId(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return `dtreq_${crypto.randomUUID().replace(/-/g, '')}`;
    }
    return `dtreq_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

export async function sendDingtalkForward(payload: SendDingtalkForwardRequest): Promise<{ receipt: DingtalkForwardReceipt }> {
    const tokenAtStart = sync.getCredentials()?.token ?? null;
    const requestPayload: SendDingtalkForwardRequest = payload.requestId
        ? payload
        : { ...payload, requestId: generateForwardRequestId() };
    const result = await accountRequest<{ receipt: DingtalkForwardReceipt }>('/v1/lmc/dingtalk/forward', {
        method: 'POST',
        body: JSON.stringify(requestPayload),
        signal: AbortSignal.timeout(90_000),
    });
    if (result?.receipt) {
        const currentToken = sync.getCredentials()?.token ?? null;
        if (!tokenAtStart || currentToken === tokenAtStart) {
            upsertSessionDingtalkReceipt(result.receipt, tokenAtStart ?? undefined);
        }
    }
    return result;
}

/**
 * Converts a WebP image Blob to PNG in browsers that support canvas/createImageBitmap
 * so DingTalk renders it as a native clickable image message instead of a `.zip` file.
 * Falls back cleanly to the original Blob when unavailable.
 */
export async function maybeTranscodeWebpToPng(
    blob: Blob,
    fileName: string,
): Promise<{ blob: Blob; fileName: string }> {
    const isWebp = blob.type === 'image/webp' || /\.webp$/i.test(fileName);
    if (!isWebp || typeof document === 'undefined' || typeof createImageBitmap !== 'function') {
        return { blob, fileName };
    }
    try {
        const bitmap = await createImageBitmap(blob);
        try {
            const canvas = document.createElement('canvas');
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            const ctx = canvas.getContext('2d');
            if (!ctx) return { blob, fileName };
            ctx.drawImage(bitmap, 0, 0);
            const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
            if (!png || png.size === 0) return { blob, fileName };
            const pngName = fileName.replace(/\.webp$/i, '.png');
            return { blob: png, fileName: pngName === fileName ? `${fileName}.png` : pngName };
        } finally {
            bitmap.close?.();
        }
    } catch {
        return { blob, fileName };
    }
}

/**
 * Decrypts a saved file locally using the member's own key and uploads it to DingTalk
 * through the authenticated forward upload endpoint.
 */
export async function decryptAndUploadSavedFileForDingtalk(input: {
    sessionId: string;
    fileId: string;
    channel?: DingtalkForwardChannel;
    maxBytes?: number;
}): Promise<DingtalkForwardUploadResponse> {
    const limit = input.maxBytes ?? 20 * 1024 * 1024;
    const file = await getFileAsset(input.fileId);
    if (file.manifest.size > limit) {
        throw Object.assign(new Error(`文件《${file.manifest.name}》超过 20 MB 钉钉限制`), { code: 'file_too_large' });
    }
    const rawBlob = await fileAssetBlob(file, limit);
    const prepared = await maybeTranscodeWebpToPng(rawBlob, file.manifest.name);
    if (prepared.blob.size > limit) {
        return uploadDingtalkForwardFile({
            sessionId: input.sessionId,
            fileName: file.manifest.name,
            bytes: rawBlob,
            assetId: input.fileId,
            channel: input.channel,
        });
    }
    return uploadDingtalkForwardFile({
        sessionId: input.sessionId,
        fileName: prepared.fileName,
        bytes: prepared.blob,
        assetId: input.fileId,
        channel: input.channel,
    });
}

const SAVED_FILE_URL_SCAN_RE = /(?:https?:\/\/[^\s)<>]+)?\/saved-files\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;

export interface ForwardableFileItem {
    id: string;
    name: string;
    size: number;
}

/** Collects all saved files referenced in a reply (both TurnSavedFilesIndex and raw links). */
export function collectMessageForwardFiles(
    markdown: string,
    savedFiles?: ReadonlyMap<string, SavedFileMeta> | null,
    origin?: string,
): ForwardableFileItem[] {
    const out: ForwardableFileItem[] = [];
    const seen = new Set<string>();
    if (savedFiles) {
        for (const meta of savedFiles.values()) {
            const key = meta.id.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({ id: meta.id, name: meta.name, size: meta.size });
        }
    }
    const regex = new RegExp(SAVED_FILE_URL_SCAN_RE.source, 'gi');
    let match: RegExpExecArray | null;
    while ((match = regex.exec(markdown)) !== null) {
        const parsedId = currentSavedFileId(match[0], origin) ?? match[1];
        if (!parsedId) continue;
        const key = parsedId.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ id: parsedId, name: `附件 ${parsedId.slice(0, 8)}`, size: 0 });
    }
    return out;
}

/** Splits an assistant reply into selectable non-empty paragraphs/sections for excerpt picking. */
export function splitForwardExcerpts(markdown: string): Array<{ id: string; heading: string; text: string }> {
    const normalized = markdown.replace(/\r\n?/g, '\n').trim();
    if (!normalized) return [];
    const rawBlocks: string[] = [];
    let current: string[] = [];
    let inFence = false;
    for (const line of normalized.split('\n')) {
        if (/^\s*(`{3,}|~{3,})/.test(line)) {
            inFence = !inFence;
            current.push(line);
            continue;
        }
        if (!inFence && line.trim() === '') {
            if (current.length > 0) {
                rawBlocks.push(current.join('\n').trim());
                current = [];
            }
            continue;
        }
        current.push(line);
    }
    if (current.length > 0) rawBlocks.push(current.join('\n').trim());
    return rawBlocks
        .filter((b) => b.length > 0)
        .slice(0, 40)
        .map((block, idx) => {
            const firstLine = block.split('\n')[0]
                .replace(/^\s*#{1,6}\s+/, '')
                .replace(/^\s*[-*+]\s+/, '')
                .replace(/^\s*>\s*/, '')
                .replace(/\*\*|__|`/g, '')
                .trim();
            return {
                id: `p_${idx}`,
                heading: firstLine.length > 48 ? `${firstLine.slice(0, 48)}…` : (firstLine || `第 ${idx + 1} 段`),
                text: block,
            };
        });
}

const CLIENT_SENSITIVE_RULES: ReadonlyArray<{ label: string; re: RegExp }> = [
    { label: '疑似包含受限或内部保密标识', re: /(?:受限报告|内部绝密|绝密|机密|仅限内部|仅管理员|严禁外传|保密协议|NDA|confidential)/i },
    { label: '疑似包含凭据或密钥字段', re: /(?:sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}|AKIA[0-9A-Z]{16}|(?:api[_-]?key|app[_-]?secret|access[_-]?token|password)\s*[:=]\s*\S{6,})/i },
    { label: '疑似包含薪酬或财务明细信息', re: /(?:薪资明细|薪酬表|工资单|成本明细|财务底稿|营收明细|毛利明细|利润表)/i },
    { label: '疑似包含个人手机号或证件号', re: /(?:\b1[3-9]\d{9}\b|\b\d{17}[\dXx]\b)/ },
];

export function detectClientSensitiveHints(markdown: string, fileNames: readonly string[] = []): string[] {
    const combined = `${markdown}\n${fileNames.join('\n')}`;
    const hits: string[] = [];
    for (const rule of CLIENT_SENSITIVE_RULES) {
        if (rule.re.test(combined)) hits.push(rule.label);
    }
    return hits;
}

// ---------------------------------------------------------------------------
// Per-session receipt store (O(1) fetch per session open, zero N+1 requests)
// ---------------------------------------------------------------------------

interface SessionReceiptEntry {
    token: string;
    loaded: boolean;
    loading: boolean;
    byMessageId: Record<string, DingtalkForwardReceipt[]>;
}

const EMPTY_BY_MESSAGE: Record<string, DingtalkForwardReceipt[]> = {};
const sessionStore = new Map<string, SessionReceiptEntry>();
const storeListeners = new Set<() => void>();

function emitReceipts() {
    for (const listener of storeListeners) listener();
}

function subscribeReceipts(listener: () => void): () => void {
    storeListeners.add(listener);
    return () => {
        storeListeners.delete(listener);
    };
}

function groupReceiptsByMessage(receipts: readonly DingtalkForwardReceipt[]): Record<string, DingtalkForwardReceipt[]> {
    const grouped: Record<string, DingtalkForwardReceipt[]> = {};
    for (const r of receipts) {
        if (!grouped[r.messageId]) grouped[r.messageId] = [];
        grouped[r.messageId].push(r);
    }
    for (const key of Object.keys(grouped)) {
        grouped[key].sort((a, b) => b.sentAt - a.sentAt);
    }
    return grouped;
}

export function ensureSessionDingtalkReceiptsLoaded(sessionId: string): void {
    const token = sync.getCredentials()?.token ?? null;
    if (!token || !sessionId) return;
    const existing = sessionStore.get(sessionId);
    if (existing && existing.token === token && (existing.loaded || existing.loading)) return;
    const entry: SessionReceiptEntry = {
        token,
        loaded: false,
        loading: true,
        byMessageId: existing && existing.token === token ? existing.byMessageId : EMPTY_BY_MESSAGE,
    };
    sessionStore.set(sessionId, entry);
    void getDingtalkForwardReceipts(sessionId)
        .then((res) => {
            const cur = sessionStore.get(sessionId);
            if (!cur || cur.token !== token) return;
            // Preserve any receipts optimistically appended while the initial GET was in flight.
            const merged = new Map<string, DingtalkForwardReceipt>();
            for (const list of Object.values(cur.byMessageId)) {
                for (const r of list) merged.set(r.id, r);
            }
            for (const r of res.receipts ?? []) {
                merged.set(r.id, r);
            }
            sessionStore.set(sessionId, {
                token,
                loaded: true,
                loading: false,
                byMessageId: groupReceiptsByMessage([...merged.values()]),
            });
            emitReceipts();
        })
        .catch(() => {
            const cur = sessionStore.get(sessionId);
            if (!cur || cur.token !== token) return;
            sessionStore.set(sessionId, { ...cur, loaded: false, loading: false });
        });
}

export function upsertSessionDingtalkReceipt(receipt: DingtalkForwardReceipt, expectedToken?: string): void {
    const token = expectedToken ?? sync.getCredentials()?.token ?? '';
    const existing = sessionStore.get(receipt.sessionId);
    const sameToken = Boolean(existing && (!token || existing.token === token));
    const prevByMessage = sameToken ? existing!.byMessageId : {};
    const prevList = prevByMessage[receipt.messageId] ?? [];
    const nextList = [receipt, ...prevList.filter((item) => item.id !== receipt.id)]
        .sort((a, b) => b.sentAt - a.sentAt);
    sessionStore.set(receipt.sessionId, {
        token: token || existing?.token || '',
        loaded: sameToken ? existing!.loaded : false,
        loading: sameToken ? existing!.loading : false,
        byMessageId: {
            ...prevByMessage,
            [receipt.messageId]: nextList,
        },
    });
    emitReceipts();
}

export function useMessageDingtalkReceipts(
    sessionId: string,
    messageId: string,
    enabled: boolean,
): DingtalkForwardReceipt[] {
    const getSnap = React.useCallback(() => {
        if (!enabled || !sessionId || !messageId) return EMPTY_RECEIPTS;
        const entry = sessionStore.get(sessionId);
        const token = sync.getCredentials()?.token ?? null;
        if (!entry || (token && entry.token && entry.token !== token)) return EMPTY_RECEIPTS;
        return entry.byMessageId[messageId] ?? EMPTY_RECEIPTS;
    }, [enabled, sessionId, messageId]);

    const receipts = React.useSyncExternalStore(subscribeReceipts, getSnap, getSnap);

    React.useEffect(() => {
        if (enabled && sessionId) {
            ensureSessionDingtalkReceiptsLoaded(sessionId);
        }
    }, [enabled, sessionId]);

    return receipts;
}

const EMPTY_RECEIPTS: DingtalkForwardReceipt[] = [];

export function __resetDingtalkForwardReceiptsForTest(): void {
    sessionStore.clear();
}
