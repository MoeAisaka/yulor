import { describe, expect, it } from 'vitest';
import type { MarketplaceAudience, MarketplaceAudienceDepartmentOption, MarketplaceAudienceMemberOption } from '@/sync/apiMarketplace';
import {
    DEFAULT_MARKETPLACE_AUDIENCE,
    buildDepartmentTreeRows,
    computeAudienceMatchedMembers,
    filterAudienceMembers,
    filterDepartmentRows,
    formatAudienceBadge,
    normalizeMarketplaceAudience,
    toggleAudienceDepartment,
    toggleAudienceMember,
} from './marketplaceAudience';

const dept = (deptId: string, parentId: string | null = null, name = deptId, corpId = 'corp-a'): MarketplaceAudienceDepartmentOption => ({ corpId, deptId, name, parentId, memberCount: 1 });
const member = (id: string, deptIds: string[] = [], patch: Partial<MarketplaceAudienceMemberOption> = {}): MarketplaceAudienceMemberOption => ({ id, username: id, displayName: id.toUpperCase(), role: 'member', enabled: true, deptIds, deptPath: null, topDeptName: null, ...patch });
const targeted = (patch: Partial<MarketplaceAudience>): MarketplaceAudience => ({ mode: 'targeted', deptIds: [], accountIds: [], excludeAccountIds: [], ...patch });

describe('normalizeMarketplaceAudience', () => {
    it('treats missing and unknown audiences as everyone, with nothing left over', () => {
        for (const raw of [undefined, null, {}, { mode: 'other' }, { mode: 'all', deptIds: ['a'], accountIds: ['b'] }]) {
            expect(normalizeMarketplaceAudience(raw as any)).toEqual(DEFAULT_MARKETPLACE_AUDIENCE);
        }
    });

    it('drops duplicates, blanks and values that are not ids', () => {
        expect(normalizeMarketplaceAudience({ mode: 'targeted', deptIds: ['a', ' a ', '', 'b'], accountIds: ['x', 'x', 3 as any] }))
            .toEqual(targeted({ deptIds: ['a', 'b'], accountIds: ['x'] }));
    });
});

describe('computeAudienceMatchedMembers', () => {
    const members = [member('ann', ['root', 'dev', 'web']), member('ben', ['root', 'ops']), member('cat'), member('off', ['root', 'dev'], { enabled: false })];
    const ids = (audience: MarketplaceAudience) => computeAudienceMatchedMembers(audience, members).map(({ id }) => id);

    it('matches every enabled member by default', () => {
        expect(ids(DEFAULT_MARKETPLACE_AUDIENCE)).toEqual(['ann', 'ben', 'cat']);
    });

    it('covers the departments below a chosen one', () => {
        expect(ids(targeted({ deptIds: ['dev'] }))).toEqual(['ann']);
        expect(ids(targeted({ deptIds: ['root'] }))).toEqual(['ann', 'ben']);
    });

    it('adds members from anywhere, and lets an exclusion win over both ways in', () => {
        expect(ids(targeted({ deptIds: ['dev'], accountIds: ['cat'] }))).toEqual(['ann', 'cat']);
        expect(ids(targeted({ deptIds: ['root'], accountIds: ['cat', 'ben'], excludeAccountIds: ['ben', 'cat'] }))).toEqual(['ann']);
    });

    it('matches nobody when nothing is chosen, or only disabled members are', () => {
        expect(ids(targeted({}))).toEqual([]);
        expect(ids(targeted({ excludeAccountIds: ['ann'] }))).toEqual([]);
        expect(ids(targeted({ accountIds: ['off'] }))).toEqual([]);
    });
});

describe('formatAudienceBadge', () => {
    it.each([
        [DEFAULT_MARKETPLACE_AUDIENCE, '全员', 'All'],
        [targeted({}), '未选人群', 'No targets'],
        [targeted({ excludeAccountIds: ['x'] }), '未选人群', 'No targets'],
        [targeted({ deptIds: ['a', 'b'] }), '2 个部门', '2 depts'],
        [targeted({ deptIds: ['a'] }), '1 个部门', '1 dept'],
        [targeted({ accountIds: ['a', 'b', 'c'] }), '3 人', '3 members'],
        [targeted({ accountIds: ['a'] }), '1 人', '1 member'],
        [targeted({ deptIds: ['a'], accountIds: ['b', 'c'] }), '1 部门 · 2 人', '1 dept · 2 members'],
    ])('%j', (audience, zh, en) => {
        expect(formatAudienceBadge(audience, [], true)).toBe(zh);
        expect(formatAudienceBadge(audience, [], false)).toBe(en);
    });

    it('names a single known department, shortened', () => {
        expect(formatAudienceBadge(targeted({ deptIds: ['a'] }), [dept('a', null, 'Design')], true)).toBe('Design');
        expect(formatAudienceBadge(targeted({ deptIds: ['a'] }), [dept('a', null, 'Customer Success')], false)).toBe('Custome…');
    });
});

describe('department tree', () => {
    const list = [dept('web', 'dev'), dept('ops', 'root'), dept('root'), dept('dev', 'root'), dept('lost', 'gone')];
    const outline = (departments: MarketplaceAudienceDepartmentOption[]) => buildDepartmentTreeRows(departments).map((row) => `${'-'.repeat(row.depth)}${row.dept.deptId}`);

    it('puts each department below its parent, by name, and keeps ones without a known parent', () => {
        expect(outline(list)).toEqual(['lost', 'root', '-dev', '--web', '-ops']);
        expect(buildDepartmentTreeRows(list)[3].ancestorIds).toEqual(['root', 'dev']);
    });

    it('keeps directories apart even when their ids repeat', () => {
        const rows = buildDepartmentTreeRows([dept('1', null, 'B', 'corp-b'), dept('2', '1', 'B2', 'corp-b'), dept('1', null, 'A', 'corp-a')]);
        expect(rows.map((row) => [row.dept.name, row.depth])).toEqual([['A', 0], ['B', 0], ['B2', 1]]);
        expect(new Set(rows.map((row) => row.key)).size).toBe(3);
    });

    it('survives departments that name each other or themselves as parent', () => {
        expect(outline([dept('a', 'b'), dept('b', 'a'), dept('c', 'c')]).map((line) => line.replace(/-/g, '')).sort()).toEqual(['a', 'b', 'c']);
    });

    it('keeps the way up to a search hit', () => {
        const rows = buildDepartmentTreeRows(list);
        expect(filterDepartmentRows(rows, ' WEB ').map((row) => row.dept.deptId)).toEqual(['root', 'dev', 'web']);
        expect(filterDepartmentRows(rows, 'nothing')).toEqual([]);
        expect(filterDepartmentRows(rows, '')).toHaveLength(5);
    });

    it('finds members by name, username or department', () => {
        const members = [member('ann', [], { displayName: 'Ann Lee' }), member('ben', [], { deptPath: 'Root / Ops' })];
        expect(filterAudienceMembers(members, 'lee').map(({ id }) => id)).toEqual(['ann']);
        expect(filterAudienceMembers(members, 'ops').map(({ id }) => id)).toEqual(['ben']);
    });
});

describe('editing an audience', () => {
    it('replaces chosen sub-departments by the department above them', () => {
        const rows = buildDepartmentTreeRows([dept('root'), dept('dev', 'root'), dept('web', 'dev'), dept('ops')]);
        const root = rows.find((row) => row.dept.deptId === 'root')!;
        const next = toggleAudienceDepartment(targeted({ deptIds: ['web', 'ops'] }), root, rows);
        expect(next.deptIds).toEqual(['ops', 'root']);
        expect(toggleAudienceDepartment(next, root, rows).deptIds).toEqual(['ops']);
    });

    it('never keeps a member on both lists', () => {
        const added = toggleAudienceMember(targeted({ excludeAccountIds: ['ann', 'ben'] }), 'ann', 'accountIds');
        expect(added).toMatchObject({ accountIds: ['ann'], excludeAccountIds: ['ben'] });
        expect(toggleAudienceMember(added, 'ann', 'excludeAccountIds')).toMatchObject({ accountIds: [], excludeAccountIds: ['ben', 'ann'] });
        expect(toggleAudienceMember(added, 'ann', 'accountIds').accountIds).toEqual([]);
    });
});
