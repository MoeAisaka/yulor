import type { DirectoryEntry } from '@/modules/agentMail/agentMail';
import type { Metadata } from '@/api/types';

export const PEER_AWARENESS_MAX_PEERS = 8;
export const PEER_AWARENESS_LIST_TIMEOUT_MS = 2_500;
export const PEER_AWARENESS_RECHECK_COOLDOWN_MS = 5 * 60_000;
const MAX_EXCLUDED_IDS = 64;

const GENERIC_SESSION_TITLES = new Set([
    '',
    'session',
    'new chat',
    'new session',
    'untitled',
    '新会话',
    '新对话',
]);

export interface CollaborativePeerItem {
    sessionId: string;
    title: string;
    machine: string;
    engine: string;
    folder: string;
    sameFolder: boolean;
}

export interface PeerAwarenessTurnOptions {
    allowPromptNotice?: boolean;
    isRoutineTurn?: boolean;
    enabled?: boolean;
    metadata?: Metadata | null;
    isGroupBot?: boolean;
    excludedSessionIds?: readonly string[];
    now?: number;
}

export interface PeerSessionAwarenessPromptTracker {
    /**
     * Evaluates whether to inject a one-shot peer roster (on first eligible turn)
     * or a concise same-folder conflict delta (if a new peer joins the same folder later).
     * Never throws; fails open to null on slow/offline center.
     */
    consumeTurnNotice(opts: PeerAwarenessTurnOptions): Promise<string | null>;
    /**
     * Startup variant for launchers that inject once into a process-level system prompt file
     * (such as Claude Native PTY). Marks the initial roster emitted when non-null.
     */
    consumeStartupNotice(opts: PeerAwarenessTurnOptions): Promise<string | null>;
    /** Resets tracking state after `/clear` or engine switch so the fresh context re-anchors once. */
    reset(): void;
}

function sanitizePromptSegment(value: unknown, maxLen: number): string {
    if (typeof value !== 'string') return '';
    return value
        .replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ')
        .replace(/<\/?yulor-system[^>]*>/gi, '')
        .replace(/<!--|-->/g, '')
        .replace(/[<>]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}

/**
 * Normalizes POSIX and Windows paths for reliable cross-platform same-folder comparison.
 * Windows drive paths (`C:\Repo\`) and UNC paths (`\\host\share\dir\`) are compared case-insensitively.
 */
export function normalizeComparablePath(rawPath: string | null | undefined): string {
    if (typeof rawPath !== 'string') return '';
    const trimmed = rawPath.trim();
    if (!trimmed) return '';
    const isWindowsPath = /^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\');
    let normalized = trimmed.replace(/\\/g, '/');
    if (normalized.length > 1) {
        normalized = normalized.replace(/\/+$/, '');
        if (/^[a-zA-Z]:$/.test(normalized)) {
            normalized += '/';
        }
    }
    return isWindowsPath ? normalized.toLowerCase() : normalized;
}

export function extractFolderBasename(rawPath: string | null | undefined): string {
    if (typeof rawPath !== 'string') return '';
    const trimmed = rawPath.trim().replace(/[\\/]+$/, '');
    if (!trimmed) return '';
    const parts = trimmed.split(/[\\/]+/).filter(Boolean);
    return sanitizePromptSegment(parts[parts.length - 1] ?? trimmed, 48);
}

export function normalizeExcludedSessionIds(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const entry of raw) {
        const id = typeof entry === 'string' ? entry.trim() : '';
        if (!id || id.length > 128 || seen.has(id)) continue;
        seen.add(id);
        out.push(id);
        if (out.length >= MAX_EXCLUDED_IDS) break;
    }
    return out;
}

function isNamedPeerTitle(title: string): boolean {
    return !GENERIC_SESSION_TITLES.has(title.trim().toLowerCase());
}

export function selectCollaborativePeers(
    entries: readonly DirectoryEntry[],
    opts: {
        currentSessionId: string;
        currentMachine?: string | null;
        currentPath?: string | null;
        boundWorkerIds?: ReadonlySet<string>;
        excludedSessionIds?: ReadonlySet<string>;
        maxPeers?: number;
    },
): CollaborativePeerItem[] {
    const currentMachineKey = sanitizePromptSegment(opts.currentMachine ?? '', 64).toLowerCase();
    const currentPathKey = normalizeComparablePath(opts.currentPath);
    const maxPeers = Math.max(1, opts.maxPeers ?? PEER_AWARENESS_MAX_PEERS);

    const candidates: Array<CollaborativePeerItem & { isNamed: boolean }> = [];
    const seenIds = new Set<string>([opts.currentSessionId]);

    for (const entry of entries) {
        const id = typeof entry.sessionId === 'string' ? entry.sessionId.trim() : '';
        if (!id || seenIds.has(id)) continue;
        seenIds.add(id);
        if (entry.active === false) continue;
        const desc = entry.descriptor;
        if (!desc) continue;
        if (desc.isolated === true) continue;
        if (desc.role === 'worker' || desc.role === 'group' || desc.role === 'sidechat') continue;
        if (opts.boundWorkerIds?.has(id)) continue;
        if (opts.excludedSessionIds?.has(id)) continue;

        const cleanId = sanitizePromptSegment(id, 64);
        if (!cleanId) continue;
        const title = sanitizePromptSegment(desc.title, 64) || 'session';
        const machine = sanitizePromptSegment(desc.machine, 32);
        const engine = sanitizePromptSegment(desc.engine, 24);
        const folder = extractFolderBasename(desc.path);
        const peerPathKey = normalizeComparablePath(desc.path);
        const sameFolder = Boolean(
            currentMachineKey
            && machine.toLowerCase() === currentMachineKey
            && currentPathKey
            && peerPathKey
            && peerPathKey === currentPathKey,
        );

        candidates.push({
            sessionId: cleanId,
            title,
            machine,
            engine,
            folder,
            sameFolder,
            isNamed: isNamedPeerTitle(title),
        });
    }

    candidates.sort((a, b) => {
        if (a.sameFolder !== b.sameFolder) return a.sameFolder ? -1 : 1;
        if (a.isNamed !== b.isNamed) return a.isNamed ? -1 : 1;
        return a.sessionId.localeCompare(b.sessionId);
    });

    return candidates.slice(0, maxPeers).map(({ isNamed: _isNamed, ...item }) => item);
}

function formatPeerLine(peer: CollaborativePeerItem): string {
    const meta = [peer.machine, peer.engine, peer.folder].filter(Boolean).join(' · ');
    const sameFolderTag = peer.sameFolder ? ' [same folder — coordinate before editing shared files]' : '';
    return meta
        ? `- ${peer.sessionId} · ${peer.title} (${meta})${sameFolderTag}`
        : `- ${peer.sessionId} · ${peer.title}${sameFolderTag}`;
}

export function formatPeerSessionAwarenessNotice(peers: readonly CollaborativePeerItem[]): string {
    if (peers.length === 0) return '';
    return [
        '[Account Peer Sessions — Collaborative Awareness]',
        'Other live conversations on this account (inspect with list_sessions / read_session_transcript; coordinate with send_to_session when helpful):',
        ...peers.map(formatPeerLine),
        'Collaboration guidelines:',
        '- Mention a peer session naturally only when clearly relevant (cross-domain dependency, matching topic/repo, same-folder edit conflict, or the user referring to work done elsewhere). Stay silent about peers on simple or unrelated single-session tasks.',
        '- Default to offering collaboration first before calling send_to_session, unless the user explicitly asks you to contact or sync with that session directly.',
        '- Respect privacy and topic boundaries; never mix unrelated personal and work contexts across sessions.',
    ].join('\n');
}

export function formatSameFolderPeerDeltaNotice(newSameFolderPeers: readonly CollaborativePeerItem[]): string {
    if (newSameFolderPeers.length === 0) return '';
    return [
        '[Account Peer Session Update — Same Folder Active]',
        'Another live conversation on this account is now active in the same working folder:',
        ...newSameFolderPeers.map(formatPeerLine),
        'Coordinate or avoid conflicting edits on shared files if relevant.',
    ].join('\n');
}

export function isMetadataPeerIsolated(metadata: Metadata | null | undefined): boolean {
    if (metadata?.peerCollaborationIsolated === true || metadata?.peerCollaborationLocked === true) return true;
    const conf = (metadata as Record<string, unknown> | null | undefined)?.confidential;
    if (conf === true) return true;
    if (conf && typeof conf === 'object' && !Array.isArray(conf) && (conf as Record<string, unknown>).mode === 'executive') return true;
    return false;
}

function isAwarenessEligible(opts: PeerAwarenessTurnOptions): boolean {
    if (opts.allowPromptNotice === false) return false;
    if (opts.isRoutineTurn === true) return false;
    if (opts.enabled === false) return false;
    if (opts.isGroupBot === true) return false;
    const meta = opts.metadata;
    if (isMetadataPeerIsolated(meta)) return false;
    if (meta?.agentMail === false) return false;
    if (meta?.orchestration?.role === 'worker') return false;
    if (meta?.isSideChat === true) return false;
    return true;
}

function extractBoundWorkerIds(metadata: Metadata | null | undefined): Set<string> {
    const ids = new Set<string>();
    const orch = metadata?.orchestration;
    if (orch?.role === 'hub') {
        for (const worker of orch.workers) {
            if (worker.sessionId) ids.add(worker.sessionId);
        }
    }
    return ids;
}

async function listWithTimeout(
    listPeers: () => Promise<DirectoryEntry[]>,
    timeoutMs: number,
): Promise<DirectoryEntry[] | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            listPeers(),
            new Promise<null>((resolve) => {
                timer = setTimeout(() => resolve(null), timeoutMs);
            }),
        ]);
    } catch {
        return null;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

export function createPeerSessionAwarenessPromptTracker(config: {
    currentSessionId: string;
    currentMachine?: string | null;
    listPeers: () => Promise<DirectoryEntry[]>;
    timeoutMs?: number;
    recheckCooldownMs?: number;
}): PeerSessionAwarenessPromptTracker {
    const timeoutMs = config.timeoutMs ?? PEER_AWARENESS_LIST_TIMEOUT_MS;
    const recheckCooldownMs = config.recheckCooldownMs ?? PEER_AWARENESS_RECHECK_COOLDOWN_MS;
    let initialEmitted = false;
    let lastCheckAt = 0;
    let seenSameFolderIds = new Set<string>();

    const evaluate = async (opts: PeerAwarenessTurnOptions, isStartup = false): Promise<string | null> => {
        if (!isAwarenessEligible(opts)) return null;
        const now = opts.now ?? Date.now();
        if (!isStartup && lastCheckAt > 0 && now - lastCheckAt < recheckCooldownMs) {
            return null;
        }
        lastCheckAt = now;
        const entries = await listWithTimeout(config.listPeers, timeoutMs);
        if (!entries || entries.length === 0) return null;

        const currentMachine = opts.metadata?.name || opts.metadata?.host || config.currentMachine || '';
        const peers = selectCollaborativePeers(entries, {
            currentSessionId: config.currentSessionId,
            currentMachine,
            currentPath: opts.metadata?.path,
            boundWorkerIds: extractBoundWorkerIds(opts.metadata),
            excludedSessionIds: new Set(normalizeExcludedSessionIds(opts.excludedSessionIds)),
        });
        if (peers.length === 0) return null;

        if (isStartup || !initialEmitted) {
            initialEmitted = true;
            seenSameFolderIds = new Set(peers.filter((p) => p.sameFolder).map((p) => p.sessionId));
            return formatPeerSessionAwarenessNotice(peers);
        }

        const newlyJoinedSameFolder = peers.filter((p) => p.sameFolder && !seenSameFolderIds.has(p.sessionId));
        for (const p of peers) {
            if (p.sameFolder) seenSameFolderIds.add(p.sessionId);
        }
        if (newlyJoinedSameFolder.length === 0) return null;
        return formatSameFolderPeerDeltaNotice(newlyJoinedSameFolder);
    };

    return {
        consumeTurnNotice: (opts) => evaluate(opts, false),
        consumeStartupNotice: (opts) => evaluate(opts, true),
        reset(): void {
            initialEmitted = false;
            lastCheckAt = 0;
            seenSameFolderIds = new Set<string>();
        },
    };
}
