import { storage } from '@/sync/storage';
import { openSavedFile } from '@/components/SavedFileDialog';
import { fileName } from './fileKinds';

const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
const WINDOWS_DRIVE_RE = /^[a-z]:[\\/]/i;
const ASSET_UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** Finds a unique published SavedFileCard assetId in this session matching the basename of `path`. */
export function findPublishedAssetId(sessionId: string, path: string): string | null {
    if (!path || (URL_SCHEME_RE.test(path) && !WINDOWS_DRIVE_RE.test(path))) return null;
    const state = storage.getState();
    const name = fileName(path.replace(/\\/g, '/')).normalize('NFC');
    if (!name) return null;
    const pending = [...(state.sessionMessages[sessionId]?.messages ?? [])];
    const candidates = new Set<string>();
    while (pending.length) {
        const message = pending.pop()!;
        if (message.kind !== 'tool-call') continue;
        pending.push(...message.children);
        const input = message.tool.input;
        if (message.tool.name !== 'file' || typeof input?.name !== 'string' || input.name.normalize('NFC') !== name) continue;
        if (typeof input.assetId === 'string' && ASSET_UUID_RE.test(input.assetId)) candidates.add(input.assetId);
    }
    // A basename cannot identify which snapshot was intended when names collide.
    if (candidates.size !== 1) return null;
    return [...candidates][0];
}

/**
 * Resolves a file reference to a published SavedFileCard snapshot when:
 * 1. Viewing a shared session (shared viewers do not browse arbitrary host paths), OR
 * 2. Clicking a bare filename (e.g. `report.html` without directory segments) that
 *    uniquely matches a published file card in the current session — avoiding ENOENT
 *    when the file lives inside a subdirectory rather than the session root.
 */
export function openSharedPublishedFile(sessionId: string, path: string): boolean {
    const state = storage.getState();
    const isShared = Boolean(state.sessions[sessionId]?.shared);
    const isBareFilename = !path.includes('/') && !path.includes('\\');
    if (!isShared && !isBareFilename) return false;
    const assetId = findPublishedAssetId(sessionId, path);
    if (!assetId) return false;
    openSavedFile(assetId);
    return true;
}
