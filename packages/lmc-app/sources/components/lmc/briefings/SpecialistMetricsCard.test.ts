import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/text', () => ({ t: (key: string, args?: object) => key.split('.').pop() + (args ? `:${Object.values(args).join()}` : '') }));
vi.mock('./loungeTheme', () => ({ serif: {}, useLoungePalette: () => ({}) }));
vi.mock('./usageSummaryModel', () => ({ compactCount: (n: number) => `~${n}` }));

import { readSpecialistMetrics, SpecialistMetricsCard } from './SpecialistMetricsCard';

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
