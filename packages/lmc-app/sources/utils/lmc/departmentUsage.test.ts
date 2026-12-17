import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TeamDepartmentUsageRow, TeamUserUsageRow } from '@/sync/apiUsage';
import {
    CSV_BOM,
    buildDepartmentCards,
    buildDepartmentMemberCsv,
    buildDepartmentRollup,
    buildDepartmentSummaryCsv,
    csvCell,
    departmentCsvFilename,
    departmentMembers,
    distributeSharePct,
    downloadCsv,
    hasDepartmentData,
    resolveDepartmentRows,
    toCsv,
    type DepartmentCsvLabels,
} from './departmentUsage';

const dept = (top: string, leaf: string) => ({
    primaryDeptId: leaf,
    topDeptId: top,
    topDeptName: `Top ${top}`,
    leafDeptId: leaf,
    leafDeptName: `Leaf ${leaf}`,
    deptPath: `Top ${top} / Leaf ${leaf}`,
    ancestorIds: [leaf, top],
});

function user(accountId: string, tokens: number, department: TeamUserUsageRow['department'], over: Partial<TeamUserUsageRow> = {}): TeamUserUsageRow {
    return {
        accountId,
        username: accountId,
        role: 'member',
        enabled: true,
        department,
        totals: { input: tokens / 2, output: tokens / 2, cacheRead: 0, cacheWrite: 0, totalTokens: tokens, requests: tokens > 0 ? 2 : 0, sessions: tokens > 0 ? 1 : 0 },
        engines: tokens > 0 ? { codex: { tokens, requests: 2 } } : {},
        models: tokens > 0 ? [{ model: 'm1', engine: 'codex', tokens, requests: 2 }] : [],
        hourlyActivity: [],
        frequency: { requestsPerHour: 0, peakRequestsPerHour: 0, requestsLastHour: 0 },
        memory: { activeSessions: 0, liveMemoryBytes: 0, peakMemoryBytes: 0 },
        traffic: { rxBytes: 0, txBytes: 0, attachmentBytes: 0, totalBytes: tokens * 10, effectiveAiBytes: tokens * 10 },
        ...over,
    };
}

const LABELS: DepartmentCsvLabels = {
    topDepartment: 'Top', subDepartment: 'Sub', path: 'Path', members: 'Members', activeMembers: 'Active', totalTokens: 'Tokens',
    input: 'In', output: 'Out', cacheRead: 'CR', cacheWrite: 'CW', requests: 'Req', sessions: 'Sess', aiTrafficBytes: 'Bytes',
    sharePct: 'Share', member: 'Member', username: 'User', role: 'Role', status: 'Status', enabled: 'On', disabled: 'Off',
    engines: 'Engines', total: 'Total',
};

const USERS = [
    user('a1', 600, dept('10', '11')),
    user('a2', 200, dept('10', '12')),
    user('b1', 100, dept('20', '20')),
    user('idle', 0, dept('20', '20')),
    user('nobody', 100, null),
];

afterEach(() => vi.unstubAllGlobals());

describe('department rollup', () => {
    it('counts every account once, so the rows add up to the team with an unassigned bucket', () => {
        const rows = buildDepartmentRollup(USERS, 'Unassigned');
        expect(rows.map((row) => [row.deptId, row.name, row.memberCount, row.activeMemberCount, row.totals.totalTokens])).toEqual([
            ['10', 'Top 10', 2, 2, 800],
            ['20', 'Top 20', 2, 1, 100],
            ['__unassigned__', 'Unassigned', 1, 1, 100],
        ]);
        expect(rows.reduce((sum, row) => sum + row.totals.totalTokens, 0)).toBe(1000);
        expect(rows.reduce((sum, row) => sum + row.memberCount, 0)).toBe(USERS.length);
        expect(rows.map((row) => row.sharePct)).toEqual([80, 10, 10]);
        expect(rows[2].isUnassigned).toBe(true);
        expect(rows[2].subDepartments).toEqual([]);
        expect(rows[0].subDepartments.map((sub) => [sub.deptId, sub.deptPath, sub.totals.totalTokens, sub.sharePct, sub.accountIds])).toEqual([
            ['11', 'Top 10 / Leaf 11', 600, 60, ['a1']],
            ['12', 'Top 10 / Leaf 12', 200, 20, ['a2']],
        ]);
        expect(rows[0].engines).toEqual({ codex: { tokens: 800, requests: 4 } });
        expect(rows[0].models).toEqual([{ model: 'm1', engine: 'codex', tokens: 800, requests: 4 }]);
        expect(rows[0].aiTrafficBytes).toBe(8000);
    });

    it('rounds shares to one decimal that still total exactly 100.0', () => {
        const shares = distributeSharePct([1, 1, 1]);
        expect(shares).toEqual([33.4, 33.3, 33.3]);
        expect(shares.reduce((sum, value) => sum + value * 10, 0)).toBe(1000);
        expect(distributeSharePct([0, 0])).toEqual([0, 0]);
        expect(distributeSharePct([])).toEqual([]);
    });

    it('leads with departments only when some account has one', () => {
        expect(hasDepartmentData(USERS, null)).toBe(true);
        expect(hasDepartmentData([user('x', 5, null), user('y', 5, undefined)], null)).toBe(false);
        expect(hasDepartmentData([], [{ deptId: '__unassigned__', isUnassigned: true } as TeamDepartmentUsageRow])).toBe(false);
        expect(hasDepartmentData([], [{ deptId: '10' } as TeamDepartmentUsageRow])).toBe(true);
    });

    it('trusts the server rollup when present and names the unassigned bucket locally', () => {
        const server = buildDepartmentRollup(USERS, '未分配部门').map((row) => ({ ...row, sharePct: row.sharePct }));
        const rows = resolveDepartmentRows([], server, 'Unassigned');
        expect(rows.map((row) => row.name)).toEqual(['Top 10', 'Top 20', 'Unassigned']);
        expect(rows.map((row) => row.totals.totalTokens)).toEqual([800, 100, 100]);
        expect(resolveDepartmentRows(USERS, [], 'Unassigned').map((row) => row.deptId)).toEqual(['10', '20', '__unassigned__']);
    });

    it('builds top-level cards by default and one card per leaf on request', () => {
        const rows = buildDepartmentRollup(USERS, 'Unassigned');
        const top = buildDepartmentCards(rows, USERS, 'top');
        expect(top.map((card) => [card.key, card.path, card.subDepartments.length])).toEqual([
            ['top:10', 'Top 10', 2], ['top:20', 'Top 20', 1], ['top:__unassigned__', 'Unassigned', 0],
        ]);
        const leaf = buildDepartmentCards(rows, USERS, 'leaf');
        expect(leaf.map((card) => [card.path, card.totals.totalTokens, card.sharePct, card.isUnassigned])).toEqual([
            ['Top 10 / Leaf 11', 600, 60, false],
            ['Top 10 / Leaf 12', 200, 20, false],
            ['Top 20 / Leaf 20', 100, 10, false],
            ['Unassigned', 100, 10, true],
        ]);
        expect(leaf[0].engines).toEqual({ codex: { tokens: 600, requests: 2 } });
        expect(leaf.reduce((sum, card) => sum + card.totals.totalTokens, 0)).toBe(1000);
        expect(departmentMembers(top[1], USERS).map((u) => u.accountId)).toEqual(['b1', 'idle']);
    });
});

describe('department CSV export', () => {
    it('writes UTF-8 with BOM and CRLF, quoting what needs it', () => {
        const csv = toCsv([['部门', 'a,b'], ['say "hi"', 3], [null, undefined]]);
        expect(csv.startsWith(CSV_BOM)).toBe(true);
        expect(csv).toBe('\uFEFF部门,"a,b"\r\n"say ""hi""",3\r\n,\r\n');
    });

    it('neutralises cells a spreadsheet would run as a formula', () => {
        expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
        expect(csvCell('+1')).toBe("'+1");
        expect(csvCell('-cmd')).toBe("'-cmd");
        expect(csvCell('@sum')).toBe("'@sum");
        expect(csvCell(-5)).toBe('-5');
        expect(csvCell('plain')).toBe('plain');
    });

    it('summarises departments with their sub-departments and a total that matches the team', () => {
        const rows = buildDepartmentRollup(USERS, 'Unassigned');
        const lines = buildDepartmentSummaryCsv(rows, LABELS).replace(CSV_BOM, '').trimEnd().split('\r\n').map((line) => line.split(','));
        expect(lines[0].slice(0, 6)).toEqual(['Top', 'Sub', 'Path', 'Members', 'Active', 'Tokens']);
        expect(lines.map((line) => [line[0], line[1], line[3], line[5], line[13]])).toEqual([
            ['Top', 'Sub', 'Members', 'Tokens', 'Share'],
            ['Top 10', '', '2', '800', '80.0'],
            ['Top 10', 'Leaf 11', '1', '600', '60.0'],
            ['Top 10', 'Leaf 12', '1', '200', '20.0'],
            ['Top 20', '', '2', '100', '10.0'],
            ['Top 20', 'Leaf 20', '2', '100', '10.0'],
            ['Unassigned', '', '1', '100', '10.0'],
            ['Total', '', '5', '1000', '100.0'],
        ]);
        expect(lines[1][14]).toBe('codex:800');
    });

    it('lists every member once under their department, unassigned last', () => {
        const rows = buildDepartmentRollup(USERS, 'Unassigned');
        const csv = buildDepartmentMemberCsv(rows, [...USERS, user('=evil', 0, null, { enabled: false })], LABELS, {
            unassignedName: 'Unassigned',
            displayName: (u) => `N:${u.username}`,
            roleLabel: (role) => role.toUpperCase(),
        });
        const lines = csv.replace(CSV_BOM, '').trimEnd().split('\r\n').map((line) => line.split(','));
        expect(lines.slice(1).map((line) => [line[0], line[1], line[3], line[4], line[5], line[6], line[7], line[15]])).toEqual([
            ['Top 10', 'Leaf 11', 'N:a1', 'a1', 'MEMBER', 'On', '600', '60.0'],
            ['Top 10', 'Leaf 12', 'N:a2', 'a2', 'MEMBER', 'On', '200', '20.0'],
            ['Top 20', 'Leaf 20', 'N:b1', 'b1', 'MEMBER', 'On', '100', '10.0'],
            ['Top 20', 'Leaf 20', 'N:idle', 'idle', 'MEMBER', 'On', '0', '0.0'],
            ['Unassigned', '', 'N:nobody', 'nobody', 'MEMBER', 'On', '100', '10.0'],
            ['Unassigned', '', 'N:=evil', "'=evil", 'MEMBER', 'Off', '0', '0.0'],
        ]);
        expect(lines).toHaveLength(USERS.length + 2);
    });

    it('names the file after the range on screen', () => {
        const start = new Date(2026, 11, 1).getTime();
        const end = new Date(2026, 11, 18).getTime();
        expect(departmentCsvFilename('summary', { start, end })).toBe('yulor-department-summary-20261201-20261217.csv');
        expect(departmentCsvFilename('members', { start, end: start + 1 })).toBe('yulor-department-members-20261201-20261201.csv');
    });

    it('downloads through a blob link on the web and reports false where there is no document', () => {
        expect(downloadCsv('x.csv', 'a')).toBe(false);
        const clicked: Array<{ href: string; download: string }> = [];
        const blobs: Array<{ parts: unknown[]; type: string }> = [];
        vi.stubGlobal('Blob', class { constructor(parts: unknown[], init: { type: string }) { blobs.push({ parts, type: init.type }); } });
        vi.stubGlobal('URL', { createObjectURL: () => 'blob:1', revokeObjectURL: () => undefined });
        vi.stubGlobal('document', {
            createElement: () => {
                const link = { href: '', download: '', click: () => clicked.push({ href: link.href, download: link.download }), remove: () => undefined };
                return link;
            },
            body: { appendChild: () => undefined },
        });
        expect(downloadCsv('a/b:c.csv', `${CSV_BOM}x`)).toBe(true);
        expect(clicked).toEqual([{ href: 'blob:1', download: 'a-b-c.csv' }]);
        expect(blobs).toEqual([{ parts: [`${CSV_BOM}x`], type: 'text/csv;charset=utf-8' }]);
    });
});
