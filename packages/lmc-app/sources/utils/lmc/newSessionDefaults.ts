/** Device-local unique workspace preset. Prefer configured defaultWorkspaceDir over homeDir. */
export function creationPath(
    defaultWorkspaceDir: string | null | undefined,
    homeDir?: string | null | undefined,
): string {
    return defaultWorkspaceDir?.trim() || homeDir?.trim() || '~';
}

/** Explicit owner preference for new sessions; map to each CLI's native mode. */
export function creationPermission<T extends { key: string }>(modes: T[]): T | undefined {
    return modes.find(mode => mode.key === 'yolo')
        ?? modes.find(mode => mode.key === 'bypassPermissions');
}
