import { describe, expect, it } from 'vitest';
import { externalCardSummary, externalMetricFigure, externalMetricTone } from './externalQuotaDisplay';
import type { ExternalQuotaCard } from './useExternalQuotaTabs';

describe('operator quota cards in the shared quota language', () => {
    it('takes the unit only when the remainder plainly starts with one', () => {
        expect(externalMetricFigure({ remainingText: '40', totalText: 'GB left / 60 GB' })).toBe('40 GB');
        expect(externalMetricFigure({ remainingText: '12.5', totalText: 'GB 剩余 / 30 GB' })).toBe('12.5 GB');
        expect(externalMetricFigure({ remainingText: '18', totalText: '天' })).toBe('18 天');
        // Not a unit: a separator, a number, a long word, nothing at all.
        expect(externalMetricFigure({ remainingText: '40', totalText: '/ 60 GB' })).toBe('40');
        expect(externalMetricFigure({ remainingText: '40', totalText: '60 GB total' })).toBe('40');
        expect(externalMetricFigure({ remainingText: '40', totalText: 'remaining of 60' })).toBe('40');
        expect(externalMetricFigure({ remainingText: '40', totalText: null })).toBe('40');
        // A figure that already says its unit is not given a second one.
        expect(externalMetricFigure({ remainingText: '40 GB', totalText: 'GB left' })).toBe('40 GB');
        expect(externalMetricFigure({ remainingText: 'Unlimited', totalText: 'GB' })).toBe('Unlimited');
    });

    it('lets the provider decide what is a warning, and greys anything stale', () => {
        expect(externalMetricTone({ tone: 'normal' }, false)).toBe('good');
        expect(externalMetricTone({ tone: 'warning' }, false)).toBe('warn');
        expect(externalMetricTone({ tone: 'muted' }, false)).toBe('unknown');
        expect(externalMetricTone({ tone: 'warning' }, true)).toBe('unknown');
    });

    it('summarises a folded card with its first two figures', () => {
        const card: ExternalQuotaCard = {
            id: 'sim-1', title: 'SIM 1', icon: 'cellular-outline', stale: false,
            metrics: [
                { id: 'data', label: 'Data', remainingText: '40', totalText: 'GB left / 60 GB', percent: 66.7, tone: 'normal' },
                { id: 'roam', label: 'Roaming', remainingText: '2', totalText: 'GB left / 12 GB', percent: 16.7, tone: 'warning' },
                { id: 'days', label: 'Valid', remainingText: '18', totalText: 'days', percent: null, tone: 'muted' },
            ],
        };
        expect(externalCardSummary(card, false)).toEqual([
            { id: 'data', label: 'Data', text: '40 GB', tone: 'good' },
            { id: 'roam', label: 'Roaming', text: '2 GB', tone: 'warn' },
        ]);
        expect(externalCardSummary({ ...card, stale: true }, false).map((figure) => figure.tone)).toEqual(['unknown', 'unknown']);
        expect(externalCardSummary({ ...card, metrics: [] }, false)).toEqual([]);
    });
});
