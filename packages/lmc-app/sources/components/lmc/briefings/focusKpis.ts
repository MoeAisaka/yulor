/** Pure rules for the figures at the top of the weekly focus: the issue's own, joined by the distilled team figures. */
import type { BriefingKpi, ExecutiveEfficiencySummary, ExecutiveLeverageSummary } from '@/sync/apiBriefings';

export const MAX_FOCUS_KPIS = 6;

type Concept = 'coverage' | 'hours' | 'leverage';
const CONCEPTS: Record<Concept, RegExp> = {
    coverage: /覆盖|活跃率|活跃成员|coverage|active members|adoption|active rate/i,
    hours: /工时|节省|省时|hours? saved|time saved/i,
    leverage: /等效|杠杆|equivalent|leverage/i,
};

function extractSummaryFigure(text: string): { value: string; unit?: string; note?: string } {
    const whole = text.trim();
    const paren = /^(.+?)\s*[（(]([^（）()]+)[）)]\s*$/.exec(whole);
    const hasLeadingDigit = Boolean(paren && /\d/.test(paren[1]));
    const baseRaw = hasLeadingDigit ? paren![1].trim() : whole;
    const note = hasLeadingDigit ? paren![2].trim() || undefined : undefined;
    // Normalize spaces around unit slashes ("431.2h / 周" -> "431.2h/周"), leaving ratios like "46 / 50" intact.
    const base = baseRaw.replace(/\s*\/\s*(?=[^\d\s])/g, '/');

    // Percentage values already carry "%" as their unit; drop redundant descriptive tails like "团队覆盖"
    // while preserving ranges/ratios ("80%–90%", "46% / 50%") and explicit rate units ("%/月").
    const pct = /^([^\d]{0,3}\d[\d.,]*\s?%)\s*(.*)$/.exec(base);
    if (pct) {
        const value = pct[1].replace(/\s+%/g, '%').trim();
        const rest = pct[2].trim();
        if (!rest) return { value, ...(note ? { note } : {}) };
        if (/^\/[^\d\s][^\d]{0,6}$/.test(rest)) return { value, unit: rest, ...(note ? { note } : {}) };
        if (/[\d~～\-–—/]/.test(rest)) return { value: base, ...(note ? { note } : {}) };
        return { value, ...(note ? { note } : {}) };
    }

    const match = /^([^\d]{0,3}\d[\d.,]*\s?[xX×+]?)\s*([^\d\s%xX×+][^\d]{0,7})$/.exec(base);
    if (match) {
        return { value: match[1].trim(), unit: match[2].trim(), ...(note ? { note } : {}) };
    }
    return { value: base, ...(note ? { note } : {}) };
}

/** "320 小时/周" or "431.2h / 周（日均 61.6h）" splits into a clean figure and unit; anything else stays whole. */
export function splitFigure(text: string): { value: string; unit?: string } {
    const { value, unit } = extractSummaryFigure(text);
    return unit ? { value, unit } : { value };
}

export function distilledKpis(efficiency: ExecutiveEfficiencySummary | null | undefined, leverage: ExecutiveLeverageSummary | null | undefined, zh: boolean): (BriefingKpi & { concept: Concept })[] {
    const list: (BriefingKpi & { concept: Concept })[] = [];
    if (efficiency?.coverageRateLabel?.trim()) {
        const { value, unit, note } = extractSummaryFigure(efficiency.coverageRateLabel);
        const sub = efficiency.activeUsersLabel?.trim() || note;
        list.push({ concept: 'coverage', value, ...(unit ? { unit } : {}), label: zh ? '全员活跃覆盖' : 'Active coverage', ...(sub ? { sub } : {}), accent: 'success' });
    }
    if (efficiency?.hoursSavedWeekly?.trim()) {
        const { value, unit, note } = extractSummaryFigure(efficiency.hoursSavedWeekly);
        const defaultSub = zh ? '按真实案例折算' : 'Estimated from real cases';
        const sub = note ? (zh ? `${note} · 案例折算` : `${note} · est.`) : defaultSub;
        list.push({ concept: 'hours', value, ...(unit ? { unit } : {}), label: zh ? '每周节省工时' : 'Hours saved weekly', sub });
    }
    if (leverage?.equivalentApiValueLabel?.trim()) {
        const { value, unit, note } = extractSummaryFigure(leverage.equivalentApiValueLabel);
        const secondary = note || leverage.monthlySubscriptionCostLabel;
        list.push({ concept: 'leverage', value, ...(unit ? { unit } : {}), label: zh ? '等效 API 价值' : 'Equivalent API value', sub: [leverage.leverageMultiplierLabel, secondary].filter(Boolean).join(' · '), accent: 'brand' });
    }
    return list;
}

/** The issue speaks first; a distilled figure joins only when the issue does not already give it. */
export function mergeFocusKpis(kpis: readonly BriefingKpi[], efficiency: ExecutiveEfficiencySummary | null | undefined, leverage: ExecutiveLeverageSummary | null | undefined, zh: boolean, max = MAX_FOCUS_KPIS): BriefingKpi[] {
    const seen = new Set<string>();
    const own = kpis.filter((kpi) => {
        const key = kpi.label.replace(/\s+/g, '').toLocaleLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
    const extra = distilledKpis(efficiency, leverage, zh)
        .filter((item) => !own.some((kpi) => CONCEPTS[item.concept].test(kpi.label)))
        .map(({ concept: _concept, ...kpi }) => kpi);
    // Without anything to add the issue shows its four, as it always did.
    if (extra.length === 0) return own.slice(0, 4);
    return [...own.slice(0, Math.max(0, max - extra.length)), ...extra].slice(0, max);
}
