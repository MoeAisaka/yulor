import { z } from 'zod';

const SAFE_LAN_ALIAS_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/;

export const BoundLanWorkspaceSchema = z.object({
    alias: z.string().regex(SAFE_LAN_ALIAS_RE),
    path: z.string().min(1).max(512),
    os: z.enum(['windows', 'macos', 'linux']).optional(),
    updatedAt: z.number().optional(),
});

export type BoundLanWorkspace = z.infer<typeof BoundLanWorkspaceSchema>;

function sanitizePromptText(value: string, maxLen: number): string {
    return value
        .replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ')
        .replace(/<\/?yulor-system[^>]*>/gi, '')
        .replace(/<!--|-->/g, '')
        .replace(/[<>]/g, '')
        .trim()
        .slice(0, maxLen);
}

export function normalizeBoundLanWorkspace(raw: unknown): BoundLanWorkspace | null {
    const parsed = BoundLanWorkspaceSchema.safeParse(raw);
    if (!parsed.success) return null;
    const cleanPath = sanitizePromptText(parsed.data.path, 512);
    if (!cleanPath) return null;
    return {
        alias: parsed.data.alias,
        path: cleanPath,
        ...(parsed.data.os ? { os: parsed.data.os } : {}),
        ...(typeof parsed.data.updatedAt === 'number' ? { updatedAt: parsed.data.updatedAt } : {}),
    };
}

export function formatBoundLanWorkspaceNotice(bound: BoundLanWorkspace): string {
    const osLabel = bound.os ? ` (${bound.os})` : '';
    return [
        '[Session Bound Personal PC Folder]',
        `The user bound this conversation to personal PC alias "${bound.alias}"${osLabel} at folder "${bound.path}".`,
        `Treat "${bound.path}" on "${bound.alias}" as the primary working folder for this conversation: inspect, search, edit, or run local commands there directly via lan_companion(alias="${bound.alias}", ...) (or ssh ${bound.alias} if Companion is unavailable) without asking the user to repeat the folder path.`,
    ].join('\n');
}

export function formatBoundLanWorkspaceClearedNotice(): string {
    return '[Session Bound Personal PC Folder Cleared]\nThe user unbound the personal PC folder from this conversation. Do not assume a previous personal PC folder unless the user specifies one.';
}

export interface BoundLanWorkspacePromptTracker {
    /**
     * Checks current session metadata and emits a one-shot notice when a personal PC folder
     * is bound for the first time, changed to a different alias/path, or unbound.
     */
    consumeTurnNotice(rawBound: unknown, opts?: { allowPromptNotice?: boolean }): string | null;
    /** Reset state after an engine switch or full context restart so the next turn re-anchors cleanly. */
    reset(): void;
}

export function createBoundLanWorkspacePromptTracker(): BoundLanWorkspacePromptTracker {
    let lastKey: string | null = null;

    return {
        consumeTurnNotice(rawBound: unknown, opts?: { allowPromptNotice?: boolean }): string | null {
            if (opts?.allowPromptNotice === false) return null;
            const bound = normalizeBoundLanWorkspace(rawBound);
            const nextKey = bound ? `${bound.alias}\0${bound.path}\0${bound.os ?? ''}` : null;
            if (nextKey === lastKey) return null;
            const prevKey = lastKey;
            lastKey = nextKey;
            if (bound) {
                return formatBoundLanWorkspaceNotice(bound);
            }
            return prevKey !== null ? formatBoundLanWorkspaceClearedNotice() : null;
        },
        reset(): void {
            lastKey = null;
        },
    };
}
