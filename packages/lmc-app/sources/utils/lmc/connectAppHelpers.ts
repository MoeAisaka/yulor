import type { LanSshDeviceOs, LocalConnectAppAsset, LocalConnectAppsMap } from '@/sync/apiAccounts';

export interface NavigatorPlatform {
    userAgent?: string;
    platform?: string;
    maxTouchPoints?: number;
    userAgentData?: { platform?: string };
}

/** The desktop system this page is open on; null on phones, tablets and anything unknown. */
export function detectDesktopOs(nav: NavigatorPlatform | undefined): LanSshDeviceOs | null {
    const agent = nav?.userAgent ?? '';
    // Android calls itself Linux, and an iPad calls itself a Mac.
    if (/Android|iPhone|iPad|iPod/i.test(agent) || (/^Mac/.test(nav?.platform ?? '') && (nav?.maxTouchPoints ?? 0) > 1)) return null;
    const platform = nav?.userAgentData?.platform || nav?.platform || agent;
    return /mac/i.test(platform) ? 'macos' : /win/i.test(platform) ? 'windows' : /linux|x11/i.test(platform) ? 'linux' : null;
}

export type SetupMode = 'app' | 'cli';

/**
 * Which way of setting up is shown. The app needs both a hosted download and a pairing code, so an
 * older server falls back to the command; a mode the person picked always wins.
 */
export function resolveSetupMode({ picked, app, pairingCode, loading }: {
    picked: SetupMode | null;
    app: LocalConnectAppAsset | null;
    pairingCode: string | undefined;
    /** The ticket is still being made. A hosted app is enough then, so the view does not flip twice. */
    loading: boolean;
}): SetupMode {
    return picked ?? (app && (pairingCode || loading) ? 'app' : 'cli');
}

/** The ticket is newer than the profile, so it decides when it says anything about hosted apps. */
export function pickConnectApp(os: LanSshDeviceOs, ticket: LocalConnectAppsMap | undefined, profile: LocalConnectAppsMap | null | undefined): LocalConnectAppAsset | null {
    return ticket?.[os] ?? profile?.[os] ?? null;
}

/**
 * Where to download from. The page already reaches the server under `serverUrl`, whether directly or
 * through a proxy, which the server's own idea of its address (`url`) may not.
 */
export function connectAppDownloadUrl(app: Pick<LocalConnectAppAsset, 'path' | 'url'>, serverUrl: string | null): string | null {
    const isWeb = (url: URL) => url.protocol === 'https:' || url.protocol === 'http:';
    try {
        if (serverUrl && /^\/(?!\/)/.test(app.path)) {
            const [base, target] = [new URL(serverUrl), new URL(app.path, serverUrl)];
            if (isWeb(target) && target.origin === base.origin) return target.href;
        }
    } catch { /* Try the address the server gave. */ }
    try {
        const target = new URL(app.url);
        return isWeb(target) ? target.href : null;
    } catch {
        return null;
    }
}

/** "110 KB", "3.4 MB". */
export function formatConnectAppSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '';
    const kb = Math.max(1, Math.round(bytes / 1024));
    return kb < 1024 ? `${kb} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}
