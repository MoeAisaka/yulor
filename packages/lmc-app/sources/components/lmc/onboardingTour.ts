/**
 * Pure state machine, action-driven sub-step resolver, and 4-direction
 * viewport-clamped bubble geometry helpers for the one-time, two-moment
 * onboarding tour:
 *
 *   Moment 1 (right after registration): `ssh`
 *     Follows the user's real actions step by step instead of pinning every
 *     step to one corner:
 *       PC Web:  bottom-left account card -> AccountMenu "Settings" ->
 *                Settings "Devices" tab -> "LAN Passwordless SSH" row
 *       Mobile:  top-left drawer button -> drawer account row ->
 *                AccountMenu "Settings" -> top "Devices" tab -> "LAN SSH" row
 *
 *   Moment 2 (after first session is created & opened):
 *     `collab_entry` -> `collab_hub` -> `collab_worker`
 *     Distinguishes PC Web (no top-right `⋯` button; right-click active
 *     session row in the left sidebar -> "Collaboration…") from Mobile/Phone
 *     Web (top-right `⋯` button -> "Collaboration…"), then follows the user
 *     inside CollaborationSheet onto the Hub ("总控") and Worker ("执行" /
 *     "+ Add worker") controls.
 *
 * State is persisted in account-synced `settings.onboardingTourStage`, so:
 *   - Existing accounts default to `'none'` and are never disturbed.
 *   - Newly registered accounts trigger each moment at most once across devices.
 *   - Clicking "Skip all" or finishing the final step sets `'done'` permanently.
 */

export type OnboardingTourStage =
    | 'none'
    | 'ssh'
    | 'await_session'
    | 'collab_entry'
    | 'collab_hub'
    | 'collab_worker'
    | 'done';

export type VisibleOnboardingStage = 'ssh' | 'collab_entry' | 'collab_hub' | 'collab_worker';

export type OnboardingTourAnchorKey =
    | 'account-settings'
    | 'mobile-drawer-trigger'
    | 'drawer-account-settings'
    | 'account-menu-settings'
    | 'settings-tab-devices'
    | 'settings-lan-ssh'
    | 'active-session-row'
    | 'session-actions'
    | 'session-action-collab'
    | 'collab-role-hub'
    | 'collab-role-worker'
    | 'collab-add-worker';

export type OnboardingBubbleSubstep =
    | 'ssh_open_entry'
    | 'ssh_drawer_account'
    | 'ssh_menu_settings'
    | 'ssh_devices_tab'
    | 'ssh_lan_entry'
    | 'collab_entry'
    | 'collab_menu_item'
    | 'collab_hub'
    | 'collab_worker';

export type OnboardingPreferredSide = 'above' | 'below' | 'right' | 'left';

export type OnboardingPrimaryAction =
    | 'open_settings'
    | 'select_devices'
    | 'finish_ssh'
    | 'open_collab'
    | 'advance_worker'
    | 'done';

export interface OnboardingLiveUi {
    isDesktopWeb: boolean;
    drawerOpen: boolean;
    accountMenuOpen: boolean;
    settingsOpen: boolean;
    settingsSection: string | null;
    settingsSubpageKey: string | null;
    sessionMenuOpen: boolean;
    collabOpen: boolean;
    collabSegment: 'plain' | 'hub' | 'worker' | null;
}

export const DEFAULT_ONBOARDING_LIVE_UI: OnboardingLiveUi = {
    isDesktopWeb: true,
    drawerOpen: false,
    accountMenuOpen: false,
    settingsOpen: false,
    settingsSection: null,
    settingsSubpageKey: null,
    sessionMenuOpen: false,
    collabOpen: false,
    collabSegment: null,
};

export interface OnboardingBubbleSpec {
    stage: VisibleOnboardingStage;
    substep: OnboardingBubbleSubstep;
    anchor: OnboardingTourAnchorKey;
    fallbackAnchor?: OnboardingTourAnchorKey;
    preferred: OnboardingPreferredSide;
    phaseStep: 1 | 2 | 3;
    phaseTotal: 3;
    primaryAction: OnboardingPrimaryAction;
    isLastOfTour: boolean;
}

export const COLLAB_TOUR_STEPS: readonly VisibleOnboardingStage[] = [
    'collab_entry',
    'collab_hub',
    'collab_worker',
];

const PENDING_REGISTRATION_STORAGE_KEY = 'yulor:pending-onboarding-tour:v1';
let pendingRegistrationInMemory = false;

/** Called immediately upon completing account registration (admin first-run or invite join). */
export function markPendingPostRegistrationOnboarding(): void {
    pendingRegistrationInMemory = true;
    try {
        if (typeof window !== 'undefined' && window.sessionStorage) {
            window.sessionStorage.setItem(PENDING_REGISTRATION_STORAGE_KEY, '1');
        }
    } catch {
        // Ignore storage errors in restricted contexts; in-memory flag still covers SPA login.
    }
}

export function hasPendingPostRegistrationOnboarding(): boolean {
    if (pendingRegistrationInMemory) return true;
    try {
        if (typeof window !== 'undefined' && window.sessionStorage) {
            return window.sessionStorage.getItem(PENDING_REGISTRATION_STORAGE_KEY) === '1';
        }
    } catch {
        // Ignore storage errors
    }
    return false;
}

export function consumePendingPostRegistrationOnboarding(): boolean {
    const had = hasPendingPostRegistrationOnboarding();
    pendingRegistrationInMemory = false;
    try {
        if (typeof window !== 'undefined' && window.sessionStorage) {
            window.sessionStorage.removeItem(PENDING_REGISTRATION_STORAGE_KEY);
        }
    } catch {
        // Ignore storage errors
    }
    return had;
}

/** Extract `/session/<id>` session ID from an Expo Router pathname, ignoring sub-routes like `/file` or `/info`. */
export function extractActiveSessionIdFromPathname(pathname: string | null | undefined): string | null {
    if (!pathname) return null;
    const match = pathname.match(/^\/session\/([^/?#]+)\/?$/);
    if (!match) return null;
    try {
        return decodeURIComponent(match[1]);
    } catch {
        return match[1];
    }
}

/**
 * Determine whether the current route/live UI state should automatically
 * transition `onboardingTourStage` (e.g. opening LAN SSH finishes Phase 1,
 * entering the first session starts Phase 2, opening Collaboration advances
 * to Hub, selecting Hub advances to Worker).
 */
export function resolveAutoTransitionStage(input: {
    currentStage: OnboardingTourStage;
    activeSessionId: string | null;
    hasActiveSessionRecord: boolean;
    pendingFromRegistration: boolean;
    liveUi?: Partial<OnboardingLiveUi>;
}): OnboardingTourStage | null {
    const { currentStage, activeSessionId, hasActiveSessionRecord, pendingFromRegistration, liveUi } = input;
    if (currentStage === 'done') return null;

    if (pendingFromRegistration && currentStage === 'none') {
        return 'ssh';
    }

    if (currentStage === 'ssh' && liveUi?.settingsOpen && liveUi.settingsSubpageKey === 'lan-ssh-guide') {
        return activeSessionId && hasActiveSessionRecord ? 'collab_entry' : 'await_session';
    }

    if (currentStage === 'await_session' && activeSessionId && hasActiveSessionRecord) {
        return 'collab_entry';
    }

    if (activeSessionId && hasActiveSessionRecord) {
        if (currentStage === 'collab_entry' && liveUi?.collabOpen) {
            return 'collab_hub';
        }
        if (currentStage === 'collab_hub' && liveUi?.collabOpen && liveUi.collabSegment === 'hub') {
            return 'collab_worker';
        }
    }

    return null;
}

/** Compute the next persisted stage when the user advances past the current stage. */
export function nextOnboardingTourStage(
    currentStage: OnboardingTourStage,
    options?: { inActiveSession?: boolean },
): OnboardingTourStage {
    switch (currentStage) {
        case 'ssh':
            return options?.inActiveSession ? 'collab_entry' : 'await_session';
        case 'collab_entry':
            return 'collab_hub';
        case 'collab_hub':
            return 'collab_worker';
        case 'collab_worker':
            return 'done';
        default:
            return currentStage;
    }
}

/** Whether a bubble should be visible right now on the current screen. */
export function resolveVisibleTourStage(
    stage: OnboardingTourStage,
    activeSessionId: string | null,
    hasActiveSessionRecord: boolean,
): VisibleOnboardingStage | null {
    if (stage === 'ssh') return 'ssh';
    if (
        (stage === 'collab_entry' || stage === 'collab_hub' || stage === 'collab_worker')
        && Boolean(activeSessionId && hasActiveSessionRecord)
    ) {
        return stage;
    }
    return null;
}

/**
 * Resolve the exact moving bubble target, preferred direction, and step index
 * based on the persisted stage + live UI state (dialogs, menus, tabs, PC vs Mobile).
 */
export function resolveOnboardingBubbleSpec(input: {
    stage: OnboardingTourStage;
    activeSessionId: string | null;
    hasActiveSessionRecord: boolean;
    liveUi: OnboardingLiveUi;
}): OnboardingBubbleSpec | null {
    const visibleStage = resolveVisibleTourStage(
        input.stage,
        input.activeSessionId,
        input.hasActiveSessionRecord,
    );
    if (!visibleStage) return null;

    const { liveUi } = input;
    const isDesktop = liveUi.isDesktopWeb;

    if (visibleStage === 'ssh') {
        if (liveUi.settingsOpen) {
            if (liveUi.settingsSubpageKey === 'lan-ssh-guide') {
                return null;
            }
            if (liveUi.settingsSection === 'devices') {
                return {
                    stage: 'ssh',
                    substep: 'ssh_lan_entry',
                    anchor: 'settings-lan-ssh',
                    preferred: 'above',
                    phaseStep: 3,
                    phaseTotal: 3,
                    primaryAction: 'finish_ssh',
                    isLastOfTour: false,
                };
            }
            return {
                stage: 'ssh',
                substep: 'ssh_devices_tab',
                anchor: 'settings-tab-devices',
                preferred: isDesktop ? 'right' : 'below',
                phaseStep: 2,
                phaseTotal: 3,
                primaryAction: 'select_devices',
                isLastOfTour: false,
            };
        }

        if (liveUi.accountMenuOpen) {
            return {
                stage: 'ssh',
                substep: 'ssh_menu_settings',
                anchor: 'account-menu-settings',
                preferred: isDesktop ? 'right' : 'above',
                phaseStep: 1,
                phaseTotal: 3,
                primaryAction: 'open_settings',
                isLastOfTour: false,
            };
        }

        if (!isDesktop && liveUi.drawerOpen) {
            return {
                stage: 'ssh',
                substep: 'ssh_drawer_account',
                anchor: 'drawer-account-settings',
                preferred: 'above',
                phaseStep: 1,
                phaseTotal: 3,
                primaryAction: 'open_settings',
                isLastOfTour: false,
            };
        }

        return {
            stage: 'ssh',
            substep: 'ssh_open_entry',
            anchor: isDesktop ? 'account-settings' : 'mobile-drawer-trigger',
            preferred: isDesktop ? 'above' : 'below',
            phaseStep: 1,
            phaseTotal: 3,
            primaryAction: 'open_settings',
            isLastOfTour: false,
        };
    }

    const entryAnchor: OnboardingTourAnchorKey = isDesktop ? 'active-session-row' : 'session-actions';
    const entryPreferred: OnboardingPreferredSide = isDesktop ? 'right' : 'below';

    if (visibleStage === 'collab_entry') {
        if (liveUi.sessionMenuOpen) {
            return {
                stage: 'collab_entry',
                substep: 'collab_menu_item',
                anchor: 'session-action-collab',
                fallbackAnchor: entryAnchor,
                preferred: isDesktop ? 'right' : 'above',
                phaseStep: 1,
                phaseTotal: 3,
                primaryAction: 'open_collab',
                isLastOfTour: false,
            };
        }
        return {
            stage: 'collab_entry',
            substep: 'collab_entry',
            anchor: entryAnchor,
            preferred: entryPreferred,
            phaseStep: 1,
            phaseTotal: 3,
            primaryAction: 'open_collab',
            isLastOfTour: false,
        };
    }

    if (visibleStage === 'collab_hub') {
        return {
            stage: 'collab_hub',
            substep: 'collab_hub',
            anchor: liveUi.collabOpen ? 'collab-role-hub' : entryAnchor,
            fallbackAnchor: entryAnchor,
            preferred: liveUi.collabOpen ? 'above' : entryPreferred,
            phaseStep: 2,
            phaseTotal: 3,
            primaryAction: 'advance_worker',
            isLastOfTour: false,
        };
    }

    // collab_worker
    const workerAnchor: OnboardingTourAnchorKey = liveUi.collabOpen
        ? (liveUi.collabSegment === 'hub' ? 'collab-add-worker' : 'collab-role-worker')
        : entryAnchor;
    const workerPreferred: OnboardingPreferredSide = liveUi.collabOpen
        ? (liveUi.collabSegment === 'hub' ? 'below' : 'above')
        : entryPreferred;
    return {
        stage: 'collab_worker',
        substep: 'collab_worker',
        anchor: workerAnchor,
        fallbackAnchor: entryAnchor,
        preferred: workerPreferred,
        phaseStep: 3,
        phaseTotal: 3,
        primaryAction: 'done',
        isLastOfTour: true,
    };
}

export interface AnchorRect {
    left: number;
    top: number;
    width: number;
    height: number;
}

export interface BubblePlacement {
    left: number;
    top?: number;
    bottom?: number;
    arrowDirection: 'up' | 'down' | 'left' | 'right' | 'none';
    arrowLeft?: number;
    arrowTop?: number;
}

/**
 * Compute viewport-clamped floating bubble coordinates anchored on any side
 * (`above` / `below` / `right` / `left`) of a target rect, with automatic
 * viewport overflow fallback and a directional pointer caret.
 */
export function computeAnchoredBubblePosition(input: {
    anchor: AnchorRect | null;
    preferred: OnboardingPreferredSide;
    bubbleWidth: number;
    bubbleHeight?: number;
    viewportWidth: number;
    viewportHeight: number;
    margin?: number;
    gap?: number;
}): BubblePlacement {
    const margin = input.margin ?? 12;
    const gap = input.gap ?? 12;
    const width = Math.min(input.bubbleWidth, Math.max(220, input.viewportWidth - margin * 2));
    const estHeight = input.bubbleHeight ?? 144;

    if (!input.anchor || input.anchor.width <= 0 || input.anchor.height <= 0) {
        return {
            left: Math.max(margin, Math.round((input.viewportWidth - width) / 2)),
            bottom: 24,
            arrowDirection: 'none',
            arrowLeft: Math.round(width / 2),
        };
    }

    const { anchor, viewportWidth, viewportHeight } = input;
    const anchorCenterX = anchor.left + anchor.width / 2;
    const anchorCenterY = anchor.top + anchor.height / 2;
    const spaceAbove = anchor.top - margin;
    const spaceBelow = viewportHeight - (anchor.top + anchor.height) - margin;
    const spaceRight = viewportWidth - (anchor.left + anchor.width) - margin;
    const spaceLeft = anchor.left - margin;

    let side: OnboardingPreferredSide = input.preferred;
    if (side === 'right' && spaceRight < width + gap) {
        if (spaceLeft >= width + gap) side = 'left';
        else side = spaceBelow >= spaceAbove ? 'below' : 'above';
    } else if (side === 'left' && spaceLeft < width + gap) {
        if (spaceRight >= width + gap) side = 'right';
        else side = spaceBelow >= spaceAbove ? 'below' : 'above';
    } else if (side === 'above' && spaceAbove < estHeight + gap && spaceBelow >= estHeight + gap) {
        side = 'below';
    } else if (side === 'below' && spaceBelow < estHeight + gap && spaceAbove >= estHeight + gap) {
        side = 'above';
    }

    if (side === 'right' || side === 'left') {
        const left = side === 'right'
            ? Math.round(Math.min(anchor.left + anchor.width + gap, viewportWidth - width - margin))
            : Math.round(Math.max(margin, anchor.left - width - gap));
        const maxTop = Math.max(margin, viewportHeight - estHeight - margin);
        const top = Math.round(Math.min(Math.max(anchorCenterY - estHeight / 2, margin), maxTop));
        const arrowTop = Math.round(Math.min(Math.max(anchorCenterY - top, 20), estHeight - 20));
        return {
            left,
            top,
            arrowDirection: side === 'right' ? 'left' : 'right',
            arrowTop,
        };
    }

    const maxLeft = Math.max(margin, viewportWidth - width - margin);
    const rawLeft = anchorCenterX - width / 2;
    const left = Math.round(Math.min(Math.max(rawLeft, margin), maxLeft));
    const arrowLeft = Math.round(Math.min(Math.max(anchorCenterX - left, 22), width - 22));

    if (side === 'above') {
        const bottom = Math.max(margin, Math.round(viewportHeight - anchor.top + gap));
        return { left, bottom, arrowDirection: 'down', arrowLeft };
    }

    const top = Math.max(margin, Math.round(anchor.top + anchor.height + gap));
    return { left, top, arrowDirection: 'up', arrowLeft };
}
