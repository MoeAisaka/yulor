import { describe, it, expect, vi, afterEach } from 'vitest';
import { db } from '@/storage/db';
import { lmcAuth } from '../auth';
import { allowsRuntimeHttp, allowsRuntimePacket, botScopeFromSessionMetadata, parseRuntimeScope, quickAskScopeFromSessionMetadata, shouldSyncPortableSshForRun, shouldSyncPortableSshForSessionMetadata } from './runtimeScope';
import { assertBotScopeNotMutated } from '@/app/api/socket/sessionUpdateHandler';

describe('scoped runtime socket boundary', () => {
    const scope = { sessionId: 'session-one', machineId: 'machine-one' };
    afterEach(() => {
        vi.restoreAllMocks();
    });
    it('only registers methods and writes in its own session', () => {
        expect(allowsRuntimePacket(scope, ['rpc-register', { method: 'session-one:permission' }])).toBe(true);
        expect(allowsRuntimePacket(scope, ['rpc-register', { method: 'machine-one:bash' }])).toBe(false);
        expect(allowsRuntimePacket(scope, ['message', { sid: 'session-other', message: 'payload' }])).toBe(false);
        expect(allowsRuntimePacket(scope, ['update-state', { sid: 'session-one' }])).toBe(true);
        expect(allowsRuntimePacket(scope, ['rpc-call', { method: 'session-other:abort' }])).toBe(false);
        expect(allowsRuntimePacket(scope, ['machine-alive', { machineId: 'machine-one' }])).toBe(false);
    });
    it('rejects path-shaped scope identifiers', () => {
        expect(parseRuntimeScope({ ...scope, sessionId: '../sessions' })).toBeNull();
        expect(parseRuntimeScope(scope)).toEqual(scope);
    });
    it('allows own marketplace, same-host worker spawn/SSH, and session-bound agent mail while denying cross-session/admin routes', async () => {
        // Own-account marketplace (non-admin)
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/marketplace')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/marketplace/revisions')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'PUT', '/v1/lmc/marketplace/items/github/subscription')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/marketplace/items/github/probe')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/marketplace/custom')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/marketplace/workflows/daily-recap/render')).toBe(true);
        // Shared-capability usage counting and the read-only leaderboard; sharing/likes/review stay browser-only.
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/marketplace/items/community-abc123/invoke')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/leaderboard')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/leaderboard/cheer', { targetAccountId: 'acct_bob' })).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'PUT', '/v1/lmc/leaderboard/knowledge-snapshot')).toBe(false);
        // Browsing folders on the personal computer is a browser action; a session never does it.
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/machines/machine-one/ssh/my-pc/companion/list-dir', { path: '/' })).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/marketplace/custom/item-1/share')).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/marketplace/community/community-abc123/like')).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/marketplace/admin/community/community-abc123/review')).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/marketplace/admin/members')).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'PUT', '/v1/lmc/marketplace/admin/items/github/policy')).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'PUT', '/v1/lmc/accounts/acct_1/marketplace-managed/items/yulor-desktop')).toBe(false);

        // Same-host worker spawn & LAN SSH
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/shared-machines')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/machines/machine-one/runs', { hubSessionId: 'session-one' })).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/machines/machine-one/runs', { hubSessionId: 'session-other' })).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/machines/machine-two/runs', { hubSessionId: 'session-one' })).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/orchestration/spawn-worker', { hubSessionId: 'session-one', machine: 'machine-two' })).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/orchestration/spawn-worker', { hubSessionId: 'session-other', machine: 'machine-two' })).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/orchestration/spawn-worker', { machine: 'machine-two' })).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/machines/roles')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/ssh/profile')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'PUT', '/v1/lmc/machines/machine-one/role')).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/machines/machine-one/ssh')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/machines/machine-one/ssh/test')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'DELETE', '/v1/lmc/machines/machine-one/ssh/my-pc')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/machines/machine-one/ssh/99com-pc/companion/install')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/machines/machine-one/ssh/99com-pc/companion/status')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'DELETE', '/v1/lmc/machines/machine-one/ssh/99com-pc/companion')).toBe(true);
        // Member PC security policy updates & audit log reads are strictly off-limits to AI session tokens
        expect(await allowsRuntimeHttp(scope, 'PUT', '/v1/lmc/machines/machine-one/ssh/99com-pc/companion/policy')).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/machines/machine-one/ssh/99com-pc/companion/audit')).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/machines/machine-two/ssh/99com-pc/companion/install')).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/machines/machine-two/ssh/99com-pc/companion/status')).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'DELETE', '/v1/lmc/machines/machine-two/ssh/99com-pc/companion')).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/machines/machine-one/ssh/../other/companion/install')).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/machines/machine-two/ssh')).toBe(false);

        // Session-bound agent mail & own push notifications
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/agent/channel-key')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/agent/directory')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'PUT', '/v1/lmc/agent/directory', { sessionId: 'session-one' })).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'PUT', '/v1/lmc/agent/directory', { sessionId: 'session-other' })).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/agent/mail', { fromSessionId: 'session-one', toSessionId: 'session-other' })).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/agent/mail', { fromSessionId: 'session-other', toSessionId: 'session-one' })).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/agent/mail', undefined, new URLSearchParams('sessionId=session-one'))).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/agent/mail', undefined, new URLSearchParams('sessionId=session-other'))).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/agent/mail/ack', { sessionId: 'session-one' })).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/lmc/agent/mail/ack', { sessionId: 'session-other' })).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/sessions/session-one/push-event')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/sessions/session-other/push-event')).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/sessions/session-one/archive')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/sessions/session-other/archive')).toBe(false);

        // Whitelisted own-account KV keys, aggregate usage query, and own runtime published-files metadata
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/kv/lmc%3Aroutines%3Av1')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/kv/lmc%3Areview-queue%3Av1')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/kv/lmc%3Aquota-snapshot%3Av1')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/kv/arbitrary-secret-key')).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/kv', { mutations: [{ key: 'lmc:routines:v1', value: 'e30=', version: -1 }] })).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/kv', { mutations: [{ key: 'lmc:review-queue:v1', value: 'e30=', version: -1 }] })).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/kv', { mutations: [{ key: 'lmc:quota-snapshot:v1', value: 'e30=', version: -1 }] })).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/kv', { mutations: [{ key: 'arbitrary-key', value: 'e30=', version: -1 }] })).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v1/usage/query', { groupBy: 'day' })).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/runtime/session-one/published-files')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/runtime/session-other/published-files')).toBe(false);

        // Existing default-deny guarantees remain intact
        for (const denied of ['/v1/sessions', '/v1/machines', '/v1/files', '/v1/lmc/accounts/me', '/v1/sessions/session-other']) {
            expect(await allowsRuntimeHttp(scope, 'GET', denied)).toBe(false);
        }
    });

    it('allows read-only GET /v3/sessions/:other/messages strictly for same-account sessions while denying cross-account reads and writes', async () => {
        const findUnique = vi.spyOn(db.session, 'findUnique').mockImplementation((async (args: any) => {
            const id = args?.where?.id;
            if (id === 'session-same-owner') return { accountId: 'acct-member-a' } as any;
            if (id === 'session-foreign') return { accountId: 'acct-owner' } as any;
            return null;
        }) as any);

        // Own session read & write stay allowed without hitting DB
        expect(await allowsRuntimeHttp(scope, 'GET', '/v3/sessions/session-one/messages', undefined, undefined, 'acct-member-a')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v3/sessions/session-one/messages', undefined, undefined, 'acct-member-a')).toBe(true);
        expect(findUnique).not.toHaveBeenCalled();

        // Same-account other session: read-only GET allowed (both /v3 messages and cross-host /transcript), POST denied
        expect(await allowsRuntimeHttp(scope, 'GET', '/v3/sessions/session-same-owner/messages', undefined, undefined, 'acct-member-a')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/sessions/session-same-owner/transcript', undefined, undefined, 'acct-member-a')).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'POST', '/v3/sessions/session-same-owner/messages', undefined, undefined, 'acct-member-a')).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/sessions/session-same-owner/messages', undefined, undefined, 'acct-member-a')).toBe(false);

        // Cross-account, missing, unauthenticated, and path-traversal targets remain strictly denied
        expect(await allowsRuntimeHttp(scope, 'GET', '/v3/sessions/session-foreign/messages', undefined, undefined, 'acct-member-a')).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/sessions/session-foreign/transcript', undefined, undefined, 'acct-member-a')).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/sessions/session-missing/transcript', undefined, undefined, 'acct-member-a')).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/sessions/session-same-owner/transcript')).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v3/sessions/session-missing/messages', undefined, undefined, 'acct-member-a')).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v3/sessions/session-same-owner/messages')).toBe(false);
        expect(await allowsRuntimeHttp(scope, 'GET', '/v3/sessions/..%2Fsession-same-owner/messages', undefined, undefined, 'acct-member-a')).toBe(false);
    });
});

describe('group-chat robot session isolation', () => {
    const group = { sessionId: 'session-one', machineId: 'machine-one', botMode: 'group' as const };
    const dm = { sessionId: 'session-one', machineId: 'machine-one', botMode: 'dm' as const };
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('parses botMode and falls back to the most restricted mode for an unreadable marker', () => {
        expect(parseRuntimeScope(group)).toEqual(group);
        expect(parseRuntimeScope(dm)?.botMode).toBe('dm');
        expect(parseRuntimeScope({ sessionId: 'session-one', machineId: 'machine-one' })?.botMode).toBeUndefined();
        expect(parseRuntimeScope({ sessionId: 'session-one', machineId: 'machine-one', botMode: 'everything' })?.botMode).toBe('group');
    });

    it('keeps the agent directory closed to a group session with includeInactive=1, and open to single chat (v2.10.51)', async () => {
        const inactive = new URLSearchParams('includeInactive=1');
        expect(await allowsRuntimeHttp(group, 'GET', '/v1/lmc/agent/directory', undefined, inactive, 'acct-member-a')).toBe(false);
        expect(await allowsRuntimeHttp(group, 'GET', '/v1/lmc/agent/directory', undefined, new URLSearchParams(), 'acct-member-a')).toBe(false);
        // An unreadable marker is the most restricted one.
        const unreadable = parseRuntimeScope({ sessionId: 'session-one', machineId: 'machine-one', botMode: 'everything' })!;
        expect(await allowsRuntimeHttp(unreadable, 'GET', '/v1/lmc/agent/directory', undefined, inactive, 'acct-member-a')).toBe(false);
        expect(await allowsRuntimeHttp(dm, 'GET', '/v1/lmc/agent/directory', undefined, inactive, 'acct-member-a')).toBe(true);
        expect(await allowsRuntimeHttp({ sessionId: 'session-one', machineId: 'machine-one' }, 'GET', '/v1/lmc/agent/directory', undefined, inactive, 'acct-member-a')).toBe(true);
    });

    it('denies cross-session transcripts, SSH, KV, personal usage/marketplace, run/worker spawn and agent directory/mail for group sessions only', async () => {
        vi.spyOn(db.session, 'findUnique').mockResolvedValue({ accountId: 'acct-member-a' } as never);
        const denied: Array<[string, string, unknown?]> = [
            ['GET', '/v3/sessions/session-same-owner/messages'],
            ['GET', '/v1/lmc/sessions/session-same-owner/transcript'],
            ['GET', '/v1/lmc/ssh/profile'],
            ['GET', '/v1/lmc/machines/machine-one/ssh'],
            ['POST', '/v1/lmc/machines/machine-one/ssh/test'],
            ['DELETE', '/v1/lmc/machines/machine-one/ssh/my-pc'],
            ['POST', '/v1/lmc/machines/machine-one/ssh/my-pc/companion/install'],
            ['GET', '/v1/kv/lmc%3Aroutines%3Av1'],
            ['POST', '/v1/kv', { mutations: [{ key: 'lmc:routines:v1', value: 'x', version: 1 }] }],
            ['POST', '/v1/usage/query', { groupBy: 'day' }],
            ['GET', '/v1/lmc/marketplace'],
            ['GET', '/v1/lmc/marketplace/prompt-suggestions'],
            ['POST', '/v1/lmc/marketplace/custom'],
            ['PUT', '/v1/lmc/marketplace/items/github/subscription'],
            ['POST', '/v1/lmc/marketplace/items/github/probe'],
            ['PATCH', '/v1/lmc/marketplace/custom/item-1'],
            ['DELETE', '/v1/lmc/marketplace/custom/item-1'],
            ['POST', '/v1/lmc/marketplace/workflows/daily-recap/render'],
            ['POST', '/v1/lmc/marketplace/items/community-abc123/invoke'],
            ['GET', '/v1/lmc/leaderboard'],
            ['POST', '/v1/lmc/orchestration/spawn-worker', { hubSessionId: 'session-one' }],
            ['POST', '/v1/lmc/cluster/runs', { hubSessionId: 'session-one' }],
            ['POST', '/v1/lmc/machines/machine-one/runs', { hubSessionId: 'session-one' }],
            ['GET', '/v1/lmc/agent/channel-key'],
            ['GET', '/v1/lmc/agent/directory'],
            ['PUT', '/v1/lmc/agent/directory', { sessionId: 'session-one' }],
            ['POST', '/v1/lmc/agent/mail', { fromSessionId: 'session-one' }],
            ['POST', '/v1/lmc/agent/mail/ack', { sessionId: 'session-one' }],
        ];
        for (const [method, path, body] of denied) {
            expect(await allowsRuntimeHttp(group, method, path, body, undefined, 'acct-member-a'), `${method} ${path} (group)`).toBe(false);
            // The same request stays allowed for an ordinary session and for a direct-chat robot session.
            expect(await allowsRuntimeHttp(dm, method, path, body, undefined, 'acct-member-a'), `${method} ${path} (dm)`).toBe(true);
        }
        // A group session still works on its own session and reads its own (group-safe) runtime bundle & revisions.
        expect(await allowsRuntimeHttp(group, 'GET', '/v3/sessions/session-one/messages', undefined, undefined, 'acct-member-a')).toBe(true);
        expect(await allowsRuntimeHttp(group, 'POST', '/v3/sessions/session-one/messages', undefined, undefined, 'acct-member-a')).toBe(true);
        expect(await allowsRuntimeHttp(group, 'GET', '/v1/lmc/sessions/session-one/transcript', undefined, undefined, 'acct-member-a')).toBe(true);
        expect(await allowsRuntimeHttp(group, 'GET', '/v1/lmc/marketplace/runtime')).toBe(true);
        expect(await allowsRuntimeHttp(group, 'GET', '/v1/lmc/marketplace/revisions')).toBe(true);
    });

    it('derives the credential scope from the stored robot marker and keeps personal SSH off group runs', () => {
        expect(botScopeFromSessionMetadata({ dingtalkBot: { mode: 'group', conversationId: 'cidGROUP1' } })).toEqual({ botMode: 'group' });
        expect(botScopeFromSessionMetadata({ dingtalkBot: { mode: 'dm', conversationId: 'cidDM1' } })).toEqual({ botMode: 'dm' });
        expect(botScopeFromSessionMetadata({ dingtalkBot: { mode: 'admin' } })).toBeUndefined();
        expect(botScopeFromSessionMetadata({ flavor: 'claude' })).toBeUndefined();
        expect(botScopeFromSessionMetadata(null)).toBeUndefined();
        expect(shouldSyncPortableSshForRun({ mode: 'group', conversationId: 'cidGROUP1' })).toBe(false);
        expect(shouldSyncPortableSshForRun({ mode: 'dm', conversationId: 'cidDM1' })).toBe(true);
        expect(shouldSyncPortableSshForRun(undefined)).toBe(true);
    });

    it('stamps botMode into the session credential and never lets extra scope redirect it', async () => {
        const created: Array<{ extras: Record<string, unknown>; kind: string }> = [];
        const tx = { lmcLogin: { create: async ({ data }: { data: { extras: Record<string, unknown>; kind: string } }) => { created.push(data); } } };
        const token = await lmcAuth.createSessionToken(tx as never, 'acct-member-a', 'session-one', 'machine-one', { botMode: 'group', sessionId: 'session-other', machineId: 'machine-other' });
        expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(created[0].kind).toBe('session');
        expect(created[0].extras).toEqual({ botMode: 'group', sessionId: 'session-one', machineId: 'machine-one' });
        expect(parseRuntimeScope(created[0].extras)).toEqual({ botMode: 'group', sessionId: 'session-one', machineId: 'machine-one' });
        await lmcAuth.createSessionToken(tx as never, 'acct-member-a', 'session-two', 'machine-one');
        expect(created[1].extras).toEqual({ sessionId: 'session-two', machineId: 'machine-one' });
    });

    it('allows non-group sessions to interact with feedback/OAuth/versions/setup-ticket while denying DELETE and blocking group bots completely', async () => {
        const plain = { sessionId: 'session-one', machineId: 'machine-one' };
        expect(await allowsRuntimeHttp(plain, 'GET', '/v1/lmc/feedback')).toBe(true);
        expect(await allowsRuntimeHttp(plain, 'GET', '/v1/lmc/feedback/summary')).toBe(true);
        expect(await allowsRuntimeHttp(plain, 'GET', '/v1/lmc/feedback/attachments/abcdef1234567890.png')).toBe(true);
        expect(await allowsRuntimeHttp(plain, 'POST', '/v1/lmc/feedback')).toBe(true);
        expect(await allowsRuntimeHttp(plain, 'POST', '/v1/lmc/feedback/fb-1/vote')).toBe(true);
        expect(await allowsRuntimeHttp(plain, 'POST', '/v1/lmc/feedback/fb-1/comments')).toBe(true);
        expect(await allowsRuntimeHttp(plain, 'PATCH', '/v1/lmc/feedback/fb-1/triage')).toBe(true);
        expect(await allowsRuntimeHttp(plain, 'DELETE', '/v1/lmc/feedback/fb-1')).toBe(false);
        expect(await allowsRuntimeHttp(plain, 'GET', '/v1/lmc/feedback/attachments/../secret.png')).toBe(false);
        expect(await allowsRuntimeHttp(plain, 'POST', '/v1/lmc/ssh/setup-ticket')).toBe(true);
        expect(await allowsRuntimeHttp(plain, 'GET', '/v1/lmc/marketplace/items/my-mcp/oauth/status')).toBe(true);
        expect(await allowsRuntimeHttp(plain, 'POST', '/v1/lmc/marketplace/items/my-mcp/oauth/start')).toBe(true);
        expect(await allowsRuntimeHttp(plain, 'POST', '/v1/lmc/marketplace/items/my-mcp/oauth/complete')).toBe(true);
        expect(await allowsRuntimeHttp(plain, 'DELETE', '/v1/lmc/marketplace/items/my-mcp/oauth')).toBe(true);
        expect(await allowsRuntimeHttp(plain, 'GET', '/v1/lmc/marketplace/custom/my-skill/versions')).toBe(true);
        expect(await allowsRuntimeHttp(plain, 'POST', '/v1/lmc/marketplace/custom/my-skill/rollback')).toBe(true);
        expect(await allowsRuntimeHttp(dm, 'GET', '/v1/lmc/feedback')).toBe(true);
        expect(await allowsRuntimeHttp(dm, 'GET', '/v1/lmc/feedback/summary')).toBe(true);
        expect(await allowsRuntimeHttp(group, 'GET', '/v1/lmc/feedback')).toBe(false);
        expect(await allowsRuntimeHttp(group, 'POST', '/v1/lmc/feedback')).toBe(false);
        expect(await allowsRuntimeHttp(group, 'POST', '/v1/lmc/ssh/setup-ticket')).toBe(false);
        expect(await allowsRuntimeHttp(group, 'POST', '/v1/lmc/marketplace/items/my-mcp/oauth/start')).toBe(false);
        expect(await allowsRuntimeHttp(group, 'POST', '/v1/lmc/marketplace/items/my-mcp/oauth/complete')).toBe(false);
        expect(await allowsRuntimeHttp(group, 'GET', '/v1/lmc/feedback/summary')).toBe(false);
        expect(await allowsRuntimeHttp(group, 'GET', '/v1/lmc/feedback/attachments/abcdef1234567890.png')).toBe(false);
        expect(await allowsRuntimeHttp(dm, 'POST', '/v1/lmc/leaderboard/cheer', { targetAccountId: 'acct_bob' })).toBe(false);
        expect(await allowsRuntimeHttp(group, 'POST', '/v1/lmc/leaderboard/cheer', { targetAccountId: 'acct_bob' })).toBe(false);
    });

    it('enforces strict allowlist and immutability for Reading Room quick-ask sessions', async () => {
        expect(quickAskScopeFromSessionMetadata({ loungeQuickAsk: { mode: 'quick_ask' } })).toEqual({ quickAsk: true });
        expect(quickAskScopeFromSessionMetadata({ loungeQuickAsk: { mode: 'other' } })).toBeUndefined();
        expect(shouldSyncPortableSshForRun(undefined, { mode: 'quick_ask' })).toBe(false);
        expect(shouldSyncPortableSshForSessionMetadata({ loungeQuickAsk: { mode: 'quick_ask' } })).toBe(false);
        expect(shouldSyncPortableSshForSessionMetadata({ dingtalkBot: { mode: 'group' } })).toBe(false);
        expect(shouldSyncPortableSshForSessionMetadata({ flavor: 'agy' })).toBe(true);
        // P2-1: removing or mutating loungeQuickAsk throws 403 bot_scope_immutable
        expect(() => assertBotScopeNotMutated({
            storedMeta: { loungeQuickAsk: { mode: 'quick_ask' } },
            nextMeta: { flavor: 'agy' },
        })).toThrow(/快问会话隔离标记/);
        expect(() => assertBotScopeNotMutated({
            storedMeta: { loungeQuickAsk: { mode: 'quick_ask' } },
            nextMeta: { loungeQuickAsk: { mode: 'quick_ask' }, summary: { text: 'ok' } },
        })).not.toThrow();

        const qa = parseRuntimeScope({ sessionId: 'session-qa', machineId: 'machine-1', quickAsk: true })!;
        expect(qa).toEqual({ sessionId: 'session-qa', machineId: 'machine-1', quickAsk: true });
        expect(await allowsRuntimeHttp(qa, 'GET', '/v3/sessions/session-qa/messages', undefined, undefined, 'acct-member-a')).toBe(true);
        expect(await allowsRuntimeHttp(qa, 'POST', '/v3/sessions/session-qa/messages', undefined, undefined, 'acct-member-a')).toBe(true);
        expect(await allowsRuntimeHttp(qa, 'GET', '/v1/lmc/marketplace/runtime')).toBe(true);
        expect(await allowsRuntimeHttp(qa, 'GET', '/v1/lmc/marketplace/revisions')).toBe(true);
        expect(await allowsRuntimeHttp(qa, 'POST', '/v1/lmc/marketplace/mcp-relay/team-bi')).toBe(true);
        expect(await allowsRuntimeHttp(qa, 'GET', '/v1/lmc/executive/intelligence')).toBe(true);
        expect(await allowsRuntimeHttp(qa, 'GET', '/v1/lmc/executive/member-sessions/sess-member-1/transcript')).toBe(true);
        expect(await allowsRuntimeHttp(group, 'GET', '/v1/lmc/executive/member-sessions/sess-member-1/transcript')).toBe(false);
        expect(await allowsRuntimeHttp(qa, 'GET', '/v1/lmc/resource-hub/search')).toBe(true);
        expect(await allowsRuntimeHttp(qa, 'GET', '/v1/lmc/resource-hub/resources/res-1/ai-context')).toBe(true);
        // Normal sessions can call taxonomy + agent create/update for own session; Quick Ask & Group Bot cannot
        const plainSess = { sessionId: 'session-qa', machineId: 'machine-1' };
        expect(await allowsRuntimeHttp(plainSess, 'GET', '/v1/lmc/resource-hub/taxonomy')).toBe(true);
        expect(await allowsRuntimeHttp(plainSess, 'POST', '/v1/lmc/resource-hub/agent/create', { sessionId: 'session-qa' })).toBe(true);
        expect(await allowsRuntimeHttp(plainSess, 'POST', '/v1/lmc/resource-hub/agent/create', { sessionId: 'session-other' })).toBe(false);
        expect(await allowsRuntimeHttp(plainSess, 'POST', '/v1/lmc/resource-hub/agent/update', { sessionId: 'session-qa' })).toBe(true);
        expect(await allowsRuntimeHttp(qa, 'POST', '/v1/lmc/resource-hub/agent/create', { sessionId: 'session-qa' })).toBe(false);
        expect(await allowsRuntimeHttp(qa, 'POST', '/v1/lmc/resource-hub/agent/update', { sessionId: 'session-qa' })).toBe(false);
        expect(await allowsRuntimeHttp(group, 'POST', '/v1/lmc/resource-hub/agent/create', { sessionId: 'session-one' })).toBe(false);
        // P2-2: indirect work, KV, specialists, agent mail, liaison, missions, usage, published-files all denied
        const deniedForQa: Array<[string, string, unknown?]> = [
            ['GET', '/v3/sessions/session-other/messages'],
            ['GET', '/v1/lmc/ssh/profile'],
            ['POST', '/v1/lmc/orchestration/spawn-worker', { hubSessionId: 'session-qa' }],
            ['POST', '/v1/lmc/cluster/runs', { hubSessionId: 'session-qa' }],
            ['GET', '/v1/lmc/browser-cookies/sync'],
            ['GET', '/v1/lmc/marketplace'],
            ['POST', '/v1/kv', { mutations: [{ key: 'lmc:routines:v1', value: 'x', version: 1 }] }],
            ['GET', '/v1/kv/lmc%3Aroutines%3Av1'],
            ['POST', '/v1/lmc/specialists/sp_abc12345/dispatch'],
            ['POST', '/v1/lmc/agent/mail', { fromSessionId: 'session-qa' }],
            ['GET', '/v1/lmc/agent/directory'],
            ['POST', '/v1/lmc/liaison/requests', { fromSessionId: 'session-qa' }],
            ['POST', '/v1/lmc/missions/session-draft', { sessionId: 'session-qa' }],
            ['GET', '/v1/lmc/runtime/session-qa/published-files'],
            ['POST', '/v1/usage/query', { groupBy: 'day' }],
        ];
        for (const [method, path, body] of deniedForQa) {
            expect(await allowsRuntimeHttp(qa, method, path, body, undefined, 'acct-member-a'), `${method} ${path}`).toBe(false);
        }
    });
});
