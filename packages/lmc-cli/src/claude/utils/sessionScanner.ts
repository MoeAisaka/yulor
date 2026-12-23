import { InvalidateSync } from "@/utils/sync";
import { RawJSONLines, RawJSONLinesSchema } from "../types";
import { parseClaudeGoalStatusTranscriptEvent, type ClaudeGoalStatusTranscriptEvent } from "../claudeGoalStatus";
import { join } from "node:path";
import { open, stat } from "node:fs/promises";
import { logger } from "@/ui/logger";
import { startFileWatcher } from "@/modules/watcher/startFileWatcher";
import { getProjectPath } from "./path";
import { parseNativeTaskNotification, type NativeTaskNotification } from './nativeTaskNotification';

/**
 * Known internal Claude Code event types that should be silently skipped.
 * These are written to session JSONL files by Claude Code but are not 
 * actual conversation messages - they're internal state/tracking events.
 */
const INTERNAL_CLAUDE_EVENT_TYPES = new Set([
    'file-history-snapshot',
    'change',
    'queue-operation',
]);

export type ScannerTranscriptEvent = ClaudeGoalStatusTranscriptEvent;
export type NativeQueuedMessage = { text: string; timestamp: number };

type SessionLogEntry =
    | { kind: 'message'; key: string; message: RawJSONLines }
    | { kind: 'task-notification'; key: string; event: NativeTaskNotification }
    | { kind: 'queued-message'; key: string; event: NativeQueuedMessage }
    | { kind: 'transcript-event'; key: string; event: ScannerTranscriptEvent };

export async function createSessionScanner(opts: {
    sessionId: string | null,
    workingDirectory: string
    onMessage: (message: RawJSONLines) => void
    onTranscriptEvent?: (event: ScannerTranscriptEvent) => void
    onTaskNotification?: (event: NativeTaskNotification) => void
    /** A native queue receipt, not a second user chat message. */
    onQueuedMessage?: (event: NativeQueuedMessage) => void
    /** Fresh log bytes, including internal records that aren't chat messages. */
    onActivity?: () => void
    /** Restore only the latest native goal, without replaying old chat messages. */
    hydrateGoalStatus?: boolean
    /**
     * How long a session transcript may stay absent before its watcher gives
     * up and the session is dropped. Defaults to the startFileWatcher default
     * (60s). Exposed mainly so tests can exercise the drop path quickly.
     */
    missingFileTimeoutMs?: number
}) {

    // Resolve project directory
    const projectDir = getProjectPath(opts.workingDirectory);

    // Finished, pending finishing and current session
    let finishedSessions = new Set<string>();
    let pendingSessions = new Set<string>();
    let currentSessionId: string | null = null;
    let watchers = new Map<string, (() => void)>();
    let processedEntryKeys = new Set<string>();
    const logRevisions = new Map<string, string>();
    const fileFingerprints = new Map<string, string>();
    const fileCursors = new Map<string, SessionFileCursor>();
    let paused = false;
    let forceNextRead = false;
    const readFileFingerprint = async (sessionId: string): Promise<string | null> => {
        try {
            const st = await stat(join(projectDir, `${sessionId}.jsonl`), { bigint: true });
            return `${st.size}:${st.mtimeNs}:${st.ino}`;
        } catch {
            return null;
        }
    };
    const onLogRead = (sessionId: string, totalBytes: number, tailSnippet: string) => {
        // Compare only a compact revision; repeated scanner reads aren't progress.
        const revision = `${totalBytes}:${tailSnippet}`;
        const previous = logRevisions.get(sessionId);
        logRevisions.set(sessionId, revision);
        if (totalBytes > 0 && previous !== revision) opts.onActivity?.();
    };
    // Sessions whose transcript file never appeared. Their watcher gave up,
    // so we must stop re-reading them and never re-create a watcher for them
    // — otherwise a phantom session id (e.g. a remote launch whose .jsonl is
    // never written) keeps itself alive forever via the watchers map below
    // and spins the CPU / floods the log (the "dead Happy instance" bug).
    let deadSessions = new Set<string>();
    const hydrateGoalStatus = (entries: SessionLogEntry[], sessionId: string) => {
        if (!opts.hydrateGoalStatus) return;
        for (let index = entries.length - 1; index >= 0; index--) {
            const entry = entries[index];
            if (entry.kind === 'transcript-event' && entry.event.sourceSessionId === sessionId) {
                opts.onTranscriptEvent?.(entry.event);
                break;
            }
        }
    };

    // Mark existing entries as processed and start watching the initial session
    if (opts.sessionId) {
        const initialFingerprint = await readFileFingerprint(opts.sessionId);
        let entries = await readSessionEntries(projectDir, opts.sessionId, fileCursors, onLogRead);
        if (initialFingerprint) {
            fileFingerprints.set(opts.sessionId, initialFingerprint);
        }
        logger.debug(`[SESSION_SCANNER] Marking ${entries.length} existing entries as processed from session ${opts.sessionId}`);
        for (let entry of entries) {
            processedEntryKeys.add(entry.key);
        }
        hydrateGoalStatus(entries, opts.sessionId);
        // IMPORTANT: Also start watching the initial session file because Claude Code
        // may continue writing to it even after creating a new session with --resume
        // (agent tasks and other updates can still write to the original session file)
        currentSessionId = opts.sessionId;
    }

    // Main sync function
    const sync = new InvalidateSync(async () => {
        if (paused) return;
        const bypassFingerprint = forceNextRead;
        forceNextRead = false;

        // Collect session ids - include ALL sessions that have watchers
        // This ensures we continue processing sessions that Claude Code may still write to
        let sessions: string[] = [];
        for (let p of pendingSessions) {
            if (!deadSessions.has(p)) {
                sessions.push(p);
            }
        }
        if (currentSessionId && !pendingSessions.has(currentSessionId) && !deadSessions.has(currentSessionId)) {
            sessions.push(currentSessionId);
        }
        // Also process sessions that have active watchers (they may still receive updates)
        for (let [sessionId] of watchers) {
            if (!sessions.includes(sessionId) && !deadSessions.has(sessionId)) {
                sessions.push(sessionId);
            }
        }

        // Process sessions
        for (let session of sessions) {
            const fingerprint = await readFileFingerprint(session);
            if (!bypassFingerprint) {
                if (fingerprint === null) {
                    fileFingerprints.delete(session);
                    continue;
                }
                if (fileFingerprints.get(session) === fingerprint) {
                    continue;
                }
            }
            const sessionEntries = await readSessionEntries(projectDir, session, fileCursors, onLogRead);
            if (fingerprint !== null) {
                fileFingerprints.set(session, fingerprint);
            } else {
                fileFingerprints.delete(session);
                fileCursors.delete(session);
            }
            let skipped = 0;
            let sentMessages = 0;
            let sentTranscriptEvents = 0;
            for (let entry of sessionEntries) {
                if (processedEntryKeys.has(entry.key)) {
                    skipped++;
                    continue;
                }
                processedEntryKeys.add(entry.key);
                if (entry.kind === 'message') {
                    logger.debug(`[SESSION_SCANNER] Sending new message: type=${entry.message.type}, uuid=${entry.message.type === 'summary' ? entry.message.leafUuid : entry.message.uuid}`);
                    opts.onMessage(entry.message);
                    sentMessages++;
                } else if (entry.kind === 'task-notification') {
                    opts.onTaskNotification?.(entry.event);
                } else if (entry.kind === 'queued-message') {
                    opts.onQueuedMessage?.(entry.event);
                } else {
                    logger.debug(`[SESSION_SCANNER] Sending new transcript event: type=${entry.event.type}, uuid=${entry.event.uuid}`);
                    opts.onTranscriptEvent?.(entry.event);
                    sentTranscriptEvents++;
                }
            }
            if (sessionEntries.length > 0) {
                logger.debug(`[SESSION_SCANNER] Session ${session}: found=${sessionEntries.length}, skipped=${skipped}, sentMessages=${sentMessages}, sentTranscriptEvents=${sentTranscriptEvents}`);
            }
        }

        // Move pending sessions to finished sessions (but keep processing them via watchers)
        for (let p of sessions) {
            if (pendingSessions.has(p)) {
                pendingSessions.delete(p);
                finishedSessions.add(p);
            }
        }

        // Update watchers for all sessions
        for (let p of sessions) {
            if (!watchers.has(p) && !deadSessions.has(p)) {
                logger.debug(`[SESSION_SCANNER] Starting watcher for session: ${p}`);
                watchers.set(p, startFileWatcher(
                    join(projectDir, `${p}.jsonl`),
                    () => { if (!paused) sync.invalidate(); },
                    {
                        missingFileTimeoutMs: opts.missingFileTimeoutMs,
                        onGaveUp: () => {
                            // The transcript for this session never appeared.
                            // Tear the watcher down and blacklist the session
                            // so the collection loop above stops resurrecting
                            // it. Without this the phantom session would keep
                            // itself in `watchers` forever.
                            logger.debug(`[SESSION_SCANNER] Session ${p} transcript never appeared — dropping it`);
                            watchers.get(p)?.();
                            watchers.delete(p);
                            deadSessions.add(p);
                            pendingSessions.delete(p);
                        },
                    },
                ));
            }
        }
    });
    await sync.invalidateAndAwait();

    // Periodic sync
    const intervalId = setInterval(() => { if (!paused) sync.invalidate(); }, 3000);

    // Public interface
    return {
        setPaused: (nextPaused: boolean) => {
            if (paused === nextPaused) return;
            paused = nextPaused;
            if (!paused) {
                forceNextRead = true;
                sync.invalidate();
            }
        },
        flush: () => {
            forceNextRead = true;
            return sync.invalidateAndAwait();
        },
        cleanup: async () => {
            clearInterval(intervalId);
            for (let w of watchers.values()) {
                w();
            }
            watchers.clear();
            if (!paused) {
                forceNextRead = true;
                await sync.invalidateAndAwait();
            }
            sync.stop();
        },
        onNewSession: async (sessionId: string, options?: { treatExistingAsProcessed?: boolean }) => {
            // A real native boundary may arrive after a slow first local command
            // outlived the missing-file deadline. Revive even the current id;
            // ordinary repeated announcements still do no extra work.
            const revived = deadSessions.delete(sessionId);
            if (currentSessionId === sessionId) {
                if (revived) sync.invalidate();
                logger.debug(`[SESSION_SCANNER] New session: ${sessionId} is the same as the current session, skipping`);
                return;
            }
            // The caller explicitly re-announces this session, so give a
            // previously-dropped id another chance (its file may exist now).
            if (revived) {
                logger.debug(`[SESSION_SCANNER] Reviving previously-dropped session: ${sessionId}`);
            }
            if (finishedSessions.has(sessionId)) {
                logger.debug(`[SESSION_SCANNER] New session: ${sessionId} is already finished, skipping`);
                return;
            }
            if (pendingSessions.has(sessionId)) {
                logger.debug(`[SESSION_SCANNER] New session: ${sessionId} is already pending, skipping`);
                return;
            }
            // When the caller already has these messages (typical for
            // happy-reconnect — the server holds the history from prior
            // turns and metadata.claudeSessionId simply hadn't propagated
            // by the time we built the scanner), pre-mark whatever is on
            // disk so the first invalidate() does not replay the entire
            // file as fresh user prompts. Without this, every previous
            // user message re-appears in the chat after reconnect.
            if (options?.treatExistingAsProcessed) {
                const preFingerprint = await readFileFingerprint(sessionId);
                const existing = await readSessionEntries(projectDir, sessionId, fileCursors);
                if (preFingerprint !== null) {
                    fileFingerprints.set(sessionId, preFingerprint);
                }
                logger.debug(`[SESSION_SCANNER] Pre-marking ${existing.length} existing entries as processed for new session ${sessionId}`);
                for (const entry of existing) {
                    processedEntryKeys.add(entry.key);
                }
                hydrateGoalStatus(existing, sessionId);
            }
            if (currentSessionId) {
                pendingSessions.add(currentSessionId);
            }
            logger.debug(`[SESSION_SCANNER] New session: ${sessionId}`)
            currentSessionId = sessionId;
            if (!paused) sync.invalidate();
        },
    }
}

export type SessionScanner = ReturnType<typeof createSessionScanner>;


//
// Helpers
//

function messageKey(message: RawJSONLines): string {
    if (message.type === 'user') {
        return message.uuid;
    } else if (message.type === 'assistant') {
        return message.uuid;
    } else if (message.type === 'summary') {
        return 'summary: ' + message.leafUuid + ': ' + message.summary;
    } else if (message.type === 'system') {
        return message.uuid;
    } else {
        throw Error() // Impossible
    }
}

function transcriptEventKey(event: ScannerTranscriptEvent): string {
    return `event:${event.uuid}`;
}

interface SessionFileCursor {
    ino: bigint;
    offset: number;
    size: number;
    mtimeNs: bigint;
}

/**
 * Incrementally read and parse only newly appended lines from a session JSONL file.
 * Advances the byte cursor strictly to the last newline boundary (`0x0a`) so
 * multi-byte UTF-8 sequences and partially flushed JSON lines are never split.
 * Automatically resets to byte 0 on file truncation, inode rotation, or same-size overwrite.
 */
async function readSessionEntries(
    projectDir: string,
    sessionId: string,
    cursors: Map<string, SessionFileCursor>,
    onRead?: (sessionId: string, totalBytes: number, tailSnippet: string) => void,
): Promise<SessionLogEntry[]> {
    const expectedSessionFile = join(projectDir, `${sessionId}.jsonl`);
    let fh;
    try {
        fh = await open(expectedSessionFile, 'r');
    } catch {
        cursors.delete(sessionId);
        logger.debug(`[SESSION_SCANNER] Session file not found: ${expectedSessionFile}`);
        return [];
    }

    let chunkText = '';
    let totalBytes = 0;
    try {
        const st = await fh.stat({ bigint: true });
        totalBytes = Number(st.size);
        const prev = cursors.get(sessionId);
        if (prev && prev.ino === st.ino && prev.size === totalBytes && prev.mtimeNs === st.mtimeNs) {
            return [];
        }

        // Determine read offset: incremental append when inode matches and file grew;
        // full re-read on rotation, truncation, or same-size in-place rewrite.
        const canReadIncrementally = Boolean(
            prev
            && prev.ino === st.ino
            && totalBytes > prev.offset
            && totalBytes >= prev.size,
        );
        const startOffset = canReadIncrementally ? prev!.offset : 0;
        const bytesToRead = totalBytes - startOffset;

        if (bytesToRead <= 0) {
            cursors.set(sessionId, { ino: st.ino, offset: totalBytes, size: totalBytes, mtimeNs: st.mtimeNs });
            onRead?.(sessionId, totalBytes, '');
            return [];
        }

        const buf = Buffer.allocUnsafe(bytesToRead);
        let filled = 0;
        while (filled < bytesToRead) {
            const { bytesRead } = await fh.read(buf, filled, bytesToRead - filled, startOffset + filled);
            if (bytesRead <= 0) break;
            filled += bytesRead;
        }
        const slice = filled === bytesToRead ? buf : buf.subarray(0, filled);
        const lastNewline = slice.lastIndexOf(0x0a);
        const nextOffset = startOffset + (lastNewline >= 0 ? lastNewline + 1 : 0);
        cursors.set(sessionId, {
            ino: st.ino,
            offset: nextOffset,
            size: startOffset + filled,
            mtimeNs: st.mtimeNs,
        });
        chunkText = slice.toString('utf8');
        const tailBytes = slice.subarray(Math.max(0, slice.length - 256)).toString('utf8');
        onRead?.(sessionId, startOffset + filled, tailBytes);
    } catch (error) {
        logger.debug(`[SESSION_SCANNER] Failed reading session file ${expectedSessionFile}: ${error}`);
        return [];
    } finally {
        await fh.close().catch(() => {});
    }

    const lines = chunkText.split('\n');
    const entries: SessionLogEntry[] = [];
    for (const l of lines) {
        try {
            if (l.trim() === '') {
                continue;
            }
            const message = JSON.parse(l);
            const taskNotification = parseNativeTaskNotification(message);
            if (taskNotification && message.sessionId === sessionId) {
                entries.push({ kind: 'task-notification', key: `task:${sessionId}:${taskNotification.taskId}:${message.timestamp}`, event: taskNotification });
                continue;
            }
            if (message.type === 'queue-operation' && message.operation === 'enqueue'
                && message.sessionId === sessionId && typeof message.content === 'string'
                && typeof message.timestamp === 'string' && Number.isFinite(Date.parse(message.timestamp))) {
                entries.push({ kind: 'queued-message',
                    key: `queue:${sessionId}:${message.timestamp}:${message.content}`,
                    event: { text: message.content, timestamp: Date.parse(message.timestamp) } });
                continue;
            }
            
            // Silently skip known internal Claude Code events
            // These are state/tracking events, not conversation messages
            if (message.type && INTERNAL_CLAUDE_EVENT_TYPES.has(message.type)) {
                continue;
            }

            const transcriptEvent = parseClaudeGoalStatusTranscriptEvent(message);
            if (transcriptEvent) {
                entries.push({
                    kind: 'transcript-event',
                    key: transcriptEventKey(transcriptEvent),
                    event: transcriptEvent,
                });
                continue;
            }
            
            const parsed = RawJSONLinesSchema.safeParse(message);
            if (!parsed.success) {
                // Unknown message types are silently skipped
                continue;
            }
            entries.push({
                kind: 'message',
                key: messageKey(parsed.data),
                message: parsed.data,
            });
        } catch (e) {
            logger.debug(`[SESSION_SCANNER] Error processing message: ${e}`);
            continue;
        }
    }
    return entries;
}
