import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const creds = vi.hoisted(() => ({ value: { token: 'tok' } as { token: string } | null }));
vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { colors: { text: 'text', textSecondary: 'muted' } } }) }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/components/ui/tokens', () => ({ uiRadius: {}, uiSettingsFont: { item: {}, meta: {} } }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'https://yulor.example.com/' }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => creds.value } }));
vi.mock('./flatSettings', () => ({ usePaneInset: () => 0 }));
vi.mock('./settingsPrimitives', () => {
    const tones = { success: { fg: 'success' }, warning: { fg: 'warning' }, danger: { fg: 'danger' } };
    return { SettingsBadge: 'SettingsBadge', SettingsButton: 'SettingsButton', SettingsCard: 'SettingsCard', SettingsRowIcon: 'SettingsRowIcon', useSettingsTokens: () => ({ tones }) };
});
vi.mock('@/text', () => ({ getDateLocale: () => 'en-US', t: (key: string, params?: Record<string, unknown>) => key.split('.').pop() + (params ? ` ${Object.values(params).join('/')}` : '') }));

import { fetchAdminServerHealth, type ControlPlaneServerHealth } from '@/sync/adminOpsApi';
import { cpuTone, diskTone, formatServerUptime, memoryTone, ServerHealthCard, SERVER_HEALTH_POLL_MS } from './ServerHealthCard';

const HEALTH: ControlPlaneServerHealth = {
    status: 'busy', capturedAt: 1, hostname: 'center-1', platform: 'linux', arch: 'x64', nodeVersion: 'v24.1.0', processUptimeSeconds: 3_900, hostUptimeSeconds: 93_600,
    cpu: { cores: 8, load1m: 1.25, load5m: 1, load15m: 1, loadPct: 16 },
    memory: { totalGb: 15.62, availableGb: 3.12, usedGb: 12.5, availablePct: 20, processRssMb: 1_234, swapTotalGb: 0, swapUsedGb: 0, source: 'proc_meminfo' },
    disk: { totalGb: 500, availableGb: 40, usedGb: 460, usedPct: 92 },
    database: { ok: true, latencyMs: 3 },
};
const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

describe('server health client', () => {
    afterEach(() => { creds.value = { token: 'tok' }; vi.unstubAllGlobals(); });

    it('reads the endpoint uncached, and answers null when there is nothing to show', async () => {
        const fetchMock = vi.fn().mockResolvedValue(reply(200, HEALTH));
        vi.stubGlobal('fetch', fetchMock);
        expect(await fetchAdminServerHealth()).toEqual(HEALTH);
        expect(fetchMock).toHaveBeenCalledWith('https://yulor.example.com/v1/lmc/admin/server-health', { method: 'GET', headers: { Authorization: 'Bearer tok' }, cache: 'no-store' });
        for (const status of [403, 404]) {
            fetchMock.mockResolvedValueOnce(reply(status, { error: 'x' }));
            expect(await fetchAdminServerHealth()).toBeNull();
        }
        fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => { throw new Error('html'); } });
        expect(await fetchAdminServerHealth()).toBeNull();
        fetchMock.mockResolvedValueOnce(reply(500, { error: 'boom' }));
        await expect(fetchAdminServerHealth()).rejects.toThrow('boom');
        fetchMock.mockClear();
        creds.value = null;
        expect(await fetchAdminServerHealth()).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe('ServerHealthCard', () => {
    let fetchMock: ReturnType<typeof vi.fn>;
    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        fetchMock = vi.fn().mockResolvedValue(reply(200, HEALTH));
        vi.stubGlobal('fetch', fetchMock);
    });
    afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

    const render = async () => {
        let tree: any;
        await act(async () => { tree = create(React.createElement(ServerHealthCard)); });
        const one = (testID: string) => tree.root.findAll((n: any) => typeof n.type === 'string' && n.props.testID === testID)[0];
        const text = (testID: string) => one(testID).findAllByType('Text').map((n: any) => n.children.join('')).join('|');
        const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
        return { tree, one, text, tick };
    };

    it('shows status, host, uptimes and the four metrics, and points at the one under pressure', async () => {
        const { one, text } = await render();
        expect(one('server-health-status').props).toMatchObject({ label: 'statusBusy', tone: 'warning' });
        expect(one('server-health-host').children.join('')).toBe('center-1 · Linux x64 · Node v24.1.0');
        expect(one('server-health-uptime').children.join('')).toBe('hostUptime uptimeDays 1/2 · processUptime uptimeHours 1/5');
        expect(text('server-health-cpu')).toBe('cpu|16%|cpuDetail 1.25/8');
        expect(text('server-health-memory')).toBe('memory|12.5 / 15.6 GB|freeWithPercent 3.1 GB/20%|processMemory 1,234 MB');
        expect(text('server-health-disk')).toBe('disk|460 / 500 GB|used 92%|free 40 GB');
        expect(text('server-health-database')).toBe('database|databaseOk · 3 ms');
        const ink = (name: string) => one(`server-health-${name}-value`).props.style.color;
        expect(['cpu', 'memory', 'disk', 'database'].map(ink)).toEqual(['text', 'warning', 'danger', 'text']);
        expect(one('server-health-disk-bar').props.style).toMatchObject({ width: '92%', backgroundColor: 'danger' });
    });

    it('adds swap, drops an unread disk, caps the bar and reports a dead database', async () => {
        fetchMock.mockResolvedValue(reply(200, {
            ...HEALTH, status: 'tight', disk: null, cpu: { ...HEALTH.cpu, loadPct: 240 }, memory: { ...HEALTH.memory, swapTotalGb: 4, swapUsedGb: 0.5 }, database: { ok: false, latencyMs: null },
        }));
        const { one, text } = await render();
        expect(one('server-health-status').props.tone).toBe('danger');
        expect(text('server-health-memory')).toContain('swap 0.5 / 4 GB');
        expect(one('server-health-disk')).toBeUndefined();
        expect(text('server-health-cpu')).toContain('240%');
        expect(one('server-health-cpu-bar').props.style.width).toBe('100%');
        expect(text('server-health-database')).toBe('database|databaseDown');
        expect(one('server-health-database-value').props.style.color).toBe('danger');
    });

    it('polls every 30 seconds, refreshes on request with a loading state, and stops on unmount', async () => {
        const { tree, one, tick } = await render();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        await tick(SERVER_HEALTH_POLL_MS);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        let release!: (value: unknown) => void;
        fetchMock.mockReturnValueOnce(new Promise((done) => { release = done; }));
        await act(async () => { one('server-health-refresh').props.onPress(); });
        expect(one('server-health-refresh').props).toMatchObject({ loading: true, disabled: true });
        await tick(SERVER_HEALTH_POLL_MS);
        expect(fetchMock).toHaveBeenCalledTimes(3);
        await act(async () => { release(reply(200, HEALTH)); });
        expect(one('server-health-refresh').props.loading).toBe(false);
        await act(async () => tree.unmount());
        await vi.advanceTimersByTimeAsync(SERVER_HEALTH_POLL_MS * 3);
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it.each([403, 404])('draws nothing and stops asking after a %s', async (status) => {
        fetchMock.mockResolvedValue(reply(status, {}));
        const { tree, tick } = await render();
        expect(tree.toJSON()).toBeNull();
        await tick(SERVER_HEALTH_POLL_MS * 3);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('keeps the last reading through a failed refresh and recovers', async () => {
        const { one, text, tick } = await render();
        fetchMock.mockRejectedValueOnce(new Error('offline'));
        await tick(SERVER_HEALTH_POLL_MS);
        expect(one('server-health-error').children).toEqual(['refreshFailed']);
        expect(text('server-health-cpu')).toContain('16%');
        await tick(SERVER_HEALTH_POLL_MS);
        expect(one('server-health-error')).toBeUndefined();
    });

    it('offers a retry when the first reading fails', async () => {
        fetchMock.mockResolvedValueOnce(reply(500, {}));
        const { one } = await render();
        expect(one('server-health-error').children).toEqual(['loadFailed']);
        expect(one('server-health-cpu')).toBeUndefined();
        await act(async () => { one('server-health-refresh').props.onPress(); });
        expect(one('server-health-cpu')).toBeTruthy();
    });

    it('uses the thresholds of the server and compact uptimes', () => {
        expect([84, 85, 300].map(cpuTone)).toEqual(['success', 'warning', 'warning']);
        expect([25, 24.9, 12, 11.9].map(memoryTone)).toEqual(['success', 'warning', 'warning', 'danger']);
        expect([79.9, 80, 90].map(diskTone)).toEqual(['success', 'warning', 'danger']);
        expect([0, 59, 3_600, 90_000, Number.NaN].map(formatServerUptime)).toEqual(['uptimeMinutes 0', 'uptimeMinutes 0', 'uptimeHours 1/0', 'uptimeDays 1/1', 'uptimeMinutes 0']);
    });

    it('is mounted for administrators and co-administrators only, ahead of the other cards, without raw colours', () => {
        const pane = readFileSync(resolve(__dirname, 'DevicesUpgradePane.tsx'), 'utf8');
        expect(pane.match(/<ServerHealthCard/g)).toHaveLength(1);
        // Non-administrators see it only as co-administrators; administrators find it under platform operations.
        expect(pane).toContain('{currentAccount.isCoAdmin && health}');
        expect(pane).toMatch(/tab === 'ops' && \(\s*<>\s*\{health\}/);
        expect(readFileSync(resolve(__dirname, 'ServerHealthCard.tsx'), 'utf8')).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    });
});
