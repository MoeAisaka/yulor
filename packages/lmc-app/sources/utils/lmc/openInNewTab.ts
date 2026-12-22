import { Platform } from 'react-native';
import { isTauri } from '@/utils/isTauri';

/** Browser tabs only: the desktop shell and native apps have nowhere to open one. */
export function canOpenInNewTab(): boolean {
    return Platform.OS === 'web' && typeof window !== 'undefined' && !isTauri();
}

export function sessionTabPath(sessionId: string): string {
    return `/session/${encodeURIComponent(sessionId)}`;
}

export const NEW_SESSION_PATH = '/new';

export function openInNewTab(path: string): void {
    if (!canOpenInNewTab()) return;
    window.open(new URL(path, window.location.origin).toString(), '_blank', 'noopener,noreferrer');
}

/**
 * Middle click, Cmd+click, or Ctrl+click off the Mac. On a Mac, Ctrl+click is the
 * context menu and stays that way.
 */
export function isNewTabGesture(event: unknown): boolean {
    if (!canOpenInNewTab()) return false;
    const e = ((event as { nativeEvent?: unknown } | null)?.nativeEvent ?? event) as
        { button?: number; metaKey?: boolean; ctrlKey?: boolean } | null | undefined;
    if (!e) return false;
    if (e.button === 1 || e.metaKey) return true;
    const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');
    return Boolean(e.ctrlKey) && !mac;
}
