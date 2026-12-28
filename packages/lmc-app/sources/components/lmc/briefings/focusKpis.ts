/** Pure rules for the figures at the top of the weekly focus: the issue's own, joined by the distilled team figures. */
import type { BriefingKpi, ExecutiveEfficiencySummary, ExecutiveLeverageSummary } from '@/sync/apiBriefings';

export const MAX_FOCUS_KPIS = 6;

type Concept = 'coverage' | 'hours' | 'leverage';
const CONCEPTS: Record<Concept, RegExp> = {
    coverage: /覆盖|活跃率|活跃成员|coverage|active members|adoption|active rate/i,
    hours: /工时|节省|省时|hours? saved|time saved/i,
    leverage: /等效|杠杆|equivalent|leverage/i,
};

/** "320 小时/周" is a figure and its unit; anything else stays whole. */
export function splitFigure(text: string): { value: string; unit?: string } {
    const whole = text.trim();
    const match = /^([^\d]{0,3}\d[\d.,]*\s?[%xX×+]?)\s*([^\d\s%xX×+/][^\d]{0,7})$/.exec(whole);
    return match ? { value: match[1].trim(), unit: match[2].trim() } : { value: whole };
}

export function distilledKpis(efficiency: ExecutiveEfficiencySummary | null | undefined, leverage: ExecutiveLeverageSummary | null | undefined, zh: boolean): (BriefingKpi & { concept: Concept })[] {
    const list: (BriefingKpi & { concept: Concept })[] = [];
    if (efficiency?.coverageRateLabel?.trim()) {
        list.push({ concept: 'coverage', ...splitFigure(efficiency.coverageRateLabel), label: zh ? '全员活跃覆盖' : 'Active coverage', ...(efficiency.activeUsersLabel ? { sub: efficiency.activeUsersLabel } : {}), accent: 'success' });
    }
    if (efficiency?.hoursSavedWeekly?.trim()) {
        list.push({ concept: 'hours', ...splitFigure(efficiency.hoursSavedWeekly), label: zh ? '每周节省工时' : 'Hours saved weekly', sub: zh ? '按真实案例折算' : 'Estimated from real cases' });
    }
    if (leverage?.equivalentApiValueLabel?.trim()) {
        list.push({ concept: 'leverage', ...splitFigure(leverage.equivalentApiValueLabel), label: zh ? '等效 API 价值' : 'Equivalent API value', sub: [leverage.leverageMultiplierLabel, leverage.monthlySubscriptionCostLabel].filter(Boolean).join(' · '), accent: 'brand' });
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
