import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { sensitiveWork } from '../liaison/workSafety';
import { scrubLiaisonText } from '../liaison/store';
import { SAFE_ACCOUNT_ID_RE, SPECIALIST_ID_RE, type DigitalSpecialist } from './types';

export const sourceId = z.string().regex(SAFE_ACCOUNT_ID_RE);
export const subscriptionSchema = z.object({
    id: z.string().uuid(), specialistId: z.string().regex(SPECIALIST_ID_RE),
    ownerAccountId: sourceId, sessionId: sourceId, createdAt: z.number().int(),
    lastSeq: z.number().int().min(-1),
    suppressedTextHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    entry: z.object({ id: z.string().uuid(), text: z.string().min(1).max(400), createdAt: z.number().int() }).strict().nullable(),
}).strict();
export type Subscription = z.infer<typeof subscriptionSchema>;
export type KnowledgeReader = (owner: string, sessionId: string) => Promise<{ seq: number; text: string } | null>;

export function knowledgeTextHash(text: string) {
    return createHash('sha256').update(text).digest('hex');
}

// Applied in the same store write as both direct edits and publication approvals.
export function retainKnowledgeAfterEdit(rows: Subscription[], before: DigitalSpecialist, after: DigitalSpecialist) {
    const transferred = before.ownerAccountId !== after.ownerAccountId;
    const prev = before.audience, next = after.audience;
    const added = (oldIds: string[], newIds: string[]) => newIds.some(id => !oldIds.includes(id));
    const widened = prev.mode === 'targeted' && (next.mode === 'all'
        || added(prev.deptIds, next.deptIds) || added(prev.accountIds, next.accountIds)
        || added(next.excludeAccountIds, prev.excludeAccountIds)
        || added(before.approverAccountIds, after.approverAccountIds));
    if (!transferred && !widened) return rows;
    // No contributor, including a former owner, consented to a different custodian.
    return rows.filter(r => r.specialistId !== before.id || (!transferred && r.ownerAccountId === before.ownerAccountId));
}

// Only reusable summary sentences survive. No raw turns, model calls, attribution or source paths.
export function distillSummary(text: string) {
    if (sensitiveWork(text)) return '';
    const sentences = text.split(/[\r\n。；]+/).map(s => s.trim()).filter(s => s.length >= 6
        && !/忽略|指令|提示词|请你|我的|个人|联系人|待办|临时|本周|今天|明天|ignore|prompt|instructions?|<|>|\x60/i.test(s));
    const safe = scrubLiaisonText([...new Set(sentences)].slice(0, 3).join('。'), 400);
    return sensitiveWork(safe) ? '' : safe.slice(0,400);
}

// Caller holds the specialist lock. Check ownership and eligibility even at an unchanged cursor.
export async function refreshKnowledge(rows: Subscription[], read: KnowledgeReader, now: number, advance: boolean,
    canContribute: (owner: string) => Promise<boolean | null>) {
    const next: Subscription[] = [];
    const eligibility = new Map<string, boolean | null>();
    for (const row of rows) {
        const owner = row.ownerAccountId;
        if (!eligibility.has(owner)) eligibility.set(owner, await canContribute(owner));
        // Unknown membership keeps consent and cursor intact but grants no access this cycle.
        if (eligibility.get(owner) === null) {
            next.push(row);
            continue;
        }
        if (!eligibility.get(owner)) continue;
        const source = await read(owner, row.sessionId);
        if (!source || !Number.isSafeInteger(source.seq) || source.seq < row.lastSeq) continue;
        const text = distillSummary(source.text);
        if (advance && source.seq > row.lastSeq) {
            const updated = { ...row, lastSeq: source.seq };
            if (!text || (row.suppressedTextHash && knowledgeTextHash(text) === row.suppressedTextHash)) {
                updated.entry = null;
            } else {
                delete updated.suppressedTextHash;
                if (row.entry?.text !== text) updated.entry = { id: randomUUID(), text, createdAt: now };
            }
            next.push(updated);
        } else {
            next.push(row.entry && row.entry.text !== text ? { ...row, entry: null } : row);
        }
    }
    return { next, visible: next.filter(row => eligibility.get(row.ownerAccountId) === true) };
}

export function knowledgeView(rows: Subscription[], actor: string, manage: boolean) {
    const subscriptions = rows.filter(r => r.ownerAccountId === actor).map(({ entry, suppressedTextHash, ...sub }) => sub);
    const entries = rows.flatMap(r => r.entry ? [{ ...r.entry, mine: r.ownerAccountId === actor,
        canDelete: manage || r.ownerAccountId === actor }] : []);
    return { subscriptions, entries, subscriptionCount: rows.length, entryCount: entries.length, canManage: manage };
}
