import { AccessError } from '../access/policy';
import { isConfidentialSession, isConfidentialSessionTag } from '../access/confidentialSession';
import { scrubLiaisonText } from '../liaison/store';
import { frameUntrustedSpecialistInput } from './inputFrame';
import { isOwnerExclusiveSpecialist, type DigitalSpecialist } from './types';

export type ContextReader = (owner: string, sessionId: string) => Promise<string | null>;
const unavailable = () => new AccessError(403, 'specialist_context_denied', '仅可绑定本人可读的非机密业务会话，请检查授权。');

/** Reject by tag before opening metadata. Never read raw messages, even as admin. */
export async function businessSummary(tag: string, decrypt: () => Promise<unknown>): Promise<string | null> {
    if (isConfidentialSessionTag(tag) || /^(specialist|group|worker|closed-worker):/.test(tag)) return null;
    const meta = await decrypt().catch(() => null);
    if (!meta || typeof meta !== 'object' || Array.isArray(meta) || isConfidentialSession({ tag, metadata: meta })) return null;
    const data = meta as Record<string, unknown>;
    if (data.confidential || data.peerCollaborationLocked || data.peerCollaborationIsolated || data.isSideChat
        || (data.orchestration as { role?: string })?.role === 'worker') return null;
    const summary = (data.summary as { text?: unknown })?.text;
    return scrubLiaisonText(typeof summary === 'string' && summary.trim() ? summary : data.name, 600, true)
        .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[redacted]')
        .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[redacted]');
}

type Config = Pick<DigitalSpecialist, 'ownerAccountId' | 'audience' | 'boundContextSessionIds'>;
export async function readBusinessContext(config: Config, actorId: string | null, read?: ContextReader): Promise<string[]> {
    const ids = config.boundContextSessionIds ?? [];
    if (!ids.length) return [];
    if (actorId !== config.ownerAccountId || !read || !isOwnerExclusiveSpecialist(config)) throw unavailable();
    const summaries: string[] = [];
    for (const id of ids) {
        const safe = await read(actorId, id).catch(() => null);
        if (safe === null) throw unavailable();
        if (safe) summaries.push(scrubLiaisonText(safe, 600, true));
    }
    return summaries;
}

export function frameBusinessContext(summaries: string[], question?: string) {
    const body = summaries.filter(Boolean).map((s, i) => '[' + (i + 1) + '] ' + s).join('\n');
    return body ? frameUntrustedSpecialistInput(
        question ? scrubLiaisonText(question, 300) + '\n' + body : body, 'business-context') : '';
}
