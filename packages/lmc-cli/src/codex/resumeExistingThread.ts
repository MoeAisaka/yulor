import type { SharedRuntime } from 'lmc-wire';
import type { ApiSessionClient } from '@/api/apiSession';
import type { Metadata } from '@/api/types';
import { isConfidentialSessionMetadata } from '@/modules/security/confidentialCleanup';
import { isPendingState } from '@/utils/refreshState';
import { ConversationUnavailable } from '@/modules/common/missingConversation';
import { trimIdent } from '@/utils/trimIdent';

type ResumeThreadClient = {
    resumeThread: (opts: {
        threadId: string;
        cwd: string;
        mcpServers: Record<string, unknown>;
    }) => Promise<{ threadId: string; model: string }>;
};

type BindingSession = Pick<ApiSessionClient, 'getMetadata' | 'updateMetadata'>;
type ResumeThreadSession = BindingSession & {
    sendSessionEvent: (event: { type: 'message'; message: string }) => void;
};

type ResumeThreadMessageBuffer = {
    addMessage: (message: string, type: 'status') => void;
};

type ResumeRuntime = Pick<SharedRuntime, 'sessionId' | 'engine' | 'resume' | 'metadata' | 'clusterManaged' | 'clusterSync'>;

function validThreadId(value: unknown): value is string {
    return typeof value === 'string' && /^[\w.-]{1,128}$/.test(value) && value !== '.' && value !== '..';
}

// Older launches can have just --resume, or a stored codexThreadId without
// flavor. History, priorThread and DingTalk conversationId are never bindings.
export function codexResumeId(cliId: string | undefined, metadata: Metadata | null, runtime: ResumeRuntime | null, reconnect = false): string | undefined {
    const stored = runtime?.resume ? runtime.metadata.codexThreadId ?? metadata?.codexThreadId
        : !runtime && reconnect ? metadata?.codexThreadId : undefined;
    const id = cliId ?? stored;
    if (id == null) return undefined;
    if (!validThreadId(id)
        || (runtime && (!runtime.resume || runtime.engine !== 'codex' || (stored != null && stored !== id)
            || (runtime.metadata.flavor != null && runtime.metadata.flavor !== 'codex')))
        || !metadata || (metadata.flavor && metadata.flavor !== 'codex')
        || (metadata.codexThreadId != null && metadata.codexThreadId !== id)) throw new ConversationUnavailable('Codex');
    return id;
}

export function codexRefreshPending(metadata: Metadata, runtime: ResumeRuntime | null): boolean {
    return process.env.HAPPY_REFRESH_RECEIVE_SEQ !== undefined || isPendingState(metadata.sessionConfigState)
        || isPendingState(runtime?.metadata.sessionConfigState as Metadata['sessionConfigState']);
}

export function canRecoverCodexThread(id: string, current: Metadata, source: {
    sessionId: string;
    runtime: ResumeRuntime | null;
    migratedThread?: string;
    groupSafeOnly: boolean;
    confidential: boolean;
}): boolean {
    const { runtime, migratedThread } = source;
    if (!validThreadId(id) || codexRefreshPending(current, runtime)
        || source.confidential || isConfidentialSessionMetadata(current) || isConfidentialSessionMetadata(runtime?.metadata)
        || (current.flavor && current.flavor !== 'codex')) return false;
    if (!runtime) return migratedThread === id;
    if (!runtime.resume || runtime.sessionId !== source.sessionId || runtime.engine !== 'codex'
        || (runtime.metadata.codexThreadId != null && runtime.metadata.codexThreadId !== id)) return false;

    // A cluster lease alone is not evidence of a migration. Its vault hint
    // belongs to this session and engine, unlike editable migration metadata.
    const vault = runtime.clusterManaged && runtime.clusterSync?.hasVault ? runtime.clusterSync.nativeSessionId : undefined;
    if ((vault && vault !== id) || (migratedThread && migratedThread !== id)) return false;
    // Only the session-bound launch snapshot can establish a bot. A live
    // metadata edit cannot opt an ordinary process into automatic replay.
    const marker = (m: unknown) => (m as { dingtalkBot?: { mode?: string; botMode?: string; conversationId?: string } }).dingtalkBot;
    const launch = marker(runtime.metadata);
    const live = marker(current);
    if (!launch && !live) return vault === id || migratedThread === id;
    const mode = launch?.mode ?? launch?.botMode;
    return (mode === 'dm' || mode === 'group') && (mode === 'group') === source.groupSafeOnly
        && (live?.mode ?? live?.botMode) === mode && typeof launch?.conversationId === 'string'
        && launch.conversationId.length > 0 && launch.conversationId === live?.conversationId;
}

// ApiSessionClient may invoke the handler repeatedly after version conflicts.
// Compare against the original binding every time and only patch that field.
// Strict writes resolve after applying the acknowledged server snapshot.
export async function updateCodexThreadBinding(
    session: BindingSession, expected: string | undefined, nextId: string | undefined,
    allowed: (metadata: Metadata) => boolean = () => true,
): Promise<void> {
    const snapshot = session.getMetadata();
    const check = (m: Metadata | null, id: string | undefined) => {
        if (!m || m.machineId !== snapshot?.machineId || (m.flavor && m.flavor !== 'codex')
            || (m.codexThreadId ?? undefined) !== id || !allowed(m)) {
            throw new ConversationUnavailable('Codex');
        }
    };
    if (nextId !== undefined && !validThreadId(nextId)) throw new ConversationUnavailable('Codex');
    check(snapshot, expected);
    await session.updateMetadata(m => {
        check(m, expected);
        const next = { ...m };
        if (nextId === undefined) delete next.codexThreadId;
        else next.codexThreadId = nextId;
        return next;
    }, { strict: true });
    check(session.getMetadata(), nextId);
}

export function missingCodexThread(error: unknown, expectedId?: string): boolean {
    const reason = (error instanceof Error ? error.message : String(error)).trim()
        .replace(/^(?:thread\/resume|turn\/start):\s*/i, '').replace(/\s*\(code=-?\d+\)$/, '');
    const match = /^(?:(?:no rollout found for (?:thread|conversation)|unknown thread|could not find thread)(?: id)?|(?:thread|conversation) (?:not found|does not exist))(?:(?::\s*|\s+)([\w.-]+?))?\.?$/i.exec(reason)
        ?? /^(?:thread|conversation)(?: with id)? ([\w.-]+) (?:not found|does not exist)\.?$/i.exec(reason);
    return !!match && (!match[1] || !expectedId || match[1] === expectedId);
}

// A rejected turn/start can race provider events or a transcript append.
// Keep the second send outside the catch, so it can never retry again.
export async function sendWithThreadRecovery<T>(opts: {
    threadId: string;
    send: () => Promise<T>;
    noProgress: () => boolean;
    cancelled: () => boolean;
    discard: () => Promise<boolean>;
    startFresh: () => Promise<void>;
}): Promise<T> {
    try {
        return await opts.send();
    } catch (error) {
        if (!missingCodexThread(error, opts.threadId)) throw error;
        if (opts.cancelled() || !opts.noProgress() || !await opts.discard()
            || opts.cancelled() || !opts.noProgress()) throw new ConversationUnavailable('Codex');
    }
    await opts.startFresh();
    if (opts.cancelled() || !opts.noProgress()) throw new ConversationUnavailable('Codex');
    return opts.send();
}

export async function resumeExistingThread(opts: {
    client: ResumeThreadClient;
    session: ResumeThreadSession;
    messageBuffer: ResumeThreadMessageBuffer;
    threadId: string;
    cwd: string;
    mcpServers: Record<string, unknown>;
    /**
     * Whether to surface a "Resumed Codex thread …" message in the chat UI.
     * Side chats open empty on purpose, so they pass `false` to keep this
     * internal resume detail out of the conversation. Defaults to `true`.
     */
    announce?: boolean;
    // Only the pre-turn resume RPC is eligible here. Metadata and notification
    // failures after a successful resume must never cause a second start.
    onMissing?: (expected: string | undefined) => Promise<boolean>;
}): Promise<{ threadId: string; model: string } | null> {
    const current = opts.session.getMetadata();
    if (!current || (current.flavor && current.flavor !== 'codex')) throw new ConversationUnavailable('Codex');
    const expected = current.codexThreadId ?? undefined;
    if (expected !== undefined && expected !== opts.threadId) throw new ConversationUnavailable('Codex');
    const resumedThread = await opts.client.resumeThread({
        threadId: opts.threadId,
        cwd: opts.cwd,
        mcpServers: opts.mcpServers,
    }).catch(async (error: unknown) => {
        if (missingCodexThread(error, opts.threadId)) {
            if (await opts.onMissing?.(expected)) return null;
            throw new ConversationUnavailable('Codex');
        }
        throw error;
    });
    if (!resumedThread) return null;

    if (resumedThread.threadId !== opts.threadId) throw new ConversationUnavailable('Codex');
    await updateCodexThreadBinding(opts.session, expected, resumedThread.threadId, m => m.machineId === current.machineId);
    opts.messageBuffer.addMessage(`Resumed thread ${trimIdent(resumedThread.threadId)}`, 'status');
    if (opts.announce !== false) {
        opts.session.sendSessionEvent({
            type: 'message',
            message: `Resumed Codex thread ${resumedThread.threadId}`,
        });
    }

    return resumedThread;
}
