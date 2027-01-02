// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ window: { width: 1280, height: 900 }, broken: false, specialists: [] as any[] }));
function dom(tag: string) {
    return React.forwardRef(({ children, testID, onPress, accessibilityLabel, source, style, pointerEvents, ...rest }: any, ref: any) => React.createElement(tag, {
        ref, 'data-testid': testID, onClick: onPress, 'aria-label': accessibilityLabel, 'aria-hidden': rest['aria-hidden'], role: rest.role,
        'data-src': source?.uri, 'data-events': pointerEvents, 'data-style': JSON.stringify(Array.isArray(style) ? Object.assign({}, ...style.filter(Boolean)) : typeof style === 'function' ? {} : style),
    }, children));
}
vi.mock('react-native', () => ({ Platform: { OS: 'web', select: (options: any) => options.web }, View: dom('div'), ScrollView: dom('div'), ActivityIndicator: dom('i'), Image: Object.assign(dom('img'), { getSize: (_url: string, done: any, fail: any) => (state.broken ? fail() : done(900, 1200)) }), useWindowDimensions: () => state.window }));
vi.mock('react-native-svg', () => ({ default: dom('section'), Circle: dom('i'), Defs: dom('i'), LinearGradient: dom('i'), Path: dom('b'), Rect: dom('i'), Stop: dom('i') }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { status: {} } } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: dom('i') }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: dom('button') }));
vi.mock('@/components/StyledText', () => ({ Text: dom('span') }));
vi.mock('@/components/ui/tokens', () => ({ lmcColors: () => ({ brandInk: 'blue' }) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/modal', () => ({ Modal: { show: vi.fn() } }));
vi.mock('@/text', () => ({ t: (key: string, args?: any) => key.split('.').pop() + (args ? `:${Object.values(args).join()}` : ''), getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));
vi.mock('@/sync/apiBriefings', () => ({ useBriefingAssetUrl: (url: string | null) => url ?? null, isBriefingAssetUrl: () => false, resolveBriefingAssetBlobUrl: async (url: string) => url }));
vi.mock('@/utils/personalizationFontAssets', () => ({ loadUIFont: vi.fn() }));
vi.mock('@/sync/apiSpecialists', () => ({ useSpecialistsStore: () => ({ specialists: state.specialists }) }));
vi.mock('../YulorLogo', () => ({ YulorLogo: dom('i') }));
const action = vi.hoisted(() => ({ shrink: undefined as unknown }));
vi.mock('../missionUi', () => ({ MissionButton: ({ label, shrink, ...rest }: any) => { action.shrink = shrink; return React.createElement(dom('button'), rest, label); } }));

import { POSTER_DOCK, flipHasWords, posterBadgeWidth, posterDockWidth } from './CyberBadgePoster';
import { CyberEmployeeAvatarWithBadge, CyberEmployeeBadgeDialog } from './CyberEmployeeBadgeCard';
import { badgeOfMentionable, badgeOfSpecialist } from './cyberBadgeModel';

const POSTER = 'https://example.com/ada-poster.png';
const AVATAR = 'https://example.com/ada.png';
const specialist: any = {
    id: 'sp_ada', badgeNumber: 7, name: 'Ada', role: 'Tester', duty: 'Finds what broke', description: '', slug: 'ada', icon: 'sparkles', avatarUrl: AVATAR, posterUrl: POSTER,
    businessLine: 'overseas', shareTier: 'exclusive', memoryScope: 'personal_only', samplePrompt: 'Check the checkout', ownerName: 'Sam', audience: { mode: 'targeted', deptIds: [], accountIds: [], excludeAccountIds: [] },
    execution: { machineName: 'Studio', permissionMode: 'yolo', allowedMarketplaceItemIds: ['a', 'b', 'c'] },
    triggers: { manualEnabled: true, schedule: null, webhook: null }, stats: { runs7d: 9, completed7d: 8 },
};
const status = { tone: 'active' as const, label: 'On duty' };
const badge = (patch = {}) => badgeOfSpecialist({ ...specialist, ...patch }, status, ['manual']);

let host: HTMLDivElement;
let root: Root;
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const styleOf = (id: string) => JSON.parse($(id)!.dataset.style!);
const show = (element: React.ReactElement) => act(async () => { root.render(element); });
const press = (id: string) => act(async () => { $(id)!.focus(); $(id)!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
const reduceMotion = (matches: boolean) => vi.stubGlobal('matchMedia', () => ({ matches }));

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    reduceMotion(false);
    Object.assign(state, { window: { width: 1280, height: 900 }, broken: false, specialists: [] });
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('a badge with a poster', () => {
    it('gives the front to the 3:4 picture alone and puts status, dispatch and flip in the dock under the card', async () => {
        await show(React.createElement(CyberEmployeeBadgeDialog, { badge: badge(), action: { label: 'Give work', onPress: vi.fn() }, onClose: vi.fn() }));
        expect($('cyber-badge-poster-picture')!.dataset.src).toBe(POSTER);
        expect(host.innerHTML).not.toContain(AVATAR);
        const { width, height } = styleOf('cyber-badge-poster-card');
        expect(height / width).toBeCloseTo(4 / 3, 2);
        expect([...$('cyber-badge-front')!.children].map((child) => (child as HTMLElement).dataset.testid)).toEqual(['cyber-badge-poster-picture', 'cyber-badge-close']);
        expect([...$('cyber-badge-poster')!.children].map((child) => (child as HTMLElement).dataset.testid)).toEqual(['cyber-badge-poster-card', 'cyber-badge-dock']);
        expect(styleOf('cyber-badge-poster').gap).toBe(POSTER_DOCK.gap);
        expect(styleOf('cyber-badge-dock')).toMatchObject({ width, height: POSTER_DOCK.height });
        expect(styleOf('cyber-badge-dock').position).toBeUndefined();
        expect($('cyber-badge-dock')!.textContent).toBe('On dutyGive workflipflipBack');
        expect(['cyber-badge-front', 'cyber-badge-back'].map((id) => $(id)!.getAttribute('aria-hidden'))).toEqual(['false', 'true']);
        expect(styleOf('cyber-badge-back')).toMatchObject({ visibility: 'hidden', backfaceVisibility: 'hidden' });
        expect($('cyber-badge')).toBeNull();
    });

    it('keeps the cross readable over a white picture', async () => {
        await show(React.createElement(CyberEmployeeBadgeDialog, { badge: badge(), onClose: vi.fn() }));
        const over = (below: number[], css: string) => {
            const [r, g, b, alpha] = css.match(/[\d.]+/g)!.map(Number);
            return [r, g, b].map((value, at) => value * alpha + below[at] * (1 - alpha));
        };
        const onWhite = (rgb: number[]) => {
            const [r, g, b] = rgb.map((value) => value / 255).map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
            return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
        };
        const glass = over([255, 255, 255], styleOf('cyber-badge-close').backgroundColor);
        expect(onWhite(glass)).toBeGreaterThanOrEqual(4.5);
    });

    it('turns over to the whole record and back again with one button that stays where it is and keeps the keyboard', async () => {
        await show(React.createElement(CyberEmployeeBadgeDialog, { badge: badge() }));
        const button = $('cyber-badge-flip')!;
        const words = () => [...button.querySelectorAll('[aria-hidden="false"]')].map((word) => word.textContent);
        const box = styleOf('cyber-badge-flip');
        expect([button.getAttribute('aria-label'), words()]).toEqual(['flip', ['flip']]);
        await press('cyber-badge-flip');
        expect(['cyber-badge-front', 'cyber-badge-back'].map((id) => $(id)!.getAttribute('aria-hidden'))).toEqual(['true', 'false']);
        expect(styleOf('cyber-badge-back')).toMatchObject({ visibility: 'visible', transitionDuration: '560ms', transform: [{ perspective: 1400 }, { rotateY: '0deg' }] });
        expect(styleOf('cyber-badge-front')).toMatchObject({ visibility: 'hidden', transform: [{ perspective: 1400 }, { rotateY: '180deg' }] });
        const back = $('cyber-badge-back')!.textContent!;
        for (const part of ['Ada', 'Tester', 'NO.0007', 'Finds what broke', 'lineOverseas', 'memoryPersonal', 'capabilityCount:3', 'permissionYolo', 'Studio', 'Sam', 'weekStats:9,8', 'Check the checkout']) expect(back).toContain(part);
        await act(async () => { vi.runAllTimers(); });
        expect([$('cyber-badge-flip') === button, document.activeElement === button, styleOf('cyber-badge-flip')]).toEqual([true, true, box]);
        expect([button.getAttribute('aria-label'), words()]).toEqual(['flipBack', ['flipBack']]);
        expect(host.querySelectorAll('[data-testid^="cyber-badge-flip"]')).toHaveLength(1);
        await press('cyber-badge-flip');
        expect([$('cyber-badge-front')!.getAttribute('aria-hidden'), document.activeElement === button, button.getAttribute('aria-label')]).toEqual(['false', true, 'flip']);
    });

    it('gives the dock the width its buttons need under a card that a low window makes narrow, and no more than the window has', async () => {
        expect([posterDockWidth(392, 1440), posterDockWidth(362, 390), posterDockWidth(222, 844), posterDockWidth(292, 320), posterDockWidth(200, 10)]).toEqual([392, 362, 340, 296, 0]);
        state.window = { width: 844, height: 390 };
        await show(React.createElement(CyberEmployeeBadgeDialog, { badge: badge() }));
        expect([styleOf('cyber-badge-poster-card').width, styleOf('cyber-badge-dock').width, styleOf('cyber-badge-poster').width, styleOf('cyber-badge-dialog').width]).toEqual([222, 340, 340, 340]);
        expect(styleOf('cyber-badge-poster').alignItems).toBe('center');
    });

    it('leaves the words to the one button that matters most where there is little width, with the others still there to hear', async () => {
        state.window = { width: 320, height: 640 };
        const open = (label: string) => show(React.createElement(CyberEmployeeBadgeDialog, { badge: badge(), action: { label, onPress: vi.fn() } }));
        await open('Give work');
        expect([$('cyber-badge-dock')!.textContent, $('cyber-badge-flip')!.getAttribute('aria-label'), $('cyber-badge-lamp')!.getAttribute('aria-label')]).toEqual(['On dutyGive work', 'flip', null]);
        await open('Beauftragen oder Läufe ansehen');
        expect([$('cyber-badge-dock')!.textContent, $('cyber-badge-flip')!.getAttribute('aria-label'), $('cyber-badge-lamp')!.getAttribute('aria-label')]).toEqual(['Beauftragen oder Läufe ansehen', 'flip', 'On duty']);
        expect(action.shrink).toBe(true);
    });

    it('changes sides at once for people who asked for less motion', async () => {
        reduceMotion(true);
        await show(React.createElement(CyberEmployeeBadgeDialog, { badge: badge() }));
        await press('cyber-badge-flip');
        expect(styleOf('cyber-badge-back')).toMatchObject({ visibility: 'visible', transitionDuration: '0ms' });
    });

    it('closes before the dispatch opens, whichever side is up, and by the cross on either side', async () => {
        const calls: string[] = [];
        await show(React.createElement(CyberEmployeeBadgeDialog, { badge: badge(), action: { label: 'Give work', onPress: () => calls.push('action') }, onClose: () => calls.push('close') }));
        await press('cyber-badge-action');
        await press('cyber-badge-flip');
        await press('cyber-badge-action');
        expect(calls).toEqual(['close', 'action', 'close', 'action']);
        await press('cyber-badge-close');
        await press('cyber-badge-close-back');
        expect(calls.slice(4)).toEqual(['close', 'close']);
        const corner = (id: string) => { const { position, top, right, width, height } = styleOf(id); return { position, top, right, width, height }; };
        expect(corner('cyber-badge-close-back')).toEqual(corner('cyber-badge-close'));
    });

    it('fits the window whole with its dock, on a phone and on a low screen', () => {
        for (const [width, height] of [[392, 872], [362, 816], [347, 639], [392, 589], [392, 360]]) {
            const fitted = posterBadgeWidth(width, height);
            expect([fitted <= width, Math.round(fitted * 4 / 3) + POSTER_DOCK.gap + POSTER_DOCK.height <= height]).toEqual([true, true]);
        }
        expect([posterBadgeWidth(392, 872), posterBadgeWidth(362, 816), posterBadgeWidth(392, 20)]).toEqual([392, 362, 0]);
    });

    it('leaves the words off the flip button rather than cut them, where a language needs more room than a phone has', () => {
        expect([
            flipHasWords(362, ['翻面', '翻回正面'], '派单'), flipHasWords(362, ['Flip', 'Back to front'], 'Give work'), flipHasWords(362, ['Перевернуть', 'К лицевой стороне']),
            flipHasWords(362, ['Wenden', 'Zur Vorderseite'], 'Aufgabe geben'), flipHasWords(392, ['Wenden', 'Zur Vorderseite'], 'Aufgabe geben'), flipHasWords(220, ['翻面', '翻回正面']),
        ]).toEqual([true, true, true, false, true, false]);
    });

    it('completes a roster entry from the full record when it is at hand, and makes do without', async () => {
        const mention: any = { id: 'sp_ada', badgeNumber: 7, name: 'Ada', slug: 'ada', role: 'Tester', duty: 'Finds what broke', icon: 'sparkles', avatarUrl: AVATAR, posterUrl: POSTER, activeRuns: 0 };
        await show(React.createElement(CyberEmployeeBadgeDialog, { badge: badgeOfMentionable(mention, status) }));
        expect($('cyber-badge-record')!.textContent).not.toContain('Studio');
        state.specialists = [specialist];
        await show(React.createElement(CyberEmployeeBadgeDialog, { badge: badgeOfMentionable(mention, status) }));
        expect($('cyber-badge-record')!.textContent).toContain('Studio');
    });
});

describe('without a poster to show', () => {
    it('prints the classic badge, for an older server and for a picture that cannot be loaded', async () => {
        await show(React.createElement(CyberEmployeeBadgeDialog, { badge: badge({ posterUrl: undefined }) }));
        expect([$('cyber-badge') !== null, $('cyber-badge-flip'), $('cyber-badge-picture')!.dataset.src]).toEqual([true, null, AVATAR]);
        state.broken = true;
        await show(React.createElement(CyberEmployeeBadgeDialog, { badge: badge({ posterUrl: 'https://example.com/gone.png', avatarUrl: null }) }));
        expect([$('cyber-badge') !== null, $('cyber-badge-poster')]).toEqual([true, null]);
    });

    it('never puts the poster where a small portrait goes', async () => {
        await show(React.createElement(CyberEmployeeAvatarWithBadge, { id: 'sp_ada', name: 'Ada', avatarUrl: AVATAR, size: 40 }));
        expect($('cyber-avatar-picture')!.dataset.src).toBe(AVATAR);
    });
});
