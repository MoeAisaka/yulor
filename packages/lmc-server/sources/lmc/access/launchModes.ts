export const SHARED_PERMISSION_MODES = [
    'default',
    'acceptEdits',
    'plan',
    'bypassPermissions',
    'yolo',
    'read-only',
    'safe-yolo',
    'auto',
] as const;

export const SHARED_PERMISSION_MODE_SET = new Set<string>(SHARED_PERMISSION_MODES);

export function resolveSharedRuntimeLaunchModes(
    decryptedMeta: Record<string, unknown> | null | undefined,
    launch: Record<string, unknown>,
): {
    modelMode?: string;
    effortLevel?: string;
    permissionMode?: string;
    fastMode: boolean;
} {
    const meta = decryptedMeta ?? {};
    const nonEmpty = (value: unknown): string | undefined => (
        typeof value === 'string' && value.trim() ? value.trim() : undefined
    );
    // Live session metadata (updated whenever the user picks a model, thinking
    // effort, permission mode, or fast mode in the composer) MUST take
    // precedence over the initial `sharedLaunch` snapshot written at creation
    // time; otherwise every refresh, resume, or rebalance resets manual picks
    // back to the initial defaults. An explicit `null` in metadata also clears
    // instead of resurrecting stale `sharedLaunch` values.
    const modelMode = Object.prototype.hasOwnProperty.call(meta, 'modelMode')
        ? nonEmpty(meta.modelMode)
        : nonEmpty(launch.modelMode);
    const effortLevel = Object.prototype.hasOwnProperty.call(meta, 'effortLevel')
        ? nonEmpty(meta.effortLevel)
        : nonEmpty(launch.effortLevel);
    const metaPerm = nonEmpty(meta.permissionMode);
    const launchPerm = nonEmpty(launch.permissionMode);
    const rawPermissionMode = metaPerm && SHARED_PERMISSION_MODE_SET.has(metaPerm)
        ? metaPerm
        : (launchPerm && SHARED_PERMISSION_MODE_SET.has(launchPerm) ? launchPerm : undefined);
    const fastMode = typeof meta.fastMode === 'boolean'
        ? meta.fastMode
        : (meta.fastMode === null ? false : launch.fastMode === true);
    return {
        ...(modelMode ? { modelMode } : {}),
        ...(effortLevel ? { effortLevel } : {}),
        ...(rawPermissionMode ? { permissionMode: rawPermissionMode } : {}),
        fastMode,
    };
}
