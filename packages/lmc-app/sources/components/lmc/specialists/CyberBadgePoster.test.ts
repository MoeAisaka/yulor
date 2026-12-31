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
vi.mock('../missionUi', () => ({ MissionButton: ({ label, ...rest }: any) => React.createElement(dom('button'), rest, label) }));

import { posterBadgeWidth } from './CyberBadgePoster';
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
    it('fills the front with the 3:4 picture and keeps only status, dispatch and flip on the glass', async () => {
        await show(React.createElement(CyberEmployeeBadgeDialog, { badge: badge(), action: { label: 'Give work', onPress: vi.fn() } }));
        expect($('cyber-badge-poster-picture')!.dataset.src).toBe(POSTER);
        expect(host.innerHTML).not.toContain(AVATAR);
        const { width, height } = styleOf('cyber-badge-poster');
        expect(height / width).toBeCloseTo(4 / 3, 2);
        expect($('cyber-badge-glass')!.textContent).toBe('On dutyGive workflip');
        expect(['cyber-badge-front', 'cyber-badge-back'].map((id) => $(id)!.getAttribute('aria-hidden'))).toEqual(['false', 'true']);
        expect(styleOf('cyber-badge-back')).toMatchObject({ visibility: 'hidden', backfaceVisibility: 'hidden' });
        expect($('cyber-badge')).toBeNull();
    });

    it('keeps the print on the glass readable over a white picture', async () => {
        await show(React.createElement(CyberEmployeeBadgeDialog, { badge: badge() }));
        const over = (below: number[], css: string) => {
            const [r, g, b, alpha] = css.match(/[\d.]+/g)!.map(Number);
            return [r, g, b].map((value, at) => value * alpha + below[at] * (1 - alpha));
        };
        const onWhite = (rgb: number[]) => {
            const [r, g, b] = rgb.map((value) => value / 255).map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
            return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
        };
        const glass = over([255, 255, 255], styleOf('cyber-badge-glass').backgroundColor);
        expect(onWhite(glass)).toBeGreaterThanOrEqual(4.5);
        expect(onWhite(over(glass, styleOf('cyber-badge-flip').backgroundColor))).toBeGreaterThanOrEqual(4.5);
    });

    it('turns over to the whole record and back again, taking the keyboard along', async () => {
        await show(React.createElement(CyberEmployeeBadgeDialog, { badge: badge() }));
        await press('cyber-badge-flip');
        expect(['cyber-badge-front', 'cyber-badge-back'].map((id) => $(id)!.getAttribute('aria-hidden'))).toEqual(['true', 'false']);
        expect(styleOf('cyber-badge-back')).toMatchObject({ visibility: 'visible', transitionDuration: '560ms', transform: [{ perspective: 1400 }, { rotateY: '0deg' }] });
        expect(styleOf('cyber-badge-front')).toMatchObject({ visibility: 'hidden', transform: [{ perspective: 1400 }, { rotateY: '180deg' }] });
        const back = $('cyber-badge-back')!.textContent!;
        for (const part of ['Ada', 'Tester', 'NO.0007', 'Finds what broke', 'lineOverseas', 'memoryPersonal', 'capabilityCount:3', 'permissionYolo', 'Studio', 'Sam', 'weekStats:9,8', 'Check the checkout']) expect(back).toContain(part);
        await act(async () => { vi.runAllTimers(); });
        expect(document.activeElement).toBe($('cyber-badge-flip-back'));
        await press('cyber-badge-flip-back');
        await act(async () => { vi.runAllTimers(); });
        expect([$('cyber-badge-front')!.getAttribute('aria-hidden'), document.activeElement]).toEqual(['false', $('cyber-badge-flip')]);
    });

    it('changes sides at once for people who asked for less motion', async () => {
        reduceMotion(true);
        await show(React.createElement(CyberEmployeeBadgeDialog, { badge: badge() }));
        await press('cyber-badge-flip');
        expect(styleOf('cyber-badge-back')).toMatchObject({ visibility: 'visible', transitionDuration: '0ms' });
    });

    it('closes before the dispatch opens, from either side', async () => {
        for (const id of ['cyber-badge-action', 'cyber-badge-action-back']) {
            const calls: string[] = [];
            await show(React.createElement(CyberEmployeeBadgeDialog, { badge: badge(), action: { label: 'Give work', onPress: () => calls.push('action') }, onClose: () => calls.push('close') }));
            await press(id);
            expect(calls).toEqual(['close', 'action']);
        }
        const onClose = vi.fn();
        await show(React.createElement(CyberEmployeeBadgeDialog, { badge: badge(), onClose }));
        await press('cyber-badge-close');
        expect(onClose).toHaveBeenCalledOnce();
    });

    it('fits the window whole, on a phone and on a low screen', () => {
        for (const [width, height] of [[392, 872], [347, 639], [392, 360]]) {
            const fitted = posterBadgeWidth(width, height);
            expect([fitted <= width, Math.round(fitted * 4 / 3) <= height + 1]).toEqual([true, true]);
        }
        expect(posterBadgeWidth(392, 872)).toBe(392);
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
