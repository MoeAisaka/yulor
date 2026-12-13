import type { Session } from '@/sync/storageTypes';

export type ClaudeForkSource = {
    kind: 'claude';
    sessionId: string;
    machineId: string;
    directory: string;
    claudeSessionId: string;
};

export type CodexForkSource = {
    kind: 'codex';
    sessionId: string;
    machineId: string;
    directory: string;
    codexThreadId: string;
};

export type AgyForkSource = {
    kind: 'agy';
    sessionId: string;
    machineId: string;
    directory: string;
    agyConversationId: string;
    sharedDevice?: boolean;
};

export type ForkSource = ClaudeForkSource | CodexForkSource | AgyForkSource;

export function supportsRewindDuplicate(source: ForkSource | null | undefined): boolean {
    if (!source) return false;
    if (source.kind === 'agy' && source.sharedDevice) return false;
    return true;
}

function nonEmpty(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

export function getSessionForkSource(session: Session): ForkSource | null {
    const machineId = session.metadata?.machineId;
    const directory = session.metadata?.path;
    if (!nonEmpty(machineId) || !nonEmpty(directory)) {
        return null;
    }

    if (session.metadata?.flavor === 'codex') {
        const codexThreadId = session.metadata?.codexThreadId;
        if (!nonEmpty(codexThreadId)) {
            return null;
        }
        return {
            kind: 'codex',
            sessionId: session.id,
            machineId,
            directory,
            codexThreadId,
        };
    }

    if (session.metadata?.flavor === 'agy') {
        const agyConversationId = session.metadata?.agyConversationId;
        if (!nonEmpty(agyConversationId)) {
            return null;
        }
        return {
            kind: 'agy',
            sessionId: session.id,
            machineId,
            directory,
            agyConversationId,
            ...(session.metadata?.sharedDevice ? { sharedDevice: true } : {}),
        };
    }

    const claudeSessionId = session.metadata?.claudeSessionId;
    if (!nonEmpty(claudeSessionId)) {
        return null;
    }
    return {
        kind: 'claude',
        sessionId: session.id,
        machineId,
        directory,
        claudeSessionId,
    };
}
