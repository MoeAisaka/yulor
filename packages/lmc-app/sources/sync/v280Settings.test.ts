import { describe, it, expect } from 'vitest';
import { MAX_PINNED_MINI_APPS, settingsDefaults, settingsParse } from './settings';

describe('v2.8.0 settings fields', () => {
    it('defaults older accounts that lack the new keys', () => {
        const parsed = settingsParse({ zenMode: true });
        expect(parsed.workspaceViewMode).toBe('engineering');
        expect(parsed.completionSoundEnabled).toBe(false);
        expect(parsed.pinnedMiniApps).toEqual([]);
        expect(parsed.zenMode).toBe(true);
        expect(settingsDefaults.workspaceViewMode).toBe('engineering');
    });

    it('keeps valid values', () => {
        const app = { id: 'a1', title: 'Chart', html: '<p>x</p>', pinnedAt: 1 };
        const parsed = settingsParse({ workspaceViewMode: 'concise', completionSoundEnabled: true, pinnedMiniApps: [app] });
        expect(parsed.workspaceViewMode).toBe('concise');
        expect(parsed.completionSoundEnabled).toBe(true);
        expect(parsed.pinnedMiniApps).toEqual([app]);
    });

    it('salvages valid mini-apps and drops oversized or malformed ones without losing other settings', () => {
        const good = { id: 'ok', title: 'Ok', html: '<b>ok</b>', pinnedAt: 2 };
        const huge = { id: 'big', title: 'Big', html: 'x'.repeat(200001), pinnedAt: 3 };
        const parsed = settingsParse({ preferredLanguage: 'ja', pinnedMiniApps: [good, huge, { id: 'bad' }] });
        expect(parsed.pinnedMiniApps).toEqual([good]);
        expect(parsed.preferredLanguage).toBe('ja');
    });

    it('caps salvaged mini-apps at the maximum and rejects unknown view modes', () => {
        const many = Array.from({ length: 20 }, (_, i) => ({ id: `m${i}`, title: `M${i}`, html: '', pinnedAt: i }));
        const parsed = settingsParse({ pinnedMiniApps: many, workspaceViewMode: 'verbose' });
        expect(parsed.pinnedMiniApps).toHaveLength(MAX_PINNED_MINI_APPS);
        expect(parsed.workspaceViewMode).toBe('engineering');
    });
});
