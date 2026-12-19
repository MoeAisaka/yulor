import { emptyUsage, usageTotal, type UsageRecord, type UsageTokens } from 'lmc-wire';

const DOMAIN_PREFIX = 'yulor:project-key:v1:';

export function normalizeProjectPathForHmac(rawPath: string): string {
    let normalized = rawPath.trim().replace(/\\/g, '/').replace(/\/+$/, '');
    if (/^[A-Za-z]:$/.test(normalized)) normalized = `${normalized.toLowerCase()}/`;
    else if (/^[A-Za-z]:\//.test(normalized)) normalized = `${normalized[0].toLowerCase()}${normalized.slice(1)}`;
    return normalized || '/';
}

const hex = (bytes: ArrayBuffer) =>
    Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, '0')).join('');

/** Browser counterpart of the CLI opaque project-key derivation. Never sends or persists a plaintext path. */
export async function deriveProjectKey(canonicalPath: string, keyMaterial: Uint8Array): Promise<string> {
    const cryptoApi = globalThis.crypto?.subtle;
    if (!cryptoApi) throw new Error('WebCrypto is unavailable');
    const enc = new TextEncoder();
    const prefix = enc.encode(DOMAIN_PREFIX);
    const source = new Uint8Array(prefix.length + keyMaterial.length);
    source.set(prefix);
    source.set(keyMaterial, prefix.length);
    const key = await cryptoApi.digest('SHA-256', source);
    const hmac = await cryptoApi.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return hex(await cryptoApi.sign('HMAC', hmac, enc.encode(normalizeProjectPathForHmac(canonicalPath)))).slice(0, 32);
}

export type ProjectUsageRollup = {
    projectKey: string;
    name: string;
    tokens: UsageTokens;
    requests: number;
    sessions: number;
    mainTokens: number;
    workerTokens: number;
    topModels: Array<{ id: string; tokens: number }>;
};

export interface ProjectUsageSessionLike {
    projectId?: string | null;
    name?: string;
    metadata?: {
        path?: string | null;
        projectKey?: string | null;
        canonicalProjectPath?: string | null;
    } | null;
}

function friendlyPathLabel(rawPath: string, disambiguate = false): string {
    const parts = normalizeProjectPathForHmac(rawPath).split('/').filter(Boolean);
    if (parts.length === 0) return rawPath;
    if (disambiguate && parts.length >= 2) {
        return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
    }
    return parts[parts.length - 1];
}

export function buildProjectUsageRollup(
    records: readonly UsageRecord[],
    sessions: Record<string, ProjectUsageSessionLike>,
    pinnedProjects: readonly { id: string; name?: string; path: string }[],
    hmacLookup: Readonly<Record<string, string>>,
): ProjectUsageRollup[] {
    const nameByKey = new Map<string, string>();
    const pathByKey = new Map<string, string>();

    for (const project of pinnedProjects) {
        const normPath = normalizeProjectPathForHmac(project.path);
        const key = hmacLookup[project.id] ?? hmacLookup[project.path] ?? hmacLookup[normPath];
        if (key) {
            nameByKey.set(key, project.name?.trim() || friendlyPathLabel(project.path));
        }
    }

    for (const session of Object.values(sessions)) {
        const meta = session?.metadata;
        const canonical = meta?.canonicalProjectPath?.trim() || meta?.path?.trim() || '';
        const normCanonical = canonical ? normalizeProjectPathForHmac(canonical) : '';
        const key = meta?.projectKey?.trim()
            || (canonical ? (hmacLookup[canonical] ?? hmacLookup[normCanonical]) : undefined)
            || (session?.projectId ? hmacLookup[session.projectId] : undefined);
        if (key && canonical && !pathByKey.has(key)) {
            pathByKey.set(key, canonical);
        }
    }

    // Disambiguate colliding repo folder basenames by showing `parent/folder`.
    const baseCounts = new Map<string, number>();
    for (const rawPath of pathByKey.values()) {
        const base = friendlyPathLabel(rawPath, false).toLowerCase();
        baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1);
    }
    for (const [key, rawPath] of pathByKey.entries()) {
        if (nameByKey.has(key)) continue;
        const base = friendlyPathLabel(rawPath, false);
        const duplicate = (baseCounts.get(base.toLowerCase()) ?? 0) > 1;
        nameByKey.set(key, friendlyPathLabel(rawPath, duplicate));
    }

    const rows = new Map<string, ProjectUsageRollup & { sessionIds: Set<string>; models: Map<string, number> }>();
    for (const record of records) {
        const session = sessions[record.sessionId];
        const meta = session?.metadata;
        const canonical = meta?.canonicalProjectPath?.trim() || meta?.path?.trim() || '';
        const key = record.projectKey
            || meta?.projectKey?.trim()
            || (canonical ? (hmacLookup[canonical] ?? hmacLookup[normalizeProjectPathForHmac(canonical)]) : undefined)
            || (session?.projectId ? hmacLookup[session.projectId] : undefined);
        if (!key) continue;

        const row = rows.get(key) ?? {
            projectKey: key,
            name: nameByKey.get(key) ?? key.slice(0, 12),
            tokens: emptyUsage(),
            requests: 0,
            sessions: 0,
            mainTokens: 0,
            workerTokens: 0,
            topModels: [],
            sessionIds: new Set<string>(),
            models: new Map<string, number>(),
        };
        row.tokens = {
            input: row.tokens.input + record.tokens.input,
            output: row.tokens.output + record.tokens.output,
            cacheRead: row.tokens.cacheRead + record.tokens.cacheRead,
            cacheWrite: row.tokens.cacheWrite + record.tokens.cacheWrite,
        };
        const total = usageTotal(record.tokens);
        row.requests += 1;
        row.sessionIds.add(record.sessionId);
        if (record.isWorker) row.workerTokens += total;
        else row.mainTokens += total;
        const model = `${record.engine} · ${record.model ?? 'unknown'}`;
        row.models.set(model, (row.models.get(model) ?? 0) + total);
        rows.set(key, row);
    }

    return [...rows.values()]
        .map(row => ({
            projectKey: row.projectKey,
            name: row.name,
            tokens: row.tokens,
            requests: row.requests,
            sessions: row.sessionIds.size,
            mainTokens: row.mainTokens,
            workerTokens: row.workerTokens,
            topModels: [...row.models].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id, tokens]) => ({ id, tokens })),
        }))
        .sort((a, b) => usageTotal(b.tokens) - usageTotal(a.tokens));
}

const CSV_FORMULA_PREFIX_RE = /^\s*[=+\-@\t\r]/;

function sanitizeCsvCell(value: string | number): string {
    const raw = String(value);
    const safe = typeof value === 'string' && CSV_FORMULA_PREFIX_RE.test(raw) ? `'${raw}` : raw;
    return `"${safe.replace(/"/g, '""')}"`;
}

export function projectUsageCsv(rows: readonly ProjectUsageRollup[]): string {
    const header = [
        'project', 'projectKey', 'tokens', 'input', 'output', 'cacheRead', 'cacheWrite',
        'requests', 'sessions', 'mainTokens', 'workerTokens', 'topModels',
    ];
    return [
        header,
        ...rows.map(row => [
            row.name,
            row.projectKey,
            usageTotal(row.tokens),
            row.tokens.input,
            row.tokens.output,
            row.tokens.cacheRead,
            row.tokens.cacheWrite,
            row.requests,
            row.sessions,
            row.mainTokens,
            row.workerTokens,
            row.topModels.map(model => `${model.id}: ${model.tokens}`).join('; '),
        ]),
    ]
        .map(row => row.map(sanitizeCsvCell).join(','))
        .join('\n');
}
