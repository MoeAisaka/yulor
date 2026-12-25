import * as z from 'zod';

/**
 * Fixed-directory projects for the sidebar: a person pins a folder (on one of
 * their own PCs, or on a host machine) and every conversation that works in
 * that folder or any folder below it is listed under the project.
 *
 * Everything here is pure so the matching rules can be tested on their own;
 * the writes live with the components that call them.
 */

export const MAX_PINNED_PROJECTS = 50;
/** Manual per-session assignments kept in synced settings; the oldest drop first. */
export const MAX_SESSION_PROJECT_OVERRIDES = 500;
/** Override value meaning "keep this session out of every project", even when its folder matches. */
export const SESSION_PROJECT_NONE = '__none__';

export const SESSION_LIST_VIEW_MODES = ['auto', 'all', 'projects'] as const;
export type SessionListViewMode = typeof SESSION_LIST_VIEW_MODES[number];
export type EffectiveSessionListViewMode = Exclude<SessionListViewMode, 'auto'>;

/**
 * `manual`: a plain named category with no folder (sessions join only by manual assignment).
 * `lan`: bound to a folder on one of the person's own PCs. `host`: bound to a host machine folder.
 */
export const PINNED_PROJECT_KINDS = ['manual', 'lan', 'host'] as const;
export type PinnedProjectKind = typeof PINNED_PROJECT_KINDS[number];

export const PinnedProjectSchema = z.object({
    id: z.string().min(1).max(64),
    name: z.string().min(1).max(120),
    kind: z.enum(PINNED_PROJECT_KINDS),
    alias: z.string().min(1).max(64).optional(),
    machineId: z.string().min(1).max(128).optional(),
    path: z.string().max(1024),
    os: z.string().max(16).optional(),
    collapsed: z.boolean().optional(),
    createdAt: z.number(),
    updatedAt: z.number(),
}).refine((project) => {
    if (project.kind === 'manual') return project.path.trim() === '';
    if (project.kind === 'lan') return Boolean(project.alias?.trim()) && Boolean(project.path.trim());
    return Boolean(project.machineId?.trim()) && Boolean(project.path.trim());
}, {
    message: 'A manual category has no folder; a personal PC project needs an alias and a folder; a host project needs a machine id and a folder',
});
export type PinnedProject = z.infer<typeof PinnedProjectSchema>;

export const SessionProjectOverridesSchema = z.record(z.string(), z.string().min(1).max(64).nullable());
export type SessionProjectOverrides = Record<string, string | null>;

/** Keeps every valid project, drops duplicates by id, and caps the list. */
export function parsePinnedProjects(raw: unknown): PinnedProject[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: PinnedProject[] = [];
    for (const item of raw) {
        if (out.length >= MAX_PINNED_PROJECTS) break;
        const parsed = PinnedProjectSchema.safeParse(item);
        if (!parsed.success || seen.has(parsed.data.id)) continue;
        seen.add(parsed.data.id);
        out.push(parsed.data);
    }
    return out;
}

/** Keeps valid override entries, never more than the cap (newest entries win). */
export function parseSessionProjectOverrides(raw: unknown): SessionProjectOverrides {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const entries: Array<[string, string | null]> = [];
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        if (key === '__proto__' || !key) continue;
        if (value === null) entries.push([key, null]);
        else if (typeof value === 'string' && value.length >= 1 && value.length <= 64) entries.push([key, value]);
    }
    return Object.fromEntries(entries.slice(-MAX_SESSION_PROJECT_OVERRIDES));
}

/** Merges an override delta: a null entry is the same as no entry, so it is removed. */
export function mergeSessionProjectOverrides(
    existing: SessionProjectOverrides | null | undefined,
    delta: SessionProjectOverrides | null | undefined,
): SessionProjectOverrides {
    const merged: SessionProjectOverrides = { ...(existing ?? {}) };
    for (const [key, value] of Object.entries(delta ?? {})) {
        if (key === '__proto__') continue;
        delete merged[key];
        if (value !== null && value !== undefined) merged[key] = value;
    }
    for (const [key, value] of Object.entries(merged)) {
        if (value === null || value === undefined) delete merged[key];
    }
    const keys = Object.keys(merged);
    if (keys.length <= MAX_SESSION_PROJECT_OVERRIDES) return merged;
    return Object.fromEntries(keys.slice(-MAX_SESSION_PROJECT_OVERRIDES).map((key) => [key, merged[key]]));
}

/** `auto` means: the project view once there is a project, the plain list before. */
export function resolveSessionListViewMode(
    mode: SessionListViewMode | null | undefined,
    projects: readonly unknown[] | null | undefined,
): EffectiveSessionListViewMode {
    if (mode === 'all' || mode === 'projects') return mode;
    return (projects?.length ?? 0) > 0 ? 'projects' : 'all';
}

export function isSessionListViewMode(value: unknown): value is SessionListViewMode {
    return typeof value === 'string' && (SESSION_LIST_VIEW_MODES as readonly string[]).includes(value);
}

//
// Paths
//

/**
 * Forward slashes, no surrounding blanks, no repeated or trailing slashes.
 * The root (`/`), a drive root (`C:/`) and the UNC prefix (`//`) survive.
 */
export function normalizeProjectPath(path: string | null | undefined): string {
    let clean = (path ?? '').trim().replace(/\\/g, '/');
    if (!clean) return '';
    const unc = /^\/\/[^/]/.test(clean);
    clean = clean.replace(/\/{2,}/g, '/');
    if (unc) clean = `/${clean}`;
    if (/^[a-zA-Z]:$/.test(clean)) return `${clean}/`;
    while (clean.length > 1 && clean.endsWith('/')) {
        if (/^[a-zA-Z]:\/$/.test(clean)) break;
        clean = clean.slice(0, -1);
    }
    return clean;
}

export function isWindowsProjectPath(path: string | null | undefined, os?: string | null): boolean {
    if (os && os.toLowerCase() === 'windows') return true;
    const clean = (path ?? '').trim().replace(/\\/g, '/');
    return /^[a-zA-Z]:(\/|$)/.test(clean) || /^\/\/[^/]/.test(clean);
}

/** The form two paths are compared in: Windows paths ignore case, POSIX paths do not. */
export function projectPathKey(path: string | null | undefined, os?: string | null): string {
    const normalized = normalizeProjectPath(path);
    return isWindowsProjectPath(path, os) ? normalized.toLowerCase() : normalized;
}

/** True when `target` is the root itself or any folder below it. */
export function isPathWithinProjectRoot(target: string | null | undefined, root: string | null | undefined, os?: string | null): boolean {
    const rootKey = projectPathKey(root, os);
    if (!rootKey) return false;
    const windows = isWindowsProjectPath(root, os) || isWindowsProjectPath(target, os);
    const targetKey = windows ? normalizeProjectPath(target).toLowerCase() : normalizeProjectPath(target);
    const rootCompare = windows ? rootKey.toLowerCase() : rootKey;
    if (!targetKey) return false;
    if (targetKey === rootCompare) return true;
    return targetKey.startsWith(rootCompare.endsWith('/') ? rootCompare : `${rootCompare}/`);
}

export function normalizeProjectAlias(alias: string | null | undefined): string {
    return (alias ?? '').trim().toLowerCase();
}

/** Last folder name of a path, or the path itself for a root. */
export function pinnedProjectBasename(path: string | null | undefined): string {
    const normalized = normalizeProjectPath(path);
    if (!normalized) return '';
    const segments = normalized.split('/').filter(Boolean);
    return segments[segments.length - 1] ?? normalized;
}

//
// Matching
//

/** The few session fields matching reads, so tests and callers need no full Session. */
export interface PinnedProjectSessionLike {
    id: string;
    active?: boolean;
    thinking?: boolean;
    metadata?: {
        machineId?: string | null;
        path?: string | null;
        boundLanWorkspace?: { alias: string; path: string; os?: string | null } | null;
    } | null;
}

function projectMatchesSession(project: PinnedProject, session: PinnedProjectSessionLike): boolean {
    // Manual categories hold only sessions assigned to them by hand.
    if (project.kind === 'manual' || !project.path.trim()) return false;
    const metadata = session.metadata;
    if (!metadata) return false;
    if (project.kind === 'lan') {
        const bound = metadata.boundLanWorkspace;
        if (!bound || !project.alias) return false;
        if (normalizeProjectAlias(bound.alias) !== normalizeProjectAlias(project.alias)) return false;
        return isPathWithinProjectRoot(bound.path, project.path, project.os ?? bound.os ?? null);
    }
    if (!project.machineId || !metadata.machineId || metadata.machineId !== project.machineId) return false;
    return isPathWithinProjectRoot(metadata.path, project.path, project.os ?? null);
}

/**
 * The project a session belongs to: a manual assignment first, then the
 * deepest pinned folder that holds the session's folder.
 */
export function matchSessionToPinnedProject<T extends PinnedProject>(
    session: PinnedProjectSessionLike,
    projects: readonly T[],
    overrides?: SessionProjectOverrides | null,
): T | null {
    const override = overrides?.[session.id];
    if (override === SESSION_PROJECT_NONE) return null;
    if (override) {
        const assigned = projects.find((project) => project.id === override);
        if (assigned) return assigned;
    }
    let best: T | null = null;
    let bestLength = -1;
    for (const project of projects) {
        if (!projectMatchesSession(project, session)) continue;
        const length = normalizeProjectPath(project.path).length;
        if (length > bestLength) {
            best = project;
            bestLength = length;
        }
    }
    return best;
}

export interface PinnedProjectGroup<S extends PinnedProjectSessionLike, P extends PinnedProject = PinnedProject> {
    project: P;
    sessions: S[];
    activeCount: number;
    thinkingCount: number;
    unreadCount: number;
}

export interface PinnedProjectGrouping<S extends PinnedProjectSessionLike, P extends PinnedProject = PinnedProject> {
    groups: Array<PinnedProjectGroup<S, P>>;
    ungroupedSessions: S[];
}

/** Splits sessions into project groups (in project order) and the rest, keeping each list's order. */
export function groupSessionsByPinnedProjects<S extends PinnedProjectSessionLike, P extends PinnedProject = PinnedProject>(
    sessions: readonly S[],
    projects: readonly P[],
    options?: { overrides?: SessionProjectOverrides | null; unreadIds?: ReadonlySet<string> | null },
): PinnedProjectGrouping<S, P> {
    const groups = projects.map<PinnedProjectGroup<S, P>>((project) => ({
        project,
        sessions: [],
        activeCount: 0,
        thinkingCount: 0,
        unreadCount: 0,
    }));
    const byId = new Map(groups.map((group) => [group.project.id, group]));
    const ungroupedSessions: S[] = [];
    for (const session of sessions) {
        const project = projects.length > 0 ? matchSessionToPinnedProject(session, projects, options?.overrides) : null;
        const group = project ? byId.get(project.id) : undefined;
        if (!group) {
            ungroupedSessions.push(session);
            continue;
        }
        group.sessions.push(session);
        if (session.active) group.activeCount += 1;
        if (session.thinking) group.thinkingCount += 1;
        if (options?.unreadIds?.has(session.id)) group.unreadCount += 1;
    }
    return { groups, ungroupedSessions };
}

//
// Editing (pure: each returns a new list)
//

export interface PinnedProjectDraft {
    name?: string | null;
    kind: PinnedProjectKind;
    alias?: string | null;
    machineId?: string | null;
    /** Required for `lan` / `host`; ignored for `manual`. */
    path?: string | null;
    os?: string | null;
}

let idCounter = 0;
export function createPinnedProjectId(now = Date.now()): string {
    idCounter = (idCounter + 1) % 1_000_000;
    return `pp_${now.toString(36)}_${idCounter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** A valid project from a draft, or null when the draft is missing what its kind needs. */
export function buildPinnedProject(draft: PinnedProjectDraft, now = Date.now(), id = createPinnedProjectId(now)): PinnedProject | null {
    if (draft.kind === 'manual') {
        const manualName = (draft.name ?? '').trim();
        if (!manualName) return null;
        const manual = PinnedProjectSchema.safeParse({ id, name: manualName.slice(0, 120), kind: 'manual', path: '', createdAt: now, updatedAt: now });
        return manual.success ? manual.data : null;
    }
    const path = (draft.path ?? '').trim();
    if (!path) return null;
    const name = (draft.name ?? '').trim() || pinnedProjectBasename(path) || path;
    const parsed = PinnedProjectSchema.safeParse({
        id,
        name: name.slice(0, 120),
        kind: draft.kind,
        ...(draft.kind === 'lan' && draft.alias ? { alias: draft.alias.trim() } : {}),
        ...(draft.kind === 'host' && draft.machineId ? { machineId: draft.machineId } : {}),
        path,
        ...(draft.os ? { os: draft.os } : {}),
        createdAt: now,
        updatedAt: now,
    });
    return parsed.success ? parsed.data : null;
}

/** The project already pinned at the same place (same device and same folder), if any. */
export function findEquivalentPinnedProject(projects: readonly PinnedProject[], draft: PinnedProjectDraft, ignoreId?: string): PinnedProject | null {
    if (draft.kind === 'manual') {
        // Manual categories have no folder: only the same name (ignoring case) counts as the same category.
        const nameKey = (draft.name ?? '').trim().toLowerCase();
        if (!nameKey) return null;
        return projects.find((project) => project.id !== ignoreId && project.kind === 'manual' && project.name.trim().toLowerCase() === nameKey) ?? null;
    }
    const key = projectPathKey(draft.path, draft.os);
    if (!key) return null;
    return projects.find((project) => {
        if (project.id === ignoreId || project.kind !== draft.kind) return false;
        if (project.kind === 'lan' && normalizeProjectAlias(project.alias) !== normalizeProjectAlias(draft.alias)) return false;
        if (project.kind === 'host' && project.machineId !== draft.machineId) return false;
        return projectPathKey(project.path, project.os ?? draft.os) === key;
    }) ?? null;
}

export function addPinnedProject(projects: readonly PinnedProject[], project: PinnedProject): PinnedProject[] {
    const rest = projects.filter((item) => item.id !== project.id);
    return [...rest, project].slice(-MAX_PINNED_PROJECTS);
}

export function updatePinnedProject(
    projects: readonly PinnedProject[],
    id: string,
    patch: Partial<Omit<PinnedProject, 'id' | 'createdAt'>>,
    now = Date.now(),
): PinnedProject[] {
    return projects.map((project) => {
        if (project.id !== id) return project;
        // Keep the id so manual session assignments survive adding or clearing a folder.
        const next: PinnedProject = { ...project, ...patch, updatedAt: now };
        if (next.kind === 'manual') {
            next.path = '';
            delete next.alias;
            delete next.machineId;
            delete next.os;
        } else if (next.kind === 'lan') {
            delete next.machineId;
        } else {
            delete next.alias;
        }
        const parsed = PinnedProjectSchema.safeParse(next);
        return parsed.success ? parsed.data : project;
    });
}

export function removePinnedProject(projects: readonly PinnedProject[], id: string): PinnedProject[] {
    return projects.filter((project) => project.id !== id);
}

/** `id` placed directly before or after `targetId`. Returns the same array when nothing moves. */
export function reorderPinnedProjects(projects: readonly PinnedProject[], id: string, targetId: string, after: boolean): readonly PinnedProject[] {
    const moved = projects.find((project) => project.id === id);
    if (!moved || id === targetId) return projects;
    const rest = projects.filter((project) => project.id !== id);
    const target = rest.findIndex((project) => project.id === targetId);
    if (target < 0) return projects;
    const next = [...rest.slice(0, target + (after ? 1 : 0)), moved, ...rest.slice(target + (after ? 1 : 0))];
    return next.every((project, index) => project === projects[index]) ? projects : next;
}

/** `id` moved `delta` places, stopping at either end. Returns the same array when nothing moves. */
export function movePinnedProjectByOffset(projects: readonly PinnedProject[], id: string, delta: number): readonly PinnedProject[] {
    const from = projects.findIndex((project) => project.id === id);
    if (from < 0 || !Number.isFinite(delta)) return projects;
    const to = Math.max(0, Math.min(projects.length - 1, from + Math.trunc(delta)));
    return reorderPinnedProjects(projects, id, projects[to].id, to > from);
}

/** The override delta that forgets every manual assignment to a removed project. */
export function overridesClearedForProject(overrides: SessionProjectOverrides | null | undefined, projectId: string): SessionProjectOverrides {
    const delta: SessionProjectOverrides = {};
    for (const [sessionId, value] of Object.entries(overrides ?? {})) {
        if (value === projectId) delta[sessionId] = null;
    }
    return delta;
}

/**
 * Where a session works, as a project draft: its linked PC folder first, else its host folder.
 * With `allowHost: false` (regular members) only a personal PC folder is ever offered.
 */
export function pinnedProjectDraftFromSession(session: PinnedProjectSessionLike, options?: { allowHost?: boolean }): PinnedProjectDraft | null {
    const allowHost = options?.allowHost ?? true;
    const metadata = session.metadata;
    if (!metadata) return null;
    const bound = metadata.boundLanWorkspace;
    if (bound?.alias && bound.path) {
        return { kind: 'lan', alias: bound.alias, path: bound.path, os: bound.os ?? null };
    }
    if (!allowHost) return null;
    if (metadata.machineId && metadata.path && metadata.path.trim()) {
        return { kind: 'host', machineId: metadata.machineId, path: metadata.path };
    }
    return null;
}

/** The linked-folder value a new conversation in a personal PC project starts with. */
export function pinnedProjectToBoundLanWorkspace(project: PinnedProject): { alias: string; path: string; os?: 'windows' | 'macos' | 'linux' } | null {
    if (project.kind !== 'lan' || !project.alias) return null;
    const os = project.os?.toLowerCase();
    const mapped = os === 'windows' ? 'windows' : os === 'macos' || os === 'darwin' ? 'macos' : os === 'linux' ? 'linux' : undefined;
    return { alias: project.alias, path: project.path, ...(mapped ? { os: mapped } : {}) };
}
