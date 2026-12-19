/**
 * Department usage accounting for the team dashboard: the rollup of member rows into
 * top-level and leaf departments, and the two CSV exports. Pure, so the same numbers
 * drive the cards, the percentages and the files.
 *
 * Every account is counted in exactly one department (or the unassigned bucket), so
 * the rows always add up to the team total with nothing counted twice.
 */
import type { TeamDepartmentUsageRow, TeamSubDepartmentUsageRow, TeamUserUsageRow } from '@/sync/apiUsage';

/** The server's id for the bucket of accounts without a department. */
export const UNASSIGNED_DEPARTMENT_ID = '__unassigned__';

export type UsageTotals = TeamUserUsageRow['totals'];
export type DepartmentUsageDepth = 'top' | 'leaf';

export type DepartmentUsageCard = {
    /** Unique within one list. */
    key: string;
    deptId: string;
    name: string;
    /** Full path for a leaf department; the name itself for a top-level one. */
    path: string;
    isUnassigned: boolean;
    memberCount: number;
    activeMemberCount: number;
    totals: UsageTotals;
    engines: Record<string, { tokens: number; requests: number }>;
    models: Array<{ model: string; engine: string; tokens: number; requests: number }>;
    aiTrafficBytes: number;
    sharePct: number;
    subDepartments: TeamSubDepartmentUsageRow[];
    accountIds: string[];
};

export const TOTAL_KEYS = ['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens', 'requests', 'sessions'] as const;

export const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0);

export const emptyUsageTotals = (): UsageTotals =>
    ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, requests: 0, sessions: 0 });

export function userAiTrafficBytes(user: Pick<TeamUserUsageRow, 'traffic'>): number {
    return num(user.traffic?.effectiveAiBytes ?? user.traffic?.totalBytes);
}

const isActive = (totals: UsageTotals) => totals.totalTokens > 0 || totals.requests > 0;

/** Sums member rows into one bucket: totals, per-engine and per-model usage, AI traffic. */
export function aggregateUsers(users: readonly TeamUserUsageRow[]) {
    const totals = emptyUsageTotals();
    const engines: Record<string, { tokens: number; requests: number }> = {};
    const models = new Map<string, { model: string; engine: string; tokens: number; requests: number }>();
    let activeMemberCount = 0;
    let aiTrafficBytes = 0;
    for (const user of users) {
        for (const key of TOTAL_KEYS) totals[key] += num(user.totals?.[key]);
        if (user.totals && isActive(user.totals)) activeMemberCount += 1;
        aiTrafficBytes += userAiTrafficBytes(user);
        for (const [engine, info] of Object.entries(user.engines ?? {})) {
            const slot = engines[engine] ?? (engines[engine] = { tokens: 0, requests: 0 });
            slot.tokens += num(info?.tokens);
            slot.requests += num(info?.requests);
        }
        for (const entry of user.models ?? []) {
            const id = `${entry.engine}\u0000${entry.model}`;
            const slot = models.get(id) ?? { model: entry.model, engine: entry.engine, tokens: 0, requests: 0 };
            slot.tokens += num(entry.tokens);
            slot.requests += num(entry.requests);
            models.set(id, slot);
        }
    }
    return {
        memberCount: users.length,
        activeMemberCount,
        totals,
        engines,
        models: [...models.values()].sort((a, b) => b.tokens - a.tokens || a.model.localeCompare(b.model)),
        aiTrafficBytes,
    };
}

/**
 * Shares of the whole in percent with one decimal that add up to exactly 100.0
 * (largest-remainder rounding). All zero when there is nothing to share.
 */
export function distributeSharePct(values: readonly number[]): number[] {
    const safe = values.map(num);
    const total = safe.reduce((sum, value) => sum + value, 0);
    if (total <= 0) return safe.map(() => 0);
    const exact = safe.map((value) => (value / total) * 1000);
    const tenths = exact.map(Math.floor);
    let missing = 1000 - tenths.reduce((sum, value) => sum + value, 0);
    const order = exact
        .map((value, index) => ({ index, rest: value - Math.floor(value) }))
        .sort((a, b) => b.rest - a.rest || a.index - b.index);
    for (let i = 0; missing > 0 && order.length > 0; i = (i + 1) % order.length, missing -= 1) {
        tenths[order[i].index] += 1;
    }
    return tenths.map((value) => value / 10);
}

/** Share of one part in the whole, one decimal; used where a list is not the full partition. */
export function sharePctOf(part: number, whole: number): number {
    return whole > 0 ? Math.round((num(part) / whole) * 1000) / 10 : 0;
}

const byTokens = <T extends { totals: UsageTotals; name: string; isUnassigned?: boolean }>(a: T, b: T) =>
    Number(Boolean(a.isUnassigned)) - Number(Boolean(b.isUnassigned))
    || b.totals.totalTokens - a.totals.totalTokens
    || a.name.localeCompare(b.name);

/**
 * Groups member rows by their top-level department, with leaf departments nested and
 * accounts without a department collected under `unassignedName`. Used when the
 * server sends no rollup of its own.
 */
export function buildDepartmentRollup(
    users: readonly TeamUserUsageRow[],
    unassignedName: string,
): TeamDepartmentUsageRow[] {
    const groups = new Map<string, { name: string; isUnassigned: boolean; users: TeamUserUsageRow[] }>();
    for (const user of users) {
        const dept = user.department && user.department.topDeptId ? user.department : null;
        const id = dept ? dept.topDeptId : UNASSIGNED_DEPARTMENT_ID;
        const group = groups.get(id)
            ?? { name: dept ? dept.topDeptName || dept.topDeptId : unassignedName, isUnassigned: !dept, users: [] };
        group.users.push(user);
        groups.set(id, group);
    }
    const teamTokens = users.reduce((sum, user) => sum + num(user.totals?.totalTokens), 0);
    const rows = [...groups.entries()].map(([deptId, group]): TeamDepartmentUsageRow => {
        const leaves = new Map<string, { name: string; deptPath: string; users: TeamUserUsageRow[] }>();
        if (!group.isUnassigned) {
            for (const user of group.users) {
                const dept = user.department!;
                const leafId = dept.leafDeptId || dept.topDeptId;
                const leaf = leaves.get(leafId) ?? {
                    name: dept.leafDeptName || dept.topDeptName || leafId,
                    deptPath: dept.deptPath || dept.leafDeptName || dept.topDeptName || leafId,
                    users: [],
                };
                leaf.users.push(user);
                leaves.set(leafId, leaf);
            }
        }
        const subDepartments = [...leaves.entries()].map(([leafId, leaf]): TeamSubDepartmentUsageRow => {
            const sum = aggregateUsers(leaf.users);
            return {
                deptId: leafId,
                name: leaf.name,
                deptPath: leaf.deptPath,
                memberCount: sum.memberCount,
                activeMemberCount: sum.activeMemberCount,
                totals: sum.totals,
                aiTrafficBytes: sum.aiTrafficBytes,
                sharePct: sharePctOf(sum.totals.totalTokens, teamTokens),
                accountIds: leaf.users.map((user) => user.accountId),
            };
        }).sort(byTokens);
        const sum = aggregateUsers(group.users);
        return {
            deptId,
            name: group.name,
            ...(group.isUnassigned ? { isUnassigned: true } : {}),
            memberCount: sum.memberCount,
            activeMemberCount: sum.activeMemberCount,
            totals: sum.totals,
            engines: sum.engines,
            models: sum.models,
            aiTrafficBytes: sum.aiTrafficBytes,
            sharePct: 0,
            subDepartments,
            accountIds: group.users.map((user) => user.accountId),
        };
    }).sort(byTokens);
    const shares = distributeSharePct(rows.map((row) => row.totals.totalTokens));
    return rows.map((row, index) => ({ ...row, sharePct: shares[index] }));
}

/** True once any account carries a department, so the department view has something to say. */
export function hasDepartmentData(
    users: readonly TeamUserUsageRow[],
    departments: readonly TeamDepartmentUsageRow[] | null | undefined,
): boolean {
    if (departments?.some((row) => !row.isUnassigned && row.deptId !== UNASSIGNED_DEPARTMENT_ID)) return true;
    return users.some((user) => Boolean(user.department?.topDeptId));
}

const isUnassignedRow = (row: Pick<TeamDepartmentUsageRow, 'deptId' | 'isUnassigned'>) =>
    row.isUnassigned === true || row.deptId === UNASSIGNED_DEPARTMENT_ID;

/**
 * The top-level rows to show: the server's rollup when it sent one (it is the
 * authority, and stays right when the member list is truncated), else one derived
 * from the member rows. The unassigned bucket is always named in the reader's language.
 */
export function resolveDepartmentRows(
    users: readonly TeamUserUsageRow[],
    departments: readonly TeamDepartmentUsageRow[] | null | undefined,
    unassignedName: string,
): TeamDepartmentUsageRow[] {
    if (!departments || departments.length === 0) return buildDepartmentRollup(users, unassignedName);
    return departments.map((row) => ({
        ...row,
        name: isUnassignedRow(row) ? unassignedName : row.name || row.deptId,
        isUnassigned: isUnassignedRow(row) || undefined,
        totals: { ...emptyUsageTotals(), ...row.totals },
        engines: row.engines ?? {},
        models: row.models ?? [],
        subDepartments: row.subDepartments ?? [],
        accountIds: row.accountIds ?? [],
    })).sort(byTokens);
}

/**
 * The cards of one depth. `top` is one card per top-level department. `leaf` is one
 * card per leaf department, with engine and model usage summed from its members; a
 * department without leaves (the unassigned bucket) stays a single card.
 */
export function buildDepartmentCards(
    rows: readonly TeamDepartmentUsageRow[],
    users: readonly TeamUserUsageRow[],
    depth: DepartmentUsageDepth,
): DepartmentUsageCard[] {
    const topCard = (row: TeamDepartmentUsageRow): DepartmentUsageCard => ({
        key: `top:${row.deptId}`,
        deptId: row.deptId,
        name: row.name,
        path: row.name,
        isUnassigned: isUnassignedRow(row),
        memberCount: row.memberCount,
        activeMemberCount: row.activeMemberCount,
        totals: row.totals,
        engines: row.engines,
        models: row.models,
        aiTrafficBytes: row.aiTrafficBytes,
        sharePct: row.sharePct,
        subDepartments: row.subDepartments,
        accountIds: row.accountIds,
    });
    if (depth === 'top') return rows.map(topCard);
    const byId = new Map(users.map((user) => [user.accountId, user]));
    const cards: DepartmentUsageCard[] = [];
    for (const row of rows) {
        if (row.subDepartments.length === 0) {
            cards.push({ ...topCard(row), subDepartments: [] });
            continue;
        }
        for (const sub of row.subDepartments) {
            const members = sub.accountIds.map((id) => byId.get(id)).filter((user): user is TeamUserUsageRow => Boolean(user));
            const sum = aggregateUsers(members);
            cards.push({
                key: `leaf:${row.deptId}:${sub.deptId}`,
                deptId: sub.deptId,
                name: sub.name,
                path: sub.deptPath || sub.name,
                isUnassigned: false,
                memberCount: sub.memberCount,
                activeMemberCount: sub.activeMemberCount,
                totals: { ...emptyUsageTotals(), ...sub.totals },
                engines: sum.engines,
                models: sum.models,
                aiTrafficBytes: sub.aiTrafficBytes,
                sharePct: sub.sharePct,
                subDepartments: [],
                accountIds: sub.accountIds,
            });
        }
    }
    return cards.sort((a, b) =>
        Number(a.isUnassigned) - Number(b.isUnassigned)
        || b.totals.totalTokens - a.totals.totalTokens
        || a.path.localeCompare(b.path));
}

/** Member rows of one card, heaviest first. Accounts the list was truncated past are simply absent. */
export function departmentMembers(
    card: Pick<DepartmentUsageCard, 'accountIds'>,
    users: readonly TeamUserUsageRow[],
): TeamUserUsageRow[] {
    const wanted = new Set(card.accountIds);
    return users
        .filter((user) => wanted.has(user.accountId))
        .sort((a, b) => b.totals.totalTokens - a.totals.totalTokens || a.username.localeCompare(b.username));
}

/* ------------------------------------------------------------------ CSV -- */

export const CSV_BOM = '\uFEFF';

/**
 * One CSV cell. Text that a spreadsheet would run as a formula is prefixed with an
 * apostrophe, so a department or member name can never execute on open.
 */
export function csvCell(value: string | number | null | undefined): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
    const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** UTF-8 with BOM and CRLF rows, which is what spreadsheet apps open correctly in every locale. */
export function toCsv(rows: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>): string {
    return CSV_BOM + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export type DepartmentCsvLabels = {
    topDepartment: string;
    subDepartment: string;
    path: string;
    members: string;
    activeMembers: string;
    totalTokens: string;
    input: string;
    output: string;
    cacheRead: string;
    cacheWrite: string;
    requests: string;
    sessions: string;
    aiTrafficBytes: string;
    sharePct: string;
    member: string;
    username: string;
    role: string;
    status: string;
    enabled: string;
    disabled: string;
    engines: string;
    total: string;
};

export const totalsCells = (totals: UsageTotals) =>
    [totals.totalTokens, totals.input, totals.output, totals.cacheRead, totals.cacheWrite, totals.requests, totals.sessions];

export const engineSummary = (engines: Record<string, { tokens: number; requests: number }>) =>
    Object.entries(engines)
        .sort((a, b) => b[1].tokens - a[1].tokens || a[0].localeCompare(b[0]))
        .map(([engine, info]) => `${engine}:${Math.round(info.tokens)}`)
        .join(' | ');

/** One line per top-level department, each followed by its sub-departments, closed by the team total. */
export function buildDepartmentSummaryCsv(rows: readonly TeamDepartmentUsageRow[], labels: DepartmentCsvLabels): string {
    const header = [
        labels.topDepartment, labels.subDepartment, labels.path, labels.members, labels.activeMembers,
        labels.totalTokens, labels.input, labels.output, labels.cacheRead, labels.cacheWrite, labels.requests, labels.sessions,
        labels.aiTrafficBytes, labels.sharePct, labels.engines,
    ];
    const out: Array<Array<string | number>> = [header];
    const team = emptyUsageTotals();
    let members = 0;
    let active = 0;
    let traffic = 0;
    for (const row of rows) {
        out.push([
            row.name, '', row.name, row.memberCount, row.activeMemberCount,
            ...totalsCells(row.totals), Math.round(row.aiTrafficBytes), row.sharePct.toFixed(1), engineSummary(row.engines),
        ]);
        for (const sub of row.subDepartments) {
            out.push([
                row.name, sub.name, sub.deptPath || sub.name, sub.memberCount, sub.activeMemberCount,
                ...totalsCells({ ...emptyUsageTotals(), ...sub.totals }), Math.round(sub.aiTrafficBytes), sub.sharePct.toFixed(1), '',
            ]);
        }
        for (const key of TOTAL_KEYS) team[key] += num(row.totals[key]);
        members += row.memberCount;
        active += row.activeMemberCount;
        traffic += row.aiTrafficBytes;
    }
    const shareTotal = rows.reduce((sum, row) => sum + row.sharePct, 0);
    out.push([labels.total, '', '', members, active, ...totalsCells(team), Math.round(traffic), shareTotal.toFixed(1), '']);
    return toCsv(out);
}

/** One line per member under their department. Accounts in no department row are listed as unassigned. */
export function buildDepartmentMemberCsv(
    rows: readonly TeamDepartmentUsageRow[],
    users: readonly TeamUserUsageRow[],
    labels: DepartmentCsvLabels,
    options: { unassignedName: string; displayName: (user: TeamUserUsageRow) => string; roleLabel: (role: TeamUserUsageRow['role']) => string },
): string {
    const header = [
        labels.topDepartment, labels.subDepartment, labels.path, labels.member, labels.username, labels.role, labels.status,
        labels.totalTokens, labels.input, labels.output, labels.cacheRead, labels.cacheWrite, labels.requests, labels.sessions,
        labels.aiTrafficBytes, labels.sharePct, labels.engines,
    ];
    const place = new Map<string, { top: string; sub: string; path: string }>();
    for (const row of rows) {
        for (const id of row.accountIds) place.set(id, { top: row.name, sub: '', path: row.name });
        for (const sub of row.subDepartments) {
            for (const id of sub.accountIds) place.set(id, { top: row.name, sub: sub.name, path: sub.deptPath || sub.name });
        }
    }
    const usersTokens = users.reduce((sum, user) => sum + num(user.totals?.totalTokens), 0);
    const rowsTokens = rows.reduce((sum, row) => sum + num(row.totals?.totalTokens), 0);
    const teamTokens = Math.max(usersTokens, rowsTokens);
    const lines = users.map((user) => {
        const at = place.get(user.accountId) ?? (user.department?.topDeptId
            ? {
                top: user.department.topDeptName || user.department.topDeptId,
                sub: user.department.leafDeptName || '',
                path: user.department.deptPath || user.department.topDeptName || '',
            }
            : { top: options.unassignedName, sub: '', path: options.unassignedName });
        return {
            at,
            tokens: num(user.totals?.totalTokens),
            cells: [
                at.top, at.sub, at.path, options.displayName(user), user.username, options.roleLabel(user.role),
                user.enabled ? labels.enabled : labels.disabled,
                ...totalsCells({ ...emptyUsageTotals(), ...user.totals }),
                Math.round(userAiTrafficBytes(user)), sharePctOf(num(user.totals?.totalTokens), teamTokens).toFixed(1),
                engineSummary(user.engines ?? {}),
            ] as Array<string | number>,
        };
    });
    for (const row of rows) {
        if (!row.guestTotals || num(row.guestTotals.totalTokens) <= 0) continue;
        const guest = { ...emptyUsageTotals(), ...row.guestTotals };
        const isZh = /[\u4e00-\u9fff]/.test(options.unassignedName);
        const guestName = isZh ? '钉钉群未绑定同事' : 'DingTalk Group (Unbound)';
        const guestRole = isZh ? '群聊访客' : 'guest';
        lines.push({
            at: { top: row.name, sub: '', path: row.name },
            tokens: guest.totalTokens,
            cells: [
                row.name, '', row.name, guestName, '-', guestRole, labels.enabled,
                ...totalsCells(guest),
                0, sharePctOf(guest.totalTokens, teamTokens).toFixed(1), '',
            ],
        });
    }
    lines.sort((a, b) =>
        Number(a.at.top === options.unassignedName) - Number(b.at.top === options.unassignedName)
        || a.at.top.localeCompare(b.at.top)
        || a.at.path.localeCompare(b.at.path)
        || b.tokens - a.tokens);
    return toCsv([header, ...lines.map((line) => line.cells)]);
}

export const dayStamp = (ms: number) => {
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return 'unknown';
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
};

/** `yulor-department-summary-20261201-20261217.csv`; the range end is exclusive, so it is stepped back a moment. */
export function departmentCsvFilename(kind: 'summary' | 'members', range: { start: number; end: number }): string {
    return `yulor-department-${kind}-${dayStamp(range.start)}-${dayStamp(Math.max(range.start, range.end - 2))}.csv`;
}

/** Saves a CSV from the browser. False where there is no document to download from (native). */
export function downloadCsv(filename: string, content: string): boolean {
    if (
        typeof document === 'undefined'
        || typeof Blob === 'undefined'
        || typeof URL === 'undefined'
        || typeof URL.createObjectURL !== 'function'
    ) {
        return false;
    }
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-');
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return true;
}
