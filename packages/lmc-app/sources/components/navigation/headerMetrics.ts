export const MOBILE_GLASS_HEADER_HEIGHT = 52;
/**
 * Desktop web shows no session title, so the header is only as tall as the
 * actions it carries — enough to sit them in the pane's top-right corner
 * rather than floating them a third of the way down the transcript.
 */
export const DESKTOP_HEADER_HEIGHT = 48;
export const MOBILE_GLASS_CONTROL_SIZE = 44;
export const MOBILE_GLASS_CONTROL_RADIUS = MOBILE_GLASS_CONTROL_SIZE / 2;

/** Clear air between the title pill and the control on either side of it. */
export const MOBILE_TITLE_PILL_GAP = 14;

/**
 * Extra top clearance for iOS 26+ standalone Home Screen PWAs.
 *
 * WebKit in iOS standalone mode overlays a system-level progressive blur skirt
 * extending roughly 30-34pt below the Dynamic Island status bar (on top of the
 * WKWebView itself, where in-page CSS z-index cannot paint above it). Adding
 * 30px pushes the header controls cleanly below the OS blur band while leaving
 * desktop browsers and regular Safari tabs untouched (0px).
 */
export const IOS_STANDALONE_PWA_TOP_CLEARANCE = 30;

export function resolveIosStandalonePwaTopClearance(env?: {
    platform?: string;
    standalone?: boolean;
    userAgent?: string;
    maxTouchPoints?: number;
}): number {
    const isWeb = env?.platform !== undefined
        ? env.platform === 'web'
        : typeof window !== 'undefined' && typeof document !== 'undefined';
    if (!isWeb) return 0;

    const nav = typeof navigator !== 'undefined' ? navigator : undefined;
    const ua = env?.userAgent ?? nav?.userAgent ?? '';
    const touchPoints = env?.maxTouchPoints ?? nav?.maxTouchPoints ?? 0;
    const isIos = /iPad|iPhone|iPod/i.test(ua) || (/Macintosh/i.test(ua) && touchPoints > 1);
    if (!isIos) return 0;

    const isStandalone = env?.standalone !== undefined
        ? env.standalone
        : Boolean(
            (nav as { standalone?: boolean } | undefined)?.standalone === true
            || (typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)')?.matches),
        );
    return isStandalone ? IOS_STANDALONE_PWA_TOP_CLEARANCE : 0;
}

export function resolveWebTopSafeAreaInset(rawTopInset: number): number {
    return Math.max(0, rawTopInset) + resolveIosStandalonePwaTopClearance();
}

/**
 * How far in from both edges the title pill is allowed to reach.
 *
 * The same inset on both sides, so the pill stays centred on the header rather
 * than on whatever space the controls happen to leave. It clears the wider of
 * the two controls, which is the only one that can be run into: the right one
 * carries a variable payload and is measured, the left is a fixed-size button.
 */
export function resolveTitlePillInset({
    leftControlWidth,
    rightControlWidth,
    gap = MOBILE_TITLE_PILL_GAP,
}: {
    leftControlWidth: number;
    rightControlWidth: number;
    gap?: number;
}): number {
    return Math.max(leftControlWidth, rightControlWidth) + gap;
}
