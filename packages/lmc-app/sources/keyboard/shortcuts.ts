export type GlobalShortcutId = 'commandPalette' | 'newSession' | 'settings';
export type ShortcutModifier = 'meta' | 'control';

export interface KeyboardShortcutEvent {
    key: string;
    code?: string;
    metaKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    isComposing?: boolean;
    repeat?: boolean;
    getModifierState?: (key: string) => boolean;
}

export interface NavigatorPlatformLike {
    platform?: string;
    userAgent?: string;
    userAgentData?: {
        platform?: string;
    };
}

export type SessionActionShortcutId =
    | 'star-session'
    | 'native-computer'
    | 'session-settings'
    | 'refresh-config'
    | 'check-auth'
    | 'rename'
    | 'reset-name'
    | 'details'
    | 'resume'
    | 'migrate-machine'
    | 'fork'
    | 'duplicate'
    | 'copy-metadata'
    | 'copy-metadata-and-logs'
    | 'open-split'
    | 'open-new-tab'
    | 'lock-session'
    | 'toggle-peer-isolation'
    | 'archive'
    | 'delete';

export type SidebarPickerShortcutId = 'changes' | 'allFiles' | 'search' | 'problems' | 'newSideChat';

export interface ShortcutChord {
    key: string;
    code: string;
    keyLabel: string;
    altKey?: boolean;
    shiftKey?: boolean;
}

export const SESSION_ACTION_SHORTCUTS: Readonly<Record<SessionActionShortcutId, ShortcutChord>> = {
    'star-session': { key: 'f', code: 'KeyF', keyLabel: 'F', altKey: true, shiftKey: true },
    'native-computer': { key: 'c', code: 'KeyC', keyLabel: 'C', altKey: true, shiftKey: true },
    'session-settings': { key: 's', code: 'KeyS', keyLabel: 'S', altKey: true, shiftKey: true },
    'check-auth': { key: 'a', code: 'KeyA', keyLabel: 'A', altKey: true, shiftKey: true },
    'refresh-config': { key: 'u', code: 'KeyU', keyLabel: 'U', altKey: true, shiftKey: true },
    rename: { key: 'r', code: 'KeyR', keyLabel: 'R', altKey: true, shiftKey: true },
    'reset-name': { key: 'n', code: 'KeyN', keyLabel: 'N', altKey: true, shiftKey: true },
    details: { key: 'o', code: 'KeyO', keyLabel: 'O', altKey: true },
    resume: { key: 'r', code: 'KeyR', keyLabel: 'R', altKey: true },
    'migrate-machine': { key: 't', code: 'KeyT', keyLabel: 'T', altKey: true, shiftKey: true },
    fork: { key: 'f', code: 'KeyF', keyLabel: 'F', altKey: true },
    duplicate: { key: 'd', code: 'KeyD', keyLabel: 'D', altKey: true, shiftKey: true },
    'copy-metadata': { key: 'm', code: 'KeyM', keyLabel: 'M', altKey: true },
    'copy-metadata-and-logs': { key: 'm', code: 'KeyM', keyLabel: 'M', altKey: true, shiftKey: true },
    'open-split': { key: 'v', code: 'KeyV', keyLabel: 'V', altKey: true },
    'open-new-tab': { key: 'b', code: 'KeyB', keyLabel: 'B', altKey: true, shiftKey: true },
    'lock-session': { key: 'l', code: 'KeyL', keyLabel: 'L', altKey: true, shiftKey: true },
    'toggle-peer-isolation': { key: 'p', code: 'KeyP', keyLabel: 'P', altKey: true, shiftKey: true },
    archive: { key: 'a', code: 'KeyA', keyLabel: 'A', shiftKey: true },
    delete: { key: 'x', code: 'KeyX', keyLabel: 'X', altKey: true, shiftKey: true },
};

export const SIDEBAR_PICKER_SHORTCUTS: Readonly<Record<SidebarPickerShortcutId, ShortcutChord>> = {
    changes: { key: 'c', code: 'KeyC', keyLabel: 'C', altKey: true },
    allFiles: { key: 'f', code: 'KeyF', keyLabel: 'F', altKey: true },
    search: { key: 'f', code: 'KeyF', keyLabel: 'F', shiftKey: true },
    problems: { key: 'e', code: 'KeyE', keyLabel: 'E', shiftKey: true },
    newSideChat: { key: 's', code: 'KeyS', keyLabel: 'S', altKey: true },
};

export const GLOBAL_SHORTCUTS: ReadonlyArray<{
    id: GlobalShortcutId;
    key: string;
    code: string;
    keyLabel: string;
}> = [
    { id: 'commandPalette', key: 'k', code: 'KeyK', keyLabel: 'K' },
    { id: 'newSession', key: 'n', code: 'KeyN', keyLabel: 'N' },
    { id: 'settings', key: ',', code: 'Comma', keyLabel: ',' },
];

export function getGlobalShortcutId(
    event: KeyboardShortcutEvent,
    browserSafe = false,
): GlobalShortcutId | null {
    if (
        event.isComposing
        || event.getModifierState?.('AltGraph')
        || event.altKey !== browserSafe
        || event.shiftKey
        || (!event.metaKey && !event.ctrlKey)
    ) {
        return null;
    }

    return GLOBAL_SHORTCUTS.find((shortcut) => event.code
        ? shortcut.code === event.code
        : shortcut.key === event.key.toLowerCase()
    )?.id ?? null;
}

export function getRecentSessionShortcutIndex(
    event: KeyboardShortcutEvent,
    browserSafe = false,
): number | null {
    if (
        event.isComposing
        || event.getModifierState?.('AltGraph')
        || event.altKey !== browserSafe
        || event.shiftKey
        || (!event.metaKey && !event.ctrlKey)
    ) {
        return null;
    }

    const codeMatch = event.code?.match(/^(?:Digit|Numpad)([1-9])$/);
    if (codeMatch) {
        return Number(codeMatch[1]) - 1;
    }
    return /^[1-9]$/.test(event.key) ? Number(event.key) - 1 : null;
}

export function getPressedShortcutModifier(event: Pick<KeyboardShortcutEvent, 'key' | 'altKey'>): ShortcutModifier | null {
    if (event.altKey) {
        return null;
    }
    if (event.key === 'Meta') {
        return 'meta';
    }
    if (event.key === 'Control') {
        return 'control';
    }
    return null;
}

export function getPreferredShortcutModifier(navigatorValue?: NavigatorPlatformLike): ShortcutModifier {
    const platform = navigatorValue?.userAgentData?.platform
        || navigatorValue?.platform
        || navigatorValue?.userAgent
        || '';

    return /Mac|iPhone|iPad|iPod/i.test(platform) ? 'meta' : 'control';
}

export function getShortcutModifierLabel(modifier: ShortcutModifier): string {
    return modifier === 'meta' ? '⌘' : 'Ctrl';
}

export function formatShortcut(
    modifier: ShortcutModifier,
    keyLabel: string,
    browserSafe = false,
): string {
    const modifierLabel = getShortcutModifierLabel(modifier);
    if (modifier === 'meta') {
        return `${browserSafe ? '⌥' : ''}${modifierLabel}${keyLabel}`;
    }
    return `${modifierLabel}${browserSafe ? '+Alt' : ''}+${keyLabel}`;
}

export function formatShortcutChord(modifier: ShortcutModifier, chord: ShortcutChord): string {
    if (modifier === 'meta') {
        return `${chord.altKey ? '⌥' : ''}${chord.shiftKey ? '⇧' : ''}⌘${chord.keyLabel}`;
    }

    return [
        'Ctrl',
        chord.altKey ? 'Alt' : null,
        chord.shiftKey ? 'Shift' : null,
        chord.keyLabel,
    ].filter(Boolean).join('+');
}

export function matchesShortcutChord(
    event: KeyboardShortcutEvent,
    modifier: ShortcutModifier,
    chord: ShortcutChord,
): boolean {
    if (event.isComposing || event.repeat || event.getModifierState?.('AltGraph')) {
        return false;
    }

    const hasPrimaryModifier = modifier === 'meta'
        ? event.metaKey && !event.ctrlKey
        : event.ctrlKey && !event.metaKey;

    return hasPrimaryModifier
        && event.altKey === Boolean(chord.altKey)
        && event.shiftKey === Boolean(chord.shiftKey)
        && (event.code ? event.code === chord.code : event.key.toLowerCase() === chord.key);
}
