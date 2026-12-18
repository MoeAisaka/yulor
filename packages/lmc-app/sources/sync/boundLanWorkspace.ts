import { BoundLanWorkspaceSchema, type BoundLanWorkspace } from './storageTypes';
import { sessionUpdateMetadata } from './ops';
import { storage } from './storage';

/** Pure path helpers and the metadata write behind a conversation's linked personal PC folder. */

export type BoundLanOs = 'windows' | 'macos' | 'linux';

/** Last segment of a POSIX or Windows path; a bare drive (`C:\`) or `/` is returned as is. */
export function boundFolderName(path: string): string {
    const trimmed = path.trim().replace(/[\\/]+$/, '');
    if (!trimmed) return path.trim() || '/';
    const segments = trimmed.split(/[\\/]+/).filter(Boolean);
    return segments[segments.length - 1] ?? trimmed;
}

export interface BoundFolderCrumb {
    label: string;
    path: string;
}

/** Breadcrumbs from the root (or drive) down to `path`, each with the absolute path it opens. */
export function boundFolderBreadcrumbs(path: string): BoundFolderCrumb[] {
    const clean = path.trim();
    if (!clean) return [];
    const drive = /^[a-zA-Z]:/.exec(clean)?.[0];
    if (drive || clean.includes('\\')) {
        const segments = clean.slice(drive ? drive.length : 0).split(/[\\/]+/).filter(Boolean);
        const crumbs: BoundFolderCrumb[] = drive ? [{ label: drive, path: `${drive}\\` }] : [];
        let current = drive ?? '';
        for (const segment of segments) {
            current = `${current}\\${segment}`;
            crumbs.push({ label: segment, path: current });
        }
        return crumbs;
    }
    const segments = clean.split('/').filter(Boolean);
    const crumbs: BoundFolderCrumb[] = [{ label: '/', path: '/' }];
    let current = '';
    for (const segment of segments) {
        current = `${current}/${segment}`;
        crumbs.push({ label: segment, path: current });
    }
    return crumbs;
}

/** Absolute, no control characters, no `..` hops, within the stored length: what the server accepts. */
export function isValidBoundFolderPath(path: string): boolean {
    const clean = path.trim();
    if (!clean || clean.length > 512) return false;
    if (/[\u0000-\u001f\u007f]/.test(clean)) return false;
    if (clean.split(/[\\/]+/).includes('..')) return false;
    return clean.startsWith('/') || clean.startsWith('~') || /^[a-zA-Z]:[\\/]/.test(clean) || clean.startsWith('\\\\');
}

export function makeBoundLanWorkspace(alias: string, path: string, os?: BoundLanOs, now = Date.now()): BoundLanWorkspace | null {
    const parsed = BoundLanWorkspaceSchema.safeParse({ alias, path: path.trim(), ...(os ? { os } : {}), updatedAt: now });
    return parsed.success && isValidBoundFolderPath(parsed.data.path) ? parsed.data : null;
}

/** Text of the compact pill: `alias · folder`, or null when nothing is linked. */
export function boundLanWorkspaceLabel(bound: BoundLanWorkspace | null | undefined): string | null {
    if (!bound) return null;
    return `${bound.alias} · ${boundFolderName(bound.path)}`;
}

/** Sets or clears (null) the linked folder in the session's metadata, keeping every other field. */
export async function setSessionBoundLanWorkspace(sessionId: string, bound: BoundLanWorkspace | null): Promise<void> {
    await sessionUpdateMetadata(sessionId, (metadata) => {
        const next = { ...metadata };
        if (bound) next.boundLanWorkspace = bound;
        else delete next.boundLanWorkspace;
        return next;
    });
}

/**
 * A just-created session reaches this client a moment after its id is known, so the write
 * waits for the session to load (up to `timeoutMs`) before saving the linked folder.
 */
export async function setSessionBoundLanWorkspaceWhenReady(
    sessionId: string,
    bound: BoundLanWorkspace,
    timeoutMs = 30_000,
): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        if (storage.getState().sessions[sessionId]?.metadata) {
            try {
                await setSessionBoundLanWorkspace(sessionId, bound);
                return true;
            } catch {
                // Not ready yet (encryption key still loading) or a transient failure: try again below.
            }
        }
        if (Date.now() >= deadline) return false;
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
}
