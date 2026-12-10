import { Linking, Platform } from 'react-native';
import { isTauri } from './isTauri';

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

export function isSafeExternalUrl(url: string): boolean {
    if (typeof url !== 'string') return false;
    const trimmed = url.trim();
    if (!trimmed) return false;
    try {
        const parsed = new URL(trimmed);
        return ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol.toLowerCase());
    } catch {
        return false;
    }
}

/**
 * Opens an external URL in the system browser after strictly validating the URL
 * scheme (http/https/mailto only) to block javascript:, file:, or OS protocol handler abuse.
 */
export async function openExternalUrl(url: string): Promise<void> {
    if (!isSafeExternalUrl(url)) {
        return;
    }
    const safeUrl = url.trim();
    if (Platform.OS === 'web') {
        if (isTauri()) {
            const { openUrl } = await import('@tauri-apps/plugin-opener');
            await openUrl(safeUrl);
        } else if (typeof window !== 'undefined') {
            window.open(safeUrl, '_blank', 'noopener,noreferrer');
        }
        return;
    }

    await Linking.openURL(safeUrl);
}
