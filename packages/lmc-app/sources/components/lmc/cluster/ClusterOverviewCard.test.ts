import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ settings: vi.fn(), alert: vi.fn() }));

vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/modal', () => ({ Modal: { alert: api.alert } }));
vi.mock('@/sync/apiCluster', () => ({ resetClusterBreakers: vi.fn(), updateClusterSettings: api.settings }));
vi.mock('../settings/flatSettings', () => ({ usePaneInset: () => 0 }));
vi.mock('../settings/settingsPrimitives', () => {
    const tone = { fg: '', bg: '', border: '' };
    const tokens = { theme: { colors: {} }, tones: { warning: tone } };
    return { SettingsBadge: 'SettingsBadge', SettingsButton: 'SettingsButton', SettingsCard: 'SettingsCard', SettingsSegmentedControl: 'SettingsSegmentedControl', useSettingsTokens: () => tokens };
});
vi.mock('@/text', () => ({ t: (key: string) => key.split('.').pop(), getCurrentLanguage: () => 'en' }));

import { normalizeClusterOverview } from '@/utils/lmc/clusterOverview';
import { ClusterOverviewCard } from './ClusterOverviewCard';

const settings = { rebalanceIdleSessions: true, lowQuotaFloorPct: 20, rebalancePeerMinQuotaPct: 45, rebalanceScoreDelta: 18 };

describe('ClusterOverviewCard routing default', () => {
    beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });

    const render = async (raw: object, canEdit = true) => {
        const refresh = vi.fn().mockResolvedValue(undefined);
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(ClusterOverviewCard, {
                overview: { view: normalizeClusterOverview(raw), settled: true, failed: false, unavailable: false, refresh }, canEdit, machineName: (id: string) => id,
            }));
        });
        return { refresh, control: () => tree.root.findAllByType('SettingsSegmentedControl')[0], badge: () => tree.root.findAllByProps({ testID: 'cluster-routing-mode-badge' })[0], row: () => tree.root.findAllByProps({ testID: 'cluster-routing-mode' }) };
    };
    const multi = { settings: { ...settings, multiPoolRoutingMode: 'primary_first' } };

    it('saves the cluster-wide mode and falls back to the stored one when that fails', async () => {
        api.settings.mockResolvedValueOnce({});
        const { control, refresh } = await render(multi);
        expect(control().props.value).toBe('primary_first');
        await act(async () => { control().props.onChange('best_fit'); });
        expect(api.settings).toHaveBeenCalledWith({ multiPoolRoutingMode: 'best_fit' });
        expect(refresh).toHaveBeenCalledTimes(1);
        api.settings.mockRejectedValueOnce(new Error('denied'));
        await act(async () => { control().props.onChange('best_fit'); });
        expect(api.alert).toHaveBeenCalledWith('error', 'denied');
        expect(control().props.value).toBe('primary_first');
    });

    it('is a badge for co-administrators and whenever the server says read-only', async () => {
        for (const view of [await render(multi, false), await render({ ...multi, canEdit: false }, true)]) {
            expect(view.control()).toBeUndefined();
            expect(view.badge().props.label).toBe('primaryFirst');
        }
    });

    it('is absent on servers without multi-pool routing', async () => {
        expect((await render({ settings })).row()).toHaveLength(0);
    });
});
