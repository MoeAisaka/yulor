/** Pure rules for the usage summary: the filter, the words for a duration, and where each bar stands. */
import type { UsageDailyPoint, UsageRoleCategoryId, UsageSummaryMemberOption } from '@/sync/apiBriefings';

export interface UsageFilter {
    accountId: string | null;
    deptId: string | null;
    roleCategory: UsageRoleCategoryId | null;
    days: 14 | 30;
}
export const EVERYONE: UsageFilter = { accountId: null, deptId: null, roleCategory: null, days: 14 };

const one = (value: string | string[] | undefined): string | null => (Array.isArray(value) ? value[0] : value)?.trim() || null;

/** What an address such as `?tab=usage&member=…&dept=…` asks for. A member says more than a department. */
export function usageLink(params: { tab?: string | string[]; member?: string | string[]; dept?: string | string[] }): { usage: boolean; accountId: string | null; deptId: string | null } {
    const accountId = one(params.member);
    return { usage: one(params.tab) === 'usage', accountId, deptId: accountId ? null : one(params.dept) };
}

/** One person is one person: the group filters do not narrow them any further. */
export function usageQuery(filter: UsageFilter): { days: number; accountId?: string; deptId?: string; roleCategory?: UsageRoleCategoryId } {
    if (filter.accountId) return { days: filter.days, accountId: filter.accountId };
    return { days: filter.days, ...(filter.deptId ? { deptId: filter.deptId } : {}), ...(filter.roleCategory ? { roleCategory: filter.roleCategory } : {}) };
}

export function matchMembers(members: readonly UsageSummaryMemberOption[], query: string, filter: Pick<UsageFilter, 'deptId' | 'roleCategory'>): UsageSummaryMemberOption[] {
    const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return members.filter((member) => {
        // A name that was typed is looked for everywhere, not only in the chosen group.
        if (words.length > 0) { const text = `${member.displayName} ${member.departmentName}`.toLocaleLowerCase(); return words.every((word) => text.includes(word)); }
        return (!filter.deptId || (member.departmentId || member.departmentName) === filter.deptId) && (!filter.roleCategory || member.roleCategory === filter.roleCategory);
    }).sort((a, b) => b.avgDailyMinutes - a.avgDailyMinutes || a.displayName.localeCompare(b.displayName));
}

const whole = (minutes: number) => Math.max(0, Math.round(Number.isFinite(minutes) ? minutes : 0));

/** "4:05", for the space above a bar. */
export function clockDuration(minutes: number): string {
    const total = whole(minutes);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export function longDuration(minutes: number, zh: boolean): string {
    const total = whole(minutes);
    const [hours, rest] = [Math.floor(total / 60), total % 60];
    if (hours === 0) return zh ? `${rest} 分钟` : `${rest} min`;
    if (rest === 0) return zh ? `${hours} 小时` : `${hours} h`;
    return zh ? `${hours} 小时 ${rest} 分` : `${hours} h ${rest} min`;
}

export function weekdayLabel(weekday: number, zh: boolean): string {
    return (zh ? ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'])[weekday] ?? '';
}

export function compactCount(value: number): string {
    const size = Math.max(0, Number.isFinite(value) ? value : 0);
    for (const [unit, sign] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']] as const) if (size >= unit) return `${Number((size / unit).toFixed(size / unit >= 100 ? 0 : 1))}${sign}`;
    return String(Math.round(size));
}

export const REFERENCE_MINUTES = [120, 480] as const;
const MIN_COLUMN = 40;

export interface UsageBar { key: string; x: number; width: number; columnX: number; columnWidth: number; humanY: number; humanHeight: number; aiY: number; aiHeight: number; labelY: number; label: string | null }
export interface UsageChart { width: number; height: number; baseline: number; bars: UsageBar[]; references: { minutes: number; y: number }[] }

/** Bars are never thinner than their label: a long window on a phone scrolls sideways instead. */
export function usageChart(daily: readonly UsageDailyPoint[], available: number, height = 248): UsageChart {
    const [top, bottom] = [26, 40];
    const baseline = height - bottom;
    const width = Math.max(available, daily.length * MIN_COLUMN);
    const columnWidth = daily.length > 0 ? width / daily.length : width;
    const barWidth = Math.min(34, Math.round(columnWidth * 0.58));
    // The eight-hour line is always in sight, so a quiet week looks quiet.
    const ceiling = Math.max(540, ...daily.map((day) => whole(day.humanMinutes) + whole(day.aiMinutes)));
    const scale = (baseline - top) / ceiling;
    return {
        width, height, baseline,
        bars: daily.map((day, index) => {
            const human = whole(day.humanMinutes) * scale;
            const ai = whole(day.aiMinutes) * scale;
            const columnX = index * columnWidth;
            const total = whole(day.humanMinutes) + whole(day.aiMinutes);
            return {
                key: day.dayKey, columnX, columnWidth, width: barWidth, x: columnX + (columnWidth - barWidth) / 2,
                humanY: baseline - human, humanHeight: human, aiY: baseline - human - ai, aiHeight: ai,
                labelY: baseline - human - ai - 7, label: total > 0 ? clockDuration(total) : null,
            };
        }),
        references: REFERENCE_MINUTES.map((minutes) => ({ minutes, y: baseline - minutes * scale })),
    };
}

/** The day read out under the chart before one is pointed at: the last one that is complete. */
export function restingDay(daily: readonly UsageDailyPoint[]): UsageDailyPoint | null {
    return [...daily].reverse().find((day) => !day.isPartialToday && day.totalMinutes > 0) ?? daily.at(-1) ?? null;
}
