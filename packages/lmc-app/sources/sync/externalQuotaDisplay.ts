import type { ExternalQuotaCard, ExternalQuotaMetric } from './useExternalQuotaTabs';
import type { QuotaTone } from './quotaDisplay';

/**
 * How an operator-supplied quota card (a data plan, a balance) reads in the
 * same visual language as the AI quota cards. The provider decides what is a
 * warning; this only maps its answer onto the shared tones.
 */
export function externalMetricTone(metric: Pick<ExternalQuotaMetric, 'tone'>, stale: boolean): QuotaTone {
    if (stale || metric.tone === 'muted') return 'unknown';
    return metric.tone === 'warning' ? 'warn' : 'good';
}

/**
 * The figure with its unit, for a folded card's one-line summary. Providers
 * send the number and a free-form remainder apart ("40" and "GB left / 60 GB");
 * the unit is taken only when the remainder plainly starts with one.
 */
export function externalMetricFigure(metric: Pick<ExternalQuotaMetric, 'remainingText' | 'totalText'>): string {
    const figure = metric.remainingText.trim();
    const lead = (metric.totalText ?? '').trim().split(/\s+/)[0] ?? '';
    const unit = /^[A-Za-z%㐀-鿿]{1,3}$/.test(lead) ? lead : '';
    // A figure that already carries its unit is left as it is.
    return unit && /[\d.]$/.test(figure) ? `${figure} ${unit}` : figure;
}

export type ExternalCardSummaryFigure = { id: string; label: string; text: string; tone: QuotaTone };

/** At most two figures: a folded card is a glance, and its line is short. */
export function externalCardSummary(card: ExternalQuotaCard, stale: boolean): ExternalCardSummaryFigure[] {
    return card.metrics.slice(0, 2).map((metric) => ({
        id: metric.id,
        label: metric.label,
        text: externalMetricFigure(metric),
        tone: externalMetricTone(metric, stale || card.stale),
    }));
}
