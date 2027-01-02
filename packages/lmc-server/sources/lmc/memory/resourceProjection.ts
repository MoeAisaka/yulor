import { publicIndexSource } from '../resourceHub/nativeStore';
import { sanitizeMemory } from './sanitizer';

type Resource = ReturnType<typeof publicIndexSource>['resources'][number];

export function resourceFields(r: Resource) {
    const labels = [...new Set([r.project, r.type, ...r.topics.slice(0, 4)])];
    const summary = [r.description, r.conclusion].filter(Boolean).join('\n');
    const sourceRef = 'resource:' + r.id;
    const text = [r.name, summary, ...labels, sourceRef].join('\n').normalize('NFKC');
    if (sanitizeMemory(text).blocked || /(?:\w+:\/\/|www\.|\b(?:\d{1,3}\.){3}\d{1,3}\b)/i.test(text)
        || r.authorNames.some(name => text.toLowerCase().includes(name.normalize('NFKC').toLowerCase()))) return null;
    const content = [labels.join(' · '), Array.from(summary).slice(0, 480).join(''),
        '/resources?id=' + encodeURIComponent(r.id)].filter(Boolean).join('\n');
    if (sanitizeMemory(content).blocked) return null;
    return { title: r.name, labels, content, sourceRef, unitType: 'resource_index', importance: 0.5, claimStatus: 'asserted' };
}

// The index is asynchronous. Never serve a stale projection after an ACL change,
// a failed sync or a restore. Read the live public view once per result set.
export function visibleRows<T extends {
    sourceKind: string; sourceRef: string | null; title: string; lifecycleState: string; content?: string; labelsJson?: string;
}>(rows: T[]) {
    if (!rows.some(r => r.sourceKind === 'resource_hub')) return rows;
    try {
        const live = new Map(publicIndexSource().resources.map(r => ['resource:' + r.id, r]));
        return rows.filter(row => {
            if (row.sourceKind !== 'resource_hub') return true;
            const item = live.get(row.sourceRef ?? '');
            const fields = item && resourceFields(item);
            return fields && row.lifecycleState === 'active' && fields.title === row.title &&
                (row.content === undefined || fields.content === row.content) &&
                (row.labelsJson === undefined || JSON.stringify(fields.labels) === row.labelsJson);
        });
    } catch {
        return rows.filter(row => row.sourceKind !== 'resource_hub');
    }
}
