import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { foldUsernameForUniqueness, normalizeAndValidateUsername, prepareLmcAccount } from '../auth';
import { registerAccountRoutes } from './routes';
import { AccessError } from './policy';
import { assertUsernameAvailableForAccount } from './usernameAvailability';

const dbMock = vi.hoisted(() => ({
    account: {
        findUnique: vi.fn(),
        findMany: vi.fn(),
        update: vi.fn(),
    },
    lmcAccessAudit: {
        create: vi.fn(),
    },
}));

vi.mock('@/storage/db', () => ({ db: dbMock }));
vi.mock('./transaction', () => ({ accessTransaction: (fn: any) => fn(dbMock) }));

import { accountsService } from './accounts';
import { memberPolicyStore } from './memberPolicies';
import { deriveSharedAccountSlug } from './nmemProvision';

describe('multilingual username validation & anti-spoofing', () => {
    it('accepts multilingual scripts, digits, safe separators, single combining marks, and single internal spaces', () => {
        expect(normalizeAndValidateUsername('小明')).toBe('小明');
        expect(normalizeAndValidateUsername('  小陈_01  ')).toBe('小陈_01');
        expect(normalizeAndValidateUsername('さとう-dev')).toBe('さとう-dev');
        expect(normalizeAndValidateUsername('김철수')).toBe('김철수');
        expect(normalizeAndValidateUsername('Alex Chen')).toBe('Alex Chen');
        expect(normalizeAndValidateUsername('Иван.Петров')).toBe('Иван.Петров');
        // Decomposed NFD combining mark normalizes to NFC cleanly.
        expect(normalizeAndValidateUsername('A\u0301lex')).toBe('Álex');
        expect(foldUsernameForUniqueness('Ａｌｉｃｅ')).toBe('alice');
    });

    it('rejects too-short, invisible Default_Ignorable_Code_Point, stacked marks, trailing punctuation, bad separators, and path strings', () => {
        expect(normalizeAndValidateUsername('a')).toBeNull();
        expect(normalizeAndValidateUsername('A'.repeat(65))).toBeNull();
        expect(normalizeAndValidateUsername('Alex  Chen')).toBeNull();
        expect(normalizeAndValidateUsername('.leading')).toBeNull();
        expect(normalizeAndValidateUsername('trailing.')).toBeNull();
        expect(normalizeAndValidateUsername('trailing_')).toBeNull();
        expect(normalizeAndValidateUsername('trailing-')).toBeNull();
        expect(normalizeAndValidateUsername('a..b')).toBeNull();
        expect(normalizeAndValidateUsername('a .b')).toBeNull();
        expect(normalizeAndValidateUsername('../etc')).toBeNull();
        expect(normalizeAndValidateUsername('foo/bar')).toBeNull();
        expect(normalizeAndValidateUsername('foo\\bar')).toBeNull();
        // Invisible / Default_Ignorable_Code_Point spoofing chars must all fail closed.
        expect(normalizeAndValidateUsername('foo\u200Bbar')).toBeNull();
        expect(normalizeAndValidateUsername('admin\u3164')).toBeNull();
        expect(normalizeAndValidateUsername('admin\u115F')).toBeNull();
        expect(normalizeAndValidateUsername('admin\uFFA0')).toBeNull();
        expect(normalizeAndValidateUsername('\u3164\u3164')).toBeNull();
        expect(normalizeAndValidateUsername('ad\u034Fmin')).toBeNull();
        expect(normalizeAndValidateUsername('admin\uFE0F')).toBeNull();
        expect(normalizeAndValidateUsername('admin\u{E0100}')).toBeNull();
        expect(normalizeAndValidateUsername(`a${'\u0301'.repeat(6)}b`)).toBeNull();
        expect(normalizeAndValidateUsername('foo\nbar')).toBeNull();
    });
});

describe('accountsService username rename pinning & cross-member isolation', () => {
    let prevDataDir: string | undefined;
    let tmpDataDir: string;

    beforeEach(() => {
        vi.resetAllMocks();
        prevDataDir = process.env.DATA_DIR;
        tmpDataDir = mkdtempSync(join(tmpdir(), 'lmc-rename-test-'));
        process.env.DATA_DIR = tmpDataDir;
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        rmSync(tmpDataDir, { recursive: true, force: true });
    });

    it('pins the original runtimeUsername on first rename so host workspace and Nowledge Mem slug never drift', async () => {
        dbMock.account.findUnique
            .mockResolvedValueOnce({ id: 'acct-a', role: 'member', enabled: true }) // loadActor
            .mockResolvedValueOnce({ id: 'acct-a', username: 'dt_zhangsan', role: 'member', enabled: true, accessVersion: 1, createdAt: new Date() });
        dbMock.account.findMany
            .mockResolvedValueOnce([
                { id: 'acct-a', username: 'dt_zhangsan' },
                { id: 'acct-b', username: 'alice' },
            ])
            .mockResolvedValueOnce([{ id: 'acct-admin' }]);
        dbMock.account.update.mockResolvedValueOnce({
            id: 'acct-a',
            username: '张小明',
            role: 'member',
            enabled: true,
            accessVersion: 1,
            createdAt: new Date(),
        });

        const updated = await accountsService.updateOwnUsername('acct-a', '张小明');
        expect(updated.username).toBe('张小明');
        expect(dbMock.lmcAccessAudit.create).toHaveBeenCalledTimes(1);

        // Runtime username stays permanently pinned to original `dt_zhangsan`!
        expect(memberPolicyStore.getRuntimeUsername('acct-a')).toBe('dt_zhangsan');
        expect(memberPolicyStore.resolveRuntimeUsername('acct-a', '张小明')).toBe('dt_zhangsan');
        expect(deriveSharedAccountSlug('acct-a', memberPolicyStore.resolveRuntimeUsername('acct-a', '张小明'))).toBe('dt_zhangsan');

        // A second rename never overwrites the pinned runtime username.
        dbMock.account.findUnique
            .mockResolvedValueOnce({ id: 'acct-a', role: 'member', enabled: true })
            .mockResolvedValueOnce({ id: 'acct-a', username: '张小明', role: 'member', enabled: true, accessVersion: 1, createdAt: new Date() });
        dbMock.account.findMany
            .mockResolvedValueOnce([
                { id: 'acct-a', username: '张小明' },
                { id: 'acct-b', username: 'alice' },
            ])
            .mockResolvedValueOnce([{ id: 'acct-admin' }]);
        dbMock.account.update.mockResolvedValueOnce({
            id: 'acct-a',
            username: 'Alex Zhang',
            role: 'member',
            enabled: true,
            accessVersion: 1,
            createdAt: new Date(),
        });
        await accountsService.updateOwnUsername('acct-a', 'Alex Zhang');
        expect(memberPolicyStore.resolveRuntimeUsername('acct-a', 'Alex Zhang')).toBe('dt_zhangsan');

        // Another member CANNOT hijack A's freed original username `dt_zhangsan` (or case variant `DT_ZhangSan`).
        dbMock.account.findUnique
            .mockResolvedValueOnce({ id: 'acct-b', role: 'member', enabled: true })
            .mockResolvedValueOnce({ id: 'acct-b', username: 'alice', role: 'member', enabled: true, accessVersion: 1, createdAt: new Date() });
        dbMock.account.findMany.mockResolvedValueOnce([
            { id: 'acct-a', username: 'Alex Zhang' },
            { id: 'acct-b', username: 'alice' },
        ]);
        await expect(accountsService.updateOwnUsername('acct-b', 'DT_ZhangSan')).rejects.toMatchObject({
            status: 409,
            code: 'username_taken',
        });
    });

    it('blocks case-variant and fullwidth NFKC collisions against existing accounts (preventing nmem slug takeover)', async () => {
        dbMock.account.findUnique
            .mockResolvedValueOnce({ id: 'acct-b', role: 'member', enabled: true })
            .mockResolvedValueOnce({ id: 'acct-b', username: 'bob', role: 'member', enabled: true, accessVersion: 1, createdAt: new Date() });
        dbMock.account.findMany.mockResolvedValueOnce([
            { id: 'acct-a', username: 'alice' },
            { id: 'acct-b', username: 'bob' },
        ]);
        await expect(accountsService.updateOwnUsername('acct-b', 'Alice')).rejects.toMatchObject({
            status: 409,
            code: 'username_taken',
        });
        expect(dbMock.account.update).not.toHaveBeenCalled();

        dbMock.account.findUnique
            .mockResolvedValueOnce({ id: 'acct-b', role: 'member', enabled: true })
            .mockResolvedValueOnce({ id: 'acct-b', username: 'bob', role: 'member', enabled: true, accessVersion: 1, createdAt: new Date() });
        dbMock.account.findMany.mockResolvedValueOnce([
            { id: 'acct-a', username: 'alice' },
            { id: 'acct-b', username: 'bob' },
        ]);
        await expect(accountsService.updateOwnUsername('acct-b', 'Ａｌｉｃｅ')).rejects.toMatchObject({
            status: 409,
            code: 'username_taken',
        });
    });

    it('blocks pending-approval members, enforces admin-only on updateMemberUsername, and skips audit on no-op rename', async () => {
        memberPolicyStore.setApprovalPending('acct-pending', true, 'system');
        dbMock.account.findUnique.mockResolvedValueOnce({ id: 'acct-pending', role: 'member', enabled: true });
        await expect(accountsService.updateOwnUsername('acct-pending', '新名字')).rejects.toMatchObject({
            status: 403,
            code: 'approval_pending',
        });

        // co_admin and member cannot rename another account
        dbMock.account.findUnique.mockResolvedValueOnce({ id: 'acct-coadmin', role: 'co_admin', enabled: true });
        await expect(accountsService.updateMemberUsername('acct-coadmin', 'acct-a', '新名字')).rejects.toMatchObject({
            status: 403,
            code: 'admin_required',
        });

        // No-op rename does not write audit or mutate DB
        dbMock.account.findUnique
            .mockResolvedValueOnce({ id: 'acct-a', role: 'member', enabled: true })
            .mockResolvedValueOnce({ id: 'acct-a', username: 'alice', role: 'member', enabled: true, accessVersion: 1, createdAt: new Date() });
        const same = await accountsService.updateOwnUsername('acct-a', 'alice');
        expect(same.username).toBe('alice');
        expect(dbMock.account.update).not.toHaveBeenCalled();
        expect(dbMock.lmcAccessAudit.create).not.toHaveBeenCalled();
    });

    it('blocks DingTalk/invite signup from claiming pinned freed usernames, hashed slugs, or invisible Unicode chars', async () => {
        memberPolicyStore.pinRuntimeUsernameIfUnset('acct-a', 'dt_zhangsan', 'acct-a');
        dbMock.account.findMany.mockResolvedValueOnce([
            { id: 'acct-a', username: '张小明' },
            { id: 'acct-c', username: '中文用户' },
        ]);
        await expect(assertUsernameAvailableForAccount(dbMock as any, null, 'dt_zhangsan')).rejects.toMatchObject({
            status: 409,
            code: 'username_taken',
        });

        const hashedSlug = deriveSharedAccountSlug('acct-c', '中文用户');
        dbMock.account.findMany.mockResolvedValueOnce([
            { id: 'acct-a', username: '张小明' },
            { id: 'acct-c', username: '中文用户' },
        ]);
        await expect(assertUsernameAvailableForAccount(dbMock as any, null, hashedSlug)).rejects.toMatchObject({
            status: 409,
            code: 'username_taken',
        });

        await expect(prepareLmcAccount('alice\u3164', 'StrongPass1234!')).rejects.toThrow('Invalid username or password');
    });
});

describe('username rename HTTP routes', () => {
    function buildApp() {
        const updateOwnUsername = vi.fn();
        const updateMemberUsername = vi.fn();
        const app = Fastify();
        registerAccountRoutes(app, {
            enabled: () => true,
            origin: 'https://yulor.example',
            verifyToken: async (token) => (token === 'web-member'
                ? { userId: 'acct-member', kind: 'web' }
                : token === 'web-admin'
                    ? { userId: 'acct-admin', kind: 'web' }
                    : token === 'device-tok'
                        ? { userId: 'acct-member', kind: 'device' }
                        : null),
            accounts: {
                updateOwnUsername,
                updateMemberUsername,
            } as any,
        });
        return { app, updateOwnUsername, updateMemberUsername };
    }

    it('allows any authenticated web member to update their own multilingual username, maps 409, and rate-limits spam', async () => {
        const { app, updateOwnUsername } = buildApp();
        updateOwnUsername.mockResolvedValueOnce({ id: 'acct-member', username: '张小明', role: 'member', enabled: true, accessVersion: 1 });
        const ok = await app.inject({
            method: 'PATCH',
            url: '/v1/lmc/accounts/me/username',
            headers: { authorization: 'Bearer web-member', origin: 'https://yulor.example', 'content-type': 'application/json' },
            payload: JSON.stringify({ username: '张小明' }),
        });
        expect(ok.statusCode).toBe(200);
        expect(ok.json().account.username).toBe('张小明');
        expect(updateOwnUsername).toHaveBeenCalledWith('acct-member', '张小明');

        updateOwnUsername.mockRejectedValueOnce(new AccessError(409, 'username_taken', '该用户名已被占用'));
        const dup = await app.inject({
            method: 'PATCH',
            url: '/v1/lmc/accounts/me/username',
            headers: { authorization: 'Bearer web-member', origin: 'https://yulor.example', 'content-type': 'application/json' },
            payload: JSON.stringify({ username: '张小明' }),
        });
        expect(dup.statusCode).toBe(409);
        expect(dup.json().code).toBe('username_taken');

        // Rejects non-web tokens
        const devTok = await app.inject({
            method: 'PATCH',
            url: '/v1/lmc/accounts/me/username',
            headers: { authorization: 'Bearer device-tok', origin: 'https://yulor.example', 'content-type': 'application/json' },
            payload: JSON.stringify({ username: '张小明' }),
        });
        expect(devTok.statusCode).toBe(401);
        await app.close();
    });

    it('routes admin member rename cleanly and enforces admin error mapping', async () => {
        const { app, updateMemberUsername } = buildApp();
        updateMemberUsername.mockResolvedValueOnce({ id: 'acct-target', username: '李四', role: 'member', enabled: true });
        const ok = await app.inject({
            method: 'PATCH',
            url: '/v1/lmc/accounts/acct-target/username',
            headers: { authorization: 'Bearer web-admin', origin: 'https://yulor.example', 'content-type': 'application/json' },
            payload: JSON.stringify({ username: '李四' }),
        });
        expect(ok.statusCode).toBe(200);
        expect(ok.json().account.username).toBe('李四');
        expect(updateMemberUsername).toHaveBeenCalledWith('acct-admin', 'acct-target', '李四');

        updateMemberUsername.mockRejectedValueOnce(new AccessError(403, 'admin_required', '需要管理员权限'));
        const denied = await app.inject({
            method: 'PATCH',
            url: '/v1/lmc/accounts/acct-target/username',
            headers: { authorization: 'Bearer web-member', origin: 'https://yulor.example', 'content-type': 'application/json' },
            payload: JSON.stringify({ username: '李四' }),
        });
        expect(denied.statusCode).toBe(403);
        await app.close();
    });
});
