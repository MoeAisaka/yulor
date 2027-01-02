import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { AccessError, type AccountRole } from '../access/policy';
import { notifyResourceHubChanged } from '../access/sessionNotifications';
import { existsNativeHtmlAsset, SAFE_NATIVE_HTML_ASSET_RE, unlinkNativeHtmlAsset } from './nativeHtmlAssets';
import { existsNativeBundle, SAFE_NATIVE_BUNDLE_ID_RE, unlinkNativeBundle } from './nativeBundleAssets';

const NATIVE_STORE_FILE_NAME = 'lmc-native-resource-hub.json';
export const NATIVE_MAX_RESOURCES = 2000;
export const NATIVE_MAX_TOPICS = 200;
export const NATIVE_MAX_GROUPS = 64;
export const NATIVE_MAX_DEFAULT_POLICIES = 128;
export const NATIVE_MAX_EXECUTIVE_PINS = 12;
export const NATIVE_MAX_FAVORITES_PER_ACCOUNT = 500;
export const NATIVE_MAX_FOLLOWED_AUDIENCES = 32;
export const NATIVE_MAX_SUBSCRIBED_TOPICS = 64;
export const NATIVE_MAX_REVISIONS_PER_RESOURCE = 20;
export const NATIVE_MAX_COMMENTS_PER_RESOURCE = 200;
export const NATIVE_MAX_BATCH_IDS = 200;
export const NATIVE_BATCH_UNDO_TTL_MS = 10 * 60 * 1000;
export const NATIVE_BATCH_UNDO_MAX_PER_ADMIN = 16;
export const NATIVE_BATCH_UNDO_MAX_ENTRIES = 64;
export const NATIVE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,79}$/;

export const NativeResourceKindSchema = z.enum(['hosted_html', 'link', 'hosted_bundle', 'internal_app']);
export type NativeResourceKind = z.infer<typeof NativeResourceKindSchema>;

export const DEFAULT_NATIVE_PROJECTS = ['General'] as const;
export const DEFAULT_NATIVE_TYPES = ['Report', 'Dashboard', 'Tool', 'Link'] as const;

export const ResourceReadModeSchema = z.enum(['all', 'selected', 'private']);
export const ResourceDownloadModeSchema = z.enum(['readers', 'selected', 'private']);
export const ResourceReviewStatusSchema = z.enum(['approved', 'pending', 'rejected']);
export type ResourceReadMode = z.infer<typeof ResourceReadModeSchema>;
export type ResourceDownloadMode = z.infer<typeof ResourceDownloadModeSchema>;
export type ResourceReviewStatus = z.infer<typeof ResourceReviewStatusSchema>;

export const ResourcePermissionsSchema = z.object({
    read: ResourceReadModeSchema,
    download: ResourceDownloadModeSchema,
    readers: z.array(z.string().trim().min(1).max(191)).max(100).default([]),
    downloaders: z.array(z.string().trim().min(1).max(191)).max(100).default([]),
    readGroups: z.array(z.string().trim().min(1).max(80)).max(64).default([]),
    downloadGroups: z.array(z.string().trim().min(1).max(80)).max(64).default([]),
}).strict();
export type ResourcePermissions = z.infer<typeof ResourcePermissionsSchema>;

export const SYSTEM_DEFAULT_PERMISSIONS: ResourcePermissions = {
    read: 'all',
    download: 'readers',
    readers: [],
    downloaders: [],
    readGroups: [],
    downloadGroups: [],
};

const AccessGroupSchema = z.object({
    id: z.string().regex(NATIVE_ID_RE),
    name: z.string().trim().min(1).max(60),
    memberIds: z.array(z.string().trim().min(1).max(191)).max(500).default([]),
    updatedAt: z.number().int().nonnegative(),
}).strict();
export type NativeAccessGroup = z.infer<typeof AccessGroupSchema>;

const DefaultPolicySchema = z.object({
    id: z.string().regex(NATIVE_ID_RE),
    project: z.string().trim().min(1).max(60).optional(),
    type: z.string().trim().min(1).max(60).optional(),
    permissions: ResourcePermissionsSchema,
    updatedAt: z.number().int().nonnegative(),
    updatedBy: z.string().trim().min(1).max(191),
}).strict();
export type NativeDefaultPolicy = z.infer<typeof DefaultPolicySchema>;

const NativeResourceRevisionSchema = z.object({
    revision: z.string().min(4).max(128),
    versionNumber: z.number().int().min(1).max(10_000).optional(),
    versionLabel: z.string().trim().max(32).optional(),
    changeNote: z.string().trim().max(240).optional(),
    savedAt: z.number().int().nonnegative(),
    savedBy: z.string().trim().min(1).max(191),
    savedByName: z.string().max(80).default(''),
    name: z.string().max(120),
    project: z.string().max(60),
    type: z.string().max(60),
    description: z.string().max(400).default(''),
    background: z.string().max(600).optional(),
    conclusion: z.string().max(600).optional(),
    provenance: z.string().max(240).optional(),
    ownerName: z.string().max(80).default(''),
    audiences: z.array(z.string().max(40)).max(12).default([]),
    url: z.string().max(2048).default(''),
    repoUrl: z.string().max(2048).optional(),
    hosted: z.boolean().optional(),
    assetFile: z.string().regex(SAFE_NATIVE_HTML_ASSET_RE).optional(),
    bundleId: z.string().regex(SAFE_NATIVE_BUNDLE_ID_RE).optional(),
    bundleEntry: z.string().max(180).optional(),
    bundleFileCount: z.number().int().nonnegative().optional(),
    filename: z.string().max(180).optional(),
    sha256: z.string().max(64).optional(),
    size: z.number().int().nonnegative().optional(),
    /** True when the resource was NOT open to all (`read !== 'all'`) at the time this snapshot was taken. */
    restricted: z.boolean().optional(),
}).strict();
export type NativeResourceRevision = z.infer<typeof NativeResourceRevisionSchema>;

export interface ClientNativeResourceRevision extends Omit<NativeResourceRevision, 'assetFile' | 'bundleId'> {
    versionNumber: number;
    versionLabel: string;
    hasAsset: boolean;
    hasBundle?: boolean;
    previewPath?: string;
    downloadPath?: string;
}

const NativeResourceRecordSchema = z.object({
    id: z.string().regex(NATIVE_ID_RE),
    kind: NativeResourceKindSchema,
    name: z.string().trim().min(1).max(120),
    project: z.string().trim().min(1).max(60),
    type: z.string().trim().min(1).max(60),
    description: z.string().max(400).default(''),
    background: z.string().max(600).optional(),
    conclusion: z.string().max(600).optional(),
    provenance: z.string().max(240).optional(),
    sentAt: z.string().max(40).optional(),
    ownerName: z.string().max(80).default(''),
    audiences: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
    url: z.string().max(2048).default(''),
    repoUrl: z.string().max(2048).optional(),
    hosted: z.boolean(),
    assetFile: z.string().regex(SAFE_NATIVE_HTML_ASSET_RE).optional(),
    bundleId: z.string().regex(SAFE_NATIVE_BUNDLE_ID_RE).optional(),
    bundleEntry: z.string().max(180).optional(),
    bundleFileCount: z.number().int().nonnegative().optional(),
    filename: z.string().max(180).optional(),
    sha256: z.string().max(64).optional(),
    size: z.number().int().nonnegative().optional(),
    entryAnchor: z.string().max(120).optional(),
    accountRequired: z.enum(['', '是', '否']).optional(),
    lanOnly: z.enum(['', '是', '否']).optional(),
    source: z.enum(['native', 'chat', 'imported', 'catalog']).default('native'),
    createdBy: z.string().trim().min(1).max(191),
    createdByName: z.string().max(80).default(''),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    updatedBy: z.string().trim().min(1).max(191),
    editRevision: z.string().min(4).max(128),
    versionNumber: z.number().int().min(1).max(10_000).optional(),
    versionLabel: z.string().trim().max(32).optional(),
    changeNote: z.string().trim().max(240).optional(),
    archived: z.boolean().default(false),
    archivedAt: z.number().int().nonnegative().optional(),
    archivedBy: z.string().max(191).optional(),
    archivedByName: z.string().max(80).optional(),
    inheritPermissions: z.boolean().default(true),
    permissions: ResourcePermissionsSchema.optional(),
    submittedToExecutive: z.boolean().default(false),
    submittedToExecutiveAt: z.number().int().nonnegative().optional(),
    submittedToExecutiveBy: z.string().max(191).optional(),
    submittedToExecutiveByName: z.string().max(80).optional(),
    pinnedGlobally: z.boolean().default(false),
    pinnedGloballyAt: z.number().int().nonnegative().optional(),
    pinnedGloballyBy: z.string().max(191).optional(),
    /** Publishing review state. Omitted on legacy records defaults to `'approved'`. */
    reviewStatus: ResourceReviewStatusSchema.optional(),
    reviewRequestedAt: z.number().int().nonnegative().optional(),
    reviewNote: z.string().max(240).optional(),
    reviewedAt: z.number().int().nonnegative().optional(),
    reviewedBy: z.string().max(191).optional(),
    reviewedByName: z.string().max(80).optional(),
    revisions: z.array(NativeResourceRevisionSchema).max(NATIVE_MAX_REVISIONS_PER_RESOURCE).optional(),
}).strict();
export type NativeResourceRecord = z.infer<typeof NativeResourceRecordSchema>;

const TopicItemSchema = z.object({
    resourceId: z.string().regex(NATIVE_ID_RE),
    day: z.string().trim().max(32).default(''),
    stage: z.string().trim().max(48).optional(),
    addedBy: z.string().trim().min(1).max(191),
    addedAt: z.number().int().nonnegative(),
}).strict();
export type NativeTopicItem = z.infer<typeof TopicItemSchema>;

const NativeTopicRecordSchema = z.object({
    id: z.string().regex(NATIVE_ID_RE),
    name: z.string().trim().min(1).max(80),
    project: z.string().trim().min(1).max(60).optional(),
    note: z.string().max(400).default(''),
    leadResourceId: z.string().regex(NATIVE_ID_RE).optional(),
    items: z.array(TopicItemSchema).max(200).default([]),
    createdBy: z.string().trim().min(1).max(191),
    createdByName: z.string().max(80).default(''),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
}).strict();
export type NativeTopicRecord = z.infer<typeof NativeTopicRecordSchema>;

const ViewReceiptSchema = z.object({
    lastReadAt: z.number().int().nonnegative(),
    openCount: z.number().int().min(1),
}).strict();
export type NativeViewReceipt = z.infer<typeof ViewReceiptSchema>;

const NativeResourceCommentSchema = z.object({
    id: z.string().regex(NATIVE_ID_RE),
    authorAccountId: z.string().trim().min(1).max(191),
    authorName: z.string().max(80).default(''),
    body: z.string().trim().min(1).max(1000),
    mentionAccountIds: z.array(z.string().trim().min(1).max(191)).max(20).default([]),
    createdAt: z.number().int().nonnegative(),
}).strict();
export type NativeResourceComment = z.infer<typeof NativeResourceCommentSchema>;

export interface ClientNativeResourceComment {
    id: string;
    authorAccountId: string;
    authorName: string;
    body: string;
    mentions: Array<{ id: string; displayName: string }>;
    createdAt: number;
    canDelete: boolean;
}

interface PersistedNativeResourceHubState {
    schemaVersion: 1;
    settings: {
        projects: string[];
        types: string[];
        accessGroups: NativeAccessGroup[];
        defaultPolicies: NativeDefaultPolicy[];
    };
    resources: NativeResourceRecord[];
    topics: NativeTopicRecord[];
    favoritesByAccount: Record<string, string[]>;
    followedAudiencesByAccount: Record<string, string[]>;
    subscribedTopicsByAccount: Record<string, string[]>;
    topicOrderByAccount: Record<string, string[]>;
    executivePinsByAccount: Record<string, string[]>;
    likesByResource: Record<string, Record<string, number>>;
    viewsByResource: Record<string, Record<string, NativeViewReceipt>>;
    commentsByResource?: Record<string, NativeResourceComment[]>;
}

export interface NativeViewerContext {
    publicGroupOnly?: boolean;
    accountId: string;
    role: AccountRole;
    isExecutive: boolean;
    /** True when the viewer is a system admin or explicitly granted Resource Center module admin permission. */
    isResourceHubAdmin?: boolean;
}

function isHubAdmin(viewer: Pick<NativeViewerContext, 'role' | 'isResourceHubAdmin'>): boolean {
    return viewer.role === 'admin' || viewer.isResourceHubAdmin === true;
}

export interface ClientNativeResource {
    id: string;
    kind: NativeResourceKind;
    name: string;
    project: string;
    type: string;
    description: string;
    background?: string;
    conclusion?: string;
    provenance?: string;
    sentAt?: string;
    ownerName: string;
    audiences: string[];
    url: string;
    repoUrl?: string;
    upstreamUrl?: string;
    appLaunchPath?: string;
    appDirectUrl?: string;
    previewPath?: string;
    downloadPath?: string;
    hosted: boolean;
    bundleEntry?: string;
    bundleFileCount?: number;
    filename?: string;
    sha256?: string;
    size?: number;
    commentCount?: number;
    entryAnchor?: string;
    accountRequired?: '' | '是' | '否';
    lanOnly?: '' | '是' | '否';
    source: 'native' | 'chat' | 'imported' | 'catalog';
    createdBy: string;
    createdByName: string;
    createdAt: number;
    updatedAt: number;
    editRevision: string;
    versionNumber: number;
    versionLabel: string;
    changeNote?: string;
    archived: boolean;
    archivedAt?: number;
    archivedByName?: string;
    submittedToExecutive: boolean;
    submittedToExecutiveAt?: number;
    submittedToExecutiveByName?: string;
    pinnedGlobally: boolean;
    pinnedGloballyAt?: number;
    reviewStatus: ResourceReviewStatus;
    reviewRequestedAt?: number;
    reviewNote?: string;
    reviewedAt?: number;
    reviewedByName?: string;
    restricted: boolean;
    canDownload: boolean;
    canEdit: boolean;
    canDelete: boolean;
    canExecutiveControl: boolean;
    favorite: boolean;
    executivePinned: boolean;
    likedByMe: boolean;
    likeCount: number;
    readByMe: boolean;
    lastReadAt: number | null;
    myOpenCount?: number;
    viewCount: number;
    revisionCount?: number;
    topicIds: string[];
    inheritPermissions?: boolean;
    permissions?: ResourcePermissions;
    sharedMembers?: Array<{ id: string; displayName: string }>;
    likers?: Array<{ id: string; displayName: string; likedAt: number }>;
    readers?: Array<{ id: string; displayName: string; lastReadAt: number; openCount: number }>;
}

export interface ClientNativeTopic {
    id: string;
    name: string;
    project?: string;
    note: string;
    leadResourceId?: string;
    items: Array<{
        resourceId: string;
        day: string;
        stage?: string;
        addedBy: string;
        addedAt: number;
        canRemove: boolean;
    }>;
    createdBy: string;
    createdByName: string;
    createdAt: number;
    updatedAt: number;
    canManage: boolean;
    subscribed?: boolean;
}

export interface ExecutiveResourceDeck {
    enabled: boolean;
    pendingReview: ClientNativeResource[];
    pinnedDashboards: ClientNativeResource[];
    globalPinned: ClientNativeResource[];
    recentHighlights: ClientNativeResource[];
    /** Ranked by the current executive's personal openCount DESC, backfilled with configured core entries. */
    frequentResources?: ClientNativeResource[];
    /** Configured default core entries (in admin-configured order) available on cold start. */
    defaultCoreResources?: ClientNativeResource[];
    unreadSubmittedCount: number;
    totalVisibleCount: number;
}

export interface CoreResourceHealthEntry {
    id: string;
    status: 'ok' | 'missing' | 'archived' | 'empty_url';
    name?: string;
    kind?: NativeResourceKind;
    url?: string;
    pendingReview?: boolean;
}

export interface BatchUpdateSkip {
    id: string;
    reason: 'not_found' | 'forbidden' | 'no_change';
}

export type BatchGroupAccessMode = 'read' | 'read_download' | 'revoke';

export type BatchGroupAccessSkipReason =
    | 'not_found'
    | 'archived'
    | 'not_hosted'
    | 'no_audience_match'
    | 'already_open_to_all'
    | 'download_follows_readers'
    | 'open_to_all_not_group_scoped'
    | 'no_change';

export interface BatchGroupAccessSkip {
    id: string;
    name: string;
    reason: BatchGroupAccessSkipReason;
}

export interface BatchGroupAccessPlanItem {
    id: string;
    name: string;
    matchedGroupIds: string[];
    matchedGroupNames: string[];
    beforePermissions: ResourcePermissions | null;
    afterPermissions: ResourcePermissions;
}

export interface BatchGroupAccessUndoConflict {
    id: string;
    name?: string;
    reason: 'deleted' | 'modified_since_batch' | 'policy_changed_since_batch';
}

interface BatchGroupAccessUndoEntry {
    resourceId: string;
    appliedRevision: string;
    appliedArchived: boolean;
    appliedPermissions: ResourcePermissions;
    prevInheritPermissions: boolean;
    prevPermissions?: ResourcePermissions;
    prevMatchedDefaultPolicyId: string | null;
    prevMatchedPolicyPermissions?: ResourcePermissions;
}

interface BatchGroupAccessUndoRecord {
    batchId: string;
    actorAccountId: string;
    storeFilePath: string;
    createdAt: number;
    expiresAt: number;
    entries: BatchGroupAccessUndoEntry[];
}

const batchGroupAccessUndoStore = new Map<string, BatchGroupAccessUndoRecord>();

function pruneExpiredUndoBatches(nowMs: number): void {
    for (const [key, rec] of batchGroupAccessUndoStore.entries()) {
        if (rec.expiresAt <= nowMs) batchGroupAccessUndoStore.delete(key);
    }
}

function makeBatchGroupAccessId(): string {
    return `bga_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
}

function permissionsEqual(a: ResourcePermissions | null | undefined, b: ResourcePermissions | null | undefined): boolean {
    if (!a && !b) return true;
    if (!a || !b) return false;
    if (a.read !== b.read || a.download !== b.download) return false;
    const sameSet = (x: readonly string[], y: readonly string[]) => {
        if (x.length !== y.length) return false;
        const ys = new Set(y);
        return x.every((v) => ys.has(v));
    };
    return sameSet(a.readers, b.readers)
        && sameSet(a.downloaders, b.downloaders)
        && sameSet(a.readGroups, b.readGroups)
        && sameSet(a.downloadGroups, b.downloadGroups);
}

let cache: {
    filePath: string;
    exists: boolean;
    ino: bigint;
    size: bigint;
    mtimeNs: bigint;
    state: PersistedNativeResourceHubState;
} | null = null;

export function makeNativeRevision(ts: number): string {
    return `${ts}-${randomBytes(4).toString('hex')}`;
}

export function makeNativeResourceId(): string {
    return `res_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

export function makeNativeTopicId(): string {
    return `top_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
}

export function makeNativeGroupId(): string {
    return `grp_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

export function makeNativePolicyId(): string {
    return `pol_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

export function makeNativeCommentId(): string {
    return `cmt_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
}

let configuredAppsOriginForProjection: string | null = null;

export function setConfiguredAppsOriginForProjection(origin: string | null): void {
    configuredAppsOriginForProjection = origin ? origin.replace(/\/+$/, '') : null;
}

function appSubdomainLabelForProjection(resourceId: string): string {
    const prefix = resourceId
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 28) || 'app';
    const hash = createHash('sha256').update(`yulor-app-origin-v1:${resourceId}`).digest('hex').slice(0, 12);
    return `${prefix}-${hash}`;
}

function resolveAppsDirectUrl(resourceId: string): string | undefined {
    const raw = (configuredAppsOriginForProjection ?? process.env.LMC_RESOURCE_APPS_ORIGIN ?? '').trim().replace(/\/+$/, '');
    if (!raw) return undefined;
    const match = /^(https?):\/\/\*\.([^/\s?#]+)$/i.exec(raw);
    if (!match) return undefined;
    try {
        const apex = new URL(`${match[1].toLowerCase()}://${match[2].toLowerCase()}`);
        if (apex.protocol !== 'http:' && apex.protocol !== 'https:') return undefined;
        if (apex.username || apex.password || apex.pathname !== '/' || apex.search || apex.hash) return undefined;
        return `${apex.protocol}//${appSubdomainLabelForProjection(resourceId)}.${apex.host.toLowerCase()}/`;
    } catch {
        return undefined;
    }
}

function storePath(): string {
    const custom = process.env.LMC_NATIVE_RESOURCE_HUB_PATH?.trim();
    if (custom) return path.resolve(custom);
    const dataDir = process.env.DATA_DIR?.trim() || process.env.LMC_DATA_DIR?.trim() || './data';
    return path.resolve(dataDir, NATIVE_STORE_FILE_NAME);
}

function createEmptyState(): PersistedNativeResourceHubState {
    return {
        schemaVersion: 1,
        settings: {
            projects: [...DEFAULT_NATIVE_PROJECTS],
            types: [...DEFAULT_NATIVE_TYPES],
            accessGroups: [],
            defaultPolicies: [],
        },
        resources: [],
        topics: [],
        favoritesByAccount: {},
        followedAudiencesByAccount: {},
        subscribedTopicsByAccount: {},
        topicOrderByAccount: {},
        executivePinsByAccount: {},
        likesByResource: {},
        viewsByResource: {},
        commentsByResource: {},
    };
}

function normalizeAudienceLabel(raw: string, maxLen: number): string {
    return raw
        .replace(/\s*=\s*/g, ' · ')
        .replace(/^[·\s]+|[·\s]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}

function normalizeAudienceList(raw: unknown, maxItems: number, maxLen: number): string[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
        if (typeof item !== 'string') continue;
        const clean = normalizeAudienceLabel(item, maxLen);
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        out.push(clean);
        if (out.length >= maxItems) break;
    }
    return out;
}

function normalizeStringList(raw: unknown, maxItems: number, maxLen: number, fallback: readonly string[]): string[] {
    if (!Array.isArray(raw)) return [...fallback];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
        if (typeof item !== 'string') continue;
        const clean = item.trim().slice(0, maxLen);
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        out.push(clean);
        if (out.length >= maxItems) break;
    }
    return out.length > 0 ? out : [...fallback];
}

function canonicalizeStoredGroupRefs(
    permissions: ResourcePermissions | undefined,
    groups: readonly NativeAccessGroup[],
): void {
    if (!permissions) return;
    const byId = new Set(groups.map((g) => g.id));
    const idByName = new Map(groups.map((g) => [g.name, g.id]));
    const mapList = (raw: string[]): string[] => {
        const out: string[] = [];
        const seen = new Set<string>();
        for (const token of raw) {
            const resolved = byId.has(token) ? token : idByName.get(token);
            // Drop unresolved legacy group names so creating a future group with that name never binds unexpectedly.
            if (resolved && !seen.has(resolved)) {
                seen.add(resolved);
                out.push(resolved);
            }
        }
        return out;
    };
    permissions.readGroups = mapList(permissions.readGroups);
    permissions.downloadGroups = mapList(permissions.downloadGroups);
    if (permissions.read === 'selected' && permissions.readers.length === 0 && permissions.readGroups.length === 0) {
        permissions.read = 'private';
        permissions.download = 'private';
        permissions.downloaders = [];
        permissions.downloadGroups = [];
    } else if (permissions.download === 'selected' && permissions.downloaders.length === 0 && permissions.downloadGroups.length === 0) {
        permissions.download = 'private';
    }
}

function readState(): PersistedNativeResourceHubState {
    const filePath = storePath();
    let stBefore: fs.BigIntStats;
    try {
        stBefore = fs.statSync(filePath, { bigint: true });
    } catch (err) {
        if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
            if (cache && cache.filePath === filePath && !cache.exists) return cache.state;
            const fresh = createEmptyState();
            cache = { filePath, exists: false, ino: 0n, size: 0n, mtimeNs: 0n, state: fresh };
            return fresh;
        }
        throw new Error(`Failed to read native Resource Hub store: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (
        cache
        && cache.filePath === filePath
        && cache.exists
        && cache.ino === stBefore.ino
        && cache.size === stBefore.size
        && cache.mtimeNs === stBefore.mtimeNs
    ) {
        return cache.state;
    }
    let raw: string;
    let st: fs.BigIntStats;
    try {
        const fd = fs.openSync(filePath, 'r');
        try {
            st = fs.fstatSync(fd, { bigint: true });
            raw = fs.readFileSync(fd, 'utf8');
        } finally {
            fs.closeSync(fd);
        }
    } catch (err) {
        if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
            const fresh = createEmptyState();
            cache = { filePath, exists: false, ino: 0n, size: 0n, mtimeNs: 0n, state: fresh };
            return fresh;
        }
        throw new Error(`Failed to read native Resource Hub store: ${err instanceof Error ? err.message : String(err)}`);
    }
    let parsed: Partial<PersistedNativeResourceHubState>;
    try {
        parsed = JSON.parse(raw) as Partial<PersistedNativeResourceHubState>;
    } catch (err) {
        throw new Error(`Corrupted native Resource Hub store JSON; refusing to overwrite (${err instanceof Error ? err.message : String(err)})`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Corrupted native Resource Hub store root; refusing to overwrite');
    }
    const rawSettings = (parsed.settings && typeof parsed.settings === 'object' && !Array.isArray(parsed.settings))
        ? parsed.settings
        : undefined;
    const accessGroups: NativeAccessGroup[] = [];
    if (Array.isArray(rawSettings?.accessGroups)) {
        for (const item of rawSettings.accessGroups) {
            const res = AccessGroupSchema.safeParse(item);
            if (!res.success) {
                throw new Error('Corrupted native Resource Hub accessGroup entry; refusing to overwrite');
            }
            accessGroups.push(res.data);
        }
    }
    const defaultPolicies: NativeDefaultPolicy[] = [];
    if (Array.isArray(rawSettings?.defaultPolicies)) {
        for (const item of rawSettings.defaultPolicies) {
            const res = DefaultPolicySchema.safeParse(item);
            if (!res.success) {
                throw new Error('Corrupted native Resource Hub defaultPolicy entry; refusing to overwrite');
            }
            canonicalizeStoredGroupRefs(res.data.permissions, accessGroups);
            defaultPolicies.push(res.data);
        }
    }
    const resources: NativeResourceRecord[] = [];
    if (Array.isArray(parsed.resources)) {
        for (const item of parsed.resources) {
            const res = NativeResourceRecordSchema.safeParse(item);
            if (!res.success) {
                throw new Error('Corrupted native Resource Hub resource entry; refusing to overwrite');
            }
            canonicalizeStoredGroupRefs(res.data.permissions, accessGroups);
            resources.push(res.data);
        }
    }
    const topics: NativeTopicRecord[] = [];
    if (Array.isArray(parsed.topics)) {
        for (const item of parsed.topics) {
            const res = NativeTopicRecordSchema.safeParse(item);
            if (!res.success) {
                throw new Error('Corrupted native Resource Hub topic entry; refusing to overwrite');
            }
            topics.push(res.data);
        }
    }
    const normalizeIdMap = (obj: unknown, maxPerKey: number): Record<string, string[]> => {
        const out: Record<string, string[]> = {};
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
        for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
            if (!Array.isArray(v)) continue;
            const clean = [...new Set(v.filter((x): x is string => typeof x === 'string' && NATIVE_ID_RE.test(x)))].slice(0, maxPerKey);
            if (clean.length > 0) out[k] = clean;
        }
        return out;
    };
    const normalizeStringListMap = (obj: unknown, maxPerKey: number, maxLen: number): Record<string, string[]> => {
        const out: Record<string, string[]> = {};
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
        for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
            if (!Array.isArray(v)) continue;
            const clean = normalizeStringList(v, maxPerKey, maxLen, []);
            if (clean.length > 0) out[k] = clean;
        }
        return out;
    };
    const likesByResource: Record<string, Record<string, number>> = {};
    if (parsed.likesByResource && typeof parsed.likesByResource === 'object' && !Array.isArray(parsed.likesByResource)) {
        for (const [resId, inner] of Object.entries(parsed.likesByResource)) {
            if (!NATIVE_ID_RE.test(resId) || !inner || typeof inner !== 'object' || Array.isArray(inner)) continue;
            const cleanInner: Record<string, number> = {};
            for (const [uid, ts] of Object.entries(inner as Record<string, unknown>)) {
                if (typeof ts === 'number' && Number.isFinite(ts) && ts >= 0) cleanInner[uid] = Math.trunc(ts);
            }
            if (Object.keys(cleanInner).length > 0) likesByResource[resId] = cleanInner;
        }
    }
    const viewsByResource: Record<string, Record<string, NativeViewReceipt>> = {};
    if (parsed.viewsByResource && typeof parsed.viewsByResource === 'object' && !Array.isArray(parsed.viewsByResource)) {
        for (const [resId, inner] of Object.entries(parsed.viewsByResource)) {
            if (!NATIVE_ID_RE.test(resId) || !inner || typeof inner !== 'object' || Array.isArray(inner)) continue;
            const cleanInner: Record<string, NativeViewReceipt> = {};
            for (const [uid, receipt] of Object.entries(inner as Record<string, unknown>)) {
                const parsedReceipt = ViewReceiptSchema.safeParse(receipt);
                if (parsedReceipt.success) cleanInner[uid] = parsedReceipt.data;
            }
            if (Object.keys(cleanInner).length > 0) viewsByResource[resId] = cleanInner;
        }
    }
    const commentsByResource: Record<string, NativeResourceComment[]> = {};
    if (parsed.commentsByResource && typeof parsed.commentsByResource === 'object' && !Array.isArray(parsed.commentsByResource)) {
        for (const [resId, list] of Object.entries(parsed.commentsByResource)) {
            if (!NATIVE_ID_RE.test(resId) || !Array.isArray(list)) continue;
            const cleanList: NativeResourceComment[] = [];
            for (const item of list) {
                const parsedComment = NativeResourceCommentSchema.safeParse(item);
                if (parsedComment.success) {
                    cleanList.push(parsedComment.data);
                    if (cleanList.length >= NATIVE_MAX_COMMENTS_PER_RESOURCE) break;
                }
            }
            if (cleanList.length > 0) commentsByResource[resId] = cleanList;
        }
    }

    const state: PersistedNativeResourceHubState = {
        schemaVersion: 1,
        settings: {
            projects: normalizeStringList(rawSettings?.projects, 48, 40, DEFAULT_NATIVE_PROJECTS),
            types: normalizeStringList(rawSettings?.types, 32, 40, DEFAULT_NATIVE_TYPES),
            accessGroups: accessGroups.slice(0, NATIVE_MAX_GROUPS),
            defaultPolicies: defaultPolicies.slice(0, NATIVE_MAX_DEFAULT_POLICIES),
        },
        resources: resources.slice(0, NATIVE_MAX_RESOURCES),
        topics: topics.slice(0, NATIVE_MAX_TOPICS),
        favoritesByAccount: normalizeIdMap(parsed.favoritesByAccount, NATIVE_MAX_FAVORITES_PER_ACCOUNT),
        followedAudiencesByAccount: normalizeStringListMap(parsed.followedAudiencesByAccount, NATIVE_MAX_FOLLOWED_AUDIENCES, 40),
        subscribedTopicsByAccount: normalizeIdMap(parsed.subscribedTopicsByAccount, NATIVE_MAX_SUBSCRIBED_TOPICS),
        topicOrderByAccount: normalizeIdMap(parsed.topicOrderByAccount, NATIVE_MAX_TOPICS),
        executivePinsByAccount: normalizeIdMap(parsed.executivePinsByAccount, NATIVE_MAX_EXECUTIVE_PINS),
        likesByResource,
        viewsByResource,
        commentsByResource,
    };
    cache = { filePath, exists: true, ino: st.ino, size: st.size, mtimeNs: st.mtimeNs, state };
    return state;
}

const indexListeners = new Set<() => void>();
export function onPublicIndexChange(listener: () => void) {
    indexListeners.add(listener);
    return () => { indexListeners.delete(listener); };
}

/** A single consistent read of the public catalog, including inherited permissions. */
export function publicIndexSource() {
    const state = readState();
    const topicIds = buildTopicIdsByResource(state.topics);
    const names = new Map(state.topics.map(topic => [topic.id, topic.name]));
    return {
        totalResources: state.resources.length,
        resources: state.resources.filter(record => isPublicGroupResource(state, record)).map(record => ({
            id: record.id, name: record.name, description: record.description, conclusion: record.conclusion,
            project: record.project, type: record.type,
            topics: (topicIds.get(record.id) ?? []).map(id => names.get(id)!),
            authorNames: [record.ownerName, record.createdByName].filter(Boolean),
        })),
    };
}

/**
 * Copy-on-write transactional mutation: mutates a detached clone of current state,
 * persists atomically via temp+rename (cleaning up temp file on error), and swaps the
 * in-memory cache ONLY after disk persistence succeeds.
 */
function commitState<T>(
    mutate: (draft: PersistedNativeResourceHubState) => T,
    options?: { broadcast?: boolean },
): { result: T; state: PersistedNativeResourceHubState } {
    const filePath = storePath();
    const current = readState();
    const draft = structuredClone(current);
    const result = mutate(draft);
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
        fs.writeFileSync(tmp, JSON.stringify(draft, null, 2), { mode: 0o600 });
        fs.renameSync(tmp, filePath);
    } catch (err) {
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        throw err;
    }
    const st = fs.statSync(filePath, { bigint: true });
    cache = { filePath, exists: true, ino: st.ino, size: st.size, mtimeNs: st.mtimeNs, state: draft };
    if (options?.broadcast !== false) {
        notifyResourceHubChanged();
        // Only after durable publication. Favorites, views and likes skip broadcasts.
        for (const listener of indexListeners) {
            try { listener(); } catch { /* The optional index cannot fail a catalog write. */ }
        }
    }
    return { result, state: draft };
}

function clonePermissions(p: ResourcePermissions): ResourcePermissions {
    return {
        read: p.read,
        download: p.download,
        readers: [...p.readers],
        downloaders: [...p.downloaders],
        readGroups: [...p.readGroups],
        downloadGroups: [...p.downloadGroups],
    };
}

/**
 * Validates and canonicalizes permissions, resolving group names to immutable `group.id`s
 * so renaming a group or reusing an old name can NEVER grant access to a different group.
 */
export function validateResourcePermissions(
    input: unknown,
    accessGroups: readonly NativeAccessGroup[],
    activeMemberIds?: ReadonlySet<string>,
    previous?: ResourcePermissions,
): ResourcePermissions {
    const parsed = ResourcePermissionsSchema.safeParse(input);
    if (!parsed.success) {
        throw new AccessError(400, 'invalid_permissions', '请核对阅读与下载权限设置');
    }
    const p = parsed.data;
    const byId = new Set(accessGroups.map((g) => g.id));
    const idByName = new Map(accessGroups.map((g) => [g.name, g.id]));
    const resolveGroupList = (tokens: readonly string[]): string[] => {
        const out: string[] = [];
        const seen = new Set<string>();
        for (const raw of tokens) {
            const resolved = byId.has(raw) ? raw : idByName.get(raw);
            if (!resolved) {
                throw new AccessError(400, 'invalid_access_group', '所选权限组不存在，请刷新后重试');
            }
            if (!seen.has(resolved)) {
                seen.add(resolved);
                out.push(resolved);
            }
        }
        return out;
    };

    const readers = [...new Set(p.readers)];
    const downloaders = [...new Set(p.downloaders)];
    const readGroups = resolveGroupList(p.readGroups);
    const downloadGroups = resolveGroupList(p.downloadGroups);

    if (p.read === 'selected' && readers.length + readGroups.length === 0) {
        throw new AccessError(400, 'invalid_permissions', '指定范围阅读时至少需选择一名成员或一个权限组');
    }
    if (p.read !== 'selected' && (readers.length > 0 || readGroups.length > 0)) {
        throw new AccessError(400, 'invalid_permissions', '仅在指定范围阅读时填写可读成员或权限组');
    }
    if (p.download === 'selected' && downloaders.length + downloadGroups.length === 0) {
        throw new AccessError(400, 'invalid_permissions', '指定范围下载时至少需选择一名成员或一个权限组');
    }
    if (p.download !== 'selected' && (downloaders.length > 0 || downloadGroups.length > 0)) {
        throw new AccessError(400, 'invalid_permissions', '仅在指定范围下载时填写可下载成员或权限组');
    }
    if (p.read === 'private' && p.download !== 'private') {
        throw new AccessError(400, 'invalid_permissions', '仅自己可见的报告不可向他人开放下载');
    }
    if (p.read === 'selected') {
        if (downloadGroups.some((g) => !readGroups.includes(g))) {
            throw new AccessError(400, 'invalid_permissions', '可下载权限组必须同时具有阅读权限');
        }
        if (downloaders.some((id) => !readers.includes(id))) {
            throw new AccessError(400, 'invalid_permissions', '可下载成员必须同时具有阅读权限');
        }
    }
    if (activeMemberIds) {
        const prevMembers = new Set([...(previous?.readers ?? []), ...(previous?.downloaders ?? [])]);
        for (const uid of new Set([...readers, ...downloaders])) {
            if (!activeMemberIds.has(uid) && !prevMembers.has(uid)) {
                throw new AccessError(400, 'invalid_member', '所选成员不存在或已停用，请重新选择');
            }
        }
    }
    return {
        read: p.read,
        download: p.download,
        readers,
        downloaders,
        readGroups,
        downloadGroups,
    };
}

function resolveMatchedDefaultPolicy(
    state: PersistedNativeResourceHubState,
    record: Pick<NativeResourceRecord, 'project' | 'type' | 'source' | 'inheritPermissions' | 'permissions'>,
): NativeDefaultPolicy | null {
    if (record.source === 'catalog' && !record.permissions) return null;
    if (!record.inheritPermissions && record.permissions) return null;
    const policies = state.settings.defaultPolicies;
    return policies.find((p) => p.project === record.project && p.type === record.type)
        ?? policies.find((p) => p.project === record.project && !p.type)
        ?? policies.find((p) => !p.project && p.type === record.type)
        ?? null;
}

/**
 * Resolves effective permissions for a resource:
 * 1. Explicit non-inherited permissions on the resource itself
 * 2. Matching (project + type) default policy
 * 3. Matching (project-only) default policy
 * 4. Matching (type-only) default policy
 * 5. System default (`read: all, download: readers`)
 */
export function resolveEffectivePermissions(
    state: PersistedNativeResourceHubState,
    record: NativeResourceRecord,
): ResourcePermissions | null {
    if (record.source === 'catalog' && !record.permissions) {
        return null;
    }
    if (!record.inheritPermissions && record.permissions) {
        return record.permissions;
    }
    const matched = resolveMatchedDefaultPolicy(state, record);
    if (matched) return matched.permissions;
    return record.permissions ?? SYSTEM_DEFAULT_PERMISSIONS;
}

/**
 * Fail-closed check whether an update widens effective read or download visibility.
 * Used so already-confirmed public resources can be overwritten in place by AI without
 * re-entering `pending`, while any access expansion (or unreviewed catalog promotion)
 * still forces explicit owner confirmation.
 */
function isResourceAccessWidened(
    prev: ResourcePermissions | null,
    next: ResourcePermissions | null,
): boolean {
    if (!next || next.read === 'private') return false;
    if (!prev || prev.read === 'private') return true;
    if (prev.read === 'selected') {
        if (next.read === 'all') return true;
        const prevReaders = new Set(prev.readers);
        const prevGroups = new Set(prev.readGroups);
        if (next.readers.some((id) => !prevReaders.has(id))) return true;
        if (next.readGroups.some((g) => !prevGroups.has(g))) return true;
    }
    if (next.download !== 'private') {
        if (prev.download === 'private') return true;
        if (prev.download === 'selected') {
            if (next.download === 'readers') return true;
            const prevDownloaders = new Set(prev.downloaders);
            const prevDownloadGroups = new Set(prev.downloadGroups);
            if (next.downloaders.some((id) => !prevDownloaders.has(id))) return true;
            if (next.downloadGroups.some((g) => !prevDownloadGroups.has(g))) return true;
        }
    }
    return false;
}

/** Matches strictly by immutable `group.id` (never mutable display name). */
function viewerGroupIds(state: PersistedNativeResourceHubState, accountId: string): Set<string> {
    const out = new Set<string>();
    for (const g of state.settings.accessGroups) {
        if (g.memberIds.includes(accountId)) {
            out.add(g.id);
        }
    }
    return out;
}

function isPublicGroupResource(state: PersistedNativeResourceHubState, record: NativeResourceRecord) {
    return !record.archived && record.reviewStatus === 'approved' && resolveEffectivePermissions(state, record)?.read === 'all';
}

export function evaluateNativeResourceAccess(
    state: PersistedNativeResourceHubState,
    record: NativeResourceRecord,
    viewer: NativeViewerContext,
    precomputedGroupIds?: ReadonlySet<string>,
): { canRead: boolean; canDownload: boolean; restricted: boolean; effectivePermissions: ResourcePermissions | null } {
    // Enforce before creator/admin overrides and before search filtering, ranking or pagination.
    if (viewer.publicGroupOnly) {
        const canRead = isPublicGroupResource(state, record);
        return { canRead, canDownload: false, restricted: !canRead, effectivePermissions: null };
    }
    const isAdmin = isHubAdmin(viewer);
    const isCreator = record.createdBy === viewer.accountId;
    const isPrivileged = isAdmin || isCreator || viewer.isExecutive;

    // Pending/rejected resources awaiting Resource Hub admin review stay strictly creator + admin only.
    const reviewStatus: ResourceReviewStatus = record.reviewStatus ?? 'approved';
    if (reviewStatus !== 'approved') {
        if (!isAdmin && !isCreator) {
            return { canRead: false, canDownload: false, restricted: true, effectivePermissions: null };
        }
        const effective = resolveEffectivePermissions(state, record) ?? SYSTEM_DEFAULT_PERMISSIONS;
        return { canRead: true, canDownload: true, restricted: true, effectivePermissions: effective };
    }

    // Imported catalog records without reviewed permissions stay strictly admin-only until explicitly granted.
    if (record.source === 'catalog' && !record.permissions) {
        if (!isAdmin) {
            return { canRead: false, canDownload: false, restricted: true, effectivePermissions: null };
        }
        return { canRead: true, canDownload: true, restricted: true, effectivePermissions: SYSTEM_DEFAULT_PERMISSIONS };
    }

    const effective = resolveEffectivePermissions(state, record);
    if (!effective) {
        return { canRead: false, canDownload: false, restricted: true, effectivePermissions: null };
    }
    const restricted = effective.read !== 'all';
    if (isPrivileged) {
        return { canRead: true, canDownload: true, restricted, effectivePermissions: effective };
    }
    const groups = precomputedGroupIds ?? viewerGroupIds(state, viewer.accountId);
    const matches = (ids: readonly string[], gIds: readonly string[]): boolean =>
        ids.includes(viewer.accountId) || gIds.some((g) => groups.has(g));

    const canRead = effective.read === 'all'
        || (effective.read === 'selected' && matches(effective.readers, effective.readGroups));
    if (!canRead) {
        return { canRead: false, canDownload: false, restricted, effectivePermissions: effective };
    }
    const canDownload = effective.download === 'readers'
        || (effective.download === 'selected' && matches(effective.downloaders, effective.downloadGroups));
    return { canRead: true, canDownload, restricted, effectivePermissions: effective };
}

function buildTopicIdsByResource(topics: readonly NativeTopicRecord[]): Map<string, string[]> {
    const map = new Map<string, string[]>();
    for (const topic of topics) {
        for (const item of topic.items) {
            const list = map.get(item.resourceId);
            if (list) list.push(topic.id);
            else map.set(item.resourceId, [topic.id]);
        }
    }
    return map;
}

function presentResource(
    state: PersistedNativeResourceHubState,
    record: NativeResourceRecord,
    viewer: NativeViewerContext,
    opts: {
        groupIds: ReadonlySet<string>;
        favoriteSet: ReadonlySet<string>;
        execPinSet: ReadonlySet<string>;
        topicIdsByResource: ReadonlyMap<string, string[]>;
        memberNames?: Readonly<Record<string, string>>;
        includeDetailLists?: boolean;
    },
): ClientNativeResource | null {
    const access = evaluateNativeResourceAccess(state, record, viewer, opts.groupIds);
    if (!access.canRead) return null;

    const isAdmin = isHubAdmin(viewer);
    const isCreator = record.createdBy === viewer.accountId;
    const canEdit = isAdmin || isCreator;
    const canDelete = isAdmin || isCreator;
    const canExecutiveControl = isAdmin || viewer.isExecutive;

    const likesMap = state.likesByResource[record.id] ?? {};
    const likeEntries = Object.entries(likesMap);
    const viewsMap = state.viewsByResource[record.id] ?? {};
    const viewEntries = Object.entries(viewsMap);
    const myView = viewsMap[viewer.accountId];
    const resolveName = (uid: string) => opts.memberNames?.[uid] || uid.slice(0, 8);
    const isIsolatedApp = record.kind === 'hosted_bundle' || record.kind === 'internal_app';
    const appDirectUrl = isIsolatedApp ? resolveAppsDirectUrl(record.id) : undefined;
    const isDownloadableAsset = (record.kind === 'hosted_html' && Boolean(record.assetFile))
        || (record.kind === 'hosted_bundle' && Boolean(record.bundleId));
    const displayUrl = record.kind === 'hosted_html'
        ? `/resources/${encodeURIComponent(record.id)}`
        : isIsolatedApp
            ? (appDirectUrl ?? `/resources/${encodeURIComponent(record.id)}`)
            : record.url;
    const commentCount = (state.commentsByResource?.[record.id] ?? []).length;

    const out: ClientNativeResource = {
        id: record.id,
        kind: record.kind,
        name: record.name,
        project: record.project,
        type: record.type,
        description: record.description,
        ...(record.background ? { background: record.background } : {}),
        ...(record.conclusion ? { conclusion: record.conclusion } : {}),
        ...(record.provenance ? { provenance: record.provenance } : {}),
        ...(record.sentAt ? { sentAt: record.sentAt } : {}),
        ownerName: record.ownerName || record.createdByName,
        audiences: [...record.audiences],
        url: displayUrl,
        ...(record.repoUrl ? { repoUrl: record.repoUrl } : {}),
        ...(record.kind === 'internal_app' && canEdit ? { upstreamUrl: record.url } : {}),
        ...(isIsolatedApp ? { appLaunchPath: `/v1/lmc/resource-hub/resources/${encodeURIComponent(record.id)}/app-ticket` } : {}),
        ...(appDirectUrl ? { appDirectUrl } : {}),
        ...(record.hosted ? { previewPath: `/v1/lmc/resource-hub/resources/${encodeURIComponent(record.id)}/preview` } : {}),
        ...(isDownloadableAsset && access.canDownload
            ? { downloadPath: `/v1/lmc/resource-hub/resources/${encodeURIComponent(record.id)}/download` }
            : {}),
        hosted: record.hosted,
        ...(record.bundleEntry ? { bundleEntry: record.bundleEntry } : {}),
        ...(record.bundleFileCount !== undefined ? { bundleFileCount: record.bundleFileCount } : {}),
        ...(record.filename ? { filename: record.filename } : {}),
        ...(record.sha256 ? { sha256: record.sha256 } : {}),
        ...(record.size !== undefined ? { size: record.size } : {}),
        commentCount,
        ...(record.entryAnchor ? { entryAnchor: record.entryAnchor } : {}),
        ...(record.accountRequired !== undefined ? { accountRequired: record.accountRequired } : {}),
        ...(record.lanOnly !== undefined ? { lanOnly: record.lanOnly } : {}),
        source: record.source,
        createdBy: record.createdBy,
        createdByName: record.createdByName || resolveName(record.createdBy),
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        editRevision: record.editRevision,
        versionNumber: effectiveVersionNumber(record),
        versionLabel: effectiveVersionLabel(record),
        ...(record.changeNote ? { changeNote: record.changeNote } : {}),
        archived: record.archived,
        ...(record.archived && record.archivedAt ? { archivedAt: record.archivedAt } : {}),
        ...(record.archived && canEdit && record.archivedByName ? { archivedByName: record.archivedByName } : {}),
        submittedToExecutive: record.submittedToExecutive,
        ...(record.submittedToExecutive && record.submittedToExecutiveAt
            ? { submittedToExecutiveAt: record.submittedToExecutiveAt }
            : {}),
        ...(record.submittedToExecutive && record.submittedToExecutiveByName
            ? { submittedToExecutiveByName: record.submittedToExecutiveByName }
            : {}),
        pinnedGlobally: record.pinnedGlobally,
        ...(record.pinnedGlobally && record.pinnedGloballyAt ? { pinnedGloballyAt: record.pinnedGloballyAt } : {}),
        reviewStatus: record.reviewStatus ?? 'approved',
        ...(record.reviewRequestedAt ? { reviewRequestedAt: record.reviewRequestedAt } : {}),
        ...(record.reviewNote ? { reviewNote: record.reviewNote } : {}),
        ...(record.reviewedAt ? { reviewedAt: record.reviewedAt } : {}),
        ...(record.reviewedByName ? { reviewedByName: record.reviewedByName } : {}),
        restricted: access.restricted,
        canDownload: access.canDownload,
        canEdit,
        canDelete,
        canExecutiveControl,
        favorite: opts.favoriteSet.has(record.id),
        executivePinned: opts.execPinSet.has(record.id),
        likedByMe: Object.prototype.hasOwnProperty.call(likesMap, viewer.accountId),
        likeCount: likeEntries.length,
        readByMe: Boolean(myView),
        lastReadAt: myView?.lastReadAt ?? null,
        myOpenCount: myView?.openCount ?? 0,
        viewCount: viewEntries.length,
        revisionCount: visibleRevisionsForViewer(record, viewer).length,
        topicIds: [...(opts.topicIdsByResource.get(record.id) ?? [])],
    };

    if (canEdit && access.effectivePermissions) {
        out.inheritPermissions = record.inheritPermissions;
        out.permissions = clonePermissions(access.effectivePermissions);
        const memberIds = [...new Set([...access.effectivePermissions.readers, ...access.effectivePermissions.downloaders])];
        out.sharedMembers = memberIds.map((id) => ({ id, displayName: resolveName(id) }));
    }

    if (opts.includeDetailLists) {
        out.likers = likeEntries
            .map(([id, likedAt]) => ({ id, displayName: resolveName(id), likedAt }))
            .sort((a, b) => b.likedAt - a.likedAt);
        if (canEdit || canExecutiveControl) {
            out.readers = viewEntries
                .map(([id, receipt]) => ({
                    id,
                    displayName: resolveName(id),
                    lastReadAt: receipt.lastReadAt,
                    openCount: receipt.openCount,
                }))
                .sort((a, b) => b.lastReadAt - a.lastReadAt);
        }
    }

    return out;
}

function presentTopicsForViewer(
    state: PersistedNativeResourceHubState,
    viewer: NativeViewerContext,
    visibleResourceIds: ReadonlySet<string>,
): ClientNativeTopic[] {
    const isAdmin = isHubAdmin(viewer);
    const subscribedSet = new Set(state.subscribedTopicsByAccount[viewer.accountId] ?? []);
    const out: ClientNativeTopic[] = [];
    for (const topic of state.topics) {
        const canManage = isAdmin || topic.createdBy === viewer.accountId;
        const visibleItems = topic.items
            .filter((item) => visibleResourceIds.has(item.resourceId))
            .sort((a, b) => {
                const dayCmp = (a.day || '').localeCompare(b.day || '');
                if (dayCmp !== 0) return dayCmp;
                return a.addedAt - b.addedAt;
            })
            .map((item) => ({
                ...item,
                canRemove: canManage || item.addedBy === viewer.accountId,
            }));
        // Never leak existence of a topic when the viewer cannot see any of its items (unless creator/admin).
        if (visibleItems.length === 0 && !canManage) continue;
        const leadVisible = topic.leadResourceId && visibleResourceIds.has(topic.leadResourceId)
            ? topic.leadResourceId
            : undefined;
        let inferredProject = topic.project?.trim() || undefined;
        if (!inferredProject && visibleItems.length > 0) {
            const itemProjects = new Set<string>();
            for (const vi of visibleItems) {
                const res = state.resources.find((r) => r.id === vi.resourceId);
                if (res?.project?.trim()) itemProjects.add(res.project.trim());
            }
            if (itemProjects.size === 1) {
                inferredProject = [...itemProjects][0];
            }
        }
        out.push({
            id: topic.id,
            name: topic.name,
            ...(inferredProject ? { project: inferredProject } : {}),
            note: topic.note,
            ...(leadVisible ? { leadResourceId: leadVisible } : {}),
            items: visibleItems,
            createdBy: topic.createdBy,
            createdByName: topic.createdByName,
            createdAt: topic.createdAt,
            updatedAt: topic.updatedAt,
            canManage,
            subscribed: subscribedSet.has(topic.id),
        });
    }
    const savedOrder = state.topicOrderByAccount[viewer.accountId];
    if (savedOrder && savedOrder.length > 0) {
        const orderRank = new Map(savedOrder.map((id, idx) => [id, idx]));
        return out.sort((a, b) => {
            const ra = orderRank.get(a.id);
            const rb = orderRank.get(b.id);
            if (ra !== undefined && rb !== undefined) return ra - rb;
            if (ra !== undefined) return -1;
            if (rb !== undefined) return 1;
            return b.updatedAt - a.updatedAt;
        });
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

function visibleRevisionsForViewer(
    record: NativeResourceRecord,
    viewer: NativeViewerContext,
): NativeResourceRevision[] {
    if (viewer.publicGroupOnly) return [];
    const list = record.revisions ?? [];
    if (isHubAdmin(viewer) || record.createdBy === viewer.accountId) {
        return list;
    }
    return list.filter((rev) => rev.restricted !== true);
}

function effectiveVersionNumber(record: Pick<NativeResourceRecord, 'versionNumber' | 'revisions'>): number {
    if (typeof record.versionNumber === 'number' && Number.isInteger(record.versionNumber) && record.versionNumber >= 1) {
        return record.versionNumber;
    }
    return (record.revisions?.length ?? 0) + 1;
}

function effectiveVersionLabel(record: Pick<NativeResourceRecord, 'versionNumber' | 'versionLabel' | 'revisions'>): string {
    const clean = record.versionLabel?.trim();
    return clean ? clean.slice(0, 32) : `V${effectiveVersionNumber(record)}`;
}

function presentRevisionForClient(
    resourceId: string,
    rev: NativeResourceRevision,
    fallbackVersionNumber: number,
    canDownload: boolean,
    opts?: { redactUrl?: boolean },
): ClientNativeResourceRevision {
    const versionNumber = rev.versionNumber ?? Math.max(1, fallbackVersionNumber);
    const versionLabel = rev.versionLabel?.trim() || `V${versionNumber}`;
    const hasAsset = Boolean(rev.hosted && rev.assetFile && existsNativeHtmlAsset(rev.assetFile));
    const hasBundle = Boolean(rev.bundleId && existsNativeBundle(rev.bundleId));
    const { assetFile: _omitAssetFile, bundleId: _omitBundleId, ...safeRev } = rev;
    return {
        ...safeRev,
        ...(opts?.redactUrl ? { url: '' } : {}),
        audiences: [...rev.audiences],
        versionNumber,
        versionLabel,
        hasAsset,
        ...(hasBundle ? { hasBundle: true } : {}),
        ...(hasAsset ? { previewPath: `/v1/lmc/resource-hub/resources/${encodeURIComponent(resourceId)}/revisions/${encodeURIComponent(rev.revision)}/preview` } : {}),
        ...((hasAsset || hasBundle) && canDownload
            ? { downloadPath: `/v1/lmc/resource-hub/resources/${encodeURIComponent(resourceId)}/revisions/${encodeURIComponent(rev.revision)}/download` }
            : {}),
    };
}

function snapshotResourceRevision(
    state: PersistedNativeResourceHubState,
    record: NativeResourceRecord,
    memberNames?: Readonly<Record<string, string>>,
): NativeResourceRevision {
    const savedByName = (memberNames?.[record.updatedBy]
        || (record.updatedBy === record.createdBy ? record.createdByName : '')
        || record.ownerName
        || record.updatedBy.slice(0, 8)).slice(0, 80);
    const effective = resolveEffectivePermissions(state, record);
    const restricted = !effective || effective.read !== 'all' || (record.reviewStatus ?? 'approved') !== 'approved';
    const verNum = effectiveVersionNumber(record);
    return {
        revision: record.editRevision,
        versionNumber: verNum,
        versionLabel: effectiveVersionLabel(record),
        ...(record.changeNote ? { changeNote: record.changeNote } : {}),
        savedAt: record.updatedAt,
        savedBy: record.updatedBy,
        savedByName,
        name: record.name,
        project: record.project,
        type: record.type,
        description: record.description,
        ...(record.background ? { background: record.background } : {}),
        ...(record.conclusion ? { conclusion: record.conclusion } : {}),
        ...(record.provenance ? { provenance: record.provenance } : {}),
        ownerName: record.ownerName || record.createdByName,
        audiences: [...record.audiences],
        url: record.kind === 'hosted_html' || record.kind === 'hosted_bundle' ? '' : record.url,
        ...(record.repoUrl ? { repoUrl: record.repoUrl } : {}),
        ...(record.hosted ? { hosted: true } : {}),
        ...(record.hosted && record.assetFile ? { assetFile: record.assetFile } : {}),
        ...(record.kind === 'hosted_bundle' && record.bundleId ? { bundleId: record.bundleId } : {}),
        ...(record.bundleEntry ? { bundleEntry: record.bundleEntry } : {}),
        ...(record.bundleFileCount !== undefined ? { bundleFileCount: record.bundleFileCount } : {}),
        ...(record.filename ? { filename: record.filename } : {}),
        ...(record.sha256 ? { sha256: record.sha256 } : {}),
        ...(record.size !== undefined ? { size: record.size } : {}),
        ...(restricted ? { restricted: true } : {}),
    };
}

function hasSubstantiveContentDiff(a: NativeResourceRecord, b: NativeResourceRecord): boolean {
    if (
        a.name !== b.name
        || a.project !== b.project
        || a.type !== b.type
        || a.description !== b.description
        || (a.background ?? '') !== (b.background ?? '')
        || (a.conclusion ?? '') !== (b.conclusion ?? '')
        || (a.provenance ?? '') !== (b.provenance ?? '')
        || a.ownerName !== b.ownerName
        || a.url !== b.url
        || (a.repoUrl ?? '') !== (b.repoUrl ?? '')
        || (a.assetFile ?? '') !== (b.assetFile ?? '')
        || (a.bundleId ?? '') !== (b.bundleId ?? '')
        || (a.bundleEntry ?? '') !== (b.bundleEntry ?? '')
        || (a.bundleFileCount ?? 0) !== (b.bundleFileCount ?? 0)
        || (a.filename ?? '') !== (b.filename ?? '')
        || (a.sha256 ?? '') !== (b.sha256 ?? '')
        || (a.size ?? 0) !== (b.size ?? 0)
    ) {
        return true;
    }
    if (a.audiences.length !== b.audiences.length) return true;
    return a.audiences.some((val, idx) => val !== b.audiences[idx]);
}

function matchesQuery(q: string, fields: ReadonlyArray<string | undefined>): boolean {
    const trimmed = q.trim().toLowerCase();
    if (!trimmed) return true;
    const tokens = trimmed.split(/\s+/).filter(Boolean);
    const haystack = fields.filter(Boolean).join('\n').toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
}

function cleanupUnreferencedAsset(state: PersistedNativeResourceHubState, assetFile: string | undefined): void {
    if (!assetFile) return;
    const stillUsed = state.resources.some(
        (r) => r.assetFile === assetFile || (r.revisions ?? []).some((rev) => rev.assetFile === assetFile),
    );
    if (!stillUsed) {
        unlinkNativeHtmlAsset(assetFile);
    }
}

function cleanupUnreferencedBundle(state: PersistedNativeResourceHubState, bundleId: string | undefined): void {
    if (!bundleId) return;
    const stillUsed = state.resources.some(
        (r) => r.bundleId === bundleId || (r.revisions ?? []).some((rev) => rev.bundleId === bundleId),
    );
    if (!stillUsed) {
        unlinkNativeBundle(bundleId);
    }
}

function assertValidResourceRecord(record: NativeResourceRecord): NativeResourceRecord {
    const parsed = NativeResourceRecordSchema.safeParse(record);
    if (!parsed.success) {
        throw new AccessError(400, 'invalid_resource_record', '资源字段超长或格式无效，请精简后重试');
    }
    return parsed.data;
}

export const nativeResourceHubStore = {
    resetCacheForTests(): void {
        cache = null;
        batchGroupAccessUndoStore.clear();
    },

    assertReadable(): void {
        readState();
    },

    findResourceIdByAppSubdomain(subdomain: string, computeSubdomain: (resourceId: string) => string): string | null {
        const clean = subdomain.trim().toLowerCase();
        if (!clean) return null;
        const state = readState();
        for (const rec of state.resources) {
            if (rec.kind !== 'hosted_bundle' && rec.kind !== 'internal_app') continue;
            if (computeSubdomain(rec.id) === clean) {
                return rec.id;
            }
        }
        return null;
    },

    cleanupAssetIfUnreferenced(assetFile: string): void {
        try {
            const state = readState();
            cleanupUnreferencedAsset(state, assetFile);
        } catch {
            // Do not delete on unreadable store
        }
    },

    cleanupBundleIfUnreferenced(bundleId: string): void {
        try {
            const state = readState();
            cleanupUnreferencedBundle(state, bundleId);
        } catch {
            // Do not delete on unreadable store
        }
    },

    getTaxonomy(): { projects: string[]; types: string[] } {
        const state = readState();
        return {
            projects: [...state.settings.projects],
            types: [...state.settings.types],
        };
    },

    updateTaxonomy(input: { projects: string[]; types: string[] }): { projects: string[]; types: string[] } {
        const { result } = commitState((draft) => {
            const projects = normalizeStringList(input.projects, 48, 40, []);
            const types = normalizeStringList(input.types, 32, 40, []);
            if (projects.length === 0 || types.length === 0) {
                throw new AccessError(400, 'invalid_taxonomy', '项目与类型列表均不可为空');
            }
            draft.settings.projects = projects;
            draft.settings.types = types;
            return { projects: [...projects], types: [...types] };
        });
        return result;
    },

    listAccessGroups(includeMembers: boolean): Array<{ id: string; name: string; memberCount: number; memberIds?: string[]; updatedAt: number }> {
        const state = readState();
        return state.settings.accessGroups.map((g) => ({
            id: g.id,
            name: g.name,
            memberCount: g.memberIds.length,
            ...(includeMembers ? { memberIds: [...g.memberIds] } : {}),
            updatedAt: g.updatedAt,
        }));
    },

    upsertAccessGroup(
        input: { id?: string; name: string; memberIds: string[] },
        nowMs: number,
    ): NativeAccessGroup {
        const { result } = commitState((draft) => {
            const name = input.name.trim().slice(0, 60);
            if (!name) throw new AccessError(400, 'invalid_group_name', '权限组名称不能为空');
            const memberIds = [...new Set(input.memberIds.map((s) => s.trim()).filter(Boolean))].slice(0, 500);
            const existingIdx = input.id
                ? draft.settings.accessGroups.findIndex((g) => g.id === input.id)
                : -1;
            if (input.id && existingIdx < 0) {
                throw new AccessError(404, 'group_not_found', '找不到要修改的权限组');
            }
            const dupName = draft.settings.accessGroups.find((g, idx) => g.name === name && idx !== existingIdx);
            if (dupName) {
                throw new AccessError(409, 'duplicate_group_name', '已存在同名权限组，如需修改请传权限组编号');
            }
            if (existingIdx >= 0) {
                const updated: NativeAccessGroup = {
                    ...draft.settings.accessGroups[existingIdx],
                    name,
                    memberIds,
                    updatedAt: nowMs,
                };
                draft.settings.accessGroups[existingIdx] = updated;
                return updated;
            }
            if (draft.settings.accessGroups.length >= NATIVE_MAX_GROUPS) {
                throw new AccessError(400, 'groups_limit_reached', '权限组数量已达上限');
            }
            const created: NativeAccessGroup = {
                id: makeNativeGroupId(),
                name,
                memberIds,
                updatedAt: nowMs,
            };
            draft.settings.accessGroups.push(created);
            return created;
        });
        return result;
    },

    deleteAccessGroup(groupId: string): boolean {
        const { result } = commitState((draft) => {
            const target = draft.settings.accessGroups.find((g) => g.id === groupId);
            if (!target) return false;
            draft.settings.accessGroups = draft.settings.accessGroups.filter((g) => g.id !== groupId);
            const removeRefs = (p: ResourcePermissions | undefined): void => {
                if (!p) return;
                p.readGroups = p.readGroups.filter((g) => g !== target.id && g !== target.name);
                p.downloadGroups = p.downloadGroups.filter((g) => g !== target.id && g !== target.name);
                if (p.read === 'selected' && p.readers.length === 0 && p.readGroups.length === 0) {
                    p.read = 'private';
                    p.download = 'private';
                    p.downloaders = [];
                    p.downloadGroups = [];
                } else if (p.download === 'selected' && p.downloaders.length === 0 && p.downloadGroups.length === 0) {
                    p.download = 'private';
                }
            };
            for (const pol of draft.settings.defaultPolicies) removeRefs(pol.permissions);
            for (const rec of draft.resources) removeRefs(rec.permissions);
            return true;
        });
        return result;
    },

    listDefaultPolicies(): NativeDefaultPolicy[] {
        const state = readState();
        return state.settings.defaultPolicies.map((p) => ({
            ...p,
            permissions: clonePermissions(p.permissions),
        }));
    },

    upsertDefaultPolicy(
        input: { id?: string; project?: string; type?: string; permissions: unknown },
        actorId: string,
        nowMs: number,
        activeMemberIds?: ReadonlySet<string>,
    ): NativeDefaultPolicy {
        const { result } = commitState((draft) => {
            const project = input.project?.trim() || undefined;
            const type = input.type?.trim() || undefined;
            if (!project && !type) {
                throw new AccessError(400, 'invalid_default_policy', '默认权限至少需指定一个项目或类型');
            }
            const existingIdx = input.id
                ? draft.settings.defaultPolicies.findIndex((p) => p.id === input.id)
                : draft.settings.defaultPolicies.findIndex((p) => p.project === project && p.type === type);
            const prev = existingIdx >= 0 ? draft.settings.defaultPolicies[existingIdx] : undefined;
            const permissions = validateResourcePermissions(
                input.permissions,
                draft.settings.accessGroups,
                activeMemberIds,
                prev?.permissions,
            );
            const conflict = draft.settings.defaultPolicies.find(
                (p, idx) => idx !== existingIdx && p.project === project && p.type === type,
            );
            if (conflict) {
                throw new AccessError(409, 'duplicate_default_policy', '相同项目与类型组合的默认规则已存在');
            }
            const entry: NativeDefaultPolicy = {
                id: prev?.id ?? (input.id && NATIVE_ID_RE.test(input.id) ? input.id : makeNativePolicyId()),
                ...(project ? { project } : {}),
                ...(type ? { type } : {}),
                permissions,
                updatedAt: nowMs,
                updatedBy: actorId,
            };
            if (existingIdx >= 0) {
                const prevPolicy = draft.settings.defaultPolicies[existingIdx];
                const scopeChanged = prevPolicy.project !== entry.project || prevPolicy.type !== entry.type;
                const prevRestrictive = prevPolicy.permissions.read !== 'all' || prevPolicy.permissions.download !== 'readers';
                const affectedBefore = scopeChanged && prevRestrictive
                    ? draft.resources.filter((rec) => rec.inheritPermissions && resolveMatchedDefaultPolicy(draft, rec)?.id === prevPolicy.id)
                    : [];
                draft.settings.defaultPolicies[existingIdx] = entry;
                for (const rec of affectedBefore) {
                    // Snapshot whenever the winning policy after retargeting is no longer this policy (covers precedence shadow too).
                    if (resolveMatchedDefaultPolicy(draft, rec)?.id !== entry.id) {
                        rec.inheritPermissions = false;
                        rec.permissions = clonePermissions(prevPolicy.permissions);
                    }
                }
            } else {
                if (draft.settings.defaultPolicies.length >= NATIVE_MAX_DEFAULT_POLICIES) {
                    throw new AccessError(400, 'default_policies_limit', '默认权限规则数量已达上限');
                }
                draft.settings.defaultPolicies.push(entry);
            }
            return { ...entry, permissions: clonePermissions(entry.permissions) };
        });
        return result;
    },

    /**
     * Deletes a default policy fail-closed: any resource currently inheriting a restrictive
     * policy snapshots that policy as explicit permissions so deletion never silently widens access.
     */
    deleteDefaultPolicy(policyId: string): boolean {
        const { result } = commitState((draft) => {
            const target = draft.settings.defaultPolicies.find((p) => p.id === policyId);
            if (!target) return false;
            const isRestrictive = target.permissions.read !== 'all' || target.permissions.download !== 'readers';
            if (isRestrictive) {
                for (const rec of draft.resources) {
                    if (rec.inheritPermissions && resolveMatchedDefaultPolicy(draft, rec)?.id === policyId) {
                        rec.inheritPermissions = false;
                        rec.permissions = clonePermissions(target.permissions);
                    }
                }
            }
            draft.settings.defaultPolicies = draft.settings.defaultPolicies.filter((p) => p.id !== policyId);
            return true;
        });
        return result;
    },

    getLibraryForViewer(
        viewer: NativeViewerContext,
        opts?: { includeArchived?: boolean; memberNames?: Readonly<Record<string, string>> },
    ): {
        projects: string[];
        types: string[];
        resources: ClientNativeResource[];
        topics: ClientNativeTopic[];
        favorites: string[];
        following: string[];
        subscribedTopics: string[];
        executivePins: string[];
        pendingApprovalCount: number;
        accessGroups: Array<{ id: string; name: string; memberCount: number; memberIds?: string[]; updatedAt: number }>;
        defaultPolicies?: NativeDefaultPolicy[];
    } {
        const state = readState();
        const groupIds = viewerGroupIds(state, viewer.accountId);
        const rawFavs = state.favoritesByAccount[viewer.accountId] ?? [];
        const rawPins = state.executivePinsByAccount[viewer.accountId] ?? [];
        const favoriteSet = new Set(rawFavs);
        const execPinSet = new Set(rawPins);
        const topicIdsByResource = buildTopicIdsByResource(state.topics);

        const allVisible: ClientNativeResource[] = [];
        const visibleIds = new Set<string>();
        const visibleNonArchivedIds = new Set<string>();

        for (const rec of state.resources) {
            const presented = presentResource(state, rec, viewer, {
                groupIds,
                favoriteSet,
                execPinSet,
                topicIdsByResource,
                memberNames: opts?.memberNames,
            });
            if (!presented) continue;
            visibleIds.add(presented.id);
            if (!presented.archived) visibleNonArchivedIds.add(presented.id);
            if (opts?.includeArchived || !presented.archived) {
                allVisible.push(presented);
            }
        }

        allVisible.sort((a, b) => {
            if (a.pinnedGlobally !== b.pinnedGlobally) return a.pinnedGlobally ? -1 : 1;
            return b.updatedAt - a.updatedAt;
        });

        const topics = presentTopicsForViewer(state, viewer, visibleIds);
        const visibleTopicIds = new Set(topics.map((t) => t.id));
        const rawSubscribed = state.subscribedTopicsByAccount[viewer.accountId] ?? [];
        const isAdmin = isHubAdmin(viewer);
        // Count only this viewer's OWN pending confirmations so owners self-approve their AI submissions
        // without flooding Resource Hub admins with every colleague's drafts.
        const pendingApprovalCount = allVisible.filter(
            (r) => !r.archived && r.reviewStatus === 'pending' && r.createdBy === viewer.accountId,
        ).length;
        return {
            projects: [...state.settings.projects],
            types: [...state.settings.types],
            resources: allVisible,
            topics,
            favorites: rawFavs.filter((id) => visibleIds.has(id)),
            following: [...(state.followedAudiencesByAccount[viewer.accountId] ?? [])],
            subscribedTopics: rawSubscribed.filter((id) => visibleTopicIds.has(id)),
            executivePins: viewer.isExecutive ? rawPins.filter((id) => visibleNonArchivedIds.has(id)) : [],
            pendingApprovalCount,
            accessGroups: this.listAccessGroups(isAdmin),
            ...(isAdmin ? { defaultPolicies: this.listDefaultPolicies() } : {}),
        };
    },

    getResourceRevisionsForViewer(
        id: string,
        viewer: NativeViewerContext,
        opts?: { memberNames?: Readonly<Record<string, string>> },
    ): {
        resourceId: string;
        name: string;
        current: ClientNativeResourceRevision;
        revisions: ClientNativeResourceRevision[];
    } | null {
        const state = readState();
        const record = state.resources.find((r) => r.id === id);
        if (!record) return null;
        const groupIds = viewerGroupIds(state, viewer.accountId);
        const access = evaluateNativeResourceAccess(state, record, viewer, groupIds);
        if (!access.canRead) {
            return null;
        }
        const curNum = effectiveVersionNumber(record);
        const visibleRevs = visibleRevisionsForViewer(record, viewer);
        const canEdit = isHubAdmin(viewer) || record.createdBy === viewer.accountId;
        const redactUrl = record.kind === 'internal_app' && !canEdit;
        return {
            resourceId: record.id,
            name: record.name,
            current: presentRevisionForClient(record.id, snapshotResourceRevision(state, record, opts?.memberNames), curNum, access.canDownload, { redactUrl }),
            revisions: visibleRevs.map((rev, idx) =>
                presentRevisionForClient(record.id, rev, Math.max(1, curNum - idx - 1), access.canDownload, { redactUrl }),
            ),
        };
    },

    getResourceRevisionAssetForViewer(
        id: string,
        revision: string,
        viewer: NativeViewerContext,
    ): {
        record: NativeResourceRecord;
        revision: NativeResourceRevision;
        assetFile?: string;
        bundleId?: string;
        filename?: string;
        canDownload: boolean;
    } | null {
        const cleanRev = revision.trim();
        if (!cleanRev) return null;
        const state = readState();
        const record = state.resources.find((r) => r.id === id);
        if (!record) return null;
        const groupIds = viewerGroupIds(state, viewer.accountId);
        const access = evaluateNativeResourceAccess(state, record, viewer, groupIds);
        if (!access.canRead) return null;
        if (record.editRevision === cleanRev) {
            if (record.hosted && record.assetFile) {
                return {
                    record,
                    revision: snapshotResourceRevision(state, record),
                    assetFile: record.assetFile,
                    filename: record.filename,
                    canDownload: access.canDownload,
                };
            }
            if (record.kind === 'hosted_bundle' && record.bundleId) {
                return {
                    record,
                    revision: snapshotResourceRevision(state, record),
                    bundleId: record.bundleId,
                    filename: record.filename,
                    canDownload: access.canDownload,
                };
            }
            return null;
        }
        const matched = visibleRevisionsForViewer(record, viewer).find((rev) => rev.revision === cleanRev);
        if (!matched) return null;
        if (matched.hosted && matched.assetFile) {
            return {
                record,
                revision: matched,
                assetFile: matched.assetFile,
                filename: matched.filename ?? record.filename,
                canDownload: access.canDownload,
            };
        }
        if (matched.bundleId) {
            return {
                record,
                revision: matched,
                bundleId: matched.bundleId,
                filename: matched.filename ?? record.filename,
                canDownload: access.canDownload,
            };
        }
        return null;
    },

    restoreResourceRevision(
        id: string,
        revision: string,
        actor: NativeViewerContext & { displayName: string },
        nowMs: number,
        opts?: { memberNames?: Readonly<Record<string, string>>; expectedRevision?: string },
    ): ClientNativeResource {
        const cleanRev = revision.trim();
        if (!cleanRev) {
            throw new AccessError(400, 'invalid_revision', '请指定要恢复的历史版本');
        }
        const { result: cleanup, state: committed } = commitState((draft) => {
            const idx = draft.resources.findIndex((r) => r.id === id);
            if (idx < 0) {
                throw new AccessError(404, 'resource_not_found', '找不到该资源或暂无权限');
            }
            const current = draft.resources[idx];
            const canEdit = isHubAdmin(actor) || current.createdBy === actor.accountId;
            if (!canEdit) {
                throw new AccessError(403, 'resource_edit_forbidden', '仅发布者或资源中心管理员可恢复历史版本');
            }
            if (opts?.expectedRevision && current.editRevision !== opts.expectedRevision.trim()) {
                throw new AccessError(409, 'revision_conflict', '线上版本已发生变化，请刷新后再确认恢复操作', {
                    liveRevision: current.editRevision,
                    expectedRevision: opts.expectedRevision.trim(),
                });
            }
            const target = (current.revisions ?? []).find((rev) => rev.revision === cleanRev);
            if (!target) {
                throw new AccessError(404, 'revision_not_found', '找不到指定的历史版本');
            }
            if (current.hosted) {
                if (!target.assetFile || !existsNativeHtmlAsset(target.assetFile)) {
                    throw new AccessError(409, 'revision_asset_missing', '该历史版本的 HTML 正文文件未归档，仅支持查看元信息对比');
                }
            }
            if (current.kind === 'hosted_bundle') {
                if (!target.bundleId || !existsNativeBundle(target.bundleId)) {
                    throw new AccessError(409, 'revision_asset_missing', '该历史版本的静态项目包文件未归档，仅支持查看元信息对比');
                }
            }
            const prevSnapshot = snapshotResourceRevision(draft, current, opts?.memberNames);
            const nextVersionNum = effectiveVersionNumber(current) + 1;
            const targetLabel = target.versionLabel?.trim() || (target.versionNumber ? `V${target.versionNumber}` : cleanRev.slice(0, 8));
            const allRevs = [prevSnapshot, ...(current.revisions ?? [])];
            const keptRevs = allRevs.slice(0, NATIVE_MAX_REVISIONS_PER_RESOURCE);
            const evictedAssets = allRevs
                .slice(NATIVE_MAX_REVISIONS_PER_RESOURCE)
                .map((rev) => rev.assetFile)
                .filter((f): f is string => Boolean(f));
            const evictedBundles = allRevs
                .slice(NATIVE_MAX_REVISIONS_PER_RESOURCE)
                .map((rev) => rev.bundleId)
                .filter((b): b is string => Boolean(b));

            const restoredCandidate: NativeResourceRecord = {
                ...current,
                name: target.name,
                project: target.project,
                type: target.type,
                description: target.description,
                ownerName: target.ownerName || current.ownerName,
                audiences: normalizeAudienceList(target.audiences, 12, 40),
                url: (current.hosted || current.kind === 'hosted_bundle') ? current.url : (target.url || current.url),
                ...(current.hosted && target.assetFile ? {
                    assetFile: target.assetFile,
                    filename: target.filename ?? current.filename,
                    sha256: target.sha256 ?? current.sha256,
                    size: target.size ?? current.size,
                } : {}),
                ...(current.kind === 'hosted_bundle' && target.bundleId ? {
                    bundleId: target.bundleId,
                    bundleEntry: target.bundleEntry ?? current.bundleEntry,
                    bundleFileCount: target.bundleFileCount ?? current.bundleFileCount,
                    filename: target.filename ?? current.filename,
                    sha256: target.sha256 ?? current.sha256,
                    size: target.size ?? current.size,
                } : {}),
                updatedAt: nowMs,
                updatedBy: actor.accountId,
                editRevision: makeNativeRevision(nowMs),
                versionNumber: nextVersionNum,
                versionLabel: `V${nextVersionNum}`,
                changeNote: `恢复自 ${targetLabel}`.slice(0, 240),
                revisions: keptRevs,
            };
            if (target.repoUrl) restoredCandidate.repoUrl = target.repoUrl;
            else delete restoredCandidate.repoUrl;
            // Fail-closed: evaluate effective visibility AFTER restoring target project/type/metadata,
            // because inherited default policies can change visibility when restoring across projects/types.
            const restoredEffective = resolveEffectivePermissions(draft, restoredCandidate);
            const requireConfirm = target.restricted === true && restoredEffective?.read !== 'private';
            if (requireConfirm) {
                restoredCandidate.reviewStatus = 'pending';
                restoredCandidate.reviewRequestedAt = nowMs;
                delete restoredCandidate.reviewNote;
                delete restoredCandidate.reviewedAt;
                delete restoredCandidate.reviewedBy;
                delete restoredCandidate.reviewedByName;
            }
            if (target.background) restoredCandidate.background = target.background;
            else delete restoredCandidate.background;
            if (target.conclusion) restoredCandidate.conclusion = target.conclusion;
            else delete restoredCandidate.conclusion;
            if (target.provenance) restoredCandidate.provenance = target.provenance;
            else delete restoredCandidate.provenance;

            draft.resources[idx] = assertValidResourceRecord(restoredCandidate);
            return { evictedAssets, evictedBundles };
        });
        for (const asset of cleanup.evictedAssets) {
            cleanupUnreferencedAsset(committed, asset);
        }
        for (const b of cleanup.evictedBundles) {
            cleanupUnreferencedBundle(committed, b);
        }
        return this.getResourceForViewer(id, actor, { memberNames: opts?.memberNames, includeDetailLists: true })!.client;
    },

    getResourceForViewer(
        id: string,
        viewer: NativeViewerContext,
        opts?: { memberNames?: Readonly<Record<string, string>>; includeDetailLists?: boolean },
    ): { record: NativeResourceRecord; client: ClientNativeResource } | null {
        const state = readState();
        const record = state.resources.find((r) => r.id === id);
        if (!record) return null;
        const groupIds = viewerGroupIds(state, viewer.accountId);
        const favoriteSet = new Set(state.favoritesByAccount[viewer.accountId] ?? []);
        const execPinSet = new Set(state.executivePinsByAccount[viewer.accountId] ?? []);
        const topicIdsByResource = buildTopicIdsByResource(state.topics);
        const client = presentResource(state, record, viewer, {
            groupIds,
            favoriteSet,
            execPinSet,
            topicIdsByResource,
            memberNames: opts?.memberNames,
            includeDetailLists: opts?.includeDetailLists,
        });
        if (!client) return null;
        return { record, client };
    },

    isPublicGroupResource(id: string): boolean {
        const state = readState();
        const record = state.resources.find(r => r.id === id);
        return !!record && isPublicGroupResource(state, record);
    },

    findRawResourceById(id: string): NativeResourceRecord | null {
        const state = readState();
        return state.resources.find((r) => r.id === id) ?? null;
    },

    searchResourcesForViewer(
        viewer: NativeViewerContext,
        opts: { q?: string; project?: string; type?: string; limit?: number; includeArchived?: boolean; memberNames?: Readonly<Record<string, string>> },
    ): ClientNativeResource[] {
        const lib = this.getLibraryForViewer(viewer, {
            includeArchived: opts.includeArchived,
            memberNames: opts.memberNames,
        });
        const q = opts.q?.trim() ?? '';
        const project = opts.project?.trim() ?? '';
        const type = opts.type?.trim() ?? '';
        const limit = Math.max(1, Math.min(100, opts.limit ?? 20));
        return lib.resources
            .filter((r) => (!project || r.project === project) && (!type || r.type === type))
            .filter((r) => matchesQuery(q, [
                r.name,
                r.project,
                r.type,
                r.description,
                r.background,
                r.conclusion,
                r.provenance,
                r.ownerName,
                r.createdByName,
                ...r.audiences,
                r.url,
            ]))
            .slice(0, limit);
    },

    inspectCoreResourceHealth(resourceIds: readonly string[]): CoreResourceHealthEntry[] {
        const state = readState();
        const byId = new Map(state.resources.map((r) => [r.id, r]));
        const out: CoreResourceHealthEntry[] = [];
        for (const rawId of resourceIds) {
            const id = rawId.trim();
            if (!id) continue;
            const rec = byId.get(id);
            if (!rec) {
                out.push({ id, status: 'missing' });
                continue;
            }
            if (rec.archived) {
                out.push({ id, status: 'archived', name: rec.name, kind: rec.kind, url: rec.url });
                continue;
            }
            if ((rec.kind === 'link' || rec.kind === 'internal_app') && !/^https?:\/\/\S+/i.test((rec.url ?? '').trim())) {
                out.push({ id, status: 'empty_url', name: rec.name, kind: rec.kind, url: rec.url });
                continue;
            }
            out.push({
                id,
                status: 'ok',
                name: rec.name,
                kind: rec.kind,
                url: (rec.hosted || rec.kind === 'hosted_bundle')
                    ? `/resources/${encodeURIComponent(rec.id)}`
                    : (rec.kind === 'internal_app' ? (resolveAppsDirectUrl(rec.id) ?? `/resources/${encodeURIComponent(rec.id)}`) : rec.url),
                ...(rec.reviewStatus === 'pending' ? { pendingReview: true } : {}),
            });
        }
        return out;
    },

    buildExecutiveResourceDeck(
        viewer: NativeViewerContext,
        memberNames?: Readonly<Record<string, string>>,
        opts?: { defaultPinnedResourceIds?: readonly string[] },
    ): ExecutiveResourceDeck {
        if (!viewer.isExecutive && !isHubAdmin(viewer)) {
            return {
                enabled: false,
                pendingReview: [],
                pinnedDashboards: [],
                globalPinned: [],
                recentHighlights: [],
                frequentResources: [],
                defaultCoreResources: [],
                unreadSubmittedCount: 0,
                totalVisibleCount: 0,
            };
        }
        const lib = this.getLibraryForViewer(viewer, { includeArchived: false, memberNames });
        const approvedResources = lib.resources.filter((r) => r.reviewStatus === 'approved');
        const byId = new Map(approvedResources.map((r) => [r.id, r]));

        const pendingReview = approvedResources
            .filter((r) => r.submittedToExecutive)
            .sort((a, b) => {
                if (a.readByMe !== b.readByMe) return a.readByMe ? 1 : -1;
                if (a.pinnedGlobally !== b.pinnedGlobally) return a.pinnedGlobally ? -1 : 1;
                const tsA = a.submittedToExecutiveAt ?? a.updatedAt;
                const tsB = b.submittedToExecutiveAt ?? b.updatedAt;
                return tsB - tsA;
            });

        const pinnedDashboards = lib.executivePins
            .map((id) => byId.get(id))
            .filter((r): r is ClientNativeResource => Boolean(r));

        const globalPinned = approvedResources
            .filter((r) => r.pinnedGlobally)
            .sort((a, b) => (b.pinnedGloballyAt ?? b.updatedAt) - (a.pinnedGloballyAt ?? a.updatedAt));

        const recentHighlights = approvedResources
            .filter((r) => Boolean(r.conclusion?.trim()))
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .slice(0, 8);

        const defaultCoreResources = (opts?.defaultPinnedResourceIds ?? [])
            .map((id) => byId.get(id))
            .filter((r): r is ClientNativeResource => Boolean(r));

        const frequentSeen = new Set<string>();
        const frequentResources: ClientNativeResource[] = [];
        const personalMostOpened = approvedResources
            .filter((r) => (r.myOpenCount ?? 0) > 0)
            .sort((a, b) => {
                const countDiff = (b.myOpenCount ?? 0) - (a.myOpenCount ?? 0);
                if (countDiff !== 0) return countDiff;
                const readDiff = (b.lastReadAt ?? 0) - (a.lastReadAt ?? 0);
                if (readDiff !== 0) return readDiff;
                return b.updatedAt - a.updatedAt;
            });
        for (const item of personalMostOpened) {
            if (frequentResources.length >= 6) break;
            if (frequentSeen.has(item.id)) continue;
            frequentSeen.add(item.id);
            frequentResources.push(item);
        }
        for (const item of defaultCoreResources) {
            if (frequentResources.length >= 6) break;
            if (frequentSeen.has(item.id)) continue;
            frequentSeen.add(item.id);
            frequentResources.push(item);
        }

        return {
            enabled: true,
            pendingReview,
            pinnedDashboards,
            globalPinned,
            recentHighlights,
            frequentResources,
            defaultCoreResources,
            unreadSubmittedCount: pendingReview.filter((r) => !r.readByMe).length,
            totalVisibleCount: approvedResources.length,
        };
    },

    createResource(
        input: {
            id?: string;
            kind: NativeResourceKind;
            name: string;
            project: string;
            type: string;
            description?: string;
            background?: string;
            conclusion?: string;
            provenance?: string;
            sentAt?: string;
            ownerName?: string;
            audiences?: string[];
            url?: string;
            repoUrl?: string;
            assetFile?: string;
            bundleId?: string;
            bundleEntry?: string;
            bundleFileCount?: number;
            filename?: string;
            sha256?: string;
            size?: number;
            entryAnchor?: string;
            accountRequired?: '' | '是' | '否';
            lanOnly?: '' | '是' | '否';
            source?: 'native' | 'chat' | 'imported' | 'catalog';
            inheritPermissions?: boolean;
            permissions?: unknown;
            topicIds?: string[];
            submittedToExecutive?: boolean;
            pinnedGlobally?: boolean;
            versionLabel?: string;
            changeNote?: string;
            /** True when submitted autonomously by AI/Agent and awaiting owner self-approval. */
            requireOwnerReview?: boolean;
        },
        actor: NativeViewerContext & { displayName: string },
        nowMs: number,
        opts?: { activeMemberIds?: ReadonlySet<string>; memberNames?: Readonly<Record<string, string>>; allowCustomTaxonomy?: boolean },
    ): ClientNativeResource {
        const { result: createdId } = commitState((draft) => {
            if (draft.resources.length >= NATIVE_MAX_RESOURCES) {
                throw new AccessError(400, 'resources_limit_reached', '资源数量已达上限');
            }
            const project = input.project.trim();
            const type = input.type.trim();
            if (!opts?.allowCustomTaxonomy) {
                if (!draft.settings.projects.includes(project) || !draft.settings.types.includes(type)) {
                    throw new AccessError(400, 'invalid_category', '所选项目或类型不在允许列表中');
                }
            }
            if (input.inheritPermissions === false && !input.permissions) {
                throw new AccessError(400, 'invalid_permissions', '关闭继承默认权限时必须明确指定阅读与下载权限');
            }
            const inheritPermissions = input.inheritPermissions !== false && !input.permissions;
            let validatedPermissions: ResourcePermissions | undefined;
            if (!inheritPermissions && input.permissions) {
                validatedPermissions = validateResourcePermissions(
                    input.permissions,
                    draft.settings.accessGroups,
                    opts?.activeMemberIds,
                );
            }
            const id = input.id && NATIVE_ID_RE.test(input.id) ? input.id : makeNativeResourceId();
            if (draft.resources.some((r) => r.id === id)) {
                throw new AccessError(409, 'duplicate_resource_id', '资源编号已存在');
            }
            const hosted = input.kind === 'hosted_html';
            const isBundle = input.kind === 'hosted_bundle';
            if (hosted && !input.assetFile) {
                throw new AccessError(400, 'missing_html_asset', '托管 HTML 报告缺少文件资产');
            }
            if (isBundle && !input.bundleId) {
                throw new AccessError(400, 'missing_bundle_asset', '静态项目包缺少 ZIP 资产');
            }
            const normalizedUrl = (hosted || isBundle) ? `/resources/${encodeURIComponent(id)}` : (input.url ?? '').trim();
            if (normalizedUrl.length > 2048) {
                throw new AccessError(400, 'invalid_url', '链接编码后长度超过 2048 字符上限');
            }
            const cleanRepoUrl = input.repoUrl?.trim() ? input.repoUrl.trim().slice(0, 2048) : undefined;
            const canPinGlobal = isHubAdmin(actor) || actor.isExecutive;
            const submitted = Boolean(input.submittedToExecutive);
            const pinned = canPinGlobal && Boolean(input.pinnedGlobally);

            // AI/Agent non-private submissions enter owner self-approval (`pending`) so the resource owner
            // confirms before colleagues see it, without bottlenecking Resource Hub admins.
            const candidateEffective = (() => {
                if (!inheritPermissions && validatedPermissions) return validatedPermissions;
                const matched = resolveMatchedDefaultPolicy(draft, {
                    project: project.slice(0, 60),
                    type: type.slice(0, 60),
                    source: input.source ?? 'native',
                    inheritPermissions,
                    permissions: validatedPermissions,
                });
                return matched?.permissions ?? validatedPermissions ?? SYSTEM_DEFAULT_PERMISSIONS;
            })();
            const needsOwnerReview = input.requireOwnerReview === true
                && candidateEffective.read !== 'private';
            const cleanVersionLabel = input.versionLabel?.trim().slice(0, 32) || 'V1';
            const cleanChangeNote = input.changeNote?.trim().slice(0, 240);

            const record = assertValidResourceRecord({
                id,
                kind: input.kind,
                name: input.name.trim().slice(0, 120),
                project: project.slice(0, 60),
                type: type.slice(0, 60),
                description: (input.description ?? '').trim().slice(0, 400),
                ...(input.background?.trim() ? { background: input.background.trim().slice(0, 600) } : {}),
                ...(input.conclusion?.trim() ? { conclusion: input.conclusion.trim().slice(0, 600) } : {}),
                ...(input.provenance?.trim() ? { provenance: input.provenance.trim().slice(0, 240) } : {}),
                ...(input.sentAt?.trim() ? { sentAt: input.sentAt.trim().slice(0, 40) } : {}),
                ownerName: (input.ownerName?.trim() || actor.displayName).slice(0, 80),
                audiences: normalizeAudienceList(input.audiences, 12, 40),
                url: normalizedUrl,
                ...(cleanRepoUrl ? { repoUrl: cleanRepoUrl } : {}),
                hosted,
                ...(hosted && input.assetFile ? { assetFile: input.assetFile } : {}),
                ...(isBundle && input.bundleId ? { bundleId: input.bundleId } : {}),
                ...(isBundle && input.bundleEntry ? { bundleEntry: input.bundleEntry.trim().slice(0, 180) } : {}),
                ...(isBundle && input.bundleFileCount !== undefined ? { bundleFileCount: input.bundleFileCount } : {}),
                ...((hosted || isBundle) && input.filename ? { filename: input.filename.trim().slice(0, 180) } : {}),
                ...((hosted || isBundle) && input.sha256 ? { sha256: input.sha256 } : {}),
                ...((hosted || isBundle) && input.size !== undefined ? { size: input.size } : {}),
                ...(input.entryAnchor?.trim() ? { entryAnchor: input.entryAnchor.trim().slice(0, 120) } : {}),
                ...(input.accountRequired !== undefined ? { accountRequired: input.accountRequired } : {}),
                ...(input.lanOnly !== undefined ? { lanOnly: input.lanOnly } : {}),
                source: input.source ?? 'native',
                createdBy: actor.accountId,
                createdByName: actor.displayName.slice(0, 80),
                createdAt: nowMs,
                updatedAt: nowMs,
                updatedBy: actor.accountId,
                editRevision: makeNativeRevision(nowMs),
                versionNumber: 1,
                versionLabel: cleanVersionLabel,
                ...(cleanChangeNote ? { changeNote: cleanChangeNote } : {}),
                archived: false,
                inheritPermissions,
                ...(validatedPermissions ? { permissions: validatedPermissions } : {}),
                submittedToExecutive: submitted,
                ...(submitted ? {
                    submittedToExecutiveAt: nowMs,
                    submittedToExecutiveBy: actor.accountId,
                    submittedToExecutiveByName: actor.displayName.slice(0, 80),
                } : {}),
                pinnedGlobally: pinned,
                ...(pinned ? {
                    pinnedGloballyAt: nowMs,
                    pinnedGloballyBy: actor.accountId,
                } : {}),
                ...(needsOwnerReview ? {
                    reviewStatus: 'pending' as const,
                    reviewRequestedAt: nowMs,
                } : {
                    reviewStatus: 'approved' as const,
                }),
            });
            draft.resources.unshift(record);

            if (Array.isArray(input.topicIds) && input.topicIds.length > 0) {
                const day = new Date(nowMs).toISOString().slice(0, 10);
                const visibleIds = new Set<string>([record.id]);
                const gIds = viewerGroupIds(draft, actor.accountId);
                for (const r of draft.resources) {
                    if (evaluateNativeResourceAccess(draft, r, actor, gIds).canRead) visibleIds.add(r.id);
                }
                for (const tid of new Set(input.topicIds)) {
                    const topic = draft.topics.find((t) => t.id === tid);
                    if (!topic) continue;
                    const canSeeTopic = isHubAdmin(actor)
                        || topic.createdBy === actor.accountId
                        || topic.items.some((it) => visibleIds.has(it.resourceId));
                    if (!canSeeTopic) continue;
                    if (!topic.items.some((it) => it.resourceId === record.id) && topic.items.length < 200) {
                        topic.items.push({
                            resourceId: record.id,
                            day,
                            addedBy: actor.accountId,
                            addedAt: nowMs,
                        });
                        topic.updatedAt = nowMs;
                    }
                }
            }
            return record.id;
        });
        return this.getResourceForViewer(createdId, actor, { memberNames: opts?.memberNames, includeDetailLists: true })!.client;
    },

    updateResource(
        id: string,
        patch: {
            expectedRevision?: string;
            forceOverwrite?: boolean;
            name?: string;
            project?: string;
            type?: string;
            description?: string;
            background?: string | null;
            conclusion?: string | null;
            provenance?: string | null;
            sentAt?: string | null;
            ownerName?: string;
            audiences?: string[];
            url?: string;
            repoUrl?: string | null;
            assetFile?: string;
            bundleId?: string;
            bundleEntry?: string;
            bundleFileCount?: number;
            filename?: string;
            sha256?: string;
            size?: number;
            entryAnchor?: string | null;
            accountRequired?: '' | '是' | '否';
            lanOnly?: '' | '是' | '否';
            inheritPermissions?: boolean;
            permissions?: unknown;
            archived?: boolean;
            submittedToExecutive?: boolean;
            pinnedGlobally?: boolean;
            versionLabel?: string;
            changeNote?: string | null;
            /** True when updated autonomously by AI/Agent so non-private updates request owner confirmation. */
            requireOwnerReview?: boolean;
        },
        actor: NativeViewerContext & { displayName: string },
        nowMs: number,
        opts?: { activeMemberIds?: ReadonlySet<string>; memberNames?: Readonly<Record<string, string>>; allowCustomTaxonomy?: boolean },
    ): ClientNativeResource {
        const { result: cleanup, state: committed } = commitState((draft) => {
            const idx = draft.resources.findIndex((r) => r.id === id);
            if (idx < 0) {
                throw new AccessError(404, 'resource_not_found', '找不到该资源或暂无权限');
            }
            const current = draft.resources[idx];
            const access = evaluateNativeResourceAccess(draft, current, actor);
            if (!access.canRead) {
                throw new AccessError(404, 'resource_not_found', '找不到该资源或暂无权限');
            }
            const isAdmin = isHubAdmin(actor);
            const isCreator = current.createdBy === actor.accountId;
            const canEdit = isAdmin || isCreator;
            const isExecControl = isAdmin || actor.isExecutive;

            const touchesContentOrAcl = patch.name !== undefined
                || patch.project !== undefined
                || patch.type !== undefined
                || patch.description !== undefined
                || patch.background !== undefined
                || patch.conclusion !== undefined
                || patch.provenance !== undefined
                || patch.sentAt !== undefined
                || patch.ownerName !== undefined
                || patch.audiences !== undefined
                || patch.url !== undefined
                || patch.repoUrl !== undefined
                || patch.assetFile !== undefined
                || patch.bundleId !== undefined
                || patch.filename !== undefined
                || patch.entryAnchor !== undefined
                || patch.accountRequired !== undefined
                || patch.lanOnly !== undefined
                || patch.inheritPermissions !== undefined
                || patch.permissions !== undefined
                || patch.versionLabel !== undefined
                || patch.changeNote !== undefined;

            if (touchesContentOrAcl && !canEdit) {
                throw new AccessError(403, 'resource_edit_forbidden', '仅管理员或发布者可修改该资源内容与权限');
            }
            if (patch.pinnedGlobally !== undefined && !isExecControl) {
                throw new AccessError(403, 'executive_only', '仅管理员或高管可设置全员置顶');
            }
            if ((patch.archived !== undefined || patch.submittedToExecutive !== undefined) && !canEdit && !isExecControl) {
                throw new AccessError(403, 'resource_edit_forbidden', '无权执行此操作');
            }
            if (!current.hosted && patch.assetFile !== undefined) {
                throw new AccessError(400, 'kind_mismatch', '非托管 HTML 资源不支持上传 HTML 正文');
            }
            if (current.kind !== 'hosted_bundle' && patch.bundleId !== undefined) {
                throw new AccessError(400, 'kind_mismatch', '仅静态项目包支持替换 ZIP 项目包');
            }
            if ((current.hosted || current.kind === 'hosted_bundle') && patch.url !== undefined) {
                throw new AccessError(400, 'kind_mismatch', '托管资源不可修改为外部链接');
            }

            if (touchesContentOrAcl) {
                const expected = patch.expectedRevision?.trim() ?? '';
                const forceStillStale = patch.forceOverwrite === true && Boolean(expected) && expected !== current.editRevision;
                if (((!expected || expected !== current.editRevision) && patch.forceOverwrite !== true) || forceStillStale) {
                    throw new AccessError(
                        409,
                        'revision_conflict',
                        '线上版本已被其他人修改，请核对当前版本后再决定是否覆盖',
                        {
                            liveRevision: current.editRevision,
                            expectedRevision: expected,
                            liveResource: {
                                id: current.id,
                                name: current.name,
                                project: current.project,
                                type: current.type,
                                ownerName: current.ownerName,
                                description: current.description,
                                url: current.url,
                                updatedAt: current.updatedAt,
                                hosted: current.hosted,
                                filename: current.filename,
                                sha256: current.sha256,
                                size: current.size,
                            },
                        },
                    );
                }
            }

            const nextProject = patch.project !== undefined ? patch.project.trim() : current.project;
            const nextType = patch.type !== undefined ? patch.type.trim() : current.type;
            if (!opts?.allowCustomTaxonomy && (patch.project !== undefined || patch.type !== undefined)) {
                if (!draft.settings.projects.includes(nextProject) || !draft.settings.types.includes(nextType)) {
                    throw new AccessError(400, 'invalid_category', '所选项目或类型不在允许列表中');
                }
            }

            let nextInherit = current.inheritPermissions;
            let nextPermissions = current.permissions;
            if (patch.inheritPermissions === true) {
                nextInherit = true;
                nextPermissions = undefined;
            } else if (patch.permissions !== undefined) {
                nextInherit = false;
                nextPermissions = validateResourcePermissions(
                    patch.permissions,
                    draft.settings.accessGroups,
                    opts?.activeMemberIds,
                    current.permissions,
                );
            } else if (patch.inheritPermissions === false && !current.permissions) {
                throw new AccessError(400, 'invalid_permissions', '关闭继承默认权限时必须明确指定阅读与下载权限');
            }

            const nextUrl = (!current.hosted && current.kind !== 'hosted_bundle') && patch.url !== undefined ? patch.url.trim() : current.url;
            if (nextUrl.length > 2048) {
                throw new AccessError(400, 'invalid_url', '链接编码后长度超过 2048 字符上限');
            }

            const prevAsset = current.assetFile;
            const prevBundle = current.bundleId;
            const updatedCandidate: NativeResourceRecord = {
                ...current,
                ...(patch.name !== undefined ? { name: patch.name.trim().slice(0, 120) } : {}),
                project: nextProject.slice(0, 60),
                type: nextType.slice(0, 60),
                ...(patch.description !== undefined ? { description: patch.description.trim().slice(0, 400) } : {}),
                ...(patch.ownerName !== undefined ? { ownerName: patch.ownerName.trim().slice(0, 80) } : {}),
                ...(patch.audiences !== undefined ? { audiences: normalizeAudienceList(patch.audiences, 12, 40) } : {}),
                url: nextUrl,
                ...(current.hosted && patch.assetFile ? {
                    assetFile: patch.assetFile,
                    filename: patch.filename?.trim().slice(0, 180) ?? current.filename,
                    sha256: patch.sha256 ?? current.sha256,
                    size: patch.size ?? current.size,
                } : {}),
                ...(current.kind === 'hosted_bundle' && patch.bundleId ? {
                    bundleId: patch.bundleId,
                    bundleEntry: patch.bundleEntry?.trim().slice(0, 180) ?? current.bundleEntry,
                    bundleFileCount: patch.bundleFileCount ?? current.bundleFileCount,
                    filename: patch.filename?.trim().slice(0, 180) ?? current.filename,
                    sha256: patch.sha256 ?? current.sha256,
                    size: patch.size ?? current.size,
                } : {}),
                ...(patch.accountRequired !== undefined ? { accountRequired: patch.accountRequired } : {}),
                ...(patch.lanOnly !== undefined ? { lanOnly: patch.lanOnly } : {}),
                inheritPermissions: nextInherit,
                updatedAt: touchesContentOrAcl ? nowMs : current.updatedAt,
                updatedBy: touchesContentOrAcl ? actor.accountId : current.updatedBy,
                // Keep editRevision unchanged when only executive control flags (pin/submit/archive) toggle so owner auto-sync never breaks spuriously.
                editRevision: touchesContentOrAcl ? makeNativeRevision(nowMs) : current.editRevision,
            };

            if (patch.repoUrl !== undefined) {
                if (patch.repoUrl && patch.repoUrl.trim()) updatedCandidate.repoUrl = patch.repoUrl.trim().slice(0, 2048);
                else delete updatedCandidate.repoUrl;
            }

            if (patch.background !== undefined) {
                if (patch.background && patch.background.trim()) updatedCandidate.background = patch.background.trim().slice(0, 600);
                else delete updatedCandidate.background;
            }
            if (patch.conclusion !== undefined) {
                if (patch.conclusion && patch.conclusion.trim()) updatedCandidate.conclusion = patch.conclusion.trim().slice(0, 600);
                else delete updatedCandidate.conclusion;
            }
            if (patch.provenance !== undefined) {
                if (patch.provenance && patch.provenance.trim()) updatedCandidate.provenance = patch.provenance.trim().slice(0, 240);
                else delete updatedCandidate.provenance;
            }
            if (patch.sentAt !== undefined) {
                if (patch.sentAt && patch.sentAt.trim()) updatedCandidate.sentAt = patch.sentAt.trim().slice(0, 40);
                else delete updatedCandidate.sentAt;
            }
            if (patch.entryAnchor !== undefined) {
                if (patch.entryAnchor && patch.entryAnchor.trim()) updatedCandidate.entryAnchor = patch.entryAnchor.trim().slice(0, 120);
                else delete updatedCandidate.entryAnchor;
            }
            if (nextPermissions) updatedCandidate.permissions = nextPermissions;
            else delete updatedCandidate.permissions;

            // Owner self-approval on AI-initiated updates:
            // - Switching a pending resource to private clears its pending state.
            // - Once a non-private resource has already been confirmed (`prevReview === 'approved'`),
            //   subsequent in-place AI updates that do NOT widen effective access stay approved so
            //   colleagues keep uninterrupted access and the owner does not have to re-confirm on
            //   every file overwrite (full revision history is still preserved for rollback).
            // - Unapproved (`pending`/`rejected`) resources or any update that widens visibility
            //   or download access still enter `pending` for explicit owner confirmation.
            if (touchesContentOrAcl) {
                const prevEffective = resolveEffectivePermissions(draft, current);
                const nextEffective = resolveEffectivePermissions(draft, updatedCandidate) ?? SYSTEM_DEFAULT_PERMISSIONS;
                const prevReview = current.reviewStatus ?? 'approved';
                if (nextEffective.read === 'private') {
                    if (prevReview === 'pending') {
                        updatedCandidate.reviewStatus = 'approved';
                        delete updatedCandidate.reviewRequestedAt;
                    }
                } else if (patch.requireOwnerReview === true) {
                    const alreadyConfirmedVisible = prevReview === 'approved'
                        && prevEffective !== null
                        && prevEffective.read !== 'private'
                        && !isResourceAccessWidened(prevEffective, nextEffective);
                    if (!alreadyConfirmedVisible) {
                        updatedCandidate.reviewStatus = 'pending';
                        updatedCandidate.reviewRequestedAt = nowMs;
                        delete updatedCandidate.reviewNote;
                        delete updatedCandidate.reviewedAt;
                        delete updatedCandidate.reviewedBy;
                        delete updatedCandidate.reviewedByName;
                    }
                }
            }

            if (patch.archived !== undefined) {
                updatedCandidate.archived = patch.archived;
                if (patch.archived) {
                    updatedCandidate.archivedAt = nowMs;
                    updatedCandidate.archivedBy = actor.accountId;
                    updatedCandidate.archivedByName = actor.displayName.slice(0, 80);
                    updatedCandidate.pinnedGlobally = false;
                    delete updatedCandidate.pinnedGloballyAt;
                    delete updatedCandidate.pinnedGloballyBy;
                } else {
                    delete updatedCandidate.archivedAt;
                    delete updatedCandidate.archivedBy;
                    delete updatedCandidate.archivedByName;
                }
            }
            if (patch.submittedToExecutive !== undefined) {
                updatedCandidate.submittedToExecutive = patch.submittedToExecutive;
                if (patch.submittedToExecutive) {
                    updatedCandidate.submittedToExecutiveAt = nowMs;
                    updatedCandidate.submittedToExecutiveBy = actor.accountId;
                    updatedCandidate.submittedToExecutiveByName = actor.displayName.slice(0, 80);
                } else {
                    delete updatedCandidate.submittedToExecutiveAt;
                    delete updatedCandidate.submittedToExecutiveBy;
                    delete updatedCandidate.submittedToExecutiveByName;
                }
            }
            if (patch.pinnedGlobally !== undefined) {
                updatedCandidate.pinnedGlobally = patch.pinnedGlobally && !updatedCandidate.archived;
                if (updatedCandidate.pinnedGlobally) {
                    updatedCandidate.pinnedGloballyAt = nowMs;
                    updatedCandidate.pinnedGloballyBy = actor.accountId;
                } else {
                    delete updatedCandidate.pinnedGloballyAt;
                    delete updatedCandidate.pinnedGloballyBy;
                }
            }

            const evictedAssets: string[] = [];
            const evictedBundles: string[] = [];
            const substantiveDiff = touchesContentOrAcl && hasSubstantiveContentDiff(current, updatedCandidate);
            if (substantiveDiff) {
                const prevSnapshot = snapshotResourceRevision(draft, current, opts?.memberNames);
                const nextVersionNumber = effectiveVersionNumber(current) + 1;
                updatedCandidate.versionNumber = nextVersionNumber;
                updatedCandidate.versionLabel = patch.versionLabel?.trim().slice(0, 32) || `V${nextVersionNumber}`;
                if (patch.changeNote !== undefined) {
                    const cleanNote = patch.changeNote?.trim().slice(0, 240);
                    if (cleanNote) updatedCandidate.changeNote = cleanNote;
                    else delete updatedCandidate.changeNote;
                } else {
                    delete updatedCandidate.changeNote;
                }
                const allRevs = [prevSnapshot, ...(current.revisions ?? [])];
                updatedCandidate.revisions = allRevs.slice(0, NATIVE_MAX_REVISIONS_PER_RESOURCE);
                for (const evicted of allRevs.slice(NATIVE_MAX_REVISIONS_PER_RESOURCE)) {
                    if (evicted.assetFile) evictedAssets.push(evicted.assetFile);
                    if (evicted.bundleId) evictedBundles.push(evicted.bundleId);
                }
            } else {
                if (patch.versionLabel !== undefined && patch.versionLabel.trim()) {
                    updatedCandidate.versionLabel = patch.versionLabel.trim().slice(0, 32);
                }
                if (patch.changeNote !== undefined) {
                    const cleanNote = patch.changeNote?.trim().slice(0, 240);
                    if (cleanNote) updatedCandidate.changeNote = cleanNote;
                    else delete updatedCandidate.changeNote;
                }
            }

            const validated = assertValidResourceRecord(updatedCandidate);
            draft.resources[idx] = validated;
            if (prevAsset && prevAsset !== validated.assetFile) {
                evictedAssets.push(prevAsset);
            }
            if (prevBundle && prevBundle !== validated.bundleId) {
                evictedBundles.push(prevBundle);
            }
            return { evictedAssets, evictedBundles };
        });

        for (const asset of cleanup.evictedAssets) {
            cleanupUnreferencedAsset(committed, asset);
        }
        for (const b of cleanup.evictedBundles) {
            cleanupUnreferencedBundle(committed, b);
        }
        return this.getResourceForViewer(id, actor, { memberNames: opts?.memberNames, includeDetailLists: true })!.client;
    },

    /**
     * Resource Owner (`createdBy`) self-approves/keeps-private, or Resource Hub Manager (`admin`/`resourceHubAdmin`)
     * approves/rejects a pending publication. Strictly idempotent so DingTalk card clicks and Web clicks converge cleanly.
     */
    reviewResource(
        id: string,
        input: { decision: 'approve' | 'reject'; note?: string; expectedEditRevision?: string },
        actor: NativeViewerContext & { displayName: string },
        nowMs: number,
        opts?: { memberNames?: Readonly<Record<string, string>> },
    ): {
        resource: ClientNativeResource;
        alreadyDecided: boolean;
        previousStatus: ResourceReviewStatus;
    } {
        const cleanNote = (input.note ?? '').trim().slice(0, 240);
        const expectedRev = input.expectedEditRevision?.trim() || '';
        const { result } = commitState((draft) => {
            const idx = draft.resources.findIndex((r) => r.id === id);
            if (idx < 0) {
                throw new AccessError(404, 'resource_not_found', '找不到该资源');
            }
            const current = draft.resources[idx];
            if (!isHubAdmin(actor) && current.createdBy !== actor.accountId) {
                throw new AccessError(403, 'resource_review_forbidden', '仅资源所有者或资源中心管理员可确认该资源发布');
            }
            const previousStatus: ResourceReviewStatus = current.reviewStatus ?? 'approved';
            if (previousStatus !== 'pending') {
                return { alreadyDecided: true as const, previousStatus };
            }
            if (!expectedRev) {
                throw new AccessError(400, 'review_revision_required', '请携带待审资源的当前版本号后再审批');
            }
            if (current.editRevision !== expectedRev) {
                throw new AccessError(409, 'review_revision_mismatch', '该待审资源内容在送审后已更新，请查看最新版本后再审批');
            }
            const updatedCandidate: NativeResourceRecord = {
                ...current,
                updatedAt: nowMs,
                updatedBy: actor.accountId,
                reviewStatus: input.decision === 'approve' ? 'approved' : 'rejected',
                reviewedAt: nowMs,
                reviewedBy: actor.accountId,
                reviewedByName: actor.displayName.slice(0, 80),
            };
            if (cleanNote) updatedCandidate.reviewNote = cleanNote;
            else delete updatedCandidate.reviewNote;

            if (input.decision === 'approve') {
                const eff = resolveEffectivePermissions(draft, updatedCandidate);
                if (!eff || eff.read === 'private') {
                    updatedCandidate.inheritPermissions = false;
                    updatedCandidate.permissions = clonePermissions(SYSTEM_DEFAULT_PERMISSIONS);
                }
            } else {
                updatedCandidate.inheritPermissions = false;
                updatedCandidate.permissions = {
                    read: 'private',
                    download: 'private',
                    readers: [],
                    downloaders: [],
                    readGroups: [],
                    downloadGroups: [],
                };
            }
            draft.resources[idx] = assertValidResourceRecord(updatedCandidate);
            return { alreadyDecided: false as const, previousStatus };
        });
        const presented = this.getResourceForViewer(id, actor, {
            memberNames: opts?.memberNames,
            includeDetailLists: true,
        })!.client;
        return {
            resource: presented,
            alreadyDecided: result.alreadyDecided,
            previousStatus: result.previousStatus,
        };
    },

    /** Lightweight live revision & review status check used to prevent stale out-of-order DingTalk review card dispatches. */
    getResourceRevisionState(id: string): {
        reviewStatus: ResourceReviewStatus;
        editRevision: string;
        archived: boolean;
        effectiveRead: ResourcePermissions['read'];
    } | null {
        const state = readState();
        const found = state.resources.find((r) => r.id === id);
        if (!found) return null;
        const effective = resolveEffectivePermissions(state, found);
        return {
            reviewStatus: found.reviewStatus ?? 'approved',
            editRevision: found.editRevision,
            archived: found.archived === true,
            effectiveRead: effective?.read ?? 'private',
        };
    },

    /** Lists all approved, non-archived resources whose effective visibility is `read: "all"`. */
    listApprovedPublicResources(memberNames?: Readonly<Record<string, string>>): Array<{
        id: string;
        name: string;
        project: string;
        type: string;
        description: string;
        conclusion?: string;
        ownerName: string;
        createdBy: string;
        createdByName: string;
        updatedAt: number;
    }> {
        const state = readState();
        const out: Array<{
            id: string;
            name: string;
            project: string;
            type: string;
            description: string;
            conclusion?: string;
            ownerName: string;
            createdBy: string;
            createdByName: string;
            updatedAt: number;
        }> = [];
        for (const r of state.resources) {
            if (r.archived || (r.reviewStatus ?? 'approved') !== 'approved') continue;
            const eff = resolveEffectivePermissions(state, r);
            if (!eff || eff.read !== 'all') continue;
            out.push({
                id: r.id,
                name: r.name,
                project: r.project,
                type: r.type,
                description: r.description,
                ...(r.conclusion ? { conclusion: r.conclusion } : {}),
                ownerName: r.ownerName || memberNames?.[r.createdBy] || r.createdByName,
                createdBy: r.createdBy,
                createdByName: memberNames?.[r.createdBy] || r.createdByName,
                updatedAt: r.updatedAt,
            });
        }
        return out;
    },

    /** Creator publishes (or re-publishes) a private or rejected resource directly (owner self-approval). */
    submitResourceForReview(
        id: string,
        actor: NativeViewerContext & { displayName: string },
        nowMs: number,
        opts?: { memberNames?: Readonly<Record<string, string>>; expectedEditRevision?: string },
    ): { resource: ClientNativeResource; enteredPending: boolean; wasPending: boolean } {
        const expectedRev = opts?.expectedEditRevision?.trim() || '';
        const { result } = commitState((draft) => {
            const idx = draft.resources.findIndex((r) => r.id === id);
            if (idx < 0) {
                throw new AccessError(404, 'resource_not_found', '找不到该资源');
            }
            const current = draft.resources[idx];
            const isAdmin = isHubAdmin(actor);
            if (!isAdmin && current.createdBy !== actor.accountId) {
                throw new AccessError(403, 'resource_edit_forbidden', '仅发布者或管理员可公开该资源');
            }
            if (!expectedRev) {
                throw new AccessError(400, 'review_revision_required', '请携带资源的当前版本号后再确认公开');
            }
            if (current.editRevision !== expectedRev) {
                throw new AccessError(409, 'review_revision_mismatch', '该资源已更新至新版本，请刷新核对最新内容后再操作');
            }
            const currentReview = current.reviewStatus ?? 'approved';
            if (currentReview === 'pending') {
                throw new AccessError(409, 'use_review_endpoint', '该资源正在待确认中，请核对最新版本后点击确认公开');
            }
            // Resource owner self-approves directly on explicit Web publish action while preserving
            // any existing non-private selected ACL (only widening private -> all).
            const effectiveBefore = resolveEffectivePermissions(draft, current);
            const widenFromPrivate = !effectiveBefore || effectiveBefore.read === 'private';
            const updatedCandidate: NativeResourceRecord = {
                ...current,
                updatedAt: nowMs,
                updatedBy: actor.accountId,
                reviewStatus: 'approved',
                reviewedAt: nowMs,
                reviewedBy: actor.accountId,
                reviewedByName: actor.displayName.slice(0, 80),
                ...(widenFromPrivate ? {
                    inheritPermissions: false,
                    permissions: clonePermissions(SYSTEM_DEFAULT_PERMISSIONS),
                } : {}),
            };
            delete updatedCandidate.reviewNote;
            delete updatedCandidate.reviewRequestedAt;
            draft.resources[idx] = assertValidResourceRecord(updatedCandidate);
            return { enteredPending: false, wasPending: false };
        });
        const presented = this.getResourceForViewer(id, actor, {
            memberNames: opts?.memberNames,
            includeDetailLists: true,
        })!.client;
        return { resource: presented, enteredPending: result.enteredPending, wasPending: result.wasPending };
    },

    deleteResource(id: string, actor: NativeViewerContext): { deleted: boolean; name?: string; wasPending?: boolean; createdBy?: string } {
        const { result, state: committed } = commitState((draft) => {
            const idx = draft.resources.findIndex((r) => r.id === id);
            if (idx < 0) return { deleted: false as const };
            const target = draft.resources[idx];
            const canDelete = isHubAdmin(actor) || target.createdBy === actor.accountId;
            if (!canDelete) {
                throw new AccessError(403, 'resource_delete_forbidden', '仅管理员或发布者可删除该资源');
            }
            const wasPending = (target.reviewStatus ?? 'approved') === 'pending';
            const candidateAssets = [
                ...(target.assetFile ? [target.assetFile] : []),
                ...(target.revisions ?? []).map((rev) => rev.assetFile).filter((f): f is string => Boolean(f)),
            ];
            const candidateBundles = [
                ...(target.bundleId ? [target.bundleId] : []),
                ...(target.revisions ?? []).map((rev) => rev.bundleId).filter((b): b is string => Boolean(b)),
            ];
            draft.resources.splice(idx, 1);
            for (const topic of draft.topics) {
                topic.items = topic.items.filter((it) => it.resourceId !== id);
                if (topic.leadResourceId === id) delete topic.leadResourceId;
            }
            for (const uid of Object.keys(draft.favoritesByAccount)) {
                draft.favoritesByAccount[uid] = draft.favoritesByAccount[uid].filter((rid) => rid !== id);
                if (draft.favoritesByAccount[uid].length === 0) delete draft.favoritesByAccount[uid];
            }
            for (const uid of Object.keys(draft.executivePinsByAccount)) {
                draft.executivePinsByAccount[uid] = draft.executivePinsByAccount[uid].filter((rid) => rid !== id);
                if (draft.executivePinsByAccount[uid].length === 0) delete draft.executivePinsByAccount[uid];
            }
            delete draft.likesByResource[id];
            delete draft.viewsByResource[id];
            if (draft.commentsByResource) delete draft.commentsByResource[id];
            return { deleted: true as const, name: target.name, candidateAssets, candidateBundles, wasPending, createdBy: target.createdBy };
        });
        if (result.deleted) {
            for (const asset of result.candidateAssets) {
                cleanupUnreferencedAsset(committed, asset);
            }
            for (const b of result.candidateBundles) {
                cleanupUnreferencedBundle(committed, b);
            }
        }
        return result.deleted ? { deleted: true, name: result.name, wasPending: result.wasPending, createdBy: result.createdBy } : { deleted: false };
    },

    listCommentsForViewer(
        resourceId: string,
        viewer: NativeViewerContext,
        opts?: { memberNames?: Readonly<Record<string, string>> },
    ): ClientNativeResourceComment[] {
        const state = readState();
        const record = state.resources.find((r) => r.id === resourceId);
        if (!record || !evaluateNativeResourceAccess(state, record, viewer).canRead) {
            throw new AccessError(404, 'resource_not_found', '找不到该资源或暂无权限');
        }
        const isAdmin = isHubAdmin(viewer);
        const resolveName = (uid: string, fallback?: string) => opts?.memberNames?.[uid] || fallback || uid.slice(0, 8);
        return (state.commentsByResource?.[resourceId] ?? []).map((c) => ({
            id: c.id,
            authorAccountId: c.authorAccountId,
            authorName: resolveName(c.authorAccountId, c.authorName),
            body: c.body,
            mentions: c.mentionAccountIds.map((uid) => ({ id: uid, displayName: resolveName(uid) })),
            createdAt: c.createdAt,
            canDelete: isAdmin || c.authorAccountId === viewer.accountId || record.createdBy === viewer.accountId,
        }));
    },

    addComment(
        resourceId: string,
        input: { body: string; mentionAccountIds?: readonly string[] },
        actor: NativeViewerContext & { displayName: string },
        nowMs: number,
        opts?: {
            memberNames?: Readonly<Record<string, string>>;
            candidates?: ReadonlyArray<{ id: string; role: AccountRole; isExecutive: boolean; isResourceHubAdmin?: boolean }>;
            /** Must be true when `candidates` comes from a verified live active-member lookup. Defaults to false (fail-closed) when `candidates` is absent. */
            candidatesVerified?: boolean;
        },
    ): {
        comment: ClientNativeResourceComment;
        resourceName: string;
        resourceOwnerAccountId: string;
        notifiableAccountIds: string[];
    } {
        const cleanBody = input.body.trim().slice(0, 1000);
        if (!cleanBody) {
            throw new AccessError(400, 'empty_comment', '评论内容不能为空');
        }
        const { result } = commitState((draft) => {
            const record = draft.resources.find((r) => r.id === resourceId);
            if (!record || !evaluateNativeResourceAccess(draft, record, actor).canRead) {
                throw new AccessError(404, 'resource_not_found', '找不到该资源或暂无权限');
            }
            const list = [...(draft.commentsByResource?.[resourceId] ?? [])];
            if (list.length >= NATIVE_MAX_COMMENTS_PER_RESOURCE) {
                throw new AccessError(400, 'comments_limit_reached', `单个资源最多保留 ${NATIVE_MAX_COMMENTS_PER_RESOURCE} 条讨论`);
            }
            // Fail closed: unless active member directory was affirmatively verified, do not accept
            // @mentions or emit any notifications (prevents leaking comments to revoked/unauthorized users).
            const verified = opts?.candidatesVerified === true && Array.isArray(opts.candidates);
            const candidateById = new Map(verified ? opts.candidates!.map((m) => [m.id, m]) : []);
            const allowedMentions: string[] = [];
            const seen = new Set<string>();
            if (verified) {
                for (const rawUid of input.mentionAccountIds ?? []) {
                    const uid = rawUid.trim();
                    if (!uid || seen.has(uid)) continue;
                    seen.add(uid);
                    const member = candidateById.get(uid);
                    if (!member) continue;
                    const memberAccess = evaluateNativeResourceAccess(draft, record, {
                        accountId: member.id,
                        role: member.role,
                        isExecutive: member.isExecutive,
                        isResourceHubAdmin: member.isResourceHubAdmin,
                    });
                    if (!memberAccess.canRead) continue;
                    allowedMentions.push(uid);
                    if (allowedMentions.length >= 20) break;
                }
            }
            const entry: NativeResourceComment = {
                id: makeNativeCommentId(),
                authorAccountId: actor.accountId,
                authorName: actor.displayName.slice(0, 80),
                body: cleanBody,
                mentionAccountIds: allowedMentions,
                createdAt: nowMs,
            };
            if (!draft.commentsByResource) draft.commentsByResource = {};
            draft.commentsByResource[resourceId] = [...list, entry];

            const notifySet = new Set<string>(allowedMentions.filter((uid) => uid !== actor.accountId));
            if (verified && record.createdBy !== actor.accountId) {
                const ownerCand = candidateById.get(record.createdBy);
                if (ownerCand && evaluateNativeResourceAccess(draft, record, {
                    accountId: ownerCand.id,
                    role: ownerCand.role,
                    isExecutive: ownerCand.isExecutive,
                    isResourceHubAdmin: ownerCand.isResourceHubAdmin,
                }).canRead) {
                    notifySet.add(record.createdBy);
                }
            }
            const resolveName = (uid: string, fallback?: string) => opts?.memberNames?.[uid] || fallback || uid.slice(0, 8);
            const clientComment: ClientNativeResourceComment = {
                id: entry.id,
                authorAccountId: entry.authorAccountId,
                authorName: resolveName(entry.authorAccountId, entry.authorName),
                body: entry.body,
                mentions: entry.mentionAccountIds.map((uid) => ({ id: uid, displayName: resolveName(uid) })),
                createdAt: entry.createdAt,
                canDelete: true,
            };
            return {
                comment: clientComment,
                resourceName: record.name,
                resourceOwnerAccountId: record.createdBy,
                notifiableAccountIds: [...notifySet],
            };
        });
        return result;
    },

    deleteComment(resourceId: string, commentId: string, viewer: NativeViewerContext): boolean {
        const { result } = commitState((draft) => {
            const record = draft.resources.find((r) => r.id === resourceId);
            if (!record || !evaluateNativeResourceAccess(draft, record, viewer).canRead) {
                throw new AccessError(404, 'resource_not_found', '找不到该资源或暂无权限');
            }
            const list = draft.commentsByResource?.[resourceId];
            if (!list) return false;
            const idx = list.findIndex((c) => c.id === commentId);
            if (idx < 0) return false;
            const target = list[idx];
            const canDelete = isHubAdmin(viewer)
                || target.authorAccountId === viewer.accountId
                || record.createdBy === viewer.accountId;
            if (!canDelete) {
                throw new AccessError(403, 'comment_delete_forbidden', '仅评论作者、资源发布者或管理员可删除评论');
            }
            list.splice(idx, 1);
            if (list.length === 0 && draft.commentsByResource) {
                delete draft.commentsByResource[resourceId];
            }
            return true;
        });
        return result;
    },

    setFavorite(resourceId: string, viewer: NativeViewerContext, enabled: boolean): string[] {
        const { result } = commitState((draft) => {
            const list = [...(draft.favoritesByAccount[viewer.accountId] ?? [])];
            if (enabled) {
                const record = draft.resources.find((r) => r.id === resourceId);
                if (!record || !evaluateNativeResourceAccess(draft, record, viewer).canRead) {
                    throw new AccessError(404, 'resource_not_found', '找不到该资源或暂无权限');
                }
                if (!list.includes(resourceId)) {
                    list.unshift(resourceId);
                }
                draft.favoritesByAccount[viewer.accountId] = list.slice(0, NATIVE_MAX_FAVORITES_PER_ACCOUNT);
            } else {
                const next = list.filter((id) => id !== resourceId);
                if (next.length > 0) draft.favoritesByAccount[viewer.accountId] = next;
                else delete draft.favoritesByAccount[viewer.accountId];
            }
            const gIds = viewerGroupIds(draft, viewer.accountId);
            return (draft.favoritesByAccount[viewer.accountId] ?? []).filter((rid) => {
                const rec = draft.resources.find((r) => r.id === rid);
                return Boolean(rec && evaluateNativeResourceAccess(draft, rec, viewer, gIds).canRead);
            });
        }, { broadcast: false });
        return result;
    },

    setExecutivePin(resourceId: string, viewer: NativeViewerContext, enabled: boolean): string[] {
        if (!viewer.isExecutive && !isHubAdmin(viewer)) {
            throw new AccessError(403, 'executive_only', '仅高管或资源中心管理员可使用首屏看板直达坞');
        }
        const { result } = commitState((draft) => {
            const list = [...(draft.executivePinsByAccount[viewer.accountId] ?? [])];
            if (enabled) {
                const record = draft.resources.find((r) => r.id === resourceId);
                if (!record || record.archived || !evaluateNativeResourceAccess(draft, record, viewer).canRead) {
                    throw new AccessError(404, 'resource_not_found', '找不到可钉选的资源');
                }
                if (!list.includes(resourceId)) {
                    if (list.length >= NATIVE_MAX_EXECUTIVE_PINS) {
                        throw new AccessError(400, 'executive_pins_limit', `首屏直达坞最多钉选 ${NATIVE_MAX_EXECUTIVE_PINS} 项`);
                    }
                    list.push(resourceId);
                }
                draft.executivePinsByAccount[viewer.accountId] = list;
            } else {
                const next = list.filter((id) => id !== resourceId);
                if (next.length > 0) draft.executivePinsByAccount[viewer.accountId] = next;
                else delete draft.executivePinsByAccount[viewer.accountId];
            }
            return [...(draft.executivePinsByAccount[viewer.accountId] ?? [])];
        });
        return result;
    },

    reorderExecutivePins(resourceIds: string[], viewer: NativeViewerContext): string[] {
        if (!viewer.isExecutive && !isHubAdmin(viewer)) {
            throw new AccessError(403, 'executive_only', '仅高管或资源中心管理员可调整直达坞顺序');
        }
        const { result } = commitState((draft) => {
            const gIds = viewerGroupIds(draft, viewer.accountId);
            const cleaned = [...new Set(resourceIds)].filter((rid) => {
                const rec = draft.resources.find((r) => r.id === rid);
                return Boolean(rec && !rec.archived && evaluateNativeResourceAccess(draft, rec, viewer, gIds).canRead);
            }).slice(0, NATIVE_MAX_EXECUTIVE_PINS);
            if (cleaned.length > 0) draft.executivePinsByAccount[viewer.accountId] = cleaned;
            else delete draft.executivePinsByAccount[viewer.accountId];
            return cleaned;
        });
        return result;
    },

    setLike(resourceId: string, viewer: NativeViewerContext, liked: boolean, nowMs: number): { likedByMe: boolean; likeCount: number } {
        const { result } = commitState((draft) => {
            const record = draft.resources.find((r) => r.id === resourceId);
            if (!record || !evaluateNativeResourceAccess(draft, record, viewer).canRead) {
                throw new AccessError(404, 'resource_not_found', '找不到该资源或暂无权限');
            }
            const map = { ...(draft.likesByResource[resourceId] ?? {}) };
            if (liked) {
                if (!Object.prototype.hasOwnProperty.call(map, viewer.accountId)) {
                    map[viewer.accountId] = nowMs;
                }
                draft.likesByResource[resourceId] = map;
            } else {
                delete map[viewer.accountId];
                if (Object.keys(map).length > 0) draft.likesByResource[resourceId] = map;
                else delete draft.likesByResource[resourceId];
            }
            return {
                likedByMe: Object.prototype.hasOwnProperty.call(map, viewer.accountId),
                likeCount: Object.keys(map).length,
            };
        }, { broadcast: false });
        return result;
    },

    recordView(resourceId: string, viewer: NativeViewerContext, nowMs: number): { lastReadAt: number; openCount: number; viewCount: number } {
        const { result } = commitState((draft) => {
            const record = draft.resources.find((r) => r.id === resourceId);
            if (!record || !evaluateNativeResourceAccess(draft, record, viewer).canRead) {
                throw new AccessError(404, 'resource_not_found', '找不到该资源或暂无权限');
            }
            const map = { ...(draft.viewsByResource[resourceId] ?? {}) };
            const prev = map[viewer.accountId];
            const next: NativeViewReceipt = {
                lastReadAt: nowMs,
                openCount: (prev?.openCount ?? 0) + 1,
            };
            map[viewer.accountId] = next;
            draft.viewsByResource[resourceId] = map;
            return {
                lastReadAt: next.lastReadAt,
                openCount: next.openCount,
                viewCount: Object.keys(map).length,
            };
        }, { broadcast: false });
        return result;
    },

    createTopic(
        input: { name: string; project?: string | null; note?: string; items?: Array<{ resourceId: string; day?: string; stage?: string }> },
        actor: NativeViewerContext & { displayName: string },
        nowMs: number,
    ): ClientNativeTopic {
        const { result } = commitState((draft) => {
            if (draft.topics.length >= NATIVE_MAX_TOPICS) {
                throw new AccessError(400, 'topics_limit_reached', '专题数量已达上限');
            }
            const name = input.name.trim().slice(0, 80);
            if (!name) throw new AccessError(400, 'invalid_topic_name', '专题名称不能为空');
            const explicitProject = typeof input.project === 'string' ? input.project.trim().slice(0, 60) : '';
            const gIds = viewerGroupIds(draft, actor.accountId);
            const items: NativeTopicItem[] = [];
            const seen = new Set<string>();
            const defaultDay = new Date(nowMs).toISOString().slice(0, 10);
            for (const rawItem of input.items ?? []) {
                if (seen.has(rawItem.resourceId)) continue;
                const rec = draft.resources.find((r) => r.id === rawItem.resourceId);
                if (!rec || !evaluateNativeResourceAccess(draft, rec, actor, gIds).canRead) {
                    throw new AccessError(404, 'resource_not_found', '专题中包含无权查看或不存在的资源');
                }
                seen.add(rawItem.resourceId);
                items.push({
                    resourceId: rec.id,
                    day: (rawItem.day?.trim() || defaultDay).slice(0, 32),
                    ...(rawItem.stage?.trim() ? { stage: rawItem.stage.trim().slice(0, 48) } : {}),
                    addedBy: actor.accountId,
                    addedAt: nowMs,
                });
            }
            // Only persist explicitly chosen projects; implicit single-project inference is computed per viewer in presentTopicsForViewer.
            const topic: NativeTopicRecord = {
                id: makeNativeTopicId(),
                name,
                ...(explicitProject ? { project: explicitProject } : {}),
                note: (input.note ?? '').trim().slice(0, 400),
                items,
                createdBy: actor.accountId,
                createdByName: actor.displayName.slice(0, 80),
                createdAt: nowMs,
                updatedAt: nowMs,
            };
            draft.topics.unshift(topic);
            const visibleIds = new Set(items.map((i) => i.resourceId));
            return presentTopicsForViewer(draft, actor, visibleIds).find((t) => t.id === topic.id)!;
        });
        return result;
    },

    updateTopic(
        topicId: string,
        patch: { name?: string; project?: string | null; note?: string; leadResourceId?: string | null },
        actor: NativeViewerContext,
        nowMs: number,
    ): ClientNativeTopic {
        const { result } = commitState((draft) => {
            const topic = draft.topics.find((t) => t.id === topicId);
            if (!topic) throw new AccessError(404, 'topic_not_found', '找不到该专题');
            if (!isHubAdmin(actor) && topic.createdBy !== actor.accountId) {
                throw new AccessError(403, 'topic_manage_forbidden', '仅专题创建者或管理员可修改专题信息');
            }
            if (patch.name !== undefined) {
                const clean = patch.name.trim().slice(0, 80);
                if (!clean) throw new AccessError(400, 'invalid_topic_name', '专题名称不能为空');
                topic.name = clean;
            }
            if (patch.project !== undefined) {
                const cleanProj = typeof patch.project === 'string' ? patch.project.trim().slice(0, 60) : '';
                if (!cleanProj) delete topic.project;
                else topic.project = cleanProj;
            }
            if (patch.note !== undefined) {
                topic.note = patch.note.trim().slice(0, 400);
            }
            if (patch.leadResourceId !== undefined) {
                if (patch.leadResourceId === null || patch.leadResourceId === '') {
                    delete topic.leadResourceId;
                } else {
                    if (!topic.items.some((it) => it.resourceId === patch.leadResourceId)) {
                        throw new AccessError(400, 'invalid_lead_resource', '「以这份为准」必须指向专题内的资源');
                    }
                    topic.leadResourceId = patch.leadResourceId;
                }
            }
            topic.updatedAt = nowMs;
            const gIds = viewerGroupIds(draft, actor.accountId);
            const visibleIds = new Set(
                draft.resources.filter((r) => evaluateNativeResourceAccess(draft, r, actor, gIds).canRead).map((r) => r.id),
            );
            return presentTopicsForViewer(draft, actor, visibleIds).find((t) => t.id === topic.id)!;
        });
        return result;
    },

    deleteTopic(topicId: string, actor: NativeViewerContext): boolean {
        const { result } = commitState((draft) => {
            const idx = draft.topics.findIndex((t) => t.id === topicId);
            if (idx < 0) return false;
            const topic = draft.topics[idx];
            if (!isHubAdmin(actor) && topic.createdBy !== actor.accountId) {
                throw new AccessError(403, 'topic_manage_forbidden', '仅专题创建者或管理员可删除专题');
            }
            draft.topics.splice(idx, 1);
            for (const uid of Object.keys(draft.subscribedTopicsByAccount)) {
                draft.subscribedTopicsByAccount[uid] = draft.subscribedTopicsByAccount[uid].filter((tid) => tid !== topicId);
                if (draft.subscribedTopicsByAccount[uid].length === 0) {
                    delete draft.subscribedTopicsByAccount[uid];
                }
            }
            for (const uid of Object.keys(draft.topicOrderByAccount)) {
                draft.topicOrderByAccount[uid] = draft.topicOrderByAccount[uid].filter((tid) => tid !== topicId);
                if (draft.topicOrderByAccount[uid].length === 0) {
                    delete draft.topicOrderByAccount[uid];
                }
            }
            return true;
        });
        return result;
    },

    setTopicOrder(topicIds: readonly string[], viewer: NativeViewerContext): string[] {
        const { result } = commitState((draft) => {
            const gIds = viewerGroupIds(draft, viewer.accountId);
            const visibleIds = new Set(
                draft.resources.filter((r) => evaluateNativeResourceAccess(draft, r, viewer, gIds).canRead).map((r) => r.id),
            );
            const visibleTopics = presentTopicsForViewer(draft, viewer, visibleIds);
            const visibleTopicSet = new Set(visibleTopics.map((t) => t.id));
            const seen = new Set<string>();
            const ordered: string[] = [];
            for (const id of topicIds) {
                if (!visibleTopicSet.has(id) || seen.has(id)) continue;
                seen.add(id);
                ordered.push(id);
                if (ordered.length >= NATIVE_MAX_TOPICS) break;
            }
            for (const topic of visibleTopics) {
                if (seen.has(topic.id)) continue;
                seen.add(topic.id);
                ordered.push(topic.id);
                if (ordered.length >= NATIVE_MAX_TOPICS) break;
            }
            if (ordered.length > 0) {
                draft.topicOrderByAccount[viewer.accountId] = ordered;
            } else {
                delete draft.topicOrderByAccount[viewer.accountId];
            }
            return ordered;
        }, { broadcast: false });
        return result;
    },

    setTopicSubscription(topicId: string, viewer: NativeViewerContext, subscribed: boolean): string[] {
        const { result } = commitState((draft) => {
            const gIds = viewerGroupIds(draft, viewer.accountId);
            const visibleIds = new Set(
                draft.resources.filter((r) => evaluateNativeResourceAccess(draft, r, viewer, gIds).canRead).map((r) => r.id),
            );
            const visibleTopics = presentTopicsForViewer(draft, viewer, visibleIds);
            const visibleTopicIds = new Set(visibleTopics.map((t) => t.id));
            const currentList = [...(draft.subscribedTopicsByAccount[viewer.accountId] ?? [])];
            if (subscribed) {
                if (!visibleTopicIds.has(topicId)) {
                    throw new AccessError(404, 'topic_not_found', '找不到该专题或暂无权限订阅');
                }
                if (!currentList.includes(topicId)) {
                    currentList.unshift(topicId);
                }
                draft.subscribedTopicsByAccount[viewer.accountId] = currentList.slice(0, NATIVE_MAX_SUBSCRIBED_TOPICS);
            } else {
                const next = currentList.filter((id) => id !== topicId);
                if (next.length > 0) draft.subscribedTopicsByAccount[viewer.accountId] = next;
                else delete draft.subscribedTopicsByAccount[viewer.accountId];
            }
            return (draft.subscribedTopicsByAccount[viewer.accountId] ?? []).filter((id) => visibleTopicIds.has(id));
        }, { broadcast: false });
        return result;
    },

    listTopicSubscribersForResource(
        topicId: string,
        resourceId: string,
        candidates: ReadonlyArray<{ id: string; role: AccountRole; isExecutive: boolean; isResourceHubAdmin?: boolean }>,
        excludeAccountId?: string | null,
    ): { topicName: string; resourceName: string; subscriberAccountIds: string[] } | null {
        const state = readState();
        const topic = state.topics.find((t) => t.id === topicId);
        const record = state.resources.find((r) => r.id === resourceId);
        if (!topic || !record) return null;
        const candidateById = new Map(candidates.map((c) => [c.id, c]));
        const subscriberAccountIds: string[] = [];
        for (const [accountId, topicIds] of Object.entries(state.subscribedTopicsByAccount)) {
            if (accountId === excludeAccountId) continue;
            if (!topicIds.includes(topicId)) continue;
            const member = candidateById.get(accountId);
            if (!member) continue;
            const access = evaluateNativeResourceAccess(state, record, {
                accountId: member.id,
                role: member.role,
                isExecutive: member.isExecutive,
                isResourceHubAdmin: member.isResourceHubAdmin,
            });
            if (access.canRead) {
                subscriberAccountIds.push(accountId);
            }
        }
        return {
            topicName: topic.name,
            resourceName: record.name,
            subscriberAccountIds,
        };
    },

    upsertTopicItem(
        topicId: string,
        input: { resourceId: string; day?: string; stage?: string },
        actor: NativeViewerContext,
        nowMs: number,
    ): ClientNativeTopic {
        const { result } = commitState((draft) => {
            const topic = draft.topics.find((t) => t.id === topicId);
            if (!topic) throw new AccessError(404, 'topic_not_found', '找不到该专题');
            const gIds = viewerGroupIds(draft, actor.accountId);
            const visibleIds = new Set(
                draft.resources.filter((r) => evaluateNativeResourceAccess(draft, r, actor, gIds).canRead).map((r) => r.id),
            );
            const canSeeTopic = isHubAdmin(actor)
                || topic.createdBy === actor.accountId
                || topic.items.some((it) => visibleIds.has(it.resourceId));
            if (!canSeeTopic) {
                throw new AccessError(404, 'topic_not_found', '找不到该专题');
            }
            if (!visibleIds.has(input.resourceId)) {
                throw new AccessError(404, 'resource_not_found', '找不到该资源或暂无权限');
            }
            const defaultDay = new Date(nowMs).toISOString().slice(0, 10);
            const existing = topic.items.find((it) => it.resourceId === input.resourceId);
            if (existing) {
                const canModify = isHubAdmin(actor)
                    || topic.createdBy === actor.accountId
                    || existing.addedBy === actor.accountId;
                if (!canModify) {
                    throw new AccessError(403, 'topic_item_forbidden', '仅专题管理者或加入者本人可调整该条目时间与阶段');
                }
                if (input.day !== undefined) existing.day = input.day.trim().slice(0, 32);
                if (input.stage !== undefined) {
                    if (input.stage.trim()) existing.stage = input.stage.trim().slice(0, 48);
                    else delete existing.stage;
                }
            } else {
                if (topic.items.length >= 200) {
                    throw new AccessError(400, 'topic_items_limit', '单个专题条目数已达上限');
                }
                topic.items.push({
                    resourceId: input.resourceId,
                    day: (input.day?.trim() || defaultDay).slice(0, 32),
                    ...(input.stage?.trim() ? { stage: input.stage.trim().slice(0, 48) } : {}),
                    addedBy: actor.accountId,
                    addedAt: nowMs,
                });
            }
            topic.updatedAt = nowMs;
            return presentTopicsForViewer(draft, actor, visibleIds).find((t) => t.id === topic.id)!;
        });
        return result;
    },

    removeTopicItem(topicId: string, resourceId: string, actor: NativeViewerContext, nowMs: number): ClientNativeTopic {
        const { result } = commitState((draft) => {
            const topic = draft.topics.find((t) => t.id === topicId);
            if (!topic) throw new AccessError(404, 'topic_not_found', '找不到该专题');
            const itemIdx = topic.items.findIndex((it) => it.resourceId === resourceId);
            if (itemIdx < 0) throw new AccessError(404, 'topic_item_not_found', '专题中不存在该条目');
            const item = topic.items[itemIdx];
            const canRemove = isHubAdmin(actor)
                || topic.createdBy === actor.accountId
                || item.addedBy === actor.accountId;
            if (!canRemove) {
                throw new AccessError(403, 'topic_item_forbidden', '无权从专题移出该条目');
            }
            topic.items.splice(itemIdx, 1);
            if (topic.leadResourceId === resourceId) delete topic.leadResourceId;
            topic.updatedAt = nowMs;
            const gIds = viewerGroupIds(draft, actor.accountId);
            const visibleIds = new Set(
                draft.resources.filter((r) => evaluateNativeResourceAccess(draft, r, actor, gIds).canRead).map((r) => r.id),
            );
            return presentTopicsForViewer(draft, actor, visibleIds).find((t) => t.id === topic.id) ?? {
                id: topic.id,
                name: topic.name,
                ...(topic.project ? { project: topic.project } : {}),
                note: topic.note,
                items: [],
                createdBy: topic.createdBy,
                createdByName: topic.createdByName,
                createdAt: topic.createdAt,
                updatedAt: topic.updatedAt,
                canManage: isHubAdmin(actor) || topic.createdBy === actor.accountId,
                subscribed: (draft.subscribedTopicsByAccount[actor.accountId] ?? []).includes(topic.id),
            };
        });
        return result;
    },

    setFollowedAudiences(viewer: NativeViewerContext, audiences: string[]): string[] {
        const { result } = commitState((draft) => {
            const cleaned = normalizeAudienceList(audiences, NATIVE_MAX_FOLLOWED_AUDIENCES, 40);
            if (cleaned.length > 0) {
                draft.followedAudiencesByAccount[viewer.accountId] = cleaned;
            } else {
                delete draft.followedAudiencesByAccount[viewer.accountId];
            }
            return cleaned;
        });
        return result;
    },

    batchUpdateResources(
        input: {
            ids: string[];
            project?: string;
            type?: string;
            audiences?: string[];
            archived?: boolean;
        },
        actor: NativeViewerContext & { displayName: string },
        nowMs: number,
        opts?: { memberNames?: Readonly<Record<string, string>> },
    ): { updatedIds: string[]; pendingSupersedes: ClientNativeResource[]; skipped: BatchUpdateSkip[]; resources: ClientNativeResource[] } {
        const uniqueIds = [...new Set(input.ids)].slice(0, NATIVE_MAX_BATCH_IDS);
        const touchesMetadata = input.project !== undefined || input.type !== undefined || input.audiences !== undefined;
        if (!touchesMetadata && input.archived === undefined) {
            throw new AccessError(400, 'invalid_batch_update', '批量修改至少需指定一个目标字段');
        }
        const nextProject = input.project !== undefined ? input.project.trim() : undefined;
        const nextType = input.type !== undefined ? input.type.trim() : undefined;
        const nextAudiences = input.audiences !== undefined
            ? normalizeAudienceList(input.audiences, 12, 40)
            : undefined;

        const { result, state: committed } = commitState((draft) => {
            if (nextProject !== undefined && !draft.settings.projects.includes(nextProject)) {
                throw new AccessError(400, 'invalid_category', '所选项目不在允许列表中');
            }
            if (nextType !== undefined && !draft.settings.types.includes(nextType)) {
                throw new AccessError(400, 'invalid_category', '所选类型不在允许列表中');
            }
            const isAdmin = isHubAdmin(actor);
            const isExecControl = isAdmin || actor.isExecutive;
            const gIds = viewerGroupIds(draft, actor.accountId);
            const updatedIds: string[] = [];
            const pendingSupersededIds: string[] = [];
            const evictedAssets: string[] = [];
            const evictedBundles: string[] = [];
            const skipped: BatchUpdateSkip[] = [];

            for (const id of uniqueIds) {
                const idx = draft.resources.findIndex((r) => r.id === id);
                if (idx < 0) {
                    skipped.push({ id, reason: 'not_found' });
                    continue;
                }
                const current = draft.resources[idx];
                if (!evaluateNativeResourceAccess(draft, current, actor, gIds).canRead) {
                    skipped.push({ id, reason: 'not_found' });
                    continue;
                }
                const canEdit = isAdmin || current.createdBy === actor.accountId;
                if (touchesMetadata && !canEdit) {
                    skipped.push({ id, reason: 'forbidden' });
                    continue;
                }
                if (!touchesMetadata && input.archived !== undefined && !canEdit && !isExecControl) {
                    skipped.push({ id, reason: 'forbidden' });
                    continue;
                }

                const projectChanged = nextProject !== undefined && nextProject !== current.project;
                const typeChanged = nextType !== undefined && nextType !== current.type;
                const audiencesChanged = nextAudiences !== undefined && (
                    nextAudiences.length !== current.audiences.length
                    || nextAudiences.some((val, i) => val !== current.audiences[i])
                );
                const archiveChanged = input.archived !== undefined && input.archived !== current.archived;
                if (!projectChanged && !typeChanged && !audiencesChanged && !archiveChanged) {
                    skipped.push({ id, reason: 'no_change' });
                    continue;
                }

                const metadataChanged = projectChanged || typeChanged || audiencesChanged;
                const prevPolicy = (projectChanged || typeChanged) && current.inheritPermissions
                    ? resolveMatchedDefaultPolicy(draft, current)
                    : null;
                const candidate: NativeResourceRecord = {
                    ...current,
                    ...(projectChanged && nextProject ? { project: nextProject.slice(0, 60) } : {}),
                    ...(typeChanged && nextType ? { type: nextType.slice(0, 60) } : {}),
                    ...(audiencesChanged && nextAudiences ? { audiences: nextAudiences } : {}),
                    updatedAt: metadataChanged ? nowMs : current.updatedAt,
                    updatedBy: metadataChanged ? actor.accountId : current.updatedBy,
                    editRevision: metadataChanged ? makeNativeRevision(nowMs) : current.editRevision,
                };
                if (metadataChanged) {
                    const prevSnapshot = snapshotResourceRevision(draft, current, opts?.memberNames);
                    const nextVersionNumber = effectiveVersionNumber(current) + 1;
                    candidate.versionNumber = nextVersionNumber;
                    candidate.versionLabel = `V${nextVersionNumber}`;
                    delete candidate.changeNote;
                    const allRevs = [prevSnapshot, ...(current.revisions ?? [])];
                    candidate.revisions = allRevs.slice(0, NATIVE_MAX_REVISIONS_PER_RESOURCE);
                    for (const evicted of allRevs.slice(NATIVE_MAX_REVISIONS_PER_RESOURCE)) {
                        if (evicted.assetFile) evictedAssets.push(evicted.assetFile);
                        if (evicted.bundleId) evictedBundles.push(evicted.bundleId);
                    }
                    if ((current.reviewStatus ?? 'approved') === 'pending') {
                        pendingSupersededIds.push(id);
                    }
                }
                // Fail-closed: if moving project/type would detach a resource from a restrictive default policy,
                // snapshot the prior policy as explicit permissions so a batch move never silently widens access.
                if (prevPolicy) {
                    const prevRestrictive = prevPolicy.permissions.read !== 'all' || prevPolicy.permissions.download !== 'readers';
                    const nextPolicy = resolveMatchedDefaultPolicy(draft, candidate);
                    if (prevRestrictive && nextPolicy?.id !== prevPolicy.id) {
                        candidate.inheritPermissions = false;
                        candidate.permissions = clonePermissions(prevPolicy.permissions);
                    }
                }
                if (archiveChanged && input.archived !== undefined) {
                    candidate.archived = input.archived;
                    if (input.archived) {
                        candidate.archivedAt = nowMs;
                        candidate.archivedBy = actor.accountId;
                        candidate.archivedByName = actor.displayName.slice(0, 80);
                        candidate.pinnedGlobally = false;
                        delete candidate.pinnedGloballyAt;
                        delete candidate.pinnedGloballyBy;
                    } else {
                        delete candidate.archivedAt;
                        delete candidate.archivedBy;
                        delete candidate.archivedByName;
                    }
                }
                draft.resources[idx] = assertValidResourceRecord(candidate);
                updatedIds.push(id);
            }
            return { updatedIds, pendingSupersededIds, evictedAssets, evictedBundles, skipped };
        });

        for (const asset of result.evictedAssets) {
            cleanupUnreferencedAsset(committed, asset);
        }
        for (const b of result.evictedBundles) {
            cleanupUnreferencedBundle(committed, b);
        }

        const resources: ClientNativeResource[] = [];
        const pendingSupersededSet = new Set(result.pendingSupersededIds);
        const pendingSupersedes: ClientNativeResource[] = [];
        for (const id of result.updatedIds) {
            const found = this.getResourceForViewer(id, actor, { memberNames: opts?.memberNames });
            if (found) {
                resources.push(found.client);
                if (pendingSupersededSet.has(id) && found.client.reviewStatus === 'pending') {
                    pendingSupersedes.push(found.client);
                }
            }
        }
        return {
            updatedIds: result.updatedIds,
            pendingSupersedes,
            skipped: result.skipped,
            resources,
        };
    },

    batchGroupAccess(
        input: {
            ids: string[];
            groupIds: string[];
            mode: BatchGroupAccessMode;
            matchAudienceTags?: boolean;
            dryRun?: boolean;
        },
        actor: NativeViewerContext,
        nowMs: number,
    ): {
        dryRun: boolean;
        batchId?: string;
        undoExpiresAt?: number;
        planned: BatchGroupAccessPlanItem[];
        updatedIds: string[];
        skipped: BatchGroupAccessSkip[];
    } {
        if (!isHubAdmin(actor)) {
            throw new AccessError(403, 'admin_only', '仅资源中心管理员或系统管理员可执行批量按组授权');
        }
        const uniqueIds = [...new Set(input.ids)].slice(0, NATIVE_MAX_BATCH_IDS);
        const uniqueGroupIds = [...new Set(input.groupIds)].slice(0, NATIVE_MAX_GROUPS);
        // Grant modes match audience tags by default; revoke defaults to direct removal across all selected items.
        const matchAudienceTags = input.matchAudienceTags ?? (input.mode !== 'revoke');
        const dryRun = input.dryRun === true;

        const computePlan = (state: PersistedNativeResourceHubState) => {
            const groupById = new Map(state.settings.accessGroups.map((g) => [g.id, g]));
            for (const gid of uniqueGroupIds) {
                if (!groupById.has(gid)) {
                    throw new AccessError(400, 'invalid_access_group', '所选权限组不存在，请刷新后重试');
                }
            }
            const planned: Array<{
                idx: number;
                item: BatchGroupAccessPlanItem;
                prevInherit: boolean;
                prevPermissions?: ResourcePermissions;
                prevMatchedPolicy: NativeDefaultPolicy | null;
            }> = [];
            const skipped: BatchGroupAccessSkip[] = [];

            for (const id of uniqueIds) {
                const idx = state.resources.findIndex((r) => r.id === id);
                if (idx < 0) {
                    skipped.push({ id, name: '', reason: 'not_found' });
                    continue;
                }
                const rec = state.resources[idx];
                if (rec.archived && input.mode !== 'revoke') {
                    skipped.push({ id, name: rec.name, reason: 'archived' });
                    continue;
                }
                if (input.mode === 'read_download' && !rec.hosted && rec.kind !== 'hosted_bundle') {
                    skipped.push({ id, name: rec.name, reason: 'not_hosted' });
                    continue;
                }
                const audienceSet = new Set(rec.audiences.map((a) => a.trim().toLowerCase()).filter(Boolean));
                const matchedGroupIds = matchAudienceTags
                    ? uniqueGroupIds.filter((gid) => audienceSet.has(groupById.get(gid)!.name.trim().toLowerCase()))
                    : [...uniqueGroupIds];
                if (matchedGroupIds.length === 0) {
                    skipped.push({ id, name: rec.name, reason: 'no_audience_match' });
                    continue;
                }

                const prevMatchedPolicy = resolveMatchedDefaultPolicy(state, rec);
                const effective = resolveEffectivePermissions(state, rec);
                const baseline: ResourcePermissions = effective
                    ? clonePermissions(effective)
                    : { read: 'private', download: 'private', readers: [], downloaders: [], readGroups: [], downloadGroups: [] };
                const next = clonePermissions(baseline);
                const targetSet = new Set(matchedGroupIds);

                if (input.mode === 'read') {
                    if (next.read === 'all') {
                        skipped.push({ id, name: rec.name, reason: 'already_open_to_all' });
                        continue;
                    }
                    if (next.read === 'private') {
                        next.read = 'selected';
                        next.readGroups = [...matchedGroupIds];
                        next.download = 'private';
                        next.downloaders = [];
                        next.downloadGroups = [];
                    } else {
                        const missingRead = matchedGroupIds.filter((g) => !next.readGroups.includes(g));
                        if (missingRead.length === 0) {
                            skipped.push({ id, name: rec.name, reason: 'no_change' });
                            continue;
                        }
                        if (next.download === 'readers') {
                            skipped.push({ id, name: rec.name, reason: 'download_follows_readers' });
                            continue;
                        }
                        next.readGroups = [...next.readGroups, ...missingRead];
                    }
                } else if (input.mode === 'read_download') {
                    if (next.read === 'all' && next.download === 'readers') {
                        skipped.push({ id, name: rec.name, reason: 'already_open_to_all' });
                        continue;
                    }
                    if (next.read === 'all') {
                        const missingDl = matchedGroupIds.filter((g) => !next.downloadGroups.includes(g));
                        if (next.download === 'selected' && missingDl.length === 0) {
                            skipped.push({ id, name: rec.name, reason: 'no_change' });
                            continue;
                        }
                        next.download = 'selected';
                        next.downloadGroups = [...next.downloadGroups, ...missingDl];
                    } else if (next.read === 'private') {
                        next.read = 'selected';
                        next.readGroups = [...matchedGroupIds];
                        next.download = 'selected';
                        next.downloadGroups = [...matchedGroupIds];
                    } else {
                        const missingRead = matchedGroupIds.filter((g) => !next.readGroups.includes(g));
                        next.readGroups = [...next.readGroups, ...missingRead];
                        if (next.download === 'readers') {
                            if (missingRead.length === 0) {
                                skipped.push({ id, name: rec.name, reason: 'no_change' });
                                continue;
                            }
                        } else {
                            const missingDl = matchedGroupIds.filter((g) => !next.downloadGroups.includes(g));
                            if (missingRead.length === 0 && next.download === 'selected' && missingDl.length === 0) {
                                skipped.push({ id, name: rec.name, reason: 'no_change' });
                                continue;
                            }
                            next.download = 'selected';
                            next.downloadGroups = [...next.downloadGroups, ...missingDl];
                        }
                    }
                } else {
                    if (rec.source === 'catalog' && !rec.permissions) {
                        skipped.push({ id, name: rec.name, reason: 'no_change' });
                        continue;
                    }
                    if (next.read === 'all' && next.download !== 'selected') {
                        skipped.push({ id, name: rec.name, reason: 'open_to_all_not_group_scoped' });
                        continue;
                    }
                    const hadRead = next.readGroups.some((g) => targetSet.has(g));
                    const hadDl = next.downloadGroups.some((g) => targetSet.has(g));
                    if (!hadRead && !hadDl) {
                        skipped.push({ id, name: rec.name, reason: 'no_change' });
                        continue;
                    }
                    next.readGroups = next.readGroups.filter((g) => !targetSet.has(g));
                    next.downloadGroups = next.downloadGroups.filter((g) => !targetSet.has(g));
                    if (next.read === 'selected' && next.readers.length === 0 && next.readGroups.length === 0) {
                        next.read = 'private';
                        next.download = 'private';
                        next.downloaders = [];
                        next.downloadGroups = [];
                    } else if (next.download === 'selected' && next.downloaders.length === 0 && next.downloadGroups.length === 0) {
                        next.download = 'private';
                    }
                }

                const validated = validateResourcePermissions(next, state.settings.accessGroups);
                if (effective && permissionsEqual(effective, validated)) {
                    skipped.push({ id, name: rec.name, reason: 'no_change' });
                    continue;
                }
                planned.push({
                    idx,
                    prevInherit: rec.inheritPermissions,
                    prevPermissions: rec.permissions ? clonePermissions(rec.permissions) : undefined,
                    prevMatchedPolicy,
                    item: {
                        id: rec.id,
                        name: rec.name,
                        matchedGroupIds,
                        matchedGroupNames: matchedGroupIds.map((gid) => groupById.get(gid)!.name),
                        beforePermissions: effective ? clonePermissions(effective) : null,
                        afterPermissions: validated,
                    },
                });
            }
            return { planned, skipped };
        };

        if (dryRun) {
            const state = readState();
            const { planned, skipped } = computePlan(state);
            return {
                dryRun: true,
                planned: planned.map((p) => p.item),
                updatedIds: [],
                skipped,
            };
        }

        const { result } = commitState((draft) => {
            const { planned, skipped } = computePlan(draft);
            const undoEntries: BatchGroupAccessUndoEntry[] = [];
            const updatedIds: string[] = [];

            for (const entry of planned) {
                const current = draft.resources[entry.idx];
                const appliedRevision = makeNativeRevision(nowMs);
                const updated = assertValidResourceRecord({
                    ...current,
                    inheritPermissions: false,
                    permissions: clonePermissions(entry.item.afterPermissions),
                    updatedAt: nowMs,
                    updatedBy: actor.accountId,
                    editRevision: appliedRevision,
                });
                draft.resources[entry.idx] = updated;
                updatedIds.push(updated.id);
                undoEntries.push({
                    resourceId: updated.id,
                    appliedRevision,
                    appliedArchived: updated.archived,
                    appliedPermissions: clonePermissions(entry.item.afterPermissions),
                    prevInheritPermissions: entry.prevInherit,
                    ...(entry.prevPermissions ? { prevPermissions: clonePermissions(entry.prevPermissions) } : {}),
                    prevMatchedDefaultPolicyId: entry.prevMatchedPolicy?.id ?? null,
                    ...(entry.prevMatchedPolicy
                        ? { prevMatchedPolicyPermissions: clonePermissions(entry.prevMatchedPolicy.permissions) }
                        : {}),
                });
            }
            return { planned: planned.map((p) => p.item), updatedIds, skipped, undoEntries };
        });

        let batchId: string | undefined;
        let undoExpiresAt: number | undefined;
        if (result.undoEntries.length > 0) {
            pruneExpiredUndoBatches(nowMs);
            // Enforce per-admin cap first so one admin's bulk work cannot evict another admin's active undo token.
            const mineKeys = [...batchGroupAccessUndoStore.entries()]
                .filter(([, rec]) => rec.actorAccountId === actor.accountId)
                .map(([key]) => key);
            while (mineKeys.length >= NATIVE_BATCH_UNDO_MAX_PER_ADMIN) {
                const evictKey = mineKeys.shift();
                if (evictKey) batchGroupAccessUndoStore.delete(evictKey);
            }
            while (batchGroupAccessUndoStore.size >= NATIVE_BATCH_UNDO_MAX_ENTRIES) {
                const oldestKey = batchGroupAccessUndoStore.keys().next().value;
                if (oldestKey === undefined) break;
                batchGroupAccessUndoStore.delete(oldestKey);
            }
            batchId = makeBatchGroupAccessId();
            undoExpiresAt = nowMs + NATIVE_BATCH_UNDO_TTL_MS;
            batchGroupAccessUndoStore.set(batchId, {
                batchId,
                actorAccountId: actor.accountId,
                storeFilePath: storePath(),
                createdAt: nowMs,
                expiresAt: undoExpiresAt,
                entries: result.undoEntries,
            });
        }

        return {
            dryRun: false,
            ...(batchId ? { batchId, undoExpiresAt } : {}),
            planned: result.planned,
            updatedIds: result.updatedIds,
            skipped: result.skipped,
        };
    },

    undoBatchGroupAccess(
        batchId: string,
        actor: NativeViewerContext,
        nowMs: number,
    ): { restoredIds: string[]; conflicts: BatchGroupAccessUndoConflict[] } {
        if (!isHubAdmin(actor)) {
            throw new AccessError(403, 'admin_only', '仅资源中心管理员或系统管理员可撤销批量授权');
        }
        pruneExpiredUndoBatches(nowMs);
        const batch = batchGroupAccessUndoStore.get(batchId);
        if (!batch || batch.storeFilePath !== storePath() || batch.actorAccountId !== actor.accountId || batch.expiresAt <= nowMs) {
            throw new AccessError(404, 'undo_batch_expired', '撤销凭证不存在或已超过 10 分钟有效期');
        }

        const { result } = commitState((draft) => {
            const restoredIds: string[] = [];
            const conflicts: BatchGroupAccessUndoConflict[] = [];

            for (const entry of batch.entries) {
                const idx = draft.resources.findIndex((r) => r.id === entry.resourceId);
                if (idx < 0) {
                    conflicts.push({ id: entry.resourceId, reason: 'deleted' });
                    continue;
                }
                const current = draft.resources[idx];
                if (
                    current.editRevision !== entry.appliedRevision
                    || current.archived !== entry.appliedArchived
                    || current.inheritPermissions !== false
                    || !permissionsEqual(current.permissions, entry.appliedPermissions)
                ) {
                    conflicts.push({ id: current.id, name: current.name, reason: 'modified_since_batch' });
                    continue;
                }
                if (entry.prevInheritPermissions) {
                    const candidateInherit: NativeResourceRecord = {
                        ...current,
                        inheritPermissions: true,
                    };
                    delete candidateInherit.permissions;
                    const nowPolicy = resolveMatchedDefaultPolicy(draft, candidateInherit);
                    const policyChanged = (nowPolicy?.id ?? null) !== entry.prevMatchedDefaultPolicyId
                        || (entry.prevMatchedPolicyPermissions !== undefined
                            && !permissionsEqual(nowPolicy?.permissions, entry.prevMatchedPolicyPermissions));
                    if (policyChanged) {
                        conflicts.push({ id: current.id, name: current.name, reason: 'policy_changed_since_batch' });
                        continue;
                    }
                    draft.resources[idx] = assertValidResourceRecord({
                        ...candidateInherit,
                        updatedAt: nowMs,
                        updatedBy: actor.accountId,
                        editRevision: makeNativeRevision(nowMs),
                    });
                    restoredIds.push(current.id);
                } else {
                    const restoredPerm = entry.prevPermissions ? clonePermissions(entry.prevPermissions) : undefined;
                    if (restoredPerm) {
                        canonicalizeStoredGroupRefs(restoredPerm, draft.settings.accessGroups);
                    }
                    const nextRec: NativeResourceRecord = {
                        ...current,
                        inheritPermissions: false,
                        updatedAt: nowMs,
                        updatedBy: actor.accountId,
                        editRevision: makeNativeRevision(nowMs),
                    };
                    if (restoredPerm) nextRec.permissions = restoredPerm;
                    else delete nextRec.permissions;
                    draft.resources[idx] = assertValidResourceRecord(nextRec);
                    restoredIds.push(current.id);
                }
            }
            return { restoredIds, conflicts };
        });

        batchGroupAccessUndoStore.delete(batchId);
        return result;
    },
};
