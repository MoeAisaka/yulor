/**
 * Who a marketplace item applies to. Pure rules, no React: matching has to give the same answer as
 * the server, so the count an admin sees before saving is the one that takes effect.
 */
import type {
    MarketplaceAudience,
    MarketplaceAudienceDepartmentOption,
    MarketplaceAudienceMemberOption,
    MarketplaceItemView,
} from '@/sync/apiMarketplace';

export const DEFAULT_MARKETPLACE_AUDIENCE: MarketplaceAudience = { mode: 'all', deptIds: [], accountIds: [], excludeAccountIds: [] };

/** The most the server accepts in one audience. */
export const AUDIENCE_LIMITS = { deptIds: 64, accountIds: 200, excludeAccountIds: 200 } as const;

const cleanIds = (ids: unknown): string[] => Array.isArray(ids)
    ? [...new Set(ids.filter((id): id is string => typeof id === 'string').map((id) => id.trim()).filter(Boolean))]
    : [];

/** Items from servers without audiences carry none, which means everyone. */
export function normalizeMarketplaceAudience(raw?: Partial<MarketplaceAudience> | null): MarketplaceAudience {
    if (raw?.mode !== 'targeted') return { mode: 'all', deptIds: [], accountIds: [], excludeAccountIds: [] };
    return {
        mode: 'targeted',
        deptIds: cleanIds(raw.deptIds),
        accountIds: cleanIds(raw.accountIds),
        excludeAccountIds: cleanIds(raw.excludeAccountIds),
    };
}

/** Aimed at others: the server also locks it for this account, but locked off rather than on. */
export function isOutsideAudience(item: Pick<MarketplaceItemView, 'audience' | 'audienceMatched'>): boolean {
    return item.audience?.mode === 'targeted' && item.audienceMatched === false;
}

/**
 * A member's `deptIds` already list the departments above their own, which is what makes choosing a
 * department cover everything below it. An exclusion beats every way of being included.
 */
export function computeAudienceMatchedMembers(
    audience: MarketplaceAudience,
    members: readonly MarketplaceAudienceMemberOption[],
): MarketplaceAudienceMemberOption[] {
    const enabled = members.filter((member) => member.enabled);
    if (audience.mode === 'all') return enabled;
    const depts = new Set(audience.deptIds);
    const included = new Set(audience.accountIds);
    const excluded = new Set(audience.excludeAccountIds);
    return enabled.filter((member) => !excluded.has(member.id)
        && (included.has(member.id) || member.deptIds.some((id) => depts.has(id))));
}

const BADGE_NAME_LENGTH = 8;

/** Short label for a button. A single department is named when `departments` has it. */
export function formatAudienceBadge(
    audience: MarketplaceAudience,
    departments: readonly MarketplaceAudienceDepartmentOption[],
    zh: boolean,
): string {
    if (audience.mode === 'all') return zh ? '全员' : 'All';
    const depts = audience.deptIds.length;
    const people = audience.accountIds.length;
    if (!depts && !people) return zh ? '未选人群' : 'No targets';
    const deptText = zh ? `${depts} 部门` : `${depts} ${depts === 1 ? 'dept' : 'depts'}`;
    const peopleText = zh ? `${people} 人` : `${people} ${people === 1 ? 'member' : 'members'}`;
    if (depts && people) return `${deptText} · ${peopleText}`;
    if (people) return peopleText;
    const name = depts === 1 ? Array.from(departments.find((dept) => dept.deptId === audience.deptIds[0])?.name.trim() ?? '') : [];
    if (name.length > 0) return name.length > BADGE_NAME_LENGTH ? `${name.slice(0, BADGE_NAME_LENGTH - 1).join('')}…` : name.join('');
    return zh ? `${depts} 个部门` : deptText;
}

export interface DepartmentTreeRow {
    /** Department ids are only unique within one directory. */
    key: string;
    dept: MarketplaceAudienceDepartmentOption;
    depth: number;
    /** From the top department down to the direct parent. */
    ancestorIds: string[];
}

/** Departments in reading order, each below its parent. One whose parent is unknown becomes a top row. */
export function buildDepartmentTreeRows(departments: readonly MarketplaceAudienceDepartmentOption[]): DepartmentTreeRow[] {
    const keyOf = (corpId: string, deptId: string) => `${corpId}:${deptId}`;
    const byKey = new Map(departments.map((dept) => [keyOf(dept.corpId, dept.deptId), dept]));
    const children = new Map<string, MarketplaceAudienceDepartmentOption[]>();
    const roots: MarketplaceAudienceDepartmentOption[] = [];
    for (const dept of byKey.values()) {
        const parent = dept.parentId !== null && dept.parentId !== dept.deptId ? keyOf(dept.corpId, dept.parentId) : null;
        if (parent && byKey.has(parent)) children.set(parent, [...(children.get(parent) ?? []), dept]);
        else roots.push(dept);
    }
    const byName = (a: MarketplaceAudienceDepartmentOption, b: MarketplaceAudienceDepartmentOption) =>
        a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true }) || a.deptId.localeCompare(b.deptId);
    const rows: DepartmentTreeRow[] = [];
    const seen = new Set<string>();
    const visit = (dept: MarketplaceAudienceDepartmentOption, ancestorIds: string[]) => {
        const key = keyOf(dept.corpId, dept.deptId);
        if (seen.has(key)) return;
        seen.add(key);
        rows.push({ key, dept, depth: ancestorIds.length, ancestorIds });
        for (const child of (children.get(key) ?? []).sort(byName)) visit(child, [...ancestorIds, dept.deptId]);
    };
    // Directories stay together; their ids order them, since only the server knows their names.
    for (const root of roots.sort((a, b) => a.corpId.localeCompare(b.corpId) || byName(a, b))) visit(root, []);
    // Departments that name each other as parent have no root: list them rather than lose them.
    for (const dept of byKey.values()) visit(dept, []);
    return rows;
}

const contains = (text: string | null | undefined, needle: string) => (text ?? '').toLowerCase().includes(needle);

/** Matching departments, with the ones above them so the indentation still makes sense. */
export function filterDepartmentRows(rows: readonly DepartmentTreeRow[], query: string): DepartmentTreeRow[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return [...rows];
    const keep = new Set<string>();
    for (const row of rows) {
        if (!contains(row.dept.name, needle)) continue;
        keep.add(row.key);
        for (const id of row.ancestorIds) keep.add(`${row.dept.corpId}:${id}`);
    }
    return rows.filter((row) => keep.has(row.key));
}

export function filterAudienceMembers(members: readonly MarketplaceAudienceMemberOption[], query: string): MarketplaceAudienceMemberOption[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return [...members];
    return members.filter((member) => contains(member.displayName, needle) || contains(member.username, needle) || contains(member.deptPath, needle));
}

/** Choosing a department drops the ones below it from the list: they are covered already. */
export function toggleAudienceDepartment(audience: MarketplaceAudience, row: DepartmentTreeRow, rows: readonly DepartmentTreeRow[]): MarketplaceAudience {
    const id = row.dept.deptId;
    if (audience.deptIds.includes(id)) return { ...audience, deptIds: audience.deptIds.filter((other) => other !== id) };
    const below = new Set(rows.filter((other) => other.dept.corpId === row.dept.corpId && other.ancestorIds.includes(id)).map((other) => other.dept.deptId));
    return { ...audience, deptIds: [...audience.deptIds.filter((other) => !below.has(other)), id] };
}

/** A member is added or excluded, never both: choosing one clears the other. */
export function toggleAudienceMember(audience: MarketplaceAudience, id: string, list: 'accountIds' | 'excludeAccountIds'): MarketplaceAudience {
    const other = list === 'accountIds' ? 'excludeAccountIds' : 'accountIds';
    const chosen = audience[list].includes(id);
    return {
        ...audience,
        [list]: chosen ? audience[list].filter((entry) => entry !== id) : [...audience[list], id],
        [other]: audience[other].filter((entry) => entry !== id),
    };
}
