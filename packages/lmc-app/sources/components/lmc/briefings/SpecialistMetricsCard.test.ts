import React from 'react';
import { en } from '@/text/translations/en';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/text', () => ({ t: (key: string, args?: object) => key === 'lmc.specialists.retentionHint'
    ? en.lmc.specialists.retentionHint : key.split('.').pop() + (args ? `:${Object.values(args).join()}` : '') }));
vi.mock('./loungeTheme', () => ({ serif: {}, useLoungePalette: () => ({}) }));
vi.mock('./usageSummaryModel', () => ({ compactCount: (n: number) => `~${n}` }));

import { readSpecialistMetrics, SpecialistMetricsCard, SpecialistReliabilityCard } from './SpecialistMetricsCard';

describe('specialist metrics on the executive desk', () => {
    it('says nothing when the server does not', () => {
        for (const raw of [undefined, null, {}, [], 'x', { totalTokens: 5 }, { activeCount: 'two' }]) expect(readSpecialistMetrics(raw)).toBeNull();
    });

    it('shows the figures it was given and leaves out only the missing ones', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const draw = async (raw: unknown) => {
            let tree: any;
            await act(async () => { tree = create(React.createElement(SpecialistMetricsCard, { metrics: readSpecialistMetrics(raw)!, width: 1000 })); });
            const cells = Object.fromEntries(['active', 'runs', 'done', 'tokens', 'cost'].map((key) => {
                const [cell] = tree.root.findAllByProps({ testID: `specialist-metric-${key}` });
                return [key, cell ? cell.findAllByType('Text').slice(1).map((node: any) => node.children.join('')) : null];
            }));
            await act(async () => tree.unmount());
            return cells;
        };
        expect(await draw({ activeCount: 3, totalCount: 5, runs7d: 20, completed7d: 15, totalTokens: 900, totalCost: 1.5 }))
            .toEqual({ active: ['3 / 5'], runs: ['20'], done: ['15', 'staffRate:75'], tokens: ['~900'], cost: ['$1.50'] });
        expect(await draw({ activeCount: 0 })).toEqual({ active: ['0'], runs: null, done: null, tokens: null, cost: null });
        vi.unstubAllGlobals();
    });
});

it.each([360, 1200])('renders six reliability metrics with bounded, localized categories at %i px', async width => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let tree: any;
    try {
        const overview = { totalRuns7d: 12, completed7d: 11, overallCompletionRate: 11/12, firstPassSuccessRate: 9/12,
            selfHealedCount: 2, salvagedCount: 1, avgDurationMs: 125000, topFailureCategories: [
                { category: 'timeout' as const, count: 4 }, { category: 'raw private log' as 'other', count: 2 },
            ] };
        await act(async () => { tree = create(React.createElement(SpecialistReliabilityCard, { overview, width })); });
        const cells = tree.root.findAllByProps({ testID: 'reliability-metric' });
        expect(cells.map((cell: any) => cell.findAllByType('Text')[1].children.join(''))).toEqual(['11 / 12', '75%', '92%', '2', '1', '2:05']);
        expect(cells[0].props.style.flexBasis).toBe(width < 860 ? '40%' : 100);
        const text = JSON.stringify(tree.toJSON());
        expect(text).toContain('failureTimeout × 4');
        expect(text).toContain('failureOther × 2');
        expect(text).not.toContain('raw private log');
        expect(text).toContain(en.lmc.specialists.retentionHint);
        const busy = { ...overview, totalRuns7d: 303, completed7d: 0, firstPassSuccessRate: 0, overallCompletionRate: 0,
            selfHealedCount: 0, salvagedCount: 0, avgDurationMs: 0, topFailureCategories: [] };
        await act(async () => tree.update(React.createElement(SpecialistReliabilityCard, { overview: busy, width })));
        expect(JSON.stringify(tree.toJSON())).toContain('0 / 303');
        expect(JSON.stringify(tree.toJSON())).toContain('7-day statistics use retained runs');
        expect(JSON.stringify(tree.toJSON())).toContain('every active run');
        await act(async () => tree.update(React.createElement(SpecialistReliabilityCard, { overview: { ...overview, totalRuns7d: 0 }, width })));
        expect(JSON.stringify(tree.toJSON())).not.toContain(en.lmc.specialists.retentionHint);
    } finally {
        await act(async () => tree?.unmount());
        vi.unstubAllGlobals();
    }
});
