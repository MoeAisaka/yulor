import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { AccessError } from '../access/policy';

/**
 * Atomic 0600 store (`DATA_DIR/lmc-liaison.json`) for:
 *   1. Open non-private work digests published by members' active work sessions
 *      (strictly secret/path-scrubbed, basename-only project labels, removed immediately on isolation).
 *   2. Per-member self-service liaison preferences (`enabled`, `autoReadOnlyReply`, `shareWorkDigest`).
 *   3. Colleague AI Liaison request lifecycle (`readonly_query` auto-reply vs `coordinate` owner-approval,
 *      lease+ack at-least-once inbox delivery, anti-injection `escalate_to_owner`, server-derived hop <= 2
 *      loop guard, and transparent audit trail).
 */

export const LIAISON_REQUEST_KINDS = ['readonly_query', 'coordinate'] as const;
export type LiaisonRequestKind = (typeof LIAISON_REQUEST_KINDS)[number];

export const LIAISON_REQUEST_STATUSES = [
    'pending_auto',
    'awaiting_owner_approval',
    'approved_for_ai',
    'answered',
    'declined',
    'expired',
] as const;
export type LiaisonRequestStatus = (typeof LIAISON_REQUEST_STATUSES)[number];

export const LIAISON_ANSWER_SOURCES = ['ai_auto_readonly', 'ai_owner_approved', 'owner_manual', 'owner_declined'] as const;
export type LiaisonAnswerSource = (typeof LIAISON_ANSWER_SOURCES)[number];

export const LIAISON_MAX_HOPS = 2;
const MAX_DIGESTS_GLOBAL = 600;
const MAX_DIGESTS_PER_ACCOUNT = 24;
const DIGEST_TTL_MS = 14 * 24 * 60 * 60_000;
const MAX_REQUESTS_GLOBAL = 500;
const MAX_ACTIVE_REQUESTS_PER_SENDER = 25;
const REQUEST_TTL_MS = 30 * 24 * 60 * 60_000;
const PENDING_AUTO_MAX_AGE_MS = 24 * 60 * 60_000;
const AWAITING_APPROVAL_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const PENDING_AUTO_UNCLAIMED_STALE_MS = 3 * 60_000;
const PENDING_AUTO_CLAIMED_STALE_MS = 10 * 60_000;
const APPROVED_AI_STALE_MS = 15 * 60_000;
const CLAIM_LEASE_MS = 45_000;
const HOP_RECENT_WINDOW_MS = 5 * 60_000;

export interface MemberLiaisonPrefs {
    /** Whether this member accepts colleague AI liaison requests (default true when admin policy allows). */
    enabled: boolean;
    /** Whether non-private open work content may be auto-answered read-only by this member's AI (default true). */
    autoReadOnlyReply: boolean;
    /** Whether non-private open work sessions publish sanitized work digests for colleagues & executives (default true). */
    shareWorkDigest: boolean;
    updatedAt: number;
}

export const DEFAULT_MEMBER_LIAISON_PREFS: Readonly<MemberLiaisonPrefs> = Object.freeze({
    enabled: true,
    autoReadOnlyReply: true,
    shareWorkDigest: true,
    updatedAt: 0,
});

export interface OpenWorkDigestRecord {
    sessionId: string;
    accountId: string;
    title: string;
    project: string;
    engine: string;
    status: 'working' | 'idle' | 'offline';
    summary: string;
    tags: string[];
    updatedAt: number;
}

export interface LiaisonRequestRecord {
    id: string;
    clientRequestId: string | null;
    kind: LiaisonRequestKind;
    status: LiaisonRequestStatus;
    hop: number;
    /** Monotonic dispatch attempt counter incremented on each `approve_ai` so re-approvals get a fresh delivery localId. */
    dispatchAttempt: number;
    fromAccountId: string;
    fromSessionId: string | null;
    fromDisplayName: string;
    fromDepartment: string | null;
    toAccountId: string;
    toDisplayName: string;
    toDepartment: string | null;
    targetSessionId: string | null;
    approvedTargetSessionId: string | null;
    subject: string;
    question: string;
    contextSnippet: string | null;
    fallbackDigest: string | null;
    /** Original sessionId whose digest populated `fallbackDigest` (preserved across retargeting so revocation scrubs it). */
    fallbackDigestSessionId: string | null;
    escalatedReason: string | null;
    answer: string | null;
    answerSource: LiaisonAnswerSource | null;
    answeredBySessionId: string | null;
    /** Session that claimed this inbound task (required to submit `/reply`). */
    inboundClaimedBySessionId: string | null;
    /** First claim timestamp for the current dispatch (never reset by 45s lease re-claims). */
    inboundFirstClaimedAt: number | null;
    /** Lease timestamp when claimed by target session; redeliverable after CLAIM_LEASE_MS if unacked. */
    inboundClaimedAt: number | null;
    /** Explicit ACK timestamp after target session safely persisted the task. */
    inboundAckedAt: number | null;
    /** Lease timestamp when completed reply was claimed by requester session. */
    outboundClaimedAt: number | null;
    /** Explicit ACK timestamp after requester session safely persisted the reply. */
    outboundAckedAt: number | null;
    /** Timestamp when owner approved `approve_ai` (used for 15m `approved_for_ai` recovery, independent of `createdAt`). */
    approvedAt: number | null;
    /** Compatibility timestamp mirrors (`inboundAckedAt ?? inboundClaimedAt`). */
    deliveredToTargetAt: number | null;
    /** Compatibility timestamp mirrors (`outboundAckedAt ?? outboundClaimedAt`). */
    replyDeliveredToSenderAt: number | null;
    createdAt: number;
    updatedAt: number;
    resolvedAt: number | null;
}

export type LiaisonRequestPublicView = Omit<
    LiaisonRequestRecord,
    | 'fallbackDigestSessionId'
    | 'inboundClaimedBySessionId'
    | 'inboundFirstClaimedAt'
    | 'inboundClaimedAt'
    | 'inboundAckedAt'
    | 'outboundClaimedAt'
    | 'outboundAckedAt'
    | 'approvedAt'
>;

export interface StaleSweepResult {
    escalated: LiaisonRequestRecord[];
    expired: LiaisonRequestRecord[];
    changed: boolean;
}

interface StoredLiaisonFile {
    version: 1;
    updatedAt: number;
    prefsByAccount: Record<string, MemberLiaisonPrefs>;
    digestsBySession: Record<string, OpenWorkDigestRecord>;
    requests: LiaisonRequestRecord[];
}

function storeFilePath(): string {
    if (process.env.LMC_LIAISON_PATH) return process.env.LMC_LIAISON_PATH;
    const dataDir = process.env.DATA_DIR || process.env.LMC_DATA_DIR || './data';
    return join(dataDir, 'lmc-liaison.json');
}

function emptyFile(): StoredLiaisonFile {
    return {
        version: 1,
        updatedAt: 0,
        prefsByAccount: {},
        digestsBySession: {},
        requests: [],
    };
}

const SECRET_KEY_CORE = '(?:api[_-]?key|app[_-]?secret|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|access[_-]?key|secret[_-]?key|password|passwd|pwd|secret|token)';

const SECRET_SCRUB_PATTERNS: ReadonlyArray<{ re: RegExp; repl: string }> = [
    // URI credentials: mysql://user:pass@host, https://user:pass@host, redis://:pass@host
    { re: /\b([a-z][a-z0-9+.-]{1,15}:\/\/)[^/\s:@]*:[^/\s@]+@/gi, repl: '$1[REDACTED]@' },
    // Bare JWTs (3 base64url segments starting with eyJ)
    { re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, repl: '[REDACTED]' },
    // Common API key prefixes
    { re: /\bsk-[A-Za-z0-9_-]{12,}\b/g, repl: '[REDACTED]' },
    { re: /\bBearer\s+[A-Za-z0-9._-]{12,}\b/gi, repl: 'Bearer [REDACTED]' },
    { re: /\bAKIA[0-9A-Z]{16}\b/g, repl: '[REDACTED]' },
    { re: /\bgh[pousr]_[A-Za-z0-9_]{16,}\b/g, repl: '[REDACTED]' },
    // JSON, single-quoted dict, numeric JSON, & escaped-JSON values for secret-like keys
    {
        re: new RegExp(`"([A-Za-z0-9_-]*${SECRET_KEY_CORE}[A-Za-z0-9_-]*)"\\s*:\\s*(?:"(?:[^"\\\\]|\\\\.)+"|[0-9]{4,})`, 'gi'),
        repl: '"$1":"[REDACTED]"',
    },
    {
        re: new RegExp(`\\\\"([A-Za-z0-9_-]*${SECRET_KEY_CORE}[A-Za-z0-9_-]*)\\\\"\\s*:\\s*\\\\"(?:[^"\\\\]|\\\\(?!").)+\\\\"`, 'gi'),
        repl: '\\"$1\\":\\"[REDACTED]\\"',
    },
    {
        re: new RegExp(`'([A-Za-z0-9_-]*${SECRET_KEY_CORE}[A-Za-z0-9_-]*)'\\s*:\\s*'(?:[^'\\\\]|\\\\.)+'`, 'gi'),
        repl: "'$1':'[REDACTED]'",
    },
    // Env / KV / query-string credentials: quoted multi-word values (including truncated quote at EOL) & unquoted values (including Chinese colon)
    {
        re: new RegExp(`(^|[\\s"'(\\[{,;?&])([A-Za-z0-9_-]*${SECRET_KEY_CORE}[A-Za-z0-9_-]*)\\s*[:：=]\\s*(?:"(?:[^"\\\\]|\\\\.)+(?:"|$)|'(?:[^'\\\\]|\\\\.)+(?:'|$)|[^\\s"',;&}\\]]{3,})`, 'gi'),
        repl: '$1$2=[REDACTED]',
    },
    // Chinese-labeled secrets: 密码：xxx / 密码是 xxx / 密码是hunter22 / 密码为Abc@123 (avoids over-redacting "密码是否...")
    {
        re: /(密码|口令|密钥|秘钥|令牌|私钥|访问凭证)(?:\s*[:：=]\s*|\s*(?:是|为)(?!否)(?:\s+|(?=[A-Za-z0-9@!#$%^&*_-]{4,})))["'「『]?[^\s"',;，。；」』]{3,}["'」』]?/g,
        repl: '$1：[REDACTED]',
    },
    // Local filesystem paths: file:///..., ~/..., Unix /Users/... (even after ASCII colon or CJK like 路径:/Users/a/b or 见/Users/...), Windows D:\... or D:/...
    {
        re: /(?:file:\/\/\/[^\s"'<>)\],;，。；]+|(?<![A-Za-z0-9._/-])(?:~\/[^\s"'<>)\],;，。；]+|\/(?:Users|home|Volumes|etc|var|opt|root|data|srv|tmp|private|mnt|usr|Library)\/[^\s"'<>)\],;，。；]+|[A-Za-z]:[\\/][^\s"'<>)\],;，。；]+))/g,
        repl: '[path-redacted]',
    },
];

/** Scrubs accidental tokens, credentials, bare JWTs, URI passwords, local disk paths, and control chars. */
export function scrubLiaisonText(raw: unknown, maxChars: number, allowNewlines = false): string {
    if (typeof raw !== 'string') return '';
    // Cap input length before regex scrubbing so oversized operator-supplied knowledge never
    // triggers quadratic backtracking on the event loop while preserving headroom for redaction.
    const preCap = Math.max(Math.min(maxChars * 4, 32_000), 4_096);
    const bounded = raw.length > preCap ? raw.slice(0, preCap) : raw;
    let text = bounded.replace(/\r\n?/g, '\n');
    if (!allowNewlines) {
        text = text.replace(/[\n\t]+/g, ' ');
    }
    text = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, '');
    for (const { re, repl } of SECRET_SCRUB_PATTERNS) {
        text = text.replace(re, repl);
    }
    text = allowNewlines
        ? text.replace(/\n{3,}/g, '\n\n').trim()
        : text.replace(/\s{2,}/g, ' ').trim();
    const chars = Array.from(text);
    return chars.length <= maxChars ? text : `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

/** Extracts strictly a safe basename project label — never persists full local filesystem paths. */
export function sanitizeProjectLabel(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim().replace(/[\\/]+$/, '');
    if (!trimmed) return '';
    const seg = trimmed.split(/[\\/]/).filter(Boolean).pop() ?? '';
    return scrubLiaisonText(seg, 64, false);
}

function sanitizeTags(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
        const clean = scrubLiaisonText(item, 28, false);
        if (!clean) continue;
        const key = clean.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(clean);
        if (out.length >= 8) break;
    }
    return out;
}

const VALID_KINDS = new Set<string>(LIAISON_REQUEST_KINDS);
const VALID_STATUSES = new Set<string>(LIAISON_REQUEST_STATUSES);
const VALID_ANSWER_SOURCES = new Set<string>(LIAISON_ANSWER_SOURCES);
const SAFE_ID_RE = /^[A-Za-z0-9._:@/-]{1,191}$/;

function isActiveRequestStatus(status: LiaisonRequestStatus): boolean {
    return status === 'pending_auto' || status === 'awaiting_owner_approval' || status === 'approved_for_ai';
}

function optInt(raw: unknown): number | null {
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : null;
}

function sanitizePrefs(raw: unknown): MemberLiaisonPrefs | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    return {
        enabled: obj.enabled !== false,
        autoReadOnlyReply: obj.autoReadOnlyReply !== false,
        shareWorkDigest: obj.shareWorkDigest !== false,
        updatedAt: typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) && obj.updatedAt >= 0
            ? Math.floor(obj.updatedAt)
            : 0,
    };
}

function sanitizeDigest(raw: unknown): OpenWorkDigestRecord | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.sessionId !== 'string' || !SAFE_ID_RE.test(obj.sessionId)) return null;
    if (typeof obj.accountId !== 'string' || !SAFE_ID_RE.test(obj.accountId)) return null;
    const title = scrubLiaisonText(obj.title, 100, false);
    if (!title) return null;
    const status = obj.status === 'working' || obj.status === 'idle' || obj.status === 'offline' ? obj.status : 'idle';
    return {
        sessionId: obj.sessionId,
        accountId: obj.accountId,
        title,
        project: sanitizeProjectLabel(obj.project),
        engine: scrubLiaisonText(obj.engine, 24, false) || 'agent',
        status,
        summary: scrubLiaisonText(obj.summary, 420, true),
        tags: sanitizeTags(obj.tags),
        updatedAt: typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) && obj.updatedAt > 0
            ? Math.floor(obj.updatedAt)
            : Date.now(),
    };
}

function sanitizeRequest(raw: unknown): LiaisonRequestRecord | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.id !== 'string' || !SAFE_ID_RE.test(obj.id)) return null;
    if (typeof obj.fromAccountId !== 'string' || !SAFE_ID_RE.test(obj.fromAccountId)) return null;
    if (typeof obj.toAccountId !== 'string' || !SAFE_ID_RE.test(obj.toAccountId)) return null;
    if (typeof obj.kind !== 'string' || !VALID_KINDS.has(obj.kind)) return null;
    if (typeof obj.status !== 'string' || !VALID_STATUSES.has(obj.status)) return null;
    const subject = scrubLiaisonText(obj.subject, 120, false);
    const question = scrubLiaisonText(obj.question, 2_000, true);
    if (!subject || !question) return null;
    const hop = typeof obj.hop === 'number' && Number.isInteger(obj.hop) && obj.hop >= 1 && obj.hop <= LIAISON_MAX_HOPS ? obj.hop : 1;
    const dispatchAttempt = typeof obj.dispatchAttempt === 'number' && Number.isInteger(obj.dispatchAttempt) && obj.dispatchAttempt >= 1
        ? obj.dispatchAttempt
        : 1;
    const createdAt = optInt(obj.createdAt) ?? Date.now();
    const updatedAt = optInt(obj.updatedAt) ?? createdAt;
    const deliveredToTargetAt = optInt(obj.deliveredToTargetAt);
    const replyDeliveredToSenderAt = optInt(obj.replyDeliveredToSenderAt);
    const inboundClaimedAt = optInt(obj.inboundClaimedAt) ?? deliveredToTargetAt;
    const inboundFirstClaimedAt = optInt(obj.inboundFirstClaimedAt) ?? inboundClaimedAt;
    const inboundAckedAt = optInt(obj.inboundAckedAt);
    const outboundClaimedAt = optInt(obj.outboundClaimedAt) ?? replyDeliveredToSenderAt;
    const outboundAckedAt = optInt(obj.outboundAckedAt);
    const targetSessionId = typeof obj.targetSessionId === 'string' && SAFE_ID_RE.test(obj.targetSessionId) ? obj.targetSessionId : null;
    const approvedTargetSessionId = typeof obj.approvedTargetSessionId === 'string' && SAFE_ID_RE.test(obj.approvedTargetSessionId) ? obj.approvedTargetSessionId : null;
    const fallbackDigest = typeof obj.fallbackDigest === 'string' ? (scrubLiaisonText(obj.fallbackDigest, 500, true) || null) : null;
    const fallbackDigestSessionId = typeof obj.fallbackDigestSessionId === 'string' && SAFE_ID_RE.test(obj.fallbackDigestSessionId)
        ? obj.fallbackDigestSessionId
        : (fallbackDigest ? targetSessionId : null);
    const inboundClaimedBySessionId = typeof obj.inboundClaimedBySessionId === 'string' && SAFE_ID_RE.test(obj.inboundClaimedBySessionId)
        ? obj.inboundClaimedBySessionId
        : (inboundClaimedAt !== null ? (approvedTargetSessionId ?? targetSessionId) : null);
    return {
        id: obj.id,
        clientRequestId: typeof obj.clientRequestId === 'string' && SAFE_ID_RE.test(obj.clientRequestId) ? obj.clientRequestId : null,
        kind: obj.kind as LiaisonRequestKind,
        status: obj.status as LiaisonRequestStatus,
        hop,
        dispatchAttempt,
        fromAccountId: obj.fromAccountId,
        fromSessionId: typeof obj.fromSessionId === 'string' && SAFE_ID_RE.test(obj.fromSessionId) ? obj.fromSessionId : null,
        fromDisplayName: scrubLiaisonText(obj.fromDisplayName, 64, false) || '同事',
        fromDepartment: typeof obj.fromDepartment === 'string' ? (scrubLiaisonText(obj.fromDepartment, 64, false) || null) : null,
        toAccountId: obj.toAccountId,
        toDisplayName: scrubLiaisonText(obj.toDisplayName, 64, false) || '同事',
        toDepartment: typeof obj.toDepartment === 'string' ? (scrubLiaisonText(obj.toDepartment, 64, false) || null) : null,
        targetSessionId,
        approvedTargetSessionId,
        subject,
        question,
        contextSnippet: typeof obj.contextSnippet === 'string' ? (scrubLiaisonText(obj.contextSnippet, 600, true) || null) : null,
        fallbackDigest,
        fallbackDigestSessionId,
        escalatedReason: typeof obj.escalatedReason === 'string' ? (scrubLiaisonText(obj.escalatedReason, 240, false) || null) : null,
        answer: typeof obj.answer === 'string' ? (scrubLiaisonText(obj.answer, 4_000, true) || null) : null,
        answerSource: typeof obj.answerSource === 'string' && VALID_ANSWER_SOURCES.has(obj.answerSource)
            ? (obj.answerSource as LiaisonAnswerSource)
            : null,
        answeredBySessionId: typeof obj.answeredBySessionId === 'string' && SAFE_ID_RE.test(obj.answeredBySessionId) ? obj.answeredBySessionId : null,
        inboundClaimedBySessionId,
        inboundFirstClaimedAt,
        inboundClaimedAt,
        inboundAckedAt,
        outboundClaimedAt,
        outboundAckedAt,
        approvedAt: optInt(obj.approvedAt),
        deliveredToTargetAt: inboundAckedAt ?? inboundClaimedAt,
        replyDeliveredToSenderAt: outboundAckedAt ?? outboundClaimedAt,
        createdAt,
        updatedAt,
        resolvedAt: optInt(obj.resolvedAt),
    };
}

let cached: { filePath: string; mtimeMs: number; size: number; data: StoredLiaisonFile } | null = null;

function readFileState(strict = false): StoredLiaisonFile {
    const filePath = storeFilePath();
    if (!existsSync(filePath)) {
        cached = null;
        return emptyFile();
    }
    try {
        const stat = statSync(filePath);
        if (cached && cached.filePath === filePath && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
            return cached.data;
        }
        const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            if (strict) throw new AccessError(500, 'liaison_store_corrupt', '团队 AI 互联存储损坏，已拒绝覆盖写入');
            return emptyFile();
        }
        const prefsByAccount: Record<string, MemberLiaisonPrefs> = {};
        if (parsed.prefsByAccount && typeof parsed.prefsByAccount === 'object' && !Array.isArray(parsed.prefsByAccount)) {
            for (const [aid, raw] of Object.entries(parsed.prefsByAccount as Record<string, unknown>)) {
                if (!SAFE_ID_RE.test(aid)) continue;
                const p = sanitizePrefs(raw);
                if (p) prefsByAccount[aid] = p;
            }
        }
        const digestsBySession: Record<string, OpenWorkDigestRecord> = {};
        if (parsed.digestsBySession && typeof parsed.digestsBySession === 'object' && !Array.isArray(parsed.digestsBySession)) {
            for (const [sid, raw] of Object.entries(parsed.digestsBySession as Record<string, unknown>)) {
                if (!SAFE_ID_RE.test(sid)) continue;
                const d = sanitizeDigest(raw);
                if (d && d.sessionId === sid) digestsBySession[sid] = d;
            }
        }
        const requests: LiaisonRequestRecord[] = [];
        const seen = new Set<string>();
        if (Array.isArray(parsed.requests)) {
            for (const raw of parsed.requests) {
                const rec = sanitizeRequest(raw);
                if (!rec || seen.has(rec.id)) continue;
                seen.add(rec.id);
                requests.push(rec);
            }
        }
        requests.sort((a, b) => b.createdAt - a.createdAt);
        const data: StoredLiaisonFile = {
            version: 1,
            updatedAt: typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0,
            prefsByAccount,
            digestsBySession,
            requests,
        };
        cached = { filePath, mtimeMs: stat.mtimeMs, size: stat.size, data };
        return data;
    } catch (err) {
        if (strict) {
            if (err instanceof AccessError) throw err;
            throw new AccessError(500, 'liaison_store_corrupt', '团队 AI 互联存储损坏，已拒绝覆盖写入');
        }
        cached = null;
        return emptyFile();
    }
}

function cloneState(src: StoredLiaisonFile): StoredLiaisonFile {
    const prefsByAccount: Record<string, MemberLiaisonPrefs> = {};
    for (const [k, v] of Object.entries(src.prefsByAccount)) prefsByAccount[k] = { ...v };
    const digestsBySession: Record<string, OpenWorkDigestRecord> = {};
    for (const [k, v] of Object.entries(src.digestsBySession)) digestsBySession[k] = { ...v, tags: [...v.tags] };
    return {
        version: 1,
        updatedAt: src.updatedAt,
        prefsByAccount,
        digestsBySession,
        requests: src.requests.map((r) => ({ ...r })),
    };
}

function writeFileState(data: StoredLiaisonFile): void {
    const filePath = storeFilePath();
    const dir = dirname(filePath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmpPath = `${filePath}.${randomUUID()}.tmp`;
    const serialized = `${JSON.stringify(data, null, 2)}\n`;
    try {
        writeFileSync(tmpPath, serialized, { mode: 0o600, flag: 'wx' });
        renameSync(tmpPath, filePath);
        const stat = statSync(filePath);
        cached = { filePath, mtimeMs: stat.mtimeMs, size: stat.size, data };
    } catch (err) {
        try { unlinkSync(tmpPath); } catch {}
        throw err;
    }
}

/**
 * Evicts resolved/terminal requests first when enforcing `MAX_REQUESTS_GLOBAL`, so a burst of
 * completed queries can never evict another member's unresolved approval or in-flight request.
 */
function pruneState(data: StoredLiaisonFile, nowMs: number): void {
    const validDigests = Object.values(data.digestsBySession)
        .filter((d) => nowMs - d.updatedAt <= DIGEST_TTL_MS)
        .sort((a, b) => b.updatedAt - a.updatedAt);
    const countByAccount = new Map<string, number>();
    const keptDigests: Record<string, OpenWorkDigestRecord> = {};
    let keptTotal = 0;
    for (const d of validDigests) {
        if (keptTotal >= MAX_DIGESTS_GLOBAL) break;
        const c = countByAccount.get(d.accountId) ?? 0;
        if (c >= MAX_DIGESTS_PER_ACCOUNT) continue;
        countByAccount.set(d.accountId, c + 1);
        keptDigests[d.sessionId] = d;
        keptTotal += 1;
    }
    data.digestsBySession = keptDigests;

    const fresh = data.requests.filter((r) => nowMs - r.createdAt <= REQUEST_TTL_MS);
    if (fresh.length <= MAX_REQUESTS_GLOBAL) {
        fresh.sort((a, b) => b.createdAt - a.createdAt);
        data.requests = fresh;
        return;
    }
    const active = fresh.filter((r) => isActiveRequestStatus(r.status)).sort((a, b) => b.createdAt - a.createdAt);
    const terminal = fresh.filter((r) => !isActiveRequestStatus(r.status)).sort((a, b) => b.createdAt - a.createdAt);
    const keptActive = active.slice(0, MAX_REQUESTS_GLOBAL);
    const remainingSlots = Math.max(0, MAX_REQUESTS_GLOBAL - keptActive.length);
    const keptTerminal = terminal.slice(0, remainingSlots);
    data.requests = [...keptActive, ...keptTerminal].sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * Projects a request for the API viewer:
 * - Strips internal claim/ack/fallback-session bookkeeping from all responses.
 * - For the requester (`viewerAccountId !== rec.toAccountId`), hides target-internal routing fields
 *   (`targetSessionId`, `escalatedReason`, `approvedTargetSessionId`, `answeredBySessionId`) and clears
 *   `fallbackDigest` if the originating digest was revoked or target/admin disabled liaison sharing.
 */
export function presentLiaisonRequestForViewer(
    rec: LiaisonRequestRecord,
    viewerAccountId: string,
    opts?: { hasOpenDigest?: boolean },
): LiaisonRequestPublicView {
    const isTarget = viewerAccountId === rec.toAccountId;
    const fallbackDigest = isTarget
        ? rec.fallbackDigest
        : (opts?.hasOpenDigest === false ? null : rec.fallbackDigest);
    return {
        id: rec.id,
        clientRequestId: rec.clientRequestId,
        kind: rec.kind,
        status: rec.status,
        hop: rec.hop,
        dispatchAttempt: rec.dispatchAttempt,
        fromAccountId: rec.fromAccountId,
        fromSessionId: rec.fromSessionId,
        fromDisplayName: rec.fromDisplayName,
        fromDepartment: rec.fromDepartment,
        toAccountId: rec.toAccountId,
        toDisplayName: rec.toDisplayName,
        toDepartment: rec.toDepartment,
        targetSessionId: isTarget ? rec.targetSessionId : null,
        approvedTargetSessionId: isTarget ? rec.approvedTargetSessionId : null,
        subject: rec.subject,
        question: rec.question,
        contextSnippet: rec.contextSnippet,
        fallbackDigest,
        escalatedReason: isTarget ? rec.escalatedReason : null,
        answer: rec.answer,
        answerSource: rec.answerSource,
        answeredBySessionId: isTarget ? rec.answeredBySessionId : null,
        deliveredToTargetAt: rec.deliveredToTargetAt,
        replyDeliveredToSenderAt: rec.replyDeliveredToSenderAt,
        createdAt: rec.createdAt,
        updatedAt: rec.updatedAt,
        resolvedAt: rec.resolvedAt,
    };
}

function hasAnyStaleTransition(requests: LiaisonRequestRecord[], nowMs: number): boolean {
    return requests.some((r) => {
        if (!isActiveRequestStatus(r.status)) return false;
        if (r.status === 'pending_auto') {
            if (nowMs - r.createdAt >= PENDING_AUTO_MAX_AGE_MS) return true;
            const ref = r.inboundAckedAt ?? r.inboundFirstClaimedAt;
            return ref === null
                ? nowMs - r.createdAt >= PENDING_AUTO_UNCLAIMED_STALE_MS
                : nowMs - ref >= PENDING_AUTO_CLAIMED_STALE_MS;
        }
        if (r.status === 'approved_for_ai') {
            return nowMs - (r.approvedAt ?? r.updatedAt) >= APPROVED_AI_STALE_MS;
        }
        if (r.status === 'awaiting_owner_approval') {
            return nowMs - r.updatedAt >= AWAITING_APPROVAL_MAX_AGE_MS;
        }
        return false;
    });
}

function applyStaleTransitions(requests: LiaisonRequestRecord[], nowMs: number): StaleSweepResult {
    const escalated: LiaisonRequestRecord[] = [];
    const expired: LiaisonRequestRecord[] = [];
    let changed = false;
    for (const r of requests) {
        if (!isActiveRequestStatus(r.status)) continue;
        // 1. Unanswered awaiting_owner_approval expires cleanly after 7 days (prevents permanent 25-pending lockout)
        if (r.status === 'awaiting_owner_approval') {
            if (nowMs - r.updatedAt >= AWAITING_APPROVAL_MAX_AGE_MS) {
                r.status = 'expired';
                r.answer = '请求超过 7 天未获确认，已自动过期';
                r.resolvedAt = nowMs;
                r.updatedAt = nowMs;
                expired.push({ ...r });
                changed = true;
            }
            continue;
        }
        // 2. Pending auto: expire after 24h; otherwise escalate after 3m unclaimed / 10m claimed
        if (r.status === 'pending_auto') {
            if (nowMs - r.createdAt >= PENDING_AUTO_MAX_AGE_MS) {
                r.status = 'expired';
                r.answer = '自动只读请求超时未完成，已自动过期';
                r.resolvedAt = nowMs;
                r.updatedAt = nowMs;
                r.inboundClaimedBySessionId = null;
                r.inboundFirstClaimedAt = null;
                r.inboundClaimedAt = null;
                r.inboundAckedAt = null;
                expired.push({ ...r });
                changed = true;
                continue;
            }
            const deliveredRef = r.inboundAckedAt ?? r.inboundFirstClaimedAt;
            const stale = deliveredRef === null
                ? nowMs - r.createdAt >= PENDING_AUTO_UNCLAIMED_STALE_MS
                : nowMs - deliveredRef >= PENDING_AUTO_CLAIMED_STALE_MS;
            if (stale) {
                r.status = 'awaiting_owner_approval';
                r.escalatedReason = deliveredRef === null
                    ? '对方开放会话暂未在线响应，已转为等待所有者确认'
                    : '对方会话未在预期时间内完成自动应答，已转为等待所有者确认';
                r.inboundClaimedBySessionId = null;
                r.inboundFirstClaimedAt = null;
                r.inboundClaimedAt = null;
                r.inboundAckedAt = null;
                r.deliveredToTargetAt = null;
                r.updatedAt = nowMs;
                escalated.push({ ...r });
                changed = true;
            }
            continue;
        }
        // 3. Approved-for-AI recovery: measure STRICTLY from `approvedAt` (NEVER `createdAt`, so approving a Friday request on Monday works!)
        if (r.status === 'approved_for_ai') {
            const approvedRef = r.approvedAt ?? r.updatedAt;
            if (nowMs - approvedRef >= APPROVED_AI_STALE_MS) {
                r.status = 'awaiting_owner_approval';
                r.escalatedReason = '所选应答会话在 15 分钟内未返回结果，已退回等待所有者处理';
                r.inboundClaimedBySessionId = null;
                r.inboundFirstClaimedAt = null;
                r.inboundClaimedAt = null;
                r.inboundAckedAt = null;
                r.deliveredToTargetAt = null;
                r.approvedAt = null;
                r.updatedAt = nowMs;
                escalated.push({ ...r });
                changed = true;
            }
        }
    }
    return { escalated, expired, changed };
}

export const teamLiaisonStore = {
    resetCacheForTests(): void {
        cached = null;
    },

    getPrefs(accountId: string): MemberLiaisonPrefs {
        if (!SAFE_ID_RE.test(accountId)) return { ...DEFAULT_MEMBER_LIAISON_PREFS };
        const state = readFileState(false);
        return state.prefsByAccount[accountId] ? { ...state.prefsByAccount[accountId] } : { ...DEFAULT_MEMBER_LIAISON_PREFS };
    },

    patchPrefs(
        accountId: string,
        patch: Partial<Pick<MemberLiaisonPrefs, 'enabled' | 'autoReadOnlyReply' | 'shareWorkDigest'>>,
        nowMs = Date.now(),
    ): { prefs: MemberLiaisonPrefs; escalated: LiaisonRequestRecord[] } {
        const next = cloneState(readFileState(true));
        const prev = next.prefsByAccount[accountId] ?? { ...DEFAULT_MEMBER_LIAISON_PREFS };
        const updated: MemberLiaisonPrefs = {
            enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : prev.enabled,
            autoReadOnlyReply: patch.autoReadOnlyReply !== undefined ? Boolean(patch.autoReadOnlyReply) : prev.autoReadOnlyReply,
            shareWorkDigest: patch.shareWorkDigest !== undefined ? Boolean(patch.shareWorkDigest) : prev.shareWorkDigest,
            updatedAt: nowMs,
        };
        next.prefsByAccount[accountId] = updated;
        if (!updated.enabled || !updated.shareWorkDigest) {
            for (const [sid, d] of Object.entries(next.digestsBySession)) {
                if (d.accountId === accountId) delete next.digestsBySession[sid];
            }
            for (const r of next.requests) {
                if (r.toAccountId === accountId && r.fallbackDigest !== null) {
                    r.fallbackDigest = null;
                    r.fallbackDigestSessionId = null;
                    r.updatedAt = nowMs;
                }
            }
        }
        const escalated: LiaisonRequestRecord[] = [];
        if (!updated.enabled || !updated.autoReadOnlyReply) {
            for (const r of next.requests) {
                if (r.toAccountId === accountId && r.status === 'pending_auto') {
                    r.status = 'awaiting_owner_approval';
                    r.escalatedReason = !updated.enabled
                        ? '成员已关闭团队 AI 互联自动接收，转为等待人工处理'
                        : '成员已关闭只读自动应答，转为等待所有者确认';
                    r.inboundClaimedBySessionId = null;
                    r.inboundFirstClaimedAt = null;
                    r.inboundClaimedAt = null;
                    r.inboundAckedAt = null;
                    r.deliveredToTargetAt = null;
                    r.updatedAt = nowMs;
                    escalated.push({ ...r });
                }
            }
        }
        next.updatedAt = nowMs;
        pruneState(next, nowMs);
        writeFileState(next);
        return { prefs: { ...updated }, escalated };
    },

    upsertDigest(input: {
        sessionId: string;
        accountId: string;
        title: string;
        project?: string;
        engine?: string;
        status?: 'working' | 'idle' | 'offline';
        summary?: string;
        tags?: string[];
    }, nowMs = Date.now()): OpenWorkDigestRecord {
        const next = cloneState(readFileState(true));
        const title = scrubLiaisonText(input.title, 100, false) || '未命名工作会话';
        const record: OpenWorkDigestRecord = {
            sessionId: input.sessionId,
            accountId: input.accountId,
            title,
            project: sanitizeProjectLabel(input.project),
            engine: scrubLiaisonText(input.engine, 24, false) || 'agent',
            status: input.status === 'working' || input.status === 'offline' ? input.status : 'idle',
            summary: scrubLiaisonText(input.summary ?? '', 420, true),
            tags: sanitizeTags(input.tags ?? []),
            updatedAt: nowMs,
        };
        next.digestsBySession[record.sessionId] = record;
        next.updatedAt = nowMs;
        pruneState(next, nowMs);
        writeFileState(next);
        return { ...record, tags: [...record.tags] };
    },

    deleteDigest(sessionId: string, accountId: string, nowMs = Date.now()): boolean {
        const state = readFileState(true);
        const existing = state.digestsBySession[sessionId];
        const hasFallbackRefs = state.requests.some(
            (r) =>
                r.toAccountId === accountId
                && (r.fallbackDigestSessionId === sessionId || r.targetSessionId === sessionId)
                && r.fallbackDigest !== null,
        );
        if ((!existing || existing.accountId !== accountId) && !hasFallbackRefs) return false;
        const next = cloneState(state);
        let removed = false;
        if (existing && existing.accountId === accountId) {
            delete next.digestsBySession[sessionId];
            removed = true;
        }
        // Scrub any cached fallbackDigest snapshots referencing this revoked/isolated session (even after retargeting).
        for (const r of next.requests) {
            if (
                r.toAccountId === accountId
                && (r.fallbackDigestSessionId === sessionId || r.targetSessionId === sessionId)
                && r.fallbackDigest !== null
            ) {
                r.fallbackDigest = null;
                r.fallbackDigestSessionId = null;
                r.updatedAt = nowMs;
            }
        }
        next.updatedAt = nowMs;
        writeFileState(next);
        return removed;
    },

    listDigests(nowMs = Date.now()): OpenWorkDigestRecord[] {
        const state = readFileState(false);
        return Object.values(state.digestsBySession)
            .filter((d) => nowMs - d.updatedAt <= DIGEST_TTL_MS)
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .map((d) => ({ ...d, tags: [...d.tags] }));
    },

    findDigest(sessionId: string): OpenWorkDigestRecord | null {
        const state = readFileState(false);
        const found = state.digestsBySession[sessionId];
        return found ? { ...found, tags: [...found.tags] } : null;
    },

    /**
     * Derives the hop depth strictly on the server from any active, recently escalated, or recently answered
     * inbound liaison request on `fromSessionId`, preventing caller-supplied hop spoofing and A->B->A loops.
     */
    deriveOutboundHop(fromAccountId: string, fromSessionId: string | null, nowMs = Date.now()): number {
        if (!fromSessionId) return 1;
        const state = readFileState(false);
        let maxInboundHop = 0;
        for (const r of state.requests) {
            if (r.toAccountId !== fromAccountId) continue;
            const matchesSession =
                r.inboundClaimedBySessionId === fromSessionId
                || r.approvedTargetSessionId === fromSessionId
                || r.targetSessionId === fromSessionId
                || r.answeredBySessionId === fromSessionId;
            if (!matchesSession) continue;
            const activeInbound = r.status === 'pending_auto' || r.status === 'approved_for_ai';
            const recentEscalated = r.status === 'awaiting_owner_approval' && nowMs - r.updatedAt <= HOP_RECENT_WINDOW_MS;
            const recentResolved = r.resolvedAt !== null && nowMs - r.resolvedAt <= HOP_RECENT_WINDOW_MS;
            if (activeInbound || recentEscalated || recentResolved) {
                if (r.hop > maxInboundHop) maxInboundHop = r.hop;
            }
        }
        return maxInboundHop + 1;
    },

    createRequest(input: {
        clientRequestId?: string | null;
        kind: LiaisonRequestKind;
        status: LiaisonRequestStatus;
        hop: number;
        fromAccountId: string;
        fromSessionId?: string | null;
        fromDisplayName: string;
        fromDepartment?: string | null;
        toAccountId: string;
        toDisplayName: string;
        toDepartment?: string | null;
        targetSessionId?: string | null;
        subject: string;
        question: string;
        contextSnippet?: string | null;
        fallbackDigest?: string | null;
        fallbackDigestSessionId?: string | null;
    }, nowMs = Date.now()): { record: LiaisonRequestRecord; duplicate: boolean } {
        if (input.hop > LIAISON_MAX_HOPS) {
            throw new AccessError(429, 'liaison_hop_limit_exceeded', '同事 AI 互联链式转交已达最大跳数限制');
        }
        const next = cloneState(readFileState(true));
        const clientRequestId = input.clientRequestId?.trim() || null;
        if (clientRequestId) {
            const existing = next.requests.find(
                (r) => r.fromAccountId === input.fromAccountId && r.clientRequestId === clientRequestId,
            );
            if (existing) return { record: { ...existing }, duplicate: true };
        }
        const activeOutgoing = next.requests.reduce(
            (sum, r) => sum + (r.fromAccountId === input.fromAccountId && isActiveRequestStatus(r.status) ? 1 : 0),
            0,
        );
        if (activeOutgoing >= MAX_ACTIVE_REQUESTS_PER_SENDER) {
            throw new AccessError(429, 'liaison_pending_limit', '当前进行中的同事互联请求过多，请等待部分完成或取消不需要的请求后再发起');
        }
        const fallbackDigest = input.fallbackDigest ? (scrubLiaisonText(input.fallbackDigest, 500, true) || null) : null;
        const record: LiaisonRequestRecord = {
            id: `lia_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
            clientRequestId,
            kind: input.kind,
            status: input.status,
            hop: Math.max(1, Math.min(LIAISON_MAX_HOPS, input.hop)),
            dispatchAttempt: 1,
            fromAccountId: input.fromAccountId,
            fromSessionId: input.fromSessionId ?? null,
            fromDisplayName: scrubLiaisonText(input.fromDisplayName, 64, false) || '同事',
            fromDepartment: input.fromDepartment ? (scrubLiaisonText(input.fromDepartment, 64, false) || null) : null,
            toAccountId: input.toAccountId,
            toDisplayName: scrubLiaisonText(input.toDisplayName, 64, false) || '同事',
            toDepartment: input.toDepartment ? (scrubLiaisonText(input.toDepartment, 64, false) || null) : null,
            targetSessionId: input.targetSessionId ?? null,
            approvedTargetSessionId: null,
            subject: scrubLiaisonText(input.subject, 120, false) || '同事 AI 互联',
            question: scrubLiaisonText(input.question, 2_000, true),
            contextSnippet: input.contextSnippet ? (scrubLiaisonText(input.contextSnippet, 600, true) || null) : null,
            fallbackDigest,
            fallbackDigestSessionId: fallbackDigest ? (input.fallbackDigestSessionId ?? input.targetSessionId ?? null) : null,
            escalatedReason: null,
            answer: null,
            answerSource: null,
            answeredBySessionId: null,
            inboundClaimedBySessionId: null,
            inboundFirstClaimedAt: null,
            inboundClaimedAt: null,
            inboundAckedAt: null,
            outboundClaimedAt: null,
            outboundAckedAt: null,
            approvedAt: null,
            deliveredToTargetAt: null,
            replyDeliveredToSenderAt: null,
            createdAt: nowMs,
            updatedAt: nowMs,
            resolvedAt: null,
        };
        next.requests.unshift(record);
        next.updatedAt = nowMs;
        pruneState(next, nowMs);
        writeFileState(next);
        return { record: { ...record }, duplicate: false };
    },

    getRequest(id: string): LiaisonRequestRecord | null {
        const state = readFileState(false);
        const found = state.requests.find((r) => r.id === id);
        return found ? { ...found } : null;
    },

    listRequestsForAccount(
        accountId: string,
        options?: {
            direction?: 'incoming' | 'outgoing' | 'all';
            limit?: number;
            isAccountAdminAllowed?: (targetAccountId: string) => boolean;
        },
    ): {
        items: LiaisonRequestPublicView[];
        pendingApprovalCount: number;
    } {
        const state = readFileState(false);
        const dir = options?.direction ?? 'all';
        const limit = Math.max(1, Math.min(100, Math.floor(options?.limit ?? 50)));
        const pendingApprovalCount = state.requests.reduce(
            (sum, r) => sum + (r.toAccountId === accountId && r.status === 'awaiting_owner_approval' ? 1 : 0),
            0,
        );
        const items = state.requests
            .filter((r) => {
                if (dir === 'incoming') return r.toAccountId === accountId;
                if (dir === 'outgoing') return r.fromAccountId === accountId;
                return r.toAccountId === accountId || r.fromAccountId === accountId;
            })
            .slice(0, limit)
            .map((r) => {
                const targetPrefs = state.prefsByAccount[r.toAccountId] ?? DEFAULT_MEMBER_LIAISON_PREFS;
                const adminAllowed = options?.isAccountAdminAllowed ? options.isAccountAdminAllowed(r.toAccountId) : true;
                const digestSid = r.fallbackDigestSessionId ?? r.targetSessionId;
                const hasOpenDigest = Boolean(
                    adminAllowed
                    && digestSid
                    && state.digestsBySession[digestSid]
                    && targetPrefs.enabled
                    && targetPrefs.shareWorkDigest,
                );
                return presentLiaisonRequestForViewer(r, accountId, { hasOpenDigest });
            });
        return { items, pendingApprovalCount };
    },

    /**
     * Claims pending inbound liaison tasks (and completed/expired outbound replies) for a live session using a
     * claim lease (`CLAIM_LEASE_MS`) paired with explicit `ackSessionInbox`.
     */
    claimSessionInbox(
        accountId: string,
        sessionId: string,
        opts: { adminAllowed: boolean; isAccountAdminAllowed?: (targetAccountId: string) => boolean },
        nowMs = Date.now(),
    ): {
        inboundTasks: LiaisonRequestPublicView[];
        outboundReplies: LiaisonRequestPublicView[];
        escalated: LiaisonRequestRecord[];
        expired: LiaisonRequestRecord[];
        digestPresent: boolean;
        needsRepublish: boolean;
    } {
        const state = readFileState(false);
        const prefs = state.prefsByAccount[accountId] ?? DEFAULT_MEMBER_LIAISON_PREFS;
        const canClaimAnyInbound = opts.adminAllowed && prefs.enabled;
        const canClaimAuto = canClaimAnyInbound && prefs.autoReadOnlyReply;
        const sharingEnabled = opts.adminAllowed && prefs.enabled && prefs.shareWorkDigest;
        const digestPresent = Boolean(
            sharingEnabled
            && state.digestsBySession[sessionId]?.accountId === accountId,
        );
        const accountDigestCount = sharingEnabled
            ? Object.values(state.digestsBySession).reduce((n, d) => n + (d.accountId === accountId && nowMs - d.updatedAt <= DIGEST_TTL_MS ? 1 : 0), 0)
            : 0;
        // Only ask an idle session to republish when sharing is enabled, its digest is absent, AND the
        // account is below the 24-digest cap — preventing thrash when an account runs >24 sessions.
        const needsRepublish = sharingEnabled && !digestPresent && accountDigestCount < MAX_DIGESTS_PER_ACCOUNT;

        const hasStale = hasAnyStaleTransition(state.requests, nowMs)
            || (!canClaimAuto && state.requests.some((r) => r.toAccountId === accountId && r.status === 'pending_auto'));

        const hasClaimableInbound = canClaimAnyInbound && state.requests.some((r) => {
            if (r.toAccountId !== accountId) return false;
            if (r.status === 'pending_auto' && !canClaimAuto) return false;
            if (r.status !== 'pending_auto' && r.status !== 'approved_for_ai') return false;
            if (r.inboundAckedAt !== null) return false;
            if (r.inboundClaimedAt !== null && nowMs - r.inboundClaimedAt < CLAIM_LEASE_MS) return false;
            const pinned = r.approvedTargetSessionId ?? r.targetSessionId;
            return pinned === null || pinned === sessionId;
        });

        const hasClaimableOutbound = state.requests.some((r) =>
            r.fromAccountId === accountId
            && r.fromSessionId === sessionId
            && (r.status === 'answered' || r.status === 'declined' || r.status === 'expired')
            && r.outboundAckedAt === null
            && (r.outboundClaimedAt === null || nowMs - r.outboundClaimedAt >= CLAIM_LEASE_MS),
        );

        if (!hasStale && !hasClaimableInbound && !hasClaimableOutbound) {
            return { inboundTasks: [], outboundReplies: [], escalated: [], expired: [], digestPresent, needsRepublish };
        }

        const next = cloneState(readFileState(true));
        const staleRes = applyStaleTransitions(next.requests, nowMs);
        const escalated = [...staleRes.escalated];
        const expired = [...staleRes.expired];
        let changed = staleRes.changed;

        const livePrefs = next.prefsByAccount[accountId] ?? DEFAULT_MEMBER_LIAISON_PREFS;
        const liveInboundOk = opts.adminAllowed && livePrefs.enabled;
        const liveAutoOk = liveInboundOk && livePrefs.autoReadOnlyReply;
        if (!liveAutoOk) {
            for (const r of next.requests) {
                if (r.toAccountId === accountId && r.status === 'pending_auto') {
                    r.status = 'awaiting_owner_approval';
                    r.escalatedReason = !opts.adminAllowed
                        ? '管理员已停用当前账号的团队 AI 互联'
                        : '当前账号已关闭只读自动应答，已转为等待所有者确认';
                    r.inboundClaimedBySessionId = null;
                    r.inboundFirstClaimedAt = null;
                    r.inboundClaimedAt = null;
                    r.inboundAckedAt = null;
                    r.deliveredToTargetAt = null;
                    r.updatedAt = nowMs;
                    escalated.push({ ...r });
                    changed = true;
                }
            }
        }

        const inboundTasks: LiaisonRequestPublicView[] = [];
        const outboundReplies: LiaisonRequestPublicView[] = [];

        if (liveInboundOk) {
            for (const r of next.requests) {
                if (r.toAccountId !== accountId) continue;
                if (r.status === 'pending_auto' && !liveAutoOk) continue;
                if (r.status !== 'pending_auto' && r.status !== 'approved_for_ai') continue;
                if (r.inboundAckedAt !== null) continue;
                if (r.inboundClaimedAt !== null && nowMs - r.inboundClaimedAt < CLAIM_LEASE_MS) continue;
                const pinned = r.approvedTargetSessionId ?? r.targetSessionId;
                if (pinned !== null && pinned !== sessionId) continue;
                r.inboundClaimedBySessionId = sessionId;
                if (r.inboundFirstClaimedAt === null) r.inboundFirstClaimedAt = nowMs;
                r.inboundClaimedAt = nowMs;
                r.deliveredToTargetAt = nowMs;
                r.updatedAt = nowMs;
                if (!r.targetSessionId) r.targetSessionId = sessionId;
                inboundTasks.push(presentLiaisonRequestForViewer(r, accountId));
                changed = true;
                if (inboundTasks.length >= 5) break;
            }
        }

        for (const r of next.requests) {
            if (
                r.fromAccountId === accountId
                && r.fromSessionId === sessionId
                && (r.status === 'answered' || r.status === 'declined' || r.status === 'expired')
                && r.outboundAckedAt === null
                && (r.outboundClaimedAt === null || nowMs - r.outboundClaimedAt >= CLAIM_LEASE_MS)
            ) {
                r.outboundClaimedAt = nowMs;
                r.replyDeliveredToSenderAt = nowMs;
                r.updatedAt = nowMs;
                const targetPrefs = next.prefsByAccount[r.toAccountId] ?? DEFAULT_MEMBER_LIAISON_PREFS;
                const targetAdminOk = opts.isAccountAdminAllowed ? opts.isAccountAdminAllowed(r.toAccountId) : true;
                const digestSid = r.fallbackDigestSessionId ?? r.targetSessionId;
                const hasOpenDigest = Boolean(
                    targetAdminOk
                    && digestSid
                    && next.digestsBySession[digestSid]
                    && targetPrefs.enabled
                    && targetPrefs.shareWorkDigest,
                );
                outboundReplies.push(presentLiaisonRequestForViewer(r, accountId, { hasOpenDigest }));
                changed = true;
                if (outboundReplies.length >= 10) break;
            }
        }

        if (changed) {
            next.updatedAt = nowMs;
            writeFileState(next);
        }
        return { inboundTasks, outboundReplies, escalated, expired, digestPresent, needsRepublish };
    },

    /** Explicit client ACK after safely persisting claimed inbox tasks/replies into the session. */
    ackSessionInbox(
        accountId: string,
        sessionId: string,
        ids: { inboundIds?: string[]; outboundIds?: string[] },
        nowMs = Date.now(),
    ): { ackedInbound: number; ackedOutbound: number } {
        const inboundSet = new Set((ids.inboundIds ?? []).filter((id) => SAFE_ID_RE.test(id)));
        const outboundSet = new Set((ids.outboundIds ?? []).filter((id) => SAFE_ID_RE.test(id)));
        if (inboundSet.size === 0 && outboundSet.size === 0) return { ackedInbound: 0, ackedOutbound: 0 };

        const next = cloneState(readFileState(true));
        let ackedInbound = 0;
        let ackedOutbound = 0;
        for (const r of next.requests) {
            if (
                inboundSet.has(r.id)
                && r.toAccountId === accountId
                && r.inboundClaimedBySessionId === sessionId
                && r.inboundAckedAt === null
            ) {
                r.inboundAckedAt = nowMs;
                r.deliveredToTargetAt = nowMs;
                r.updatedAt = nowMs;
                ackedInbound += 1;
            }
            if (
                outboundSet.has(r.id)
                && r.fromAccountId === accountId
                && r.fromSessionId === sessionId
                && r.outboundAckedAt === null
            ) {
                r.outboundAckedAt = nowMs;
                r.replyDeliveredToSenderAt = nowMs;
                r.updatedAt = nowMs;
                ackedOutbound += 1;
            }
        }
        if (ackedInbound > 0 || ackedOutbound > 0) {
            next.updatedAt = nowMs;
            writeFileState(next);
        }
        return { ackedInbound, ackedOutbound };
    },

    /** Target session submits an AI reply (`readonly_query` auto or owner-approved) or escalates to owner. */
    submitSessionReply(input: {
        requestId: string;
        actorAccountId: string;
        sessionId: string;
        adminAllowed: boolean;
        action: 'reply' | 'escalate_to_owner';
        answer?: string;
        reason?: string;
    }, nowMs = Date.now()): LiaisonRequestRecord {
        if (!input.adminAllowed) {
            throw new AccessError(403, 'liaison_disabled_by_admin', '管理员已关闭当前账号的团队 AI 互联权限');
        }
        const next = cloneState(readFileState(true));
        const rec = next.requests.find((r) => r.id === input.requestId);
        if (!rec || rec.toAccountId !== input.actorAccountId) {
            throw new AccessError(404, 'not_found', '互联请求不存在或无权操作');
        }
        const prefs = next.prefsByAccount[input.actorAccountId] ?? DEFAULT_MEMBER_LIAISON_PREFS;
        if (!prefs.enabled) {
            if (rec.status === 'pending_auto') {
                rec.status = 'awaiting_owner_approval';
                rec.escalatedReason = '当前账号已关闭团队 AI 互联接收';
                rec.inboundClaimedBySessionId = null;
                rec.inboundFirstClaimedAt = null;
                rec.inboundClaimedAt = null;
                rec.inboundAckedAt = null;
                rec.deliveredToTargetAt = null;
                rec.updatedAt = nowMs;
                next.updatedAt = nowMs;
                writeFileState(next);
            }
            throw new AccessError(403, 'liaison_disabled', '当前账号已关闭团队 AI 互联接收');
        }
        if (rec.status === 'pending_auto' && !prefs.autoReadOnlyReply) {
            rec.status = 'awaiting_owner_approval';
            rec.escalatedReason = '当前账号已关闭只读自动应答，已转为等待所有者确认';
            rec.inboundClaimedBySessionId = null;
            rec.inboundFirstClaimedAt = null;
            rec.inboundClaimedAt = null;
            rec.inboundAckedAt = null;
            rec.deliveredToTargetAt = null;
            rec.updatedAt = nowMs;
            next.updatedAt = nowMs;
            writeFileState(next);
            throw new AccessError(409, 'auto_reply_disabled', '已关闭只读自动应答，请求已转为等待所有者确认');
        }
        if (rec.status !== 'pending_auto' && rec.status !== 'approved_for_ai') {
            throw new AccessError(409, 'invalid_state', '该互联请求当前状态不可由 AI 直接应答');
        }
        const pinned = rec.approvedTargetSessionId ?? rec.targetSessionId;
        if (!rec.inboundClaimedBySessionId || rec.inboundClaimedBySessionId !== input.sessionId) {
            throw new AccessError(403, 'liaison_session_mismatch', '仅领取该互联任务的会话可以提交应答');
        }
        if (pinned && pinned !== input.sessionId) {
            throw new AccessError(403, 'liaison_session_mismatch', '当前会话与该互联请求绑定的目标会话不匹配');
        }

        if (input.action === 'escalate_to_owner') {
            rec.status = 'awaiting_owner_approval';
            rec.escalatedReason = scrubLiaisonText(input.reason || '涉及协同配合或修改操作，需由会话所有者确认', 240, false);
            rec.inboundClaimedBySessionId = null;
            rec.inboundFirstClaimedAt = null;
            rec.inboundClaimedAt = null;
            rec.inboundAckedAt = null;
            rec.deliveredToTargetAt = null;
            rec.updatedAt = nowMs;
            next.updatedAt = nowMs;
            writeFileState(next);
            return { ...rec };
        }
        const answer = scrubLiaisonText(input.answer, 4_000, true);
        if (!answer) {
            throw new AccessError(400, 'invalid_input', '回复内容不能为空');
        }
        rec.answer = answer;
        rec.answerSource = rec.status === 'pending_auto' ? 'ai_auto_readonly' : 'ai_owner_approved';
        rec.answeredBySessionId = input.sessionId;
        rec.status = 'answered';
        rec.updatedAt = nowMs;
        rec.resolvedAt = nowMs;
        next.updatedAt = nowMs;
        writeFileState(next);
        return { ...rec };
    },

    /** Web owner approves for AI handling (with monotonic dispatchAttempt), writes a manual reply, or declines. */
    applyOwnerDecision(input: {
        requestId: string;
        ownerAccountId: string;
        decision: 'approve_ai' | 'manual_reply' | 'decline';
        targetSessionId?: string | null;
        message?: string | null;
    }, nowMs = Date.now()): LiaisonRequestRecord {
        const next = cloneState(readFileState(true));
        const rec = next.requests.find((r) => r.id === input.requestId);
        if (!rec || rec.toAccountId !== input.ownerAccountId) {
            throw new AccessError(404, 'not_found', '互联请求不存在或无权操作');
        }
        if (rec.status === 'answered' || rec.status === 'declined' || rec.status === 'expired') {
            throw new AccessError(409, 'already_resolved', '该互联请求已处理完成');
        }
        if (input.decision === 'approve_ai') {
            const resolvedTarget = input.targetSessionId?.trim() || rec.targetSessionId || null;
            if (!resolvedTarget) {
                throw new AccessError(409, 'target_session_unavailable', '未找到可用的在线开放会话，请直接亲自回复或先打开目标会话');
            }
            rec.status = 'approved_for_ai';
            rec.dispatchAttempt = Math.max(1, rec.dispatchAttempt) + 1;
            rec.approvedTargetSessionId = resolvedTarget;
            rec.targetSessionId = resolvedTarget;
            // Clear stale fallbackDigest if owner retargeted away from its originating session
            if (rec.fallbackDigestSessionId && rec.fallbackDigestSessionId !== resolvedTarget) {
                rec.fallbackDigest = null;
                rec.fallbackDigestSessionId = null;
            }
            rec.inboundClaimedBySessionId = null;
            rec.inboundFirstClaimedAt = null;
            rec.inboundClaimedAt = null;
            rec.inboundAckedAt = null;
            rec.deliveredToTargetAt = null;
            rec.approvedAt = nowMs;
            rec.updatedAt = nowMs;
        } else if (input.decision === 'manual_reply') {
            const msg = scrubLiaisonText(input.message, 4_000, true);
            if (!msg) throw new AccessError(400, 'invalid_input', '请输入回复内容');
            rec.status = 'answered';
            rec.answer = msg;
            rec.answerSource = 'owner_manual';
            rec.resolvedAt = nowMs;
            rec.updatedAt = nowMs;
        } else {
            rec.status = 'declined';
            rec.answer = scrubLiaisonText(input.message || '对方暂不方便处理该协同请求', 400, false);
            rec.answerSource = 'owner_declined';
            rec.resolvedAt = nowMs;
            rec.updatedAt = nowMs;
        }
        next.updatedAt = nowMs;
        writeFileState(next);
        return { ...rec };
    },

    /** Requester cancels their own unresolved outgoing request (frees pending slot cleanly). */
    cancelOutgoingRequest(requestId: string, requesterAccountId: string, nowMs = Date.now()): LiaisonRequestRecord {
        const next = cloneState(readFileState(true));
        const rec = next.requests.find((r) => r.id === requestId);
        if (!rec || rec.fromAccountId !== requesterAccountId) {
            throw new AccessError(404, 'not_found', '互联请求不存在或无权取消');
        }
        if (!isActiveRequestStatus(rec.status)) {
            throw new AccessError(409, 'already_resolved', '该互联请求已处理完成，无需取消');
        }
        rec.status = 'expired';
        rec.answer = '发起方已取消该互联请求';
        rec.inboundClaimedBySessionId = null;
        rec.inboundFirstClaimedAt = null;
        rec.inboundClaimedAt = null;
        rec.inboundAckedAt = null;
        rec.deliveredToTargetAt = null;
        rec.outboundAckedAt = nowMs;
        rec.replyDeliveredToSenderAt = nowMs;
        rec.resolvedAt = nowMs;
        rec.updatedAt = nowMs;
        next.updatedAt = nowMs;
        writeFileState(next);
        return { ...rec };
    },

    /** Sweeps stale `pending_auto`, timed-out `approved_for_ai`, and expired requests across all accounts. */
    sweepStaleRequests(nowMs = Date.now()): StaleSweepResult {
        const state = readFileState(false);
        if (!hasAnyStaleTransition(state.requests, nowMs)) {
            return { escalated: [], expired: [], changed: false };
        }
        const next = cloneState(readFileState(true));
        const res = applyStaleTransitions(next.requests, nowMs);
        if (res.changed) {
            next.updatedAt = nowMs;
            writeFileState(next);
        }
        return res;
    },

    /** Back-compat alias for tests calling `escalateStaleAutoRequests`. */
    escalateStaleAutoRequests(nowMs = Date.now()): LiaisonRequestRecord[] {
        return this.sweepStaleRequests(nowMs).escalated;
    },
};
