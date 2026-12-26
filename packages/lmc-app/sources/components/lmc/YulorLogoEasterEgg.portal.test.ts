// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function dom(tag: string) {
    return React.forwardRef(({ children, testID, onPress, style, dataSet, pointerEvents, 'aria-hidden': hidden }: any, ref: any) => React.createElement(tag, {
        ref, 'data-testid': testID, onClick: onPress, 'aria-hidden': hidden, 'data-events': pointerEvents,
        style: Object.fromEntries(Object.entries(style ?? {}).filter(([key]) => ['position', 'left', 'top', 'zIndex'].includes(key))),
        ...(dataSet?.yulorEggSpark ? { 'data-spark': 'true' } : {}),
    }, children));
}
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: dom('div') }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: dom('button') }));
vi.mock('@/components/StyledText', () => ({ Text: dom('span') }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, personalization: { accent: 'blue' }, colors: { text: '#111', textSecondary: '#666', textLink: '#0060F0', divider: '#eee', surface: '#fff', surfaceHigh: '#f3f3f3', surfaceHighest: '#eee' } } }) }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));

import { YulorLogoEasterEgg } from './YulorLogoEasterEgg';

const egg = () => React.createElement(YulorLogoEasterEgg, { size: 26, borderRadius: 8, seasonalSkin: 'christmas' });

describe('easter egg in the top layer of the page', () => {
    let host: HTMLElement;
    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.useFakeTimers();
        host = document.body.appendChild(document.createElement('div'));
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        host.remove();
    });

    it('draws pills and sparks on the body, above everything, from where the logo stood at the press', () => {
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 19, top: 22, width: 26, height: 26 } as DOMRect);
        const root = createRoot(host);
        act(() => root.render(egg()));
        const layer = () => document.querySelector<HTMLElement>('[data-testid="yulor-logo-easter-layer"]');
        expect(layer()).toBeNull();
        const press = () => act(() => { vi.advanceTimersByTime(100); host.querySelector('button')!.click(); });
        press();
        expect(layer()!.parentElement).toBe(document.body);
        expect(layer()!.style).toMatchObject({ position: 'fixed', left: '19px', top: '22px', zIndex: '99999' });
        expect(layer()!.dataset.events).toBe('none');
        expect(layer()!.textContent).toContain('+1');
        expect(host.textContent).toBe('');
        for (let i = 2; i <= 10; i += 1) press();
        expect(layer()!.textContent).toContain('Merry Xmas!');
        expect(layer()!.querySelectorAll('[data-spark]')).toHaveLength(9);
        expect(host.querySelectorAll('[data-spark]')).toHaveLength(0);
        // Nothing stays on the body once the last pill is gone, nor when the logo goes first.
        act(() => { vi.advanceTimersByTime(2500); });
        expect(layer()).toBeNull();
        press();
        act(() => root.unmount());
        expect(layer()).toBeNull();
    });

    it('renders on a server without a document', () => {
        vi.stubGlobal('document', undefined);
        expect(renderToStaticMarkup(egg())).toContain('data-yulor-logo="blue"');
    });
});
