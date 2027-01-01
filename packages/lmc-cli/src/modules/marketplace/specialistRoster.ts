import { sanitizePromptText } from './marketplaceMarkers';

const ROSTER_HEADING = '### Active Team Digital Specialists';
export const EMPTY_SPECIALIST_ROSTER = 'Active Team Digital Specialists roster cleared.';

export const SPECIALIST_FIRST_RULE = [
    'Specialist-First: For Hub work matching an on-duty specialist, the first action must be `team_specialist(action="dispatch", specialist_id="<id>", title="...", prompt="...")`.',
    'After dispatch, yield the turn back to the user immediately. Do not perform the work yourself or substitute a same-duty generic Worker.',
    'Before substituting a Worker, confirm an uncertain match with `team_specialist(action="list")`. Fall back only for no match, a disabled/offline match, or required parallel worktrees. Keep existing tool permissions and the HR list-first workflow for specialist creation or customization.',
].join(' ');

export interface MarketplaceActiveSpecialistDigestItem {
    isHrSpecialist?: boolean;
    id: string;
    name: string;
    role: string;
    duty: string;
}

type RosterBundle = {
    activeSpecialistsDigest?: MarketplaceActiveSpecialistDigestItem[];
    specialistServiceOnly?: boolean;
    quickAskOnly?: boolean;
    confidentialOnly?: boolean;
};

function cleanLabel(value: unknown, limit: number): string {
    if (typeof value !== 'string') return '';
    const label = value
        .replace(/[\x00-\x1f\x7f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ')
        .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
        .replace(/\b(?:https?|ssh|postgres(?:ql)?|mysql):\/\/[^\s/]+@[^\s]+/gi, '[redacted]')
        .replace(/\b(api[_-]?key|(?:access[_-]?)?token|password|secret)\s*[=:]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1=[redacted]');
    return sanitizePromptText(label, { singleLine: true, stripBackticks: true }).slice(0, limit);
}

/** Consume only the current audience's server-filtered public dispatch fields.
 * Group bundles already have their own group-public roster. */
export function activeSpecialistRoster(bundle: RosterBundle | null | undefined): MarketplaceActiveSpecialistDigestItem[] {
    if (bundle?.specialistServiceOnly || bundle?.quickAskOnly || bundle?.confidentialOnly || !Array.isArray(bundle?.activeSpecialistsDigest)) return [];
    const seen = new Set<string>();
    const roster: MarketplaceActiveSpecialistDigestItem[] = [];
    for (const sp of bundle.activeSpecialistsDigest) {
        if (!sp || typeof sp.id !== 'string' || !/^sp_[a-z0-9]{8,24}$/.test(sp.id) || seen.has(sp.id)) continue;
        const name = cleanLabel(sp.name, 48);
        const duty = cleanLabel(sp.duty, 120);
        if (!name || !duty) continue;
        seen.add(sp.id);
        roster.push({ id: sp.id, name, role: cleanLabel(sp.role, 48), duty, ...(sp.isHrSpecialist === true ? { isHrSpecialist: true } : {}) });
        if (roster.length === 16) break;
    }
    return roster.sort((a, b) => Number(!!b.isHrSpecialist) - Number(!!a.isHrSpecialist) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export function renderActiveSpecialistRoster(roster: MarketplaceActiveSpecialistDigestItem[]): string {
    return [
        ROSTER_HEADING,
        SPECIALIST_FIRST_RULE,
        ...roster.map(({ id, name, role, duty, isHrSpecialist }) =>
            `- ${isHrSpecialist ? '[HR] ' : ''}${name} (\`${id}\`)${role && role !== name ? ` · ${role}` : ''}: ${duty}`),
    ].join('\n');
}

/** Each provider launch tracks what its own conversation has been told. A failed fetch
 * has no snapshot. A successful empty snapshot retracts a previously advertised roster. */
export function createSpecialistRosterNotice(readRoster: () => Promise<string | null>, startupPrompt = '') {
    let delivered: string | undefined;
    return async (signal?: AbortSignal): Promise<string | null> => {
        const current = await readRoster();
        if (signal?.aborted || current === null || current === delivered) return null;
        const first = delivered === undefined;
        delivered = current;
        if (first && (current ? startupPrompt.includes(current) : !startupPrompt.includes(ROSTER_HEADING))) return null;
        return current || EMPTY_SPECIALIST_ROSTER;
    };
}
