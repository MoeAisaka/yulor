import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { PERSONALIZATION_PRESETS, personalizationDefaults, type Personalization } from './sync/personalization';

// Native persistence and theme runtime are the side-effect boundaries. The
// bootstrap and its actual event listeners run unchanged for each case.
const state = vi.hoisted(() => {
    const makeThemeStub = (dark: boolean, background: string) => ({
        dark,
        colors: {
            text: dark ? '#ffffff' : '#000000',
            textSecondary: dark ? '#8e8e93' : '#49454f',
            textLink: dark ? '#70a7ff' : '#0060f0',
            surface: dark ? '#212121' : '#ffffff',
            divider: dark ? '#38383a' : '#eaeaea',
            header: { background: dark ? '#18171c' : '#ffffff', tint: dark ? '#ffffff' : '#18171c' },
            groupped: { background, sectionTitle: '#8e8e93' },
            input: { background: dark ? '#2c2c2e' : '#f5f5f5', text: dark ? '#ffffff' : '#000000', placeholder: '#8e8e93' },
            glass: {
                background: '#000', backgroundStrong: '#000', backgroundSubtle: '#000',
                overlay: '#000', overlayTint: '#000', border: '#000', divider: '#000',
                highlight: '#000', shadow: '#000', tint: '#000', backdrop: ['#000', '#000', '#000'],
                glowPrimary: '#000', glowSecondary: '#000',
            },
            switch: { track: { active: '#0060f0', inactive: '#ccc' }, thumb: { active: '#fff', inactive: '#fff' } },
            radio: { active: '#0060f0', inactive: '#ccc', dot: '#0060f0' },
        },
    });
    return {
        preference: 'adaptive' as 'adaptive' | 'light' | 'dark',
        system: 'dark' as 'light' | 'dark',
        personalization: null as Personalization | null,
        makeThemeStub,
        runtime: {
            themeName: 'dark',
            setTheme: vi.fn(),
            setAdaptiveThemes: vi.fn(),
            updateTheme: vi.fn(),
            setRootViewBackgroundColor: vi.fn(),
        },
    };
});
vi.mock('react-native-unistyles', () => ({ StyleSheet: { configure: vi.fn() }, UnistylesRuntime: state.runtime }));
vi.mock('./theme', () => ({
    lightTheme: state.makeThemeStub(false, '#fff'),
    darkTheme: state.makeThemeStub(true, '#000'),
}));
vi.mock('./sync/persistence', () => ({
    loadThemePreference: () => state.preference,
    loadInitialPersonalization: () => state.personalization ?? personalizationDefaults,
}));
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, Appearance: { getColorScheme: () => state.system } }));
vi.mock('expo-system-ui', () => ({ setBackgroundColorAsync: vi.fn() }));

let documentEvents: EventTarget;
let mediaEvents: EventTarget;
const removeThemeClass = vi.fn();
beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    state.preference = 'adaptive';
    state.system = 'dark';
    state.personalization = null;
    state.runtime.themeName = 'dark';
    documentEvents = Object.assign(new EventTarget(), { visibilityState: 'visible', documentElement: { classList: { remove: removeThemeClass } } });
    mediaEvents = new EventTarget();
    vi.stubGlobal('document', documentEvents);
    vi.stubGlobal('window', { matchMedia: () => mediaEvents });
});
afterEach(() => vi.unstubAllGlobals());

describe('web theme resync uses the current preference', () => {
    it.each(['light', 'dark'] as const)('does not override an explicit %s selection after an adaptive startup', async (preference) => {
        await import('./unistyles');
        state.preference = preference;
        state.runtime.themeName = preference;
        state.system = preference === 'light' ? 'dark' : 'light';
        vi.clearAllMocks();

        documentEvents.dispatchEvent(new Event('visibilitychange'));
        mediaEvents.dispatchEvent(new Event('change'));

        expect(state.runtime.setTheme).not.toHaveBeenCalled();
        expect(state.runtime.setAdaptiveThemes).not.toHaveBeenCalled();
        expect(state.runtime.updateTheme).not.toHaveBeenCalled();
        expect(state.runtime.setRootViewBackgroundColor).not.toHaveBeenCalled();
        expect(removeThemeClass).not.toHaveBeenCalled();
    });

    it('resyncs after switching a fixed startup to adaptive', async () => {
        state.preference = 'light';
        await import('./unistyles');
        state.preference = 'adaptive';
        state.runtime.themeName = 'light';
        vi.clearAllMocks();

        mediaEvents.dispatchEvent(new Event('change'));

        expect(state.runtime.setTheme).toHaveBeenCalledWith('dark');
        expect(state.runtime.setRootViewBackgroundColor).toHaveBeenCalledWith('#000');
    });

    it('clears fixed CSS classes even when the adaptive runtime has already changed theme', async () => {
        await import('./unistyles');
        vi.clearAllMocks();
        // Unistyles has handled the media event, but switching to adaptive
        // left a fixed class behind. Matching runtime state is not enough.
        mediaEvents.dispatchEvent(new Event('change'));
        expect(removeThemeClass).toHaveBeenCalledWith('light', 'dark');
        expect(state.runtime.setRootViewBackgroundColor).toHaveBeenCalledWith('#000');
        expect(state.runtime.setTheme).not.toHaveBeenCalled();
    });

    it.each(['light', 'dark'] as const)('notifies mounted theme consumers after a missed switch to %s', async (target) => {
        await import('./unistyles');
        // The runtime getter reads matchMedia live, even when the event that
        // updates mounted useUnistyles consumers was lost while suspended.
        state.system = target;
        state.runtime.themeName = target;
        vi.clearAllMocks();

        documentEvents.dispatchEvent(new Event('visibilitychange'));

        expect(state.runtime.updateTheme).toHaveBeenCalledWith(target, expect.any(Function));
        const current = { colors: { surface: '#212121', groupped: { background: '#0C1215' } } };
        const refreshed = state.runtime.updateTheme.mock.calls[0][1](current);
        expect(refreshed).toEqual(current);
        expect(refreshed).not.toBe(current);
    });

    it('bootstraps and preserves personalized terminal root background across resync', async () => {
        state.personalization = PERSONALIZATION_PRESETS.terminal;
        state.runtime.updateTheme.mockImplementationOnce((_name: string, updater: (t: any) => any) =>
            updater({ colors: { groupped: { background: '#0C1215' } } })
        );
        await import('./unistyles');
        // Cold bootstrap paints the personalized dark terminal root immediately.
        expect(state.runtime.setRootViewBackgroundColor).toHaveBeenCalledWith('#0C1215');

        vi.clearAllMocks();
        state.runtime.updateTheme.mockImplementationOnce((_name: string, updater: (t: any) => any) =>
            updater({ colors: { groupped: { background: '#0C1215' } } })
        );
        documentEvents.dispatchEvent(new Event('visibilitychange'));
        expect(state.runtime.setRootViewBackgroundColor).toHaveBeenCalledWith('#0C1215');
    });
});
