import { describe, it, expect, vi, afterEach } from 'vitest';
import { db } from '@/storage/db';
import { createSessionDisconnectGraceTracker } from '@/app/presence/sessionDisconnectGrace';
import { specialistStore } from '../specialists/store';
import { reconcileChildSlots, guardChildCompletion, childReviewState, pendingChildReview, cleanupChildWorkers, cleanupMemberRunWorkspace, retireChildWorker, stopSpecialistSession } from '../specialists/workerCleanup';
import { childSlots, reserveChildSlot } from '../specialists/leadPolicy';
import * as execution from './execution';
import { decryptResourceJson, encryptResourceJson } from './resourceCrypto';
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

    it('matches DM room controls to ordinary sessions and reserves sends for specialists', async () => {
        const room = '/v1/lmc/specialists/collab-room';
        const context = '/v1/lmc/specialists/context-query';
        for (const action of ['list', 'read', 'create', 'interrupt', 'stop', 'send', 'unknown']) {
            const ordinary = { sessionId: dm.sessionId, machineId: dm.machineId };
            expect(await allowsRuntimeHttp(dm, 'POST', room, { action })).toBe(action !== 'send');
            expect(await allowsRuntimeHttp(ordinary, 'POST', room, { action })).toBe(action !== 'send');
            expect(await allowsRuntimeHttp(group, 'POST', room, { action })).toBe(!['send', 'unknown'].includes(action));
        }
        expect(await allowsRuntimeHttp(dm, 'POST', context)).toBe(true);
        expect(await allowsRuntimeHttp(group, 'POST', context)).toBe(false);
        for (const extra of [{ quickAsk: true as const }, { confidential: true as const }]) {
            expect(await allowsRuntimeHttp({ ...dm, ...extra }, 'POST', room, { action: 'read' })).toBe(false);
            expect(await allowsRuntimeHttp({ ...group, ...extra }, 'POST', room, { action: 'create' })).toBe(false);
            expect(await allowsRuntimeHttp({ ...dm, ...extra }, 'POST', context)).toBe(false);
        }
    });

    it('allows only the public group specialist and resource operations, even with matching session ids', async () => {
        const run = 'specialists/runs/sr_0123456789abcdef';
        const dispatch = 'specialists/sp_0123456789ab/dispatch';
        const context = 'resource-hub/resources/doc-1/ai-context';
        const body = { sessionId: group.sessionId };
        const query = new URLSearchParams(body);
        for (const path of ['specialists', 'specialists/runs', run, 'resource-hub/search', context, dispatch]) {
            for (const method of ['GET', 'POST', 'PATCH', 'DELETE', 'HEAD']) {
                expect(await allowsRuntimeHttp(group, method, '/v1/lmc/' + path, body, query), method + ' ' + path)
                    .toBe(method === (path === dispatch ? 'POST' : 'GET'));
            }
        }
        for (const path of ['specialists/hr-intake', 'specialists/collab-room', 'specialists/context-query',
            'specialists/admin/options', 'specialists/sp_short/dispatch', 'specialists/runs/sr_bad',
            run + '/report', run + '/cancel', run + '/decision', dispatch + '/', context + '/download',
            'resource-hub/resources/../ai-context', 'resource-hub/publications', 'resource-hub/taxonomy',
            'resource-hub/agent/create', 'resource-hub/agent/update', 'resource-hub/auto-sync-report',
            'resource-hub/bundles/upload', 'resource-hub/resources/doc-1/preview']) {
            for (const method of ['GET', 'POST']) {
                expect(await allowsRuntimeHttp(group, method, '/v1/lmc/' + path, body, query), method + ' ' + path).toBe(false);
            }
        }
        expect(await allowsRuntimeHttp({ ...group, specialistService: true, specialistRunId: 'sr_0123456789abcdef' },
            'POST', '/v1/lmc/' + run + '/report', body)).toBe(false);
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

describe('specialist worker boundaries', () => {
    const ordinary = { specialistService: true as const, specialistId: 'sp_abcdefgh', specialistRunId: 'sr_abcdefghij',
        machineId: 'm1', sessionId: 'lead' };
    const lead = { ...ordinary, allowChildWorkers: true as const };
    const child = parseRuntimeScope({ ...lead, sessionId: 'worker', parentSessionId: 'lead', specialistChildWorker: true })!;
    const spawn = '/v1/lmc/orchestration/spawn-worker';

    it('opens the filtered ledger to bound specialists without enabling peer detail or recursive dispatch', async () => {
        const ledger = '/v1/lmc/specialists/runs';
        expect(await allowsRuntimeHttp(ordinary, 'GET', ledger)).toBe(true);
        expect(await allowsRuntimeHttp(ordinary, 'POST', ledger)).toBe(false);
        expect(await allowsRuntimeHttp(ordinary, 'GET', ledger + '/sr_0123456789')).toBe(false);
        expect(await allowsRuntimeHttp(ordinary, 'POST', '/v1/lmc/specialists/sp_12345678/dispatch')).toBe(false);
        expect(await allowsRuntimeHttp(child, 'GET', ledger)).toBe(false);
        expect(await allowsRuntimeHttp({ ...ordinary, specialistRunId: undefined }, 'GET', ledger)).toBe(false);
    });

    afterEach(() => vi.restoreAllMocks());

    it('never promotes a child or a malformed marker, even with conflicting scope flags', async () => {
        expect(parseRuntimeScope(lead)).toEqual(lead);
        expect(parseRuntimeScope({ ...lead, allowChildWorkers: 'true' })?.allowChildWorkers).toBeUndefined();
        expect(parseRuntimeScope({ ...lead, specialistChildWorker: true })).toBeNull();
        expect(child.allowChildWorkers).toBeUndefined();
        expect(await allowsRuntimeHttp(child, 'POST', spawn, { hubSessionId: 'worker' })).toBe(false);
        expect(await allowsRuntimeHttp(child, 'POST', '/v1/lmc/specialists/runs/sr_abcdefghij/report', { sessionId: 'worker' })).toBe(false);
        for (const path of ['/v1/lmc/cluster/runs', '/v1/lmc/machines/m1/runs', '/v1/lmc/specialists/sp_abcdefgh/dispatch']) {
            for (const scope of [ordinary, lead, child]) {
                expect(await allowsRuntimeHttp(scope, 'POST', path, { hubSessionId: scope.sessionId })).toBe(false);
            }
        }
    });

    it('only permits the lead to spawn fresh children for itself and inspect sanitized capacity', async () => {
        expect(await allowsRuntimeHttp(lead, 'POST', spawn, { hubSessionId: 'lead' })).toBe(true);
        expect(await allowsRuntimeHttp(lead, 'POST', spawn, { hubSessionId: 'other' })).toBe(false);
        expect(await allowsRuntimeHttp(lead, 'POST', spawn, { hubSessionId: 'lead', resumeSessionId: 'other' })).toBe(false);
        expect(await allowsRuntimeHttp(ordinary, 'POST', spawn, { hubSessionId: 'lead' })).toBe(false);
        for (const scope of [ordinary, child]) {
            expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/shared-machines')).toBe(false);
        }
        expect(await allowsRuntimeHttp(lead, 'GET', '/v1/lmc/shared-machines')).toBe(true);
        for (const path of ['/v1/lmc/agent/channel-key', '/v1/lmc/agent/directory']) {
            expect(await allowsRuntimeHttp(ordinary, 'GET', path)).toBe(false);
            expect(await allowsRuntimeHttp(lead, 'GET', path)).toBe(true);
        }
        expect(await allowsRuntimeHttp(lead, 'GET', '/v1/machines')).toBe(false);
        expect(await allowsRuntimeHttp(lead, 'POST', '/v1/usage/query')).toBe(false);
    });

    it('binds encrypted mail and transcript access to the parent and direct children, never siblings or unrelated runs', async () => {
        const row = vi.spyOn(db.session, 'findUnique').mockResolvedValue({ accountId: 'svc', tag: 'specialist-worker:lead:0' } as any);
        const mail = (from: typeof child, to: string) => allowsRuntimeHttp(from, 'POST', '/v1/lmc/agent/mail',
            { fromSessionId: from.sessionId, toSessionId: to }, undefined, 'svc');
        const read = () => allowsRuntimeHttp(lead, 'GET', '/v1/lmc/sessions/worker/transcript', undefined, undefined, 'svc');
        expect(await mail(lead, 'worker')).toBe(true);
        expect(await mail(child, 'lead')).toBe(true);
        expect(await mail(child, 'sibling')).toBe(false);
        expect(await mail(ordinary, 'worker')).toBe(false);
        expect(await read()).toBe(true);
        expect(await allowsRuntimeHttp(lead, 'POST', '/v3/sessions/worker/messages')).toBe(false);
        expect(await allowsRuntimeHttp(lead, 'GET', '/v1/lmc/agent/mail', null, new URLSearchParams('sessionId=other'))).toBe(false);
        expect(await allowsRuntimeHttp(lead, 'POST', '/v1/lmc/agent/mail', { fromSessionId: 'other', toSessionId: 'worker' })).toBe(false);
        for (const data of [{ accountId: 'svc', tag: 'specialist-worker:other:0' }, { accountId: 'other', tag: 'specialist-worker:lead:0' }]) {
            row.mockResolvedValue(data as any);
            expect(await mail(lead, 'worker')).toBe(false);
            expect(await read()).toBe(false);
        }
    });
});

describe('specialist worker retirement', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        vi.useRealTimers();
    });

    function occupiedSlots() {
        const child = { id: 'child', accountId: 'svc', tag: childSlots('parent')[0], active: false, seq: 9 };
        const occupied = () => [child.tag, childSlots('parent')[1]];
        const matches = (where: any) => where.id === child.id && where.accountId === child.accountId
            && where.tag.in.includes(child.tag) && where.seq === undefined;
        vi.spyOn(db.session, 'findFirst').mockImplementation((async ({ where }: any) => matches(where) ? child : null) as any);
        const update = vi.spyOn(db.session, 'updateMany').mockImplementation((async ({ where, data }: any) => {
            if (!matches(where)) return { count: 0 };
            Object.assign(child, data);
            return { count: 1 };
        }) as any);
        const revoke = vi.spyOn(lmcAuth, 'revokeSpecialistSessionTokens').mockResolvedValue(1);
        return { child, occupied, update, revoke };
    }

    it('blocks automatic completion for launches, running tasks and unreviewed reports including evicted board rows', () => {
        expect(pendingChildReview(null, [])).toBe(true);
        expect(pendingChildReview({}, ['pending'])).toBe(true);
        expect(childReviewState({}, ['expired'], [])).toBe('ready');
        expect(childReviewState({ orchestration: { workers: [{ sessionId: 'unused' }] } }, ['unused'])).toBe('ready');
        const dispatched = { delegationLedger: { a: { state: 'dispatched', worker: 'w' } } };
        expect(childReviewState(dispatched, ['w'])).toBe('working');
        expect(childReviewState(dispatched, [])).toBe('unreviewed');
        expect(childReviewState({ orchestration: { board: [{ state: 'done', counterpart: 'w' }] } }, ['w'])).toBe('unreviewed');
        for (const state of ['dispatched', 'blocked', 'done', 'accepted', 'rejected']) {
            const open = !['accepted', 'rejected'].includes(state);
            expect(pendingChildReview({ delegationLedger: { a: { state, worker: 'child' } } }, [])).toBe(open);
            expect(pendingChildReview({ orchestration: { board: [{ state, counterpart: 'child' }] } }, ['child'])).toBe(open);
        }
    });

    it('rechecks the finished turn and live slots before settling a deferred lead', async () => {
        const key = new Uint8Array(32);
        const board = [{ counterpart: 'child', state: 'dispatched' }];
        let children = [{ id: 'child', createdAt: new Date() }];
        let seq = 10;
        const tx = {
            $queryRaw: async () => [{ id: 1 }],
            session: {
                findUnique: async () => ({ accountId: 'svc', dataEncryptionKey: key,
                    metadata: encryptResourceJson(key, { orchestration: { board } }) }),
                findMany: async () => children,
            },
            sessionMessage: { findFirst: async () => ({ seq }) },
        };
        vi.spyOn(db, '$transaction').mockImplementation((async (fn: any) => fn(tx)) as any);
        vi.spyOn(lmcAuth, 'withResourceKey').mockImplementation((async (_tx: unknown, _opts: unknown, fn: any) => fn(key)) as any);
        const finish = vi.fn(() => 'completed');
        const onWorking = vi.fn();
        const failUnreviewed = vi.fn(() => 'failed');
        const check = () => guardChildCompletion('parent', finish, { sequence: 10, onWorking, failUnreviewed });
        expect(await check()).toBeNull();
        expect(onWorking).toHaveBeenCalledOnce();
        expect(failUnreviewed).not.toHaveBeenCalled();
        children = [];
        expect(await guardChildCompletion('parent', finish)).toBeNull();
        expect(await check()).toBe('failed');
        expect(finish).not.toHaveBeenCalled();
        board[0].state = 'accepted';
        seq = 11;
        expect(await check()).toBeNull();
        expect(finish).not.toHaveBeenCalled();
        seq = 10;
        expect(await check()).toBe('completed');
        expect(finish).toHaveBeenCalledOnce();
    });

    it('replays stale slot cleanup after uncertain presence and failed revocation', async () => {
        const { child, revoke, update } = occupiedSlots();
        vi.spyOn(db.session, 'findMany').mockResolvedValue([{ ...child, lastActiveAt: new Date(0) }] as any);
        vi.spyOn(db.session, 'findUnique').mockResolvedValue({ tag: 'specialist:sr_1234567890', accountId: 'svc' } as any);
        vi.spyOn(specialistStore, 'getRun').mockReturnValue(null);
        vi.spyOn(db.lmcLogin, 'findMany').mockResolvedValue([]);
        const probe = vi.spyOn(execution, 'hasLiveWorkerRunner').mockRejectedValueOnce(new Error('unknown'))
            .mockResolvedValueOnce(true).mockResolvedValue(false);
        revoke.mockRejectedValueOnce(new Error('retry'));
        await reconcileChildSlots();
        await reconcileChildSlots('parent');
        expect(revoke).not.toHaveBeenCalled();
        await reconcileChildSlots();
        expect(update).not.toHaveBeenCalled();
        await reconcileChildSlots();
        expect(probe).toHaveBeenCalledWith('svc', 'child');
        expect(child.tag).toBe('closed-worker:parent:child');
    });

    it('holds failed-launch slots through revocation, then recycles the exact slot even with seq > 0 and an offline host', async () => {
        const { child, occupied, update, revoke } = occupiedSlots();
        let finish!: (count: number) => void;
        const barrier = new Promise<number>(resolve => { finish = resolve; });
        revoke.mockReturnValueOnce(barrier);
        const host = vi.spyOn(db.machine, 'findUnique').mockResolvedValue(null);
        const closing = retireChildWorker('svc', 'parent', child.id, 'offline');
        await vi.waitFor(() => expect(host).toHaveBeenCalled());
        expect(update).not.toHaveBeenCalled();
        expect(() => reserveChildSlot('parent', occupied())).toThrow();
        finish(1);
        expect(await closing).toEqual({ count: 1 });
        expect(child).toMatchObject({ tag: 'closed-worker:parent:child', seq: 9, active: false });
        expect(reserveChildSlot('parent', occupied())).toBe('specialist-worker:parent:0');
        expect(await retireChildWorker('svc', 'parent', child.id, 'offline')).toEqual({ count: 0 });
        expect(revoke).toHaveBeenCalledTimes(1);
    });

    it('does not revoke or stop a sibling or foreign child and fails closed on revocation failure', async () => {
        const { child, update, revoke } = occupiedSlots();
        const host = vi.spyOn(db.machine, 'findUnique').mockResolvedValue(null);
        for (const [account, parent, id] of [['other', 'parent', 'child'], ['svc', 'foreign', 'child'], ['svc', 'parent', 'other']]) {
            expect(await retireChildWorker(account, parent, id, 'host')).toEqual({ count: 0 });
        }
        expect(host).not.toHaveBeenCalled();
        expect(revoke).not.toHaveBeenCalled();
        revoke.mockRejectedValueOnce(new Error('revocation unavailable'));
        await expect(retireChildWorker('svc', 'parent', child.id)).rejects.toThrow('revocation unavailable');
        expect(update).not.toHaveBeenCalled();
    });

    it('retires a crashed child after disconnect grace, never on a transient disconnect', async () => {
        vi.useFakeTimers();
        const { child, revoke, occupied } = occupiedSlots();
        const tracker = createSessionDisconnectGraceTracker({ graceMs: 100,
            hasLiveRunnerSocket: async () => false, markSessionInactive: async () => {} });
        const expire = () => retireChildWorker('svc', 'parent', child.id, 'host');
        vi.spyOn(db.machine, 'findUnique').mockResolvedValue(null);
        tracker.schedule('svc', child.id, expire);
        tracker.cancel(child.id);
        await vi.advanceTimersByTimeAsync(100);
        expect(revoke).not.toHaveBeenCalled();
        tracker.schedule('svc', child.id, expire);
        await vi.advanceTimersByTimeAsync(100);
        expect(revoke).toHaveBeenCalledWith('svc', child.id);
        expect(reserveChildSlot('parent', occupied())).toBe('specialist-worker:parent:0');
    });

    it('reclaims terminal-parent slots after login expiry, even without a remaining machine binding', async () => {
        const { child, revoke } = occupiedSlots();
        vi.spyOn(db.session, 'findUnique').mockResolvedValue({ accountId: 'svc' } as any);
        vi.spyOn(db.session, 'findMany').mockResolvedValue([child] as any);
        vi.spyOn(db.lmcLogin, 'findMany').mockResolvedValue([]);
        revoke.mockResolvedValueOnce(0);
        await cleanupChildWorkers('parent');
        expect(child.tag).toBe('closed-worker:parent:child');
    });

    it('cleans only terminal inherited runs using the dispatch machine and server IDs', async () => {
        const key = new Uint8Array(32);
        const machine = vi.spyOn(db.machine, 'findUnique').mockResolvedValue({ accountId: 'owner',
            account: { enabled: true, role: 'admin' }, dataEncryptionKey: key } as any);
        vi.spyOn(db, '$transaction').mockImplementation((async (fn: any) => fn({})) as any);
        vi.spyOn(lmcAuth, 'withResourceKey').mockImplementation((async (_tx: unknown, _opts: unknown, fn: any) => fn(key)) as any);
        vi.spyOn(execution, 'hasOnlineMachineRpc').mockResolvedValue(true);
        const send = vi.fn(async (_event: string, _rpc: { method: string; params: string }) => encryptResourceJson(key, { ok: true }));
        vi.spyOn(execution, 'sharedMachineTarget').mockResolvedValue({ timeout: () => ({ emitWithAck: send }) } as any);
        const run = { id: 'sr_1234567890', specialistId: 'sp_12345678', machineId: 'other',
            executionSnapshot: { machineId: 'host', inheritMember: true } };
        for (const status of ['queued', 'running', 'needs_approval']) {
            await cleanupMemberRunWorkspace({ ...run, status } as never);
        }
        await cleanupMemberRunWorkspace({ ...run, status: 'completed', executionSnapshot: {} } as never);
        expect(machine).not.toHaveBeenCalled();
        for (const status of ['completed', 'failed', 'cancelled']) {
            expect(await cleanupMemberRunWorkspace({ ...run, status } as never)).toEqual({ ok: true });
        }
        expect(send).toHaveBeenCalledTimes(3);
        for (const [, rpc] of send.mock.calls) {
            expect(rpc.method).toBe('host:specialist-run-cleanup');
            expect(decryptResourceJson(key, rpc.params)).toEqual({ specialistId: run.specialistId, runId: run.id });
        }
    });

    it('still stops the bound child on a demoted host without permitting unrelated stop requests', async () => {
        vi.stubEnv('LMC_MULTI_ACCOUNT_ENABLED', '1');
        const { child, update } = occupiedSlots();
        vi.spyOn(db.session, 'findUnique').mockResolvedValue({ accountId: 'svc' } as any);
        vi.spyOn(db.session, 'findMany').mockResolvedValue([child] as any);
        vi.spyOn(db.lmcLogin, 'findMany').mockResolvedValue([{ extras: { specialistChildWorker: true,
            specialistService: true, parentSessionId: 'parent', sessionId: child.id, machineId: 'host' } }] as any);
        const key = new Uint8Array(32);
        vi.spyOn(db.machine, 'findUnique').mockResolvedValue({ accountId: 'former-admin',
            account: { enabled: true, role: 'member' }, dataEncryptionKey: key } as any);
        vi.spyOn(db, '$transaction').mockImplementation((async (fn: any) => fn({})) as any);
        vi.spyOn(lmcAuth, 'withResourceKey').mockImplementation((async (_tx: unknown, _opts: unknown, fn: any) => fn(key)) as any);
        const send = vi.fn(async (_event: string, _rpc: { method: string; params: string }) => encryptResourceJson(key, { ok: true }));
        const target = vi.spyOn(execution, 'sharedMachineTarget').mockResolvedValue({ timeout: () => ({ emitWithAck: send }) } as any);
        expect((await stopSpecialistSession({ machineId: 'host', sessionId: 'foreign' })).ok).toBe(false);
        expect(target).not.toHaveBeenCalled();
        await cleanupChildWorkers('parent');
        expect(target).toHaveBeenCalledWith('former-admin', 'host');
        expect(send).toHaveBeenCalledTimes(1);
        const rpc = send.mock.calls[0][1];
        expect(rpc.method).toBe('host:specialist-stop');
        expect(decryptResourceJson(key, rpc.params)).toEqual({ sessionId: child.id });
        expect(update.mock.invocationCallOrder[0]).toBeGreaterThan(send.mock.invocationCallOrder[0]);
        expect(child.tag).toBe('closed-worker:parent:child');
    });
});
