import { statSync } from 'node:fs';

export function canReplaceConversation(id: string, migratedId: string | undefined, ...metadata: unknown[]): boolean {
    if (process.env.HAPPY_REFRESH_RECEIVE_SEQ !== undefined || !/^[a-zA-Z0-9_-]{1,200}$/.test(id)) return false;
    if (migratedId === id) return true;
    return isDingTalkConversation(...metadata);
}

export function isDingTalkConversation(...metadata: unknown[]): boolean {
    return metadata.some(value => {
        const meta = value as { botMode?: string; dingtalkBot?: { mode?: string } } | null;
        return [meta?.botMode, meta?.dingtalkBot?.mode].some(mode => mode === 'dm' || mode === 'group');
    });
}

// A provider can append input to disk before acknowledging it over the wire.
// An unavailable or changed fingerprint is insufficient evidence to replay.
export function unchangedTranscript(path: string | null | undefined): () => boolean {
    if (!path) return () => false;
    const fingerprint = () => {
        try {
            const file = statSync(path, { bigint: true });
            return file.isFile() ? [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join(':') : null;
        } catch (error) {
            return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : null;
        }
    };
    const before = fingerprint();
    return () => before !== null && fingerprint() === before;
}

export class ConversationUnavailable extends Error {
    constructor(engine: 'Claude' | 'Codex') {
        super(engine + ' 无法恢复原会话。为避免重复执行，已停止自动重试。请核对执行结果后新建会话。');
    }
}
