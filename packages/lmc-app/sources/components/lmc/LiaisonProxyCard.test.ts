// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const state = vi.hoisted(() => ({ request: vi.fn(), toast: vi.fn() }));
function dom(tag: string) {
    return ({ children, testID, onPress, disabled }: any) => React.createElement(tag, { 'data-testid': testID, onClick: onPress, disabled }, children);
}
vi.mock('react-native', () => ({ View: dom('div'), ActivityIndicator: dom('i') }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { colors: {} } }) }));
vi.mock('@/components/StyledText', () => ({ Text: dom('span') }));
vi.mock('@/components/Switch', () => ({ Switch: ({ testID, value, onValueChange, disabled }: any) => React.createElement('button', { 'data-testid': testID, 'data-on': String(value), disabled, onClick: () => onValueChange(!value) }) }));
vi.mock('@/components/ui/tokens', () => ({ lmcColors: () => ({}), uiFont: {}, uiRadius: {} }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/text', () => ({ getDateLocale: () => 'en-US', t: (key: string) => key.split('.').pop() }));
vi.mock('@/sync/apiAccounts', () => ({ accountRequest: state.request }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => null } }));
vi.mock('./liaisonUi', () => ({ liaisonErrorText: (error: any) => `error:${error.code ?? error.message}` }));
vi.mock('./Toast', () => ({ showToast: state.toast }));
vi.mock('./missionUi', () => ({
    MissionBadge: ({ testID, label }: any) => React.createElement('em', { 'data-testid': testID }, label),
    MissionNotice: dom('p'),
    MissionButton: ({ label, busy, disabled, ...rest }: any) => React.createElement(dom('button'), { ...rest, disabled: disabled || busy }, label),
    MissionField: ({ testID, value, onChangeText }: any) => React.createElement('input', { 'data-testid': testID, value, onChange: (event: any) => onChangeText(event.target.value) }),
    MissionSegmented: ({ testID, value, onChange, options }: any) => React.createElement('div', { 'data-testid': testID, 'data-value': value }, options.map((option: any) => React.createElement('button', { key: option.value, 'data-testid': `${testID}-${option.value}`, onClick: () => onChange(option.value) }))),
}));

import { LiaisonProxyCard, proxyExpiresAt } from './LiaisonProxyCard';

const NOW = Date.UTC(2030, 0, 1);
const DAY = 86_400_000;
let host: HTMLElement;
let root: Root;
const $ = <T extends HTMLElement = HTMLButtonElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);
const press = (id: string) => act(async () => { $(id)!.click(); });
const type = (id: string, text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call($(id), text);
    $(id)!.dispatchEvent(new Event('input', { bubbles: true }));
});
const render = (summariesOn = true) => act(async () => { root.render(React.createElement(LiaisonProxyCard, { summariesOn })); });
const sent = () => state.request.mock.calls.filter(([, init]) => init?.method === 'PUT').map(([path, init]) => [path, JSON.parse(init.body)]);

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    vi.clearAllMocks();
    state.request.mockImplementation(async (_path: string, init?: any) => (init?.method === 'PUT' ? JSON.parse(init.body) : { outOfOfficeProxy: { enabled: false } }));
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

it('is off at first and sends nothing until the person starts it, with the privacy rules in view', async () => {
    await render();
    expect($('liaison-ooo-switch')!.dataset.on).toBe('false');
    expect($('liaison-ooo-form')).toBeNull();
    await press('liaison-ooo-switch');
    expect($('liaison-ooo-privacy')).not.toBeNull();
    expect(sent()).toEqual([]);
    await press('liaison-ooo-expiry-7d');
    await type('liaison-ooo-note', '  Back soon  ');
    await press('liaison-ooo-save');
    expect(sent()).toEqual([['/v1/lmc/liaison/policy', { outOfOfficeProxy: { enabled: true, expiresAt: NOW + 7 * DAY, note: 'Back soon' } }]]);
    expect($('liaison-ooo-until')!.textContent).toBe('oooOnUntil');
    expect($('liaison-ooo-form')).toBeNull();
});

it('works out every way to end it', () => {
    expect([proxyExpiresAt('1d', '', NOW), proxyExpiresAt('3d', '', NOW), proxyExpiresAt('7d', '', NOW)]).toEqual([NOW + DAY, NOW + 3 * DAY, NOW + 7 * DAY]);
    expect(proxyExpiresAt('never', '', NOW)).toBeNull();
    expect(proxyExpiresAt('custom', '30', NOW)).toBe(NOW + 30 * DAY);
    for (const days of ['', '0', '366', '-1', '1.5', 'x']) expect(proxyExpiresAt('custom', days, NOW)).toBeUndefined();
});

it('goes off by itself at the end, and at once when switched off', async () => {
    state.request.mockResolvedValueOnce({ outOfOfficeProxy: { enabled: true, expiresAt: NOW + 60_000 } });
    await render();
    expect($('liaison-ooo-switch')!.dataset.on).toBe('true');
    await act(async () => { vi.advanceTimersByTime(61_000); });
    expect($('liaison-ooo-switch')!.dataset.on).toBe('false');
    act(() => root.unmount());
    root = createRoot(host);
    state.request.mockResolvedValueOnce({ outOfOfficeProxy: { enabled: true, expiresAt: null } });
    await render();
    expect($('liaison-ooo-until')!.textContent).toBe('oooOnForever');
    await press('liaison-ooo-switch');
    expect(sent()).toEqual([['/v1/lmc/liaison/policy', { outOfOfficeProxy: { enabled: false } }]]);
});

const saved = (over = {}) => state.request.mockResolvedValueOnce({ outOfOfficeProxy: { enabled: true, expiresAt: NOW + 5 * 60_000, note: 'SAVED_NOTE', ...over } });
const put = () => sent().map(([, body]) => body.outOfOfficeProxy);

it('keeps the saved end to the millisecond when only the note is edited', async () => {
    const end = NOW + 5 * 60_000 + 123;
    saved({ expiresAt: end });
    await render();
    await press('liaison-ooo-edit');
    expect($('liaison-ooo-keeps')).not.toBeNull();
    await type('liaison-ooo-note', 'NEW_NOTE');
    await act(async () => { vi.advanceTimersByTime(60_000); });
    await press('liaison-ooo-save');
    expect(put()).toEqual([{ enabled: true, expiresAt: end, note: 'NEW_NOTE' }]);
});

it('keeps no end when there was none', async () => {
    saved({ expiresAt: null });
    await render();
    await press('liaison-ooo-edit');
    await type('liaison-ooo-note', 'NEW_NOTE');
    await press('liaison-ooo-save');
    expect(put()).toEqual([{ enabled: true, expiresAt: null, note: 'NEW_NOTE' }]);
});

it('asks for a new end once the saved one has passed, before the form opens or while it is open', async () => {
    saved({ expiresAt: NOW - 1 });
    await render();
    expect($('liaison-ooo-switch')!.dataset.on).toBe('false');
    await press('liaison-ooo-switch');
    expect($('liaison-ooo-expired')).not.toBeNull();
    expect($('liaison-ooo-save')!.disabled).toBe(true);
    await press('liaison-ooo-expiry-1d');
    expect($('liaison-ooo-expired')).toBeNull();
    await press('liaison-ooo-save');
    expect(put()).toEqual([{ enabled: true, expiresAt: NOW + DAY, note: 'SAVED_NOTE' }]);

    act(() => root.unmount());
    root = createRoot(host);
    saved();
    await render();
    await press('liaison-ooo-edit');
    expect($('liaison-ooo-save')!.disabled).toBe(false);
    await act(async () => { vi.advanceTimersByTime(5 * 60_000 + 1_000); });
    expect($('liaison-ooo-expired')).not.toBeNull();
    expect($('liaison-ooo-save')!.disabled).toBe(true);
    expect(put()).toHaveLength(1);
});

it('forgets what was typed and cancelled, however the form was left', async () => {
    saved();
    await render();
    await press('liaison-ooo-edit');
    await type('liaison-ooo-note', 'DROPPED_DRAFT');
    await press('liaison-ooo-expiry-7d');
    await press('liaison-ooo-cancel');
    expect($('liaison-ooo-note-shown')!.textContent).toContain('SAVED_NOTE');
    await press('liaison-ooo-edit');
    expect($<HTMLInputElement>('liaison-ooo-note')!.value).toBe('SAVED_NOTE');
    expect($('liaison-ooo-expiry')!.dataset.value).toBe('keep');
    await press('liaison-ooo-expiry-3d');
    await press('liaison-ooo-save');
    expect(put()).toEqual([{ enabled: true, expiresAt: NOW + 3 * DAY, note: 'SAVED_NOTE' }]);

    // Switched off with a draft in the form: the next start is a clean one.
    await press('liaison-ooo-edit');
    await type('liaison-ooo-note', 'DROPPED_DRAFT');
    await press('liaison-ooo-switch');
    await press('liaison-ooo-switch');
    expect($<HTMLInputElement>('liaison-ooo-note')!.value).toBe('');
    await press('liaison-ooo-save');
    expect(put().at(-1)).toEqual({ enabled: true, expiresAt: NOW + 3 * DAY });
});

it('says what else has to be on, keeps the form when the server refuses, and is absent on an older server', async () => {
    await render(false);
    await press('liaison-ooo-switch');
    expect($('liaison-ooo-needs')).not.toBeNull();
    state.request.mockRejectedValueOnce(Object.assign(new Error('no'), { status: 400, code: 'SAMPLE_CODE' }));
    await press('liaison-ooo-save');
    expect($('liaison-ooo-error')!.textContent).toBe('error:SAMPLE_CODE');
    expect($('liaison-ooo-form')).not.toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    state.request.mockRejectedValueOnce(Object.assign(new Error('missing'), { status: 404 }));
    await render();
    expect(host.innerHTML).toBe('');
});
