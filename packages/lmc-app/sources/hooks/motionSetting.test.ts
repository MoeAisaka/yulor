// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));

import { currentMotion, smoothScroll } from './usePaneMotion';

const read = (path: string) => readFileSync(`sources/${path}`, 'utf8');
const set = (value?: string) => { if (value) document.documentElement.dataset.lmcMotion = value; else delete document.documentElement.dataset.lmcMotion; };
afterEach(() => { set(); vi.unstubAllGlobals(); });

describe('the in-app motion setting', () => {
    it('is read from the page, with the system setting counted as off', () => {
        expect(['full', 'gentle', 'off'].map((value) => { set(value); return [currentMotion(), smoothScroll()]; })).toEqual([['full', true], ['gentle', true], ['off', false]]);
        set('full');
        vi.stubGlobal('matchMedia', () => ({ matches: true }));
        expect([currentMotion(), smoothScroll()]).toEqual(['off', false]);
    });

    it('times the settings indicators and the composer tabs, which draw their own transitions', () => {
        const settings = read('components/lmc/settings/LmcSettingsDialog.tsx');
        // Every hand-written transition runs on the setting's variable: 0ms when motion is off.
        const timed = [...settings.matchAll(/'(?:transform|opacity) [^'\n]*ease[^'\n]*'|`transform [^`\n]*`/g)].map(([rule]) => rule).filter((rule) => /\d(ms|s)|var\(/.test(rule) && !rule.includes('translate3d'));
        expect(timed.length).toBeGreaterThanOrEqual(3);
        for (const rule of timed) for (const part of rule.split(/, (?=height|width|max-height|transform)/)) expect(part).toContain('var(--lmc-motion-duration');
        expect(read('components/lmc/ComposerPromptAssistant.tsx')).not.toMatch(/'transform \d+ms/);
        expect(settings).toContain("dir: wentBack ? 'left' : 'right'");
    });

    it('reaches the drawer, toast, podium, radar, palette and waiting ring', () => {
        for (const file of ['lmc/FloatingSessionDrawer', 'lmc/Toast', 'usage/leaderboard/Podium', 'usage/leaderboard/RadarChart', 'CommandPalette/CommandPaletteModal', 'tools/PermissionFooter']) expect(read(`components/${file}.tsx`), file).toContain('currentMotion()');
        for (const file of ['lmc/FloatingSessionDrawer', 'lmc/Toast']) expect(read(`components/${file}.tsx`), file).not.toMatch(/duration: (OPEN_MS|\d)/);
    });

    it('stops smooth scrolls in the lounge, the store, the ranking and the specialist editor', () => {
        for (const file of ['lmc/briefings/ExecutiveLounge', 'lmc/settings/MarketplaceDetailView', 'usage/LeaderboardPanel', 'lmc/specialists/SpecialistEditorDialog']) {
            const source = read(`components/${file}.tsx`);
            expect(source, file).toContain('animated: smoothScroll()');
            expect(source, file).not.toContain('animated: true');
        }
    });

    it('has a gentle and an off rule for every surface with a style sheet of its own', () => {
        for (const [file, mark] of [['lmc/AutomationCrewPopover.web.tsx', 'lmc-crew-card'], ['lmc/SidebarStageManager.web.tsx', 'lmc-stage-deck'], ['lmc/HubOrchestrationPod.tsx', 'lmc-hub-pod-panel'], ['lmc/honors/HonorTitleBadge.tsx', 'yulor-title-window']]) {
            const lines = read(`components/${file}`).split('\n').filter((line) => line.includes(mark));
            for (const level of ['gentle', 'off']) expect(lines.some((line) => line.startsWith(`html[data-lmc-motion="${level}"]`)), `${file} ${level}`).toBe(true);
        }
    });

    it('moves the title shimmer by transform alone', () => {
        const source = read('components/lmc/honors/HonorTitleBadge.tsx');
        const frames = [...source.matchAll(/@keyframes yulorTitle\w+\{(.*)\}/g)].map(([, body]) => body);
        expect(frames).toHaveLength(3);
        for (const body of frames) expect([...body.matchAll(/\{([a-z-]+):/g)].every(([, property]) => property === 'transform'), body).toBe(true);
        expect(source).not.toContain('background-position');
        // The copy slides back exactly as far as its window slides on, so the letters never drift.
        const at = (name: string) => [...source.match(new RegExp(`@keyframes ${name}\\{(.*)\\}`))![1].matchAll(/translateX\((-?\d+)%\)/g)].map(([, value]) => Number(value));
        expect(at('yulorTitleWindow').map((value) => value * 0.25 + 0)).toEqual(at('yulorTitleCopy').map((value) => -value));
    });
});
