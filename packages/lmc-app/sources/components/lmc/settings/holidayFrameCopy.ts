import {
    formatSeasonalWindowSpan,
    getSeasonalSkinMeta,
    getSeasonalSkinWindow,
    resolveCalendarSeasonalSkin,
    SEASONAL_SKINS,
    type SeasonalSkin,
    type SeasonalSkinMeta,
    type SeasonalSkinPreference,
} from '@/utils/lmc/seasonalSkin';

const ZH = {
    entryChip: '节日头像框',
    entryTitle: '节日头像框与 Logo 装扮',
    menuTitle: '节日头像框与 Logo',
    modeSection: '显示方式',
    gallerySection: '全年节日',
    galleryHint: '选一款会一直使用，不随日期变化。',
    autoTitle: '跟随节日自动切换',
    autoTitleShort: '跟随节日',
    offTitle: '关闭装扮',
    offHint: '头像和 Logo 保持原样',
    offStatus: '头像和 Logo 不显示节日装扮。',
    pinnedStatus: '已选定，不随日期变化。',
    pinnedBadge: '已选定',
    inSeasonBadge: '当期节日',
    lunar: '农历',
    logoHint: '点一点 Logo，看看动效。',
    noUpcoming: '到节日当天自动换上',
};

const EN: typeof ZH = {
    entryChip: 'Holiday Frames',
    entryTitle: 'Holiday Frames & Logo',
    menuTitle: 'Holiday Frames & Logo',
    modeSection: 'Display',
    gallerySection: 'All year',
    galleryHint: 'The one you pick stays on, whatever the date.',
    autoTitle: 'Follow the calendar',
    autoTitleShort: 'Follow the calendar',
    offTitle: 'Turn off',
    offHint: 'Keep the avatar and logo plain',
    offStatus: 'The avatar and logo stay plain.',
    pinnedStatus: 'Pinned. Stays on whatever the date.',
    pinnedBadge: 'Pinned',
    inSeasonBadge: 'In Season',
    lunar: 'Lunar',
    logoHint: 'Tap the logo to see it move.',
    noUpcoming: 'Changes on each holiday',
};

export type HolidayFrameCopy = typeof ZH;

export function holidayFrameCopy(zh: boolean): HolidayFrameCopy {
    return zh ? ZH : EN;
}

/** What `?holiday=` in the address forces on this page; `null` means it forces the plain look. */
export type HolidayOverride = { skin: SeasonalSkin | null } | null;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatHolidayDay(date: Date, zh: boolean): string {
    return zh ? `${date.getMonth() + 1}月${date.getDate()}日` : `${MONTHS[date.getMonth()]} ${date.getDate()}`;
}

export const holidayName = (skin: SeasonalSkin, zh: boolean) => {
    const meta = getSeasonalSkinMeta(skin);
    return zh ? meta.nameZh : meta.nameEn;
};

export const holidayFrameTitle = (skin: SeasonalSkin, zh: boolean) => {
    const meta = getSeasonalSkinMeta(skin);
    return zh ? meta.frameTitleZh : meta.frameTitleEn;
};

/** The first holiday that starts after `now`, looking into next year so December finds New Year. */
export function nextUpcomingHoliday(now: Date): { skin: SeasonalSkin; start: Date } | null {
    let next: { skin: SeasonalSkin; start: Date } | null = null;
    for (const year of [now.getFullYear(), now.getFullYear() + 1]) {
        for (const skin of SEASONAL_SKINS) {
            const start = getSeasonalSkinWindow(skin, year)?.start;
            if (start && start > now && (!next || start < next.start)) next = { skin, start };
        }
    }
    return next;
}

/** Last day of the window `now` falls in. New Year's window belongs to the year it welcomes. */
function lastDayInSeason(skin: SeasonalSkin, now: Date): Date | null {
    for (const year of [now.getFullYear(), now.getFullYear() + 1]) {
        const span = getSeasonalSkinWindow(skin, year);
        if (span && now >= span.start && now < span.endExclusive) return span.endInclusive;
    }
    return null;
}

/** One line on what the calendar is doing: the holiday that is on, or the next one and its date. */
export function calendarHint(now: Date, zh: boolean): string {
    const current = resolveCalendarSeasonalSkin(now);
    if (current) {
        const last = lastDayInSeason(current, now);
        const name = holidayName(current, zh);
        if (!last) return name;
        return zh ? `现在是${name}，到${formatHolidayDay(last, zh)}` : `${name}, through ${formatHolidayDay(last, zh)}`;
    }
    const next = nextUpcomingHoliday(now);
    if (!next) return holidayFrameCopy(zh).noUpcoming;
    return zh
        ? `下一个：${holidayName(next.skin, zh)}，${formatHolidayDay(next.start, zh)}开始`
        : `Next: ${holidayName(next.skin, zh)}, from ${formatHolidayDay(next.start, zh)}`;
}

export function holidayStatus(preference: SeasonalSkinPreference, now: Date, zh: boolean): { title: string; detail: string } {
    const copy = holidayFrameCopy(zh);
    if (preference === 'off') return { title: zh ? '已关闭装扮' : 'Turned off', detail: copy.offStatus };
    if (preference === 'auto') return { title: copy.autoTitle, detail: calendarHint(now, zh) };
    return {
        title: `${holidayName(preference, zh)} · ${holidayFrameTitle(preference, zh)}`,
        detail: copy.pinnedStatus,
    };
}

/** The same status on one line, for the row in Personalization. */
export function holidayRowSubtitle(preference: SeasonalSkinPreference, now: Date, zh: boolean): string {
    if (preference === 'off') return zh ? '已关闭' : 'Off';
    if (preference === 'auto') {
        const { autoTitleShort } = holidayFrameCopy(zh);
        return `${autoTitleShort} · ${calendarHint(now, zh)}`;
    }
    return `${holidayFrameCopy(zh).pinnedBadge} · ${holidayName(preference, zh)}`;
}

export function holidayOverrideNote(override: NonNullable<HolidayOverride>, zh: boolean): string {
    const { skin } = override;
    if (zh) return `网址里的 holiday 参数让本页显示${skin ? `「${holidayName(skin, zh)}」` : '原样'}。你的选择会保存，去掉参数后生效。`;
    return `The holiday parameter in this address shows ${skin ? holidayName(skin, zh) : 'the plain look'} here. Your choice is saved and applies once it is removed.`;
}

/** This year's dates, marked when the holiday follows the lunar calendar. */
export function holidayDates(meta: SeasonalSkinMeta, year: number, zh: boolean): string {
    const span = formatSeasonalWindowSpan(meta.id, year, zh);
    return meta.calendar === 'lunar' ? `${holidayFrameCopy(zh).lunar} · ${span}` : span;
}
