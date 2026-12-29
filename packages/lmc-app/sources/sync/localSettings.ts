import * as z from 'zod';
import { PersonalizationSchema, personalizationDefaults } from './personalization';

//
// Schema
//

export const LocalSettingsSchema = z.object({
    personalization: PersonalizationSchema.catch(personalizationDefaults),
    // Developer settings (device-specific)
    debugMode: z.boolean().describe('Enable debug logging'),
    devModeEnabled: z.boolean().describe('Enable developer menu in settings'),
    voiceUpsellOverride: z.enum(['control', 'show-paywall-before-first-voice-chat', 'voice-onboarding-and-upsell']).nullable().describe('Developer-only local override for the voice-upsell PostHog flag'),
    commandPaletteEnabled: z.boolean().describe('Enable CMD+K command palette (web only)'),
    themePreference: z.enum(['light', 'dark', 'adaptive']).describe('Theme preference: light, dark, or adaptive (follows system)'),
    markdownCopyV2: z.boolean().describe('Replace native paragraph selection with long-press modal for full markdown copy'),
    consoleLoggingEnabled: z.boolean().describe('Enable console output in production builds'),
    verboseLogging: z.boolean().describe('Log all network requests and responses'),
    leftSidebarCollapsed: z.boolean().describe('Collapse only the conversation list'),
    chatWideMode: z.boolean().describe('Use available conversation width on wide screens'),
    zenMode: z.boolean().describe('Collapse the desktop left sidebar for focused work'),
    // Right file sidebar: which panels the user has opened and which is active.
    // Persisted so the layout survives reloads and long absences.
    sidebarPanelsOpen: z.array(z.enum(['changes', 'allFiles', 'search', 'problems', 'sideChat'])).describe('Open right-sidebar panels, in tab order'),
    sidebarPanelActive: z.enum(['changes', 'allFiles', 'search', 'problems', 'sideChat']).nullable().describe('Currently active right-sidebar panel (null shows the picker)'),
    splitSessionId: z.string().nullable().describe('Second independent session pinned in desktop split-view pane'),
    // CLI version acknowledgments - keyed by machineId
    acknowledgedCliVersions: z.record(z.string(), z.string()).describe('Acknowledged CLI versions per machine'),
    // Collapsed Rig projects in the session list - keyed by project id
    collapsedProjects: z.record(z.string(), z.boolean()).describe('Collapsed state per sidebar project'),
    // Dismissed failed session-refresh banners - keyed by sessionId -> failure signature
    dismissedRefreshErrors: z.record(z.string(), z.string()).describe('Dismissed failed CLI refresh cards per session'),
    // Dismissed failed engine-switch cards - keyed by `${sessionId}:${requestMessageId}` -> '1'
    dismissedSwitchErrors: z.record(z.string(), z.string()).describe('Dismissed failed engine-switch cards per session and request'),

    browserPrivacyHintSeen: z.boolean().describe('The browser pane has explained once where typed credentials go'),

    // First-run coach marks: which step the tour is on, or null once it is done.
    onboardingStep: z.enum(['device', 'session']).nullable().describe('Remaining first-run step, null once the tour is finished'),

    // Device preferences. Browser speech defaults ON so voice input and commander work out of the box when no server Whisper is configured.
    missionMorningBriefEnabled: z.boolean().describe('Show the mission morning brief section'),
    voiceBrowserSpeechEnabled: z.boolean().describe('Use the desktop browser speech service when no server transcription is configured'),
});

//
// NOTE: Local settings are device-specific and should NOT be synced.
// These are preferences that make sense to be different on each device.
//

const LocalSettingsSchemaPartial = LocalSettingsSchema.passthrough().partial();

export type LocalSettings = z.infer<typeof LocalSettingsSchema>;

//
// Defaults
//

export const localSettingsDefaults: LocalSettings = {
    personalization: personalizationDefaults,
    debugMode: false,
    devModeEnabled: false,
    voiceUpsellOverride: null,
    commandPaletteEnabled: false,
    themePreference: 'adaptive',
    markdownCopyV2: false,
    consoleLoggingEnabled: false,
    verboseLogging: false,
    leftSidebarCollapsed: false,
    chatWideMode: false,
    zenMode: false,
    sidebarPanelsOpen: [],
    sidebarPanelActive: null,
    splitSessionId: null,
    acknowledgedCliVersions: {},
    collapsedProjects: {},
    dismissedRefreshErrors: {},
    dismissedSwitchErrors: {},
    browserPrivacyHintSeen: false,
    onboardingStep: null,
    missionMorningBriefEnabled: false,
    voiceBrowserSpeechEnabled: true,
};
Object.freeze(localSettingsDefaults);

//
// Parsing
//

export function localSettingsParse(settings: unknown): LocalSettings {
    const parsed = LocalSettingsSchemaPartial.safeParse(settings);
    if (!parsed.success) {
        return { ...localSettingsDefaults };
    }
    return { ...localSettingsDefaults, ...parsed.data };
}

//
// Applying changes
//

export function applyLocalSettings(settings: LocalSettings, delta: Partial<LocalSettings>): LocalSettings {
    return { ...localSettingsDefaults, ...settings, ...delta };
}
