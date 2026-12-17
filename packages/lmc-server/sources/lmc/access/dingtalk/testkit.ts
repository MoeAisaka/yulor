/**
 * Test-only doubles: an in-memory repo with the same contract as repo.ts and a
 * DingTalk simulator behind an injectable fetch. Never imported by production code.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { FetchLike } from './client';
import type { BindingDepartmentFields, BindingDepartmentRow, DepartmentRow, DepartmentStore } from './departments';
import type { AuditEntry, DingtalkAccount, DingtalkBinding, DingtalkRepo, DingtalkStateRow } from './service';

export const TEST_SECRETS = {
    appSecret: 'TEST-app-secret-value-0123456789',
    appToken: 'TEST-app-access-token-abcdef',
    userTokenPrefix: 'TEST-user-access-token-',
};

type Mode = 'ok' | 'timeout' | 'http5xx' | 'http429' | 'ratelimit' | 'missing' | 'malformed' | 'network' | 'unauthorized' | 'bad_unionid';

export function createDingtalkSimulator(corpId: string) {
    const members = new Map<string, { unionId: string; name?: string; deptIds?: Array<number | string> }>();
    /** Organisation tree: dept id -> name and parent id (the root is "1"). */
    const departments = new Map<string, { name: string; parentId: string | null }>();
    /** `redirect` option of every outbound call, in order (each must be 'error'). */
    const redirects: Array<string | undefined> = [];
    const codes = new Map<string, { unionId: string; corpId: string | null }>();
    const lastIdentity = new Map<string, string>();
    const sim: { memberMode: Mode; oauthMode: Mode; calls: string[]; deptMode: 'ok' | 'fail'; deptOrder: 'leaf-first' | 'top-first'; deptCalls: string[] } = {
        /** 'fail' makes every department call answer ambiguously. */
        deptMode: 'ok',
        /** Order of `parent_id_list`; the sync must cope with either. */
        deptOrder: 'leaf-first',
        deptCalls: [],
        /** Failure injected into membership/lookup calls (topapi). */
        memberMode: 'ok',
        /** Failure injected into the OAuth token exchange. */
        oauthMode: 'ok',
        calls: [],
    };
    const fetchImpl: FetchLike = async (url, init) => {
            const u = new URL(url);
            sim.calls.push(`${init?.method ?? 'GET'} ${u.host}${u.pathname}`);
            redirects.push(init?.redirect);
            const body = init?.body ? JSON.parse(init.body) as Record<string, string> : {};
            const json = (status: number, payload: unknown) => ({ status, ok: status >= 200 && status < 300, json: async () => payload });
            const failure = async (mode: Mode) => {
                if (mode === 'timeout') throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
                if (mode === 'network') throw new Error('ECONNRESET');
                if (mode === 'http5xx') return json(502, { code: 'ServiceUnavailable', message: 'upstream' });
                if (mode === 'http429') return json(429, { code: 'Forbidden.AccessDenied.QpsLimitForAppkeyAndApi' });
                if (mode === 'ratelimit') return json(200, { errcode: 90018, errmsg: 'rate limited' });
                if (mode === 'missing') return json(200, { errcode: 0, result: {} });
                if (mode === 'unauthorized') return json(401, { code: 'Unauthorized' });
                if (mode === 'malformed') return { status: 200, ok: true, json: async () => { throw new SyntaxError('bad json'); } };
                return null;
            };
            if (u.pathname === '/v1.0/oauth2/accessToken') {
                if (body.appSecret !== TEST_SECRETS.appSecret) return json(400, { code: 'invalidClientIdOrSecret' });
                return json(200, { accessToken: TEST_SECRETS.appToken, expireIn: 7200 });
            }
            if (u.pathname === '/v1.0/oauth2/userAccessToken') {
                const injected = await failure(sim.oauthMode);
                if (injected) return injected;
                const entry = codes.get(body.code);
                if (!entry || body.clientSecret !== TEST_SECRETS.appSecret) return json(400, { code: 'invalidAuthCode' });
                codes.delete(body.code); // DingTalk auth codes are single use
                return json(200, { accessToken: TEST_SECRETS.userTokenPrefix + body.code, refreshToken: 'TEST-refresh', expireIn: 7200, ...(entry.corpId ? { corpId: entry.corpId } : {}) });
            }
            if (u.pathname === '/v1.0/contact/users/me') {
                const token = init?.headers?.['x-acs-dingtalk-access-token'] ?? '';
                if (!token.startsWith(TEST_SECRETS.userTokenPrefix)) return json(401, { code: 'Unauthorized' });
                const unionId = lastIdentity.get(token.slice(TEST_SECRETS.userTokenPrefix.length));
                return unionId ? json(200, { nick: 'Test User', unionId, openId: 'open-' + unionId }) : json(404, { code: 'invalidParameter.user.notFound' });
            }
            if (u.searchParams.get('access_token') !== TEST_SECRETS.appToken) return json(200, { errcode: 40014, errmsg: 'invalid token' });
            const injected = await failure(sim.memberMode);
            if (injected) return injected;
            if (u.pathname === '/topapi/user/getbyunionid') {
                for (const [userId, m] of members) if (m.unionId === body.unionid) return json(200, { errcode: 0, errmsg: 'ok', result: { contact_type: 0, userid: userId } });
                return json(200, { errcode: 60121, errmsg: '未找到对应员工' });
            }
            if (u.pathname === '/topapi/v2/user/get') {
                const m = members.get(body.userid);
                if (!m) return json(200, { errcode: 60121, errmsg: '找不到该用户' });
                return json(200, { errcode: 0, errmsg: 'ok', result: { userid: body.userid, unionid: sim.memberMode === 'bad_unionid' ? 'someone-else' : m.unionId, active: true, ...(m.name !== undefined ? { name: m.name } : {}), ...(m.deptIds ? { dept_id_list: m.deptIds } : {}) } });
            }
            if (u.pathname === '/topapi/v2/department/get' || u.pathname === '/topapi/v2/department/listparentbydept') {
                const deptId = String((body as Record<string, unknown>).dept_id);
                sim.deptCalls.push(`${u.pathname.split('/').pop()}:${deptId}`);
                if (sim.deptMode === 'fail') return json(200, { errcode: 90018, errmsg: 'rate limited' });
                const dept = departments.get(deptId);
                if (!dept) return json(200, { errcode: 60003, errmsg: '部门不存在' });
                if (u.pathname.endsWith('/get')) {
                    return json(200, { errcode: 0, errmsg: 'ok', result: { dept_id: Number(deptId), name: dept.name, ...(dept.parentId ? { parent_id: Number(dept.parentId) } : {}) } });
                }
                const chain: number[] = [];
                for (let cursor: string | null = deptId; cursor && chain.length < 32; cursor = departments.get(cursor)?.parentId ?? null) chain.push(Number(cursor));
                return json(200, { errcode: 0, errmsg: 'ok', result: { parent_id_list: sim.deptOrder === 'top-first' ? chain.reverse() : chain } });
            }
            return json(404, {});
    };
    return Object.assign(sim, {
        corpId,
        members,
        departments,
        redirects,
        codes,
        lastIdentity,
        fetch: fetchImpl,
        /** Simulates the user finishing DingTalk consent: returns the authCode the callback would carry. */
        issueCode(unionId: string, corp: string | null = corpId) {
            const code = 'code-' + randomBytes(6).toString('hex');
            codes.set(code, { unionId, corpId: corp });
            lastIdentity.set(code, unionId);
            return code;
        },
    });
}

export function createMemoryRepo() {
    const accounts = new Map<string, DingtalkAccount>();
    const logins = new Map<string, { accountId: string; kind: string; expiresAt: Date }>();
    const bindings = new Map<string, DingtalkBinding>();
    const states = new Map<string, DingtalkStateRow & { consumedAt: Date | null }>();
    const audits: AuditEntry[] = [];
    const pending = new Map<string, { adminNote: string | null; requestedAt: number; username: string }>();
    let provisionSeq = 0;
    const hash = (v: string) => createHash('sha256').update(v).digest('hex');
    const repo: DingtalkRepo = {
        async getAccount(id) { const a = accounts.get(id); return a ? { ...a } : null; },
        async findBindingByAccount(accountId) { return bindings.get(accountId) ?? null; },
        async findBindingByUnionId(unionId) { return [...bindings.values()].find((b) => b.unionId === unionId) ?? null; },
        async listBindings() {
            return [...bindings.values()].map((b) => ({ ...b, account: { ...accounts.get(b.accountId)! } }));
        },
        async createBinding(row) {
            if (bindings.has(row.accountId)) return 'account_taken';
            if ([...bindings.values()].some((b) => b.unionId === row.unionId || (b.corpId === row.corpId && b.userId === row.userId))) return 'identity_taken';
            bindings.set(row.accountId, { ...row, createdAt: new Date(), lastCheckedAt: null, offboardedAt: null });
            return 'ok';
        },
        async deleteBinding(accountId) { return bindings.delete(accountId); },
        async touchChecked(ids, at) { for (const id of ids) { const b = bindings.get(id); if (b) b.lastCheckedAt = at; } },
        async createState(row) { states.set(row.stateHash, { ...row, consumedAt: null }); },
        async consumeState(stateHash, nonceHash, now) {
            const row = states.get(stateHash);
            if (!row || row.nonceHash !== nonceHash || row.consumedAt || row.expiresAt <= now) return null;
            row.consumedAt = now;
            return { ...row };
        },
        async purgeStates() {},
        async isWebLoginValid(loginHash, accountId, now) {
            const l = logins.get(loginHash);
            return Boolean(l && l.kind === 'web' && l.accountId === accountId && l.expiresAt > now && accounts.get(accountId)?.enabled);
        },
        async issueWebLogin(accountId) {
            const token = randomBytes(32).toString('base64url');
            logins.set(hash(token), { accountId, kind: 'web', expiresAt: new Date(Date.now() + 30 * 86400_000) });
            return token;
        },
        async suspendForOffboarding(accountId, detail) {
            const a = accounts.get(accountId);
            const b = bindings.get(accountId);
            if (!a?.enabled || a.role === 'admin' || !b) return false;
            a.enabled = false;
            for (const [h, l] of logins) if (l.accountId === accountId) logins.delete(h);
            b.offboardedAt = new Date();
            audits.push({ actorId: 'system', targetId: accountId, action: 'dingtalk.offboarding.suspend', after: { trigger: detail.trigger } });
            return true;
        },
        async restoreOffboarded(actorId, accountId) {
            const a = accounts.get(accountId);
            const b = bindings.get(accountId);
            if (!a || a.enabled || !b?.offboardedAt) return false;
            a.enabled = true;
            b.offboardedAt = null;
            audits.push({ actorId, targetId: accountId, action: 'dingtalk.offboarding.restore' });
            return true;
        },
        async audit(entry) { audits.push(entry); },
        async provisionPendingMember(input) {
            if ([...bindings.values()].some((b) => b.unionId === input.unionId || (b.corpId === input.corpId && b.userId === input.userId))) {
                return { kind: 'identity_taken' };
            }
            const taken = new Set([...pending.values()].map((p) => p.username));
            const username = input.usernames.find((name) => !taken.has(name));
            if (!username) return { kind: 'unavailable' };
            const id = `acct-dt-${++provisionSeq}`;
            accounts.set(id, { id, role: 'member', enabled: true });
            bindings.set(id, { accountId: id, corpId: input.corpId, unionId: input.unionId, userId: input.userId, boundById: 'system', createdAt: new Date(), lastCheckedAt: null, offboardedAt: null });
            pending.set(id, { adminNote: input.adminNote, requestedAt: input.requestedAt, username });
            return { kind: 'created', accountId: id, username };
        },
    };
    return {
        repo,
        accounts,
        logins,
        bindings,
        states,
        audits,
        pending,
        hash,
        addAccount(id: string, role: DingtalkAccount['role'] = 'member') {
            accounts.set(id, { id, role, enabled: true });
            return id;
        },
        /** A live web login, as the password flow would create. */
        login(accountId: string) {
            const token = randomBytes(32).toString('base64url');
            logins.set(hash(token), { accountId, kind: 'web', expiresAt: new Date(Date.now() + 86400_000) });
            return token;
        },
        bind(accountId: string, unionId: string, userId: string, corpId: string) {
            bindings.set(accountId, { accountId, unionId, userId, corpId, boundById: accountId, createdAt: new Date(), lastCheckedAt: null, offboardedAt: null });
        },
    };
}

/** In-memory DepartmentStore with the same contract as the Prisma one in departments.ts. */
export function createMemoryDepartmentStore() {
    const departments = new Map<string, DepartmentRow>();
    const bindings = new Map<string, BindingDepartmentRow & Partial<Pick<BindingDepartmentFields, 'deptIds' | 'deptSyncedAt'>>>();
    const writes = { departments: 0, bindings: 0 };
    const store: DepartmentStore = {
        async upsertDepartments(rows) {
            for (const row of rows) {
                writes.departments += 1;
                departments.set(`${row.corpId}:${row.deptId}`, { ...row });
            }
        },
        async saveBindingDepartment(accountId, fields) {
            const existing = bindings.get(accountId);
            if (!existing) return; // like updateMany on a removed binding
            writes.bindings += 1;
            bindings.set(accountId, { ...existing, ...fields });
        },
        async listBindingDepartments(accountIds) {
            return [...bindings.values()].filter((row) => !accountIds || accountIds.includes(row.accountId));
        },
        async listDepartments() {
            return [...departments.values()].sort((a, b) => a.deptId.localeCompare(b.deptId));
        },
    };
    return {
        store,
        departments,
        bindings,
        writes,
        /** A binding with no department synced yet. */
        addBinding(accountId: string, corpId: string) {
            bindings.set(accountId, { accountId, corpId, primaryDeptId: null, topDeptId: null, topDeptName: null, leafDeptId: null, leafDeptName: null, deptPath: null, deptAncestorIds: null });
        },
    };
}
