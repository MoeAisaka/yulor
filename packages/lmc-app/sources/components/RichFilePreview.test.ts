// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const lang = vi.hoisted(() => ({ current: 'en' }));

vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { colors: new Proxy({}, { get: () => '#888' }) } }),
}));
vi.mock('@/components/StyledText', () => ({ Text: ({ children }: any) => React.createElement('span', null, children) }));
vi.mock('@/constants/Typography', () => ({ Typography: { mono: () => ({}), default: () => ({}) } }));
vi.mock('@/components/lmc/lmcColors', () => ({ lmcColors: () => new Proxy({}, { get: () => '#888' }) }));
vi.mock('@/utils/lmc/officePreview', () => ({ parseDocx: vi.fn(), parseXlsx: vi.fn() }));
vi.mock('@/utils/lmc/v280CopyA', () => ({
    getV280CopyA: () => ({ preview: { canvasLight: 'Light', canvasDark: 'Dark', viewportDesktop: 'Desktop', viewportMobile: 'Mobile' } }),
}));
vi.mock('@/text', () => ({ getCurrentLanguage: () => lang.current, t: (key: string) => key }));

import { RichFilePreview } from './RichFilePreview';

describe('RichFilePreview HTML modes', () => {
    let root: Root | null = null;
    let host: HTMLDivElement | null = null;
    afterEach(async () => {
        if (root) await act(async () => root!.unmount());
        host?.remove();
        root = null;
        host = null;
        lang.current = 'en';
    });

    async function mount(text: string) {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => {
            root!.render(React.createElement(RichFilePreview, { file: { kind: 'html', text }, name: 'page.html' }));
        });
        return host;
    }
    const iframe = () => host!.querySelector('iframe') as HTMLIFrameElement;
    const radio = (label: string) => [...host!.querySelectorAll('[role="radio"]')].find(n => n.textContent === label) as HTMLButtonElement;

    it('defaults to interactive with a script-only opaque-origin sandbox and keeps scripts', async () => {
        await mount('<button onclick="1">x</button><script>window.a=1</script>');
        const frame = iframe();
        expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
        expect(frame.getAttribute('sandbox')).not.toMatch(/allow-same-origin|allow-top-navigation|allow-popups/);
        expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
        expect(frame.getAttribute('srcdoc')).toContain('<script>window.a=1</script>');
        expect(frame.getAttribute('srcdoc')).toContain("connect-src 'none'");
        expect(radio('Interactive').getAttribute('aria-checked')).toBe('true');
    });

    it('switches to static mode with an empty sandbox and no scripts', async () => {
        await mount('<p>hi</p><script>window.a=1</script>');
        await act(async () => { radio('Static').click(); });
        const frame = iframe();
        expect(frame.getAttribute('sandbox')).toBe('');
        expect(frame.getAttribute('srcdoc')).not.toContain('<script');
        expect(frame.getAttribute('srcdoc')).toContain('<p>hi</p>');
    });

    it('shows the external-script hint only in interactive mode, localised', async () => {
        await mount('<script src="https://cdn.example.com/x.js"></script>');
        expect(host!.querySelector('[data-testid="html-preview-external-hint"]')?.textContent).toContain('external script requests are blocked');
        await act(async () => { radio('Static').click(); });
        expect(host!.querySelector('[data-testid="html-preview-external-hint"]')).toBeNull();
        await act(async () => root!.unmount());
        host!.remove();
        root = null;
        lang.current = 'zh-Hans';
        await mount('<script src="//cdn.example.com/x.js"></script>');
        expect(host!.querySelector('[data-testid="html-preview-external-hint"]')?.textContent).toContain('外部远程脚本请求已默认拦截');
        expect(radio('交互')).toBeTruthy();
    });

    it('omits the hint for local-only scripts and applies the dark canvas in interactive mode', async () => {
        await mount('<script>1</script><p>x</p>');
        expect(host!.querySelector('[data-testid="html-preview-external-hint"]')).toBeNull();
        await act(async () => { radio('Dark').click(); });
        expect(iframe().getAttribute('srcdoc')).toContain('color-scheme:dark');
        expect(iframe().getAttribute('sandbox')).toBe('allow-scripts allow-forms');
    });
});
