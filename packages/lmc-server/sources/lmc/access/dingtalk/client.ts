/**
 * DingTalk Open Platform client for enterprise internal apps.
 *
 * Endpoints follow the official docs (see docs/specs/dingtalk-login/spec.md §接口清单).
 * Every network call is injectable through `fetch` so tests never reach DingTalk.
 *
 * Safety rules:
 * - Errors never carry response bodies, tokens, codes or secrets: only a short kind.
 * - Membership answers are tri-state. Only an explicit "user not found" (errcode 60121)
 *   counts as gone; timeouts, HTTP errors, rate limits, unknown errcodes and malformed
 *   payloads are `unknown` so callers never change an account on an ambiguous answer.
 */

export const DINGTALK_AUTHORIZE_URL = 'https://login.dingtalk.com/oauth2/auth';
export const DINGTALK_API_BASE = 'https://api.dingtalk.com';
export const DINGTALK_OAPI_BASE = 'https://oapi.dingtalk.com';
/** errcode documented for "找不到该用户/未找到对应员工" (left, pending or never joined). */
export const DINGTALK_ERRCODE_USER_NOT_FOUND = 60121;

export type FetchLike = (input: string, init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
    redirect?: 'error' | 'follow' | 'manual';
}) => Promise<{
    status: number;
    ok: boolean;
    json: () => Promise<unknown>;
    /** Binary bodies (robot message files). Absent on fakes that only ever answer JSON. */
    arrayBuffer?: () => Promise<ArrayBuffer>;
    body?: { getReader?: () => { read: () => Promise<{ done: boolean; value?: Uint8Array }>; cancel?: () => Promise<unknown> } } | null;
    headers?: { get: (name: string) => string | null };
}>;

export type DingtalkCredentials = { appKey: string; appSecret: string; corpId: string };

export type DingtalkUserIdentity = { unionId: string; corpId: string | null; nick?: string | null };
export type MemberLookup =
    | { kind: 'active'; userId: string; unionId: string | null; name?: string | null; deptIds?: string[] }
    | { kind: 'gone' }
    | { kind: 'unknown' };
/** Department answers are tri-state too: `unknown` never changes anything that is already stored. */
export type DepartmentLookup =
    | { kind: 'found'; deptId: string; name: string; parentId: string | null }
    | { kind: 'not_found' }
    | { kind: 'unknown' };
export type DepartmentParentsLookup =
    | { kind: 'found'; parentIds: string[] }
    | { kind: 'not_found' }
    | { kind: 'unknown' };
export type SubDepartmentsLookup =
    | { kind: 'found'; departments: Array<{ deptId: string; name: string; parentId: string | null }> }
    | { kind: 'not_found' }
    | { kind: 'unknown' };
/** errcode documented for "部门不存在". */
export const DINGTALK_ERRCODE_DEPT_NOT_FOUND = 60003;
export const DINGTALK_ROOT_DEPT_ID = '1';
export const DINGTALK_DEPT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const DEPT_NAME_MAX = 128;
const MAX_DEPT_IDS = 64;

/** DingTalk department ids arrive as numbers; they are kept as strings everywhere on our side. */
export function normalizeDingtalkDeptId(value: unknown): string | null {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
    if (typeof value === 'string' && DINGTALK_DEPT_ID_RE.test(value)) return value;
    return null;
}

export function normalizeDingtalkDeptIdList(value: unknown): string[] | null {
    if (!Array.isArray(value)) return null;
    const out: string[] = [];
    for (const item of value) {
        const id = normalizeDingtalkDeptId(item);
        if (id && !out.includes(id)) out.push(id);
        if (out.length >= MAX_DEPT_IDS) break;
    }
    return out;
}

/** Bounded department name: same cleaning as display names, at most 128 characters. */
export function sanitizeDingtalkDeptName(value: unknown): string | null {
    if (typeof value !== 'string' || value.length === 0 || value.length > 1024) return null;
    const cleaned = value
        .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!cleaned) return null;
    const chars = Array.from(cleaned);
    return chars.length > DEPT_NAME_MAX ? chars.slice(0, DEPT_NAME_MAX).join('').trim() : cleaned;
}

/** One cache per sync run: every department and parent list is asked for at most once. */
export type DepartmentSyncCache = {
    departments: Map<string, Promise<DepartmentLookup>>;
    parents: Map<string, Promise<DepartmentParentsLookup>>;
};
export const createDepartmentSyncCache = (): DepartmentSyncCache => ({ departments: new Map(), parents: new Map() });

export type UnionLookup =
    | { kind: 'found'; userId: string }
    | { kind: 'not_found' }
    | { kind: 'unknown' };

export class DingtalkUpstreamError extends Error {
    constructor(readonly kind: 'network' | 'timeout' | 'http' | 'invalid_response' | 'rejected') {
        super(`DingTalk request failed (${kind})`);
        this.name = 'DingtalkUpstreamError';
    }
}

export type DingtalkClient = ReturnType<typeof createDingtalkClient>;

export function buildAuthorizeUrl(input: { appKey: string; corpId: string; redirectUri: string; state: string }): string {
    const url = new URL(DINGTALK_AUTHORIZE_URL);
    url.searchParams.set('redirect_uri', input.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', input.appKey);
    // `openid corpid` makes the user-token response carry the organisation the user chose.
    url.searchParams.set('scope', 'openid corpid');
    url.searchParams.set('state', input.state);
    url.searchParams.set('prompt', 'consent');
    // Pre-selects our organisation; the returned corpId is still verified server-side.
    url.searchParams.set('corpId', input.corpId);
    return url.toString();
}

const isNonEmptyString = (value: unknown, max = 256): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= max;

export const DISPLAY_NAME_MAX = 64;

/**
 * Bounded, display-only name from DingTalk (nick / name): control and bidi-override characters
 * stripped, whitespace collapsed, at most 64 characters. Anything else yields null.
 */
export function sanitizeDingtalkDisplayName(value: unknown): string | null {
    if (typeof value !== 'string' || value.length === 0 || value.length > 1024) return null;
    const cleaned = value
        .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!cleaned) return null;
    const chars = Array.from(cleaned);
    return chars.length > DISPLAY_NAME_MAX ? chars.slice(0, DISPLAY_NAME_MAX).join('').trim() : cleaned;
}

export function createDingtalkClient(options: {
    credentials: DingtalkCredentials;
    fetch: FetchLike;
    timeoutMs?: number;
    now?: () => number;
}) {
    const timeoutMs = options.timeoutMs ?? 8_000;
    const now = options.now ?? Date.now;
    let appToken: { value: string; expiresAt: number } | null = null;
    let appTokenInflight: Promise<string> | null = null;

    async function request(url: string, init: { method: string; headers?: Record<string, string>; body?: unknown }): Promise<{ status: number; body: unknown }> {
        let response;
        try {
            response = await options.fetch(url, {
                method: init.method,
                headers: { Accept: 'application/json', ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
                ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
                signal: AbortSignal.timeout(timeoutMs),
                // DingTalk never redirects API calls: following one could carry the token elsewhere.
                redirect: 'error',
            });
        } catch (error) {
            const name = (error as { name?: string } | null)?.name;
            throw new DingtalkUpstreamError(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network');
        }
        let body: unknown = null;
        try {
            body = await response.json();
        } catch {
            body = null;
        }
        return { status: response.status, body };
    }

    /** POST /v1.0/oauth2/accessToken (enterprise internal app token), cached until 5 minutes before expiry. */
    async function getAppToken(): Promise<string> {
        if (appToken && appToken.expiresAt > now()) return appToken.value;
        if (appTokenInflight) return appTokenInflight;
        appTokenInflight = (async () => {
            const { status, body } = await request(`${DINGTALK_API_BASE}/v1.0/oauth2/accessToken`, {
                method: 'POST',
                body: { appKey: options.credentials.appKey, appSecret: options.credentials.appSecret },
            });
            if (status !== 200) throw new DingtalkUpstreamError(status === 400 || status === 401 || status === 403 ? 'rejected' : 'http');
            const record = body as { accessToken?: unknown; expireIn?: unknown } | null;
            if (!isNonEmptyString(record?.accessToken, 1024)) throw new DingtalkUpstreamError('invalid_response');
            const expireIn = typeof record!.expireIn === 'number' && record!.expireIn > 0 ? record!.expireIn : 7200;
            appToken = { value: record!.accessToken, expiresAt: now() + Math.max(60, expireIn - 300) * 1000 };
            return appToken.value;
        })();
        try {
            return await appTokenInflight;
        } finally {
            appTokenInflight = null;
        }
    }

    /** Old-style oapi endpoints answer HTTP 200 with errcode; anything else is ambiguous. */
    async function oapiRaw(path: string, payload: Record<string, string | number>): Promise<{ errcode: number | null; result: unknown } | null> {
        let token: string;
        try {
            token = await getAppToken();
        } catch {
            return null;
        }
        let res;
        try {
            res = await request(`${DINGTALK_OAPI_BASE}${path}?access_token=${encodeURIComponent(token)}`, { method: 'POST', body: payload });
        } catch {
            return null;
        }
        if (res.status !== 200 || !res.body || typeof res.body !== 'object') return null;
        const record = res.body as { errcode?: unknown; result?: unknown };
        const errcode = typeof record.errcode === 'number' ? record.errcode
            : typeof record.errcode === 'string' && /^-?\d+$/.test(record.errcode) ? Number(record.errcode) : null;
        if (errcode === 40014 || errcode === 42001) appToken = null; // token invalid/expired: refresh next time
        return { errcode, result: record.result };
    }

    async function oapi(path: string, payload: Record<string, string | number>): Promise<{ errcode: number | null; result: Record<string, unknown> | null } | null> {
        const raw = await oapiRaw(path, payload);
        if (!raw) return null;
        const result = raw.result && typeof raw.result === 'object' && !Array.isArray(raw.result)
            ? raw.result as Record<string, unknown>
            : null;
        return { errcode: raw.errcode, result };
    }

    /** DingTalk documents `dept_id` as a number; ids that are not numeric are passed through as they are. */
    const deptWireId = (deptId: string): string | number => (/^[1-9]\d{0,15}$/.test(deptId) ? Number(deptId) : deptId);

    return {
        /** Cached enterprise internal app token (server-side callers only; never log or return it to clients). */
        getAppToken,
        /** POST /v1.0/oauth2/userAccessToken then GET /v1.0/contact/users/me. */
        async identify(authCode: string): Promise<DingtalkUserIdentity> {
            const tokenRes = await request(`${DINGTALK_API_BASE}/v1.0/oauth2/userAccessToken`, {
                method: 'POST',
                body: {
                    clientId: options.credentials.appKey,
                    clientSecret: options.credentials.appSecret,
                    code: authCode,
                    grantType: 'authorization_code',
                },
            });
            if (tokenRes.status !== 200) throw new DingtalkUpstreamError(tokenRes.status >= 400 && tokenRes.status < 500 ? 'rejected' : 'http');
            const tokenBody = tokenRes.body as { accessToken?: unknown; corpId?: unknown } | null;
            if (!isNonEmptyString(tokenBody?.accessToken, 1024)) throw new DingtalkUpstreamError('invalid_response');
            const userToken = tokenBody!.accessToken;
            const corpId = isNonEmptyString(tokenBody!.corpId, 64) ? tokenBody!.corpId : null;
            const meRes = await request(`${DINGTALK_API_BASE}/v1.0/contact/users/me`, {
                method: 'GET',
                headers: { 'x-acs-dingtalk-access-token': userToken },
            });
            if (meRes.status !== 200) throw new DingtalkUpstreamError(meRes.status >= 400 && meRes.status < 500 ? 'rejected' : 'http');
            const me = meRes.body as { unionId?: unknown; nick?: unknown } | null;
            if (!isNonEmptyString(me?.unionId, 128)) throw new DingtalkUpstreamError('invalid_response');
            const nick = sanitizeDingtalkDisplayName(me!.nick);
            return { unionId: me!.unionId, corpId, ...(nick ? { nick } : {}) };
        },
        /** POST /topapi/user/getbyunionid. */
        async userIdByUnionId(unionId: string): Promise<UnionLookup> {
            const res = await oapi('/topapi/user/getbyunionid', { unionid: unionId });
            if (!res) return { kind: 'unknown' };
            if (res.errcode === DINGTALK_ERRCODE_USER_NOT_FOUND) return { kind: 'not_found' };
            if (res.errcode !== 0 || !isNonEmptyString(res.result?.userid, 128)) return { kind: 'unknown' };
            return { kind: 'found', userId: res.result!.userid as string };
        },
        /** POST /topapi/v2/user/get. Only errcode 60121 means the member is gone. */
        async memberStatus(userId: string, expectedUnionId?: string): Promise<MemberLookup> {
            const res = await oapi('/topapi/v2/user/get', { userid: userId, language: 'zh_CN' });
            if (!res) return { kind: 'unknown' };
            if (res.errcode === DINGTALK_ERRCODE_USER_NOT_FOUND) return { kind: 'gone' };
            if (res.errcode !== 0 || !res.result) return { kind: 'unknown' };
            if (res.result.userid !== userId) return { kind: 'unknown' };
            const unionId = isNonEmptyString(res.result.unionid, 128) ? res.result.unionid : null;
            if (expectedUnionId !== undefined && unionId !== expectedUnionId) return { kind: 'unknown' };
            const name = sanitizeDingtalkDisplayName(res.result.name);
            const deptIds = normalizeDingtalkDeptIdList(res.result.dept_id_list);
            return { kind: 'active', userId, unionId, ...(name ? { name } : {}), ...(deptIds ? { deptIds } : {}) };
        },
        /** POST /topapi/v2/department/get. */
        async getDepartment(deptId: string): Promise<DepartmentLookup> {
            if (!DINGTALK_DEPT_ID_RE.test(deptId)) return { kind: 'unknown' };
            const res = await oapi('/topapi/v2/department/get', { dept_id: deptWireId(deptId), language: 'zh_CN' });
            if (!res) return { kind: 'unknown' };
            if (res.errcode === DINGTALK_ERRCODE_DEPT_NOT_FOUND) return { kind: 'not_found' };
            if (res.errcode !== 0 || !res.result) return { kind: 'unknown' };
            if (normalizeDingtalkDeptId(res.result.dept_id) !== deptId) return { kind: 'unknown' };
            const name = sanitizeDingtalkDeptName(res.result.name);
            if (!name) return { kind: 'unknown' };
            return { kind: 'found', deptId, name, parentId: normalizeDingtalkDeptId(res.result.parent_id) };
        },
        /** POST /topapi/v2/department/listparentbydept: the department itself and every parent up to the root. */
        async listParentDepartments(deptId: string): Promise<DepartmentParentsLookup> {
            if (!DINGTALK_DEPT_ID_RE.test(deptId)) return { kind: 'unknown' };
            const res = await oapi('/topapi/v2/department/listparentbydept', { dept_id: deptWireId(deptId) });
            if (!res) return { kind: 'unknown' };
            if (res.errcode === DINGTALK_ERRCODE_DEPT_NOT_FOUND) return { kind: 'not_found' };
            if (res.errcode !== 0 || !res.result) return { kind: 'unknown' };
            const parentIds = normalizeDingtalkDeptIdList(res.result.parent_id_list);
            return parentIds ? { kind: 'found', parentIds } : { kind: 'unknown' };
        },
        /** POST /topapi/v2/department/listsub: direct child departments of `deptId` (default root `'1'`). */
        async listSubDepartments(deptId: string = DINGTALK_ROOT_DEPT_ID): Promise<SubDepartmentsLookup> {
            if (!DINGTALK_DEPT_ID_RE.test(deptId)) return { kind: 'unknown' };
            const res = await oapiRaw('/topapi/v2/department/listsub', { dept_id: deptWireId(deptId), language: 'zh_CN' });
            if (!res) return { kind: 'unknown' };
            if (res.errcode === DINGTALK_ERRCODE_DEPT_NOT_FOUND) return { kind: 'not_found' };
            if (res.errcode !== 0 || !Array.isArray(res.result)) return { kind: 'unknown' };
            const departments: Array<{ deptId: string; name: string; parentId: string | null }> = [];
            for (const item of res.result) {
                if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
                const recItem = item as Record<string, unknown>;
                const id = normalizeDingtalkDeptId(recItem.dept_id);
                const name = sanitizeDingtalkDeptName(recItem.name);
                if (!id || !name) continue;
                const parentId = normalizeDingtalkDeptId(recItem.parent_id) ?? (deptId === DINGTALK_ROOT_DEPT_ID ? DINGTALK_ROOT_DEPT_ID : deptId);
                departments.push({ deptId: id, name, parentId });
            }
            return { kind: 'found', departments };
        },
    };
}
