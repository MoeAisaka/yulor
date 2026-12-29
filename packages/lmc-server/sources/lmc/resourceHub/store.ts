import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const STORE_FILE_NAME = 'lmc-resource-hub.json';
const MAX_PUBLICATIONS_PER_ACCOUNT = 500;
const MAX_HISTORY_PER_PUBLICATION = 24;

export type ResourceHubPublicationKind = 'hosted_html' | 'link' | 'hosted_bundle' | 'internal_app';
export type ResourceHubSyncStatus = 'ok' | 'conflict' | 'error';

const PublicationHistoryEntrySchema = z.object({
    action: z.enum(['publish', 'update', 'auto_sync']),
    at: z.number().int().nonnegative(),
    revision: z.string().max(128),
    sha256: z.string().max(64).optional(),
    messageId: z.string().max(191).optional(),
}).strict();
export type ResourceHubPublicationHistoryEntry = z.infer<typeof PublicationHistoryEntrySchema>;

const PublicationSchema = z.object({
    id: z.string().min(1).max(80),
    accountId: z.string().min(1).max(191),
    sessionId: z.string().min(1).max(191),
    messageId: z.string().min(1).max(191),
    targetKey: z.string().min(1).max(256),
    kind: z.enum(['hosted_html', 'link', 'hosted_bundle', 'internal_app']),
    resourceId: z.string().min(1).max(180),
    resourceUrl: z.string().min(1).max(2048),
    name: z.string().min(1).max(120),
    project: z.string().min(1).max(60),
    type: z.string().min(1).max(60),
    description: z.string().max(400).default(''),
    filename: z.string().max(180).optional(),
    sourceAssetId: z.string().max(191).optional(),
    sha256: z.string().max(64).optional(),
    size: z.number().int().nonnegative().optional(),
    lastKnownRevision: z.string().max(128).default(''),
    accountRequired: z.enum(['', '是', '否']).optional(),
    lanOnly: z.enum(['', '是', '否']).optional(),
    topicId: z.string().max(80).optional(),
    topicName: z.string().max(80).optional(),
    readScope: z.string().max(60).optional(),
    downloadScope: z.string().max(60).optional(),
    autoSyncEnabled: z.boolean().default(false),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    lastSyncedAt: z.number().int().nonnegative(),
    lastSyncStatus: z.enum(['ok', 'conflict', 'error']).optional(),
    lastSyncNote: z.string().max(240).optional(),
    history: z.array(PublicationHistoryEntrySchema).max(MAX_HISTORY_PER_PUBLICATION).default([]),
}).strict();

export type ResourceHubPublication = z.infer<typeof PublicationSchema>;

interface PersistedResourceHubState {
    schemaVersion: 1;
    publicationsByAccount: Record<string, ResourceHubPublication[]>;
}

const DEFAULT_STATE: PersistedResourceHubState = {
    schemaVersion: 1,
    publicationsByAccount: {},
};

let cache: { filePath: string; state: PersistedResourceHubState } | null = null;

function storePath(): string {
    if (process.env.LMC_RESOURCE_HUB_PATH) return process.env.LMC_RESOURCE_HUB_PATH;
    const dataDir = process.env.DATA_DIR || process.env.LMC_DATA_DIR || './data';
    return path.join(dataDir, STORE_FILE_NAME);
}

function readState(): PersistedResourceHubState {
    const filePath = storePath();
    if (cache && cache.filePath === filePath) return cache.state;
    let raw: string;
    try {
        raw = fs.readFileSync(filePath, 'utf8');
    } catch (err) {
        if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
            const fresh: PersistedResourceHubState = {
                schemaVersion: 1,
                publicationsByAccount: {},
            };
            cache = { filePath, state: fresh };
            return fresh;
        }
        throw new Error(`Failed to read Resource Hub store: ${err instanceof Error ? err.message : String(err)}`);
    }
    let parsed: Partial<PersistedResourceHubState>;
    try {
        parsed = JSON.parse(raw) as Partial<PersistedResourceHubState>;
    } catch (err) {
        throw new Error(`Corrupted Resource Hub store JSON; refusing to overwrite existing data (${err instanceof Error ? err.message : String(err)})`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Corrupted Resource Hub store root; refusing to overwrite existing data');
    }
    const out: PersistedResourceHubState = {
        schemaVersion: 1,
        publicationsByAccount: {},
    };
    if (typeof parsed.publicationsByAccount === 'object' && parsed.publicationsByAccount) {
        for (const [accountId, list] of Object.entries(parsed.publicationsByAccount)) {
            if (!Array.isArray(list)) continue;
            const valid: ResourceHubPublication[] = [];
            for (const item of list) {
                const res = PublicationSchema.safeParse(item);
                if (res.success) valid.push(res.data);
            }
            if (valid.length > 0) {
                out.publicationsByAccount[accountId] = valid.slice(0, MAX_PUBLICATIONS_PER_ACCOUNT);
            }
        }
    }
    cache = { filePath, state: out };
    return out;
}

function writeState(state: PersistedResourceHubState): void {
    const filePath = storePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, filePath);
    cache = { filePath, state };
}

function clonePub(pub: ResourceHubPublication): ResourceHubPublication {
    return {
        ...pub,
        history: pub.history.map((h) => ({ ...h })),
    };
}

export function normalizeTargetFilename(filename: string | undefined): string {
    return (filename ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function makePublicationId(): string {
    return `pub_${randomBytes(8).toString('hex')}`;
}

function clampStr(val: string | undefined, max: number): string {
    return (val ?? '').trim().slice(0, max);
}

export const resourceHubStore = {
    assertReadable(): void {
        readState();
    },

    listByAccount(accountId: string, opts?: { sessionId?: string; limit?: number }): ResourceHubPublication[] {
        const list = readState().publicationsByAccount[accountId] ?? [];
        const limit = Math.max(1, Math.min(MAX_PUBLICATIONS_PER_ACCOUNT, opts?.limit ?? 200));
        const filtered = opts?.sessionId
            ? list.filter((p) => p.sessionId === opts.sessionId)
            : list;
        return filtered
            .slice()
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .slice(0, limit)
            .map(clonePub);
    },

    findById(accountId: string, id: string): ResourceHubPublication | null {
        const list = readState().publicationsByAccount[accountId] ?? [];
        const hit = list.find((p) => p.id === id);
        return hit ? clonePub(hit) : null;
    },

    findByResourceId(accountId: string, resourceId: string): ResourceHubPublication | null {
        const list = readState().publicationsByAccount[accountId] ?? [];
        const hit = list.find((p) => p.resourceId === resourceId);
        return hit ? clonePub(hit) : null;
    },

    findBySessionFilename(accountId: string, sessionId: string, filename: string): ResourceHubPublication | null {
        const norm = normalizeTargetFilename(filename);
        if (!norm) return null;
        const list = readState().publicationsByAccount[accountId] ?? [];
        const hit = list.find((p) => p.sessionId === sessionId && p.kind === 'hosted_html' && normalizeTargetFilename(p.filename) === norm);
        return hit ? clonePub(hit) : null;
    },

    upsertPublication(pub: ResourceHubPublication): ResourceHubPublication {
        const state = readState();
        const existingList = state.publicationsByAccount[pub.accountId] ?? [];
        const parsed = PublicationSchema.parse({
            ...pub,
            name: clampStr(pub.name, 120) || 'Untitled',
            project: clampStr(pub.project, 60) || 'General',
            type: clampStr(pub.type, 60) || 'Report',
            description: clampStr(pub.description, 400),
            resourceUrl: clampStr(pub.resourceUrl, 2048),
            ...(pub.filename !== undefined ? { filename: clampStr(pub.filename, 180) } : {}),
            ...(pub.topicName !== undefined ? { topicName: clampStr(pub.topicName, 80) } : {}),
            ...(pub.lastSyncNote !== undefined ? { lastSyncNote: clampStr(pub.lastSyncNote, 240) } : {}),
            history: pub.history.slice(0, MAX_HISTORY_PER_PUBLICATION),
        });
        // Replace by id OR same (accountId, resourceId) so a single resource stays deduplicated per account.
        const nextList = existingList.filter((item) => item.id !== parsed.id && item.resourceId !== parsed.resourceId);
        nextList.unshift(parsed);
        state.publicationsByAccount[pub.accountId] = nextList.slice(0, MAX_PUBLICATIONS_PER_ACCOUNT);
        writeState(state);
        return clonePub(parsed);
    },

    setAutoSync(accountId: string, publicationId: string, enabled: boolean, now = Date.now()): ResourceHubPublication | null {
        const state = readState();
        const list = state.publicationsByAccount[accountId] ?? [];
        const idx = list.findIndex((p) => p.id === publicationId);
        if (idx < 0) return null;
        const current = list[idx];
        if (current.kind !== 'hosted_html') return null;
        const updated: ResourceHubPublication = {
            ...current,
            autoSyncEnabled: enabled,
            updatedAt: now,
        };
        list[idx] = updated;
        state.publicationsByAccount[accountId] = list;
        writeState(state);
        return clonePub(updated);
    },

    recordSyncStatus(
        accountId: string,
        publicationId: string,
        status: ResourceHubSyncStatus,
        note?: string,
        now = Date.now(),
        opts?: { disableAutoSync?: boolean },
    ): ResourceHubPublication | null {
        const state = readState();
        const list = state.publicationsByAccount[accountId] ?? [];
        const idx = list.findIndex((p) => p.id === publicationId);
        if (idx < 0) return null;
        const updated: ResourceHubPublication = {
            ...list[idx],
            lastSyncStatus: status,
            ...(opts?.disableAutoSync === true ? { autoSyncEnabled: false } : {}),
            ...(note !== undefined ? { lastSyncNote: note.slice(0, 240) } : {}),
            updatedAt: now,
        };
        list[idx] = updated;
        state.publicationsByAccount[accountId] = list;
        writeState(state);
        return clonePub(updated);
    },

    resetCacheForTests(): void {
        cache = null;
        const filePath = storePath();
        try {
            if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        } catch {
            // ignore
        }
    },
};
