import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerLiaisonAndExecutiveRoutes } from './routes';
import { compactExecutiveTranscriptTurns } from './executiveMemberSessions';
import { sanitizeProjectLabel, scrubLiaisonText, teamLiaisonStore } from './store';
import { allowsRuntimeHttp } from '../access/runtimeScope';
import { briefingStore } from '../briefings/store';
import { feedbackStore } from '../feedback/store';

const ORIGIN = 'https://yulor.example.test';

describe('Team Colleague AI Liaison & Executive Global Intelligence', () => {
    let dir: string;
    const savedEnv: Record<string, string | undefined> = {};

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'lmc-liaison-spec-'));
        for (const key of ['DATA_DIR', 'LMC_LIAISON_PATH', 'LMC_FEEDBACK_PATH']) {
            savedEnv[key] = process.env[key];
        }
        process.env.DATA_DIR = dir;
        delete process.env.LMC_LIAISON_PATH;
        delete process.env.LMC_FEEDBACK_PATH;
        teamLiaisonStore.resetCacheForTests();
    });

    afterEach(() => {
        for (const [k, v] of Object.entries(savedEnv)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
        teamLiaisonStore.resetCacheForTests();
        rmSync(dir, { recursive: true, force: true });
    });

    function createHarness() {
        const app = Fastify();
        const approvals: string[] = [];
        const autoAnswers: string[] = [];
        const replies: string[] = [];
        const sharedAuthKinds: Array<string> = [];
        let clock = 1_700_000_000_000;
        const liveSessions = new Set<string>(['sess-alice', 'sess-bob-open', 'sess-exec', 'sess-charlie']);

        const actors: Record<string, {
            id: string;
            role: 'admin' | 'member';
            enabled: boolean;
            approvalPending: boolean;
            displayName: string;
            department: string | null;
            teamLiaisonEnabled: boolean;
            executiveBriefing: boolean;
        }> = {
            'acct-alice': {
                id: 'acct-alice',
                role: 'member',
                enabled: true,
                approvalPending: false,
                displayName: '张敏',
                department: '产品部',
                teamLiaisonEnabled: true,
                executiveBriefing: false,
            },
            'acct-bob': {
                id: 'acct-bob',
                role: 'member',
                enabled: true,
                approvalPending: false,
                displayName: '李明',
                department: '研发部',
                teamLiaisonEnabled: true,
                executiveBriefing: false,
            },
            'acct-charlie': {
                id: 'acct-charlie',
                role: 'member',
                enabled: true,
                approvalPending: false,
                displayName: '周伟',
                department: '研发部',
                teamLiaisonEnabled: true,
                executiveBriefing: false,
            },
            'acct-exec': {
                id: 'acct-exec',
                role: 'member',
                enabled: true,
                approvalPending: false,
                displayName: '王总',
                department: '管理层',
                teamLiaisonEnabled: true,
                executiveBriefing: true,
            },
            'acct-admin': {
                id: 'acct-admin',
                role: 'admin',
                enabled: true,
                approvalPending: false,
                displayName: '管理员',
                department: '技术部',
                teamLiaisonEnabled: true,
                executiveBriefing: true,
            },
        };

        const ownedSessions = new Map<string, string>([
            ['sess-alice', 'acct-alice'],
            ['sess-bob-open', 'acct-bob'],
            ['sess-bob-other', 'acct-bob'],
            ['sess-bob-private', 'acct-bob'],
            ['sess-charlie', 'acct-charlie'],
            ['sess-exec', 'acct-exec'],
        ]);

        registerLiaisonAndExecutiveRoutes(app, {
            origin: ORIGIN,
            now: () => clock,
            verifyToken: async (tok) => {
                if (tok === 'web:alice') return { userId: 'acct-alice', kind: 'web' };
                if (tok === 'web:bob') return { userId: 'acct-bob', kind: 'web' };
                if (tok === 'web:exec') return { userId: 'acct-exec', kind: 'web' };
                if (tok === 'web:admin') return { userId: 'acct-admin', kind: 'web' };
                if (tok === 'dev:bob') return { userId: 'acct-bob', kind: 'device' };
                if (tok === 'weird:bob') return { userId: 'acct-bob', kind: 'unknown_kind' };
                if (tok === 'sess:alice') return { userId: 'acct-alice', kind: 'session', extras: { sessionId: 'sess-alice', machineId: 'm1' } };
                if (tok === 'sess:bob-open') return { userId: 'acct-bob', kind: 'session', extras: { sessionId: 'sess-bob-open', machineId: 'm1' } };
                if (tok === 'sess:bob-other') return { userId: 'acct-bob', kind: 'session', extras: { sessionId: 'sess-bob-other', machineId: 'm1' } };
                if (tok === 'sess:charlie') return { userId: 'acct-charlie', kind: 'session', extras: { sessionId: 'sess-charlie', machineId: 'm1' } };
                if (tok === 'sess:exec') return { userId: 'acct-exec', kind: 'session', extras: { sessionId: 'sess-exec', machineId: 'm1' } };
                if (tok === 'sess:group') return { userId: 'acct-admin', kind: 'session', extras: { sessionId: 'sess-group', machineId: 'm1', botMode: 'group' } };
                return null;
            },
            multiAccountEnabled: () => true,
            loadActor: async (id) => actors[id] ?? null,
            listMembers: async () => Object.values(actors).map((a) => ({
                accountId: a.id,
                username: a.id,
                displayName: a.displayName,
                department: a.department,
                avatarUrl: null,
                role: a.role,
                teamLiaisonEnabled: a.teamLiaisonEnabled,
                hasActiveSession: [...liveSessions].some((sid) => ownedSessions.get(sid) === a.id),
            })),
            ownsSession: async (aid, sid) => ownedSessions.get(sid) === aid,
            isSessionLive: async (aid, sid) => ownedSessions.get(sid) === aid && liveSessions.has(sid),
            listLiveSessionIds: async (accountIds) => {
                if (!accountIds || accountIds.length === 0) return new Set(liveSessions);
                const allowSet = new Set(accountIds);
                return new Set([...liveSessions].filter((sid) => allowSet.has(ownedSessions.get(sid) ?? '')));
            },
            listTeamKnowledge: async (viewer) => [
                { id: 'team-sql', kind: 'skill', name: '标准 SQL 核验流程', description: '统一口径 mysql://u:p123@db.local/app 与可复跑核验', authorName: '李明', usageCount: 18, scope: 'team' },
                ...(viewer.role === 'admin'
                    ? [{ id: 'admin-only', kind: 'mcp', name: '内部运维脚本', description: '仅管理员可见', authorName: null, usageCount: 2, scope: 'team' }]
                    : []),
            ],
            listTeamRoutineRecaps: async (viewer) => [
                { id: 'rt-1', title: '每日标签入库巡检 /Users/dev/secret/run.sh', ownerAccountId: 'acct-bob', ownerName: '李明', department: '研发部', scheduleKind: 'daily', enabled: true, lastStatus: 'ok' as const, lastSummary: '密码：abc12345 新增 4.2 万条全部入库正常', lastRunAt: clock },
                ...(viewer.role === 'admin'
                    ? [{ id: 'rt-admin', title: '管理员私有巡检', ownerAccountId: 'acct-admin', ownerName: '管理员', department: '技术部', scheduleKind: 'daily', enabled: true, lastStatus: 'ok' as const, lastSummary: '仅管理员可见', lastRunAt: clock }]
                    : []),
            ],
            listSharedSessionsForActor: async (_aid, authKind) => {
                sharedAuthKinds.push(authKind);
                if (authKind !== 'web') return [];
                return [
                    { sessionId: 'sess-shared-1', ownerAccountId: 'acct-bob', ownerName: '李明', department: '研发部', active: true, updatedAt: clock },
                ];
            },
            onApprovalRequired: async (r) => { approvals.push(r.id); },
            onAutoAnswered: async (r) => { autoAnswers.push(r.id); },
            onReplyReceived: async (r) => { replies.push(r.id); },
        });

        return {
            app,
            actors,
            approvals,
            autoAnswers,
            replies,
            sharedAuthKinds,
            liveSessions,
            advanceMs: (delta: number) => { clock += delta; },
        };
    }

    it('scrubs JSON secrets, URI credentials, bare JWTs, Chinese passwords, and absolute disk paths', () => {
        expect(sanitizeProjectLabel('/Users/dev/work/order-service/')).toBe('order-service');
        expect(sanitizeProjectLabel('D:\\Projects\\label-system')).toBe('label-system');
        const cleaned = scrubLiaisonText(
            '{"db_password":"secret\\"123"} {\\"api_token\\":\\"escTok99\\"} {\'db_password\': \'single123\'} DB_PASSWORD=envPass1 DB_PASSWORD：cnEnv1 PASSWORD="my secret pass" AWS_SECRET_ACCESS_KEY=awsKey22 mysql://root:topsecret@10.0.0.5/db eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.signature12345 token=xyz987 密码：myPass99 密码是 myPass88 路径:/Users/dev/c.ts file:///Users/dev/a.txt 见/Users/dev/work/app.ts ~/notes/priv.md D:/Repos/a.env 和 D:\\Repos\\secret.env 请确认密码是否需要重置',
            800,
        );
        expect(cleaned).not.toContain('secret\\"123');
        expect(cleaned).not.toContain('escTok99');
        expect(cleaned).not.toContain('single123');
        expect(cleaned).not.toContain('envPass1');
        expect(cleaned).not.toContain('cnEnv1');
        expect(cleaned).not.toContain('my secret pass');
        expect(cleaned).not.toContain('awsKey22');
        expect(cleaned).not.toContain('topsecret');
        expect(cleaned).not.toContain('eyJhbGciOiJIUzI1NiJ9');
        expect(cleaned).not.toContain('xyz987');
        expect(cleaned).not.toContain('myPass99');
        expect(cleaned).not.toContain('myPass88');
        expect(cleaned).not.toContain('/Users/dev/c.ts');
        expect(cleaned).not.toContain('/Users/dev/a.txt');
        expect(cleaned).not.toContain('/Users/dev/work/app.ts');
        expect(cleaned).not.toContain('~/notes/priv.md');
        expect(cleaned).not.toContain('D:/Repos/a.env');
        expect(cleaned).not.toContain('D:\\Repos\\secret.env');
        // Ordinary questions about password reset must NOT be over-redacted
        expect(cleaned).toContain('请确认密码是否需要重置');
    });

    it('enforces Web-only prefs/decision, lease+ack delivery, session-bound reply, server-derived hop limit, and immediate revocation', async () => {
        const { app, actors, approvals, autoAnswers, replies, liveSessions, advanceMs } = createHarness();
        await app.ready();

        // Unknown token kind rejected with 401
        expect((await app.inject({
            method: 'GET',
            url: '/v1/lmc/liaison/prefs',
            headers: { authorization: 'Bearer weird:bob' },
        })).statusCode).toBe(401);

        // Bob publishes open digest
        const pub = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/liaison/directory',
            headers: { authorization: 'Bearer sess:bob-open' },
            payload: {
                sessionId: 'sess-bob-open',
                title: '订单导出接口重构',
                project: '/Users/dev/repos/order-api',
                engine: 'codex',
                status: 'working',
                summary: '已完成渠道字段 Schema 评审，准备周五联调',
                tags: ['订单', 'API'],
            },
        });
        expect(pub.statusCode).toBe(200);
        expect(pub.json().published).toBe(true);
        expect(pub.json().digest.project).toBe('order-api');

        // 1) Read-only query auto-dispatches when pinned session is live
        const askRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/liaison/requests',
            headers: { authorization: 'Bearer sess:alice' },
            payload: {
                clientRequestId: 'req-ro-1',
                toAccountId: 'acct-bob',
                targetSessionId: 'sess-bob-open',
                kind: 'readonly_query',
                subject: '确认渠道字段名',
                question: '订单导出接口新加的渠道字段最终定名是什么？',
            },
        });
        expect(askRes.statusCode).toBe(200);
        expect(askRes.json().routing).toBe('auto_readonly_dispatched');
        const roId = askRes.json().request.id as string;

        // Unclaimed session cannot reply before claiming
        expect((await app.inject({
            method: 'POST',
            url: `/v1/lmc/liaison/requests/${roId}/reply`,
            headers: { authorization: 'Bearer sess:bob-other' },
            payload: { sessionId: 'sess-bob-other', action: 'reply', answer: '偷答' },
        })).statusCode).toBe(403);

        // Bob's pinned session polls inbox (claim lease starts)
        const bobInbox1 = await app.inject({
            method: 'GET',
            url: '/v1/lmc/liaison/inbox?sessionId=sess-bob-open',
            headers: { authorization: 'Bearer sess:bob-open' },
        });
        expect(bobInbox1.statusCode).toBe(200);
        expect(bobInbox1.json().inboundTasks.map((t: { id: string }) => t.id)).toEqual([roId]);

        // Another session of Bob still cannot reply to sess-bob-open's claimed task
        expect((await app.inject({
            method: 'POST',
            url: `/v1/lmc/liaison/requests/${roId}/reply`,
            headers: { authorization: 'Bearer sess:bob-other' },
            payload: { sessionId: 'sess-bob-other', action: 'reply', answer: '越权回复' },
        })).statusCode).toBe(403);

        // Lease prevents duplicate claim immediately, but redelivers after 45s if never acked
        const bobInboxImmediate = await app.inject({
            method: 'GET',
            url: '/v1/lmc/liaison/inbox?sessionId=sess-bob-open',
            headers: { authorization: 'Bearer sess:bob-open' },
        });
        expect(bobInboxImmediate.json().inboundTasks).toEqual([]);
        advanceMs(46_000);
        const bobInboxRedeliver = await app.inject({
            method: 'GET',
            url: '/v1/lmc/liaison/inbox?sessionId=sess-bob-open',
            headers: { authorization: 'Bearer sess:bob-open' },
        });
        expect(bobInboxRedeliver.json().inboundTasks.map((t: { id: string }) => t.id)).toEqual([roId]);

        // Explicit ACK prevents further redelivery even after lease expires
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/liaison/inbox/ack',
            headers: { authorization: 'Bearer sess:bob-open' },
            payload: { sessionId: 'sess-bob-open', inboundIds: [roId] },
        })).statusCode).toBe(200);
        advanceMs(60_000);
        expect((await app.inject({
            method: 'GET',
            url: '/v1/lmc/liaison/inbox?sessionId=sess-bob-open',
            headers: { authorization: 'Bearer sess:bob-open' },
        })).json().inboundTasks).toEqual([]);

        // Server-derived hop test: while sess-bob-open is handling hop=1, forwarding to Charlie becomes hop=2;
        // once Charlie claims hop=2, forwarding onward is blocked with 429 (hop > 2)!
        await app.inject({
            method: 'PUT',
            url: '/v1/lmc/liaison/directory',
            headers: { authorization: 'Bearer sess:charlie' },
            payload: { sessionId: 'sess-charlie', title: '下游网关', status: 'working' },
        });
        const hop2Res = await app.inject({
            method: 'POST',
            url: '/v1/lmc/liaison/requests',
            headers: { authorization: 'Bearer sess:bob-open' },
            payload: { toAccountId: 'acct-charlie', targetSessionId: 'sess-charlie', kind: 'readonly_query', subject: '查下游字段', question: '网关怎么映射？' },
        });
        expect(hop2Res.statusCode).toBe(200);
        expect(hop2Res.json().request.hop).toBe(2);
        const hop2Id = hop2Res.json().request.id as string;
        await app.inject({ method: 'GET', url: '/v1/lmc/liaison/inbox?sessionId=sess-charlie', headers: { authorization: 'Bearer sess:charlie' } });
        const hop3Res = await app.inject({
            method: 'POST',
            url: '/v1/lmc/liaison/requests',
            headers: { authorization: 'Bearer sess:charlie' },
            payload: { toAccountId: 'acct-alice', kind: 'readonly_query', subject: '循环转发', question: '再转回 Alice' },
        });
        expect(hop3Res.statusCode).toBe(429);
        expect(hop3Res.json().code).toBe('liaison_hop_limit_exceeded');
        expect(hop2Id).toBeTruthy();

        // Claimed active session still allowed to reply at 4 minutes (10m claimed lease, NOT 3m!)
        advanceMs(3 * 60_000);
        const replyRes = await app.inject({
            method: 'POST',
            url: `/v1/lmc/liaison/requests/${roId}/reply`,
            headers: { authorization: 'Bearer sess:bob-open' },
            payload: { sessionId: 'sess-bob-open', action: 'reply', answer: '已定名为 `channel_code`。' },
        });
        expect(replyRes.statusCode).toBe(200);
        expect(replyRes.json().request).toMatchObject({ status: 'answered', answerSource: 'ai_auto_readonly' });
        expect(autoAnswers).toEqual([roId]);
        expect(replies).toContain(roId);

        // Alice receives outbound reply and ACKs it
        const aliceInbox = await app.inject({
            method: 'GET',
            url: '/v1/lmc/liaison/inbox?sessionId=sess-alice',
            headers: { authorization: 'Bearer sess:alice' },
        });
        expect(aliceInbox.json().outboundReplies.map((r: { id: string }) => r.id)).toEqual([roId]);
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/liaison/inbox/ack',
            headers: { authorization: 'Bearer sess:alice' },
            payload: { sessionId: 'sess-alice', outboundIds: [roId] },
        })).json().ackedOutbound).toBe(1);

        // 2) Coordination request: BOTH session AND device tokens blocked on /decision & PATCH /prefs (Web ONLY!)
        const coordRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/liaison/requests',
            headers: { authorization: 'Bearer sess:alice' },
            payload: { toAccountId: 'acct-bob', kind: 'coordinate', subject: '周四联调排期', question: '能否周四下午三点联调？' },
        });
        const coordId = coordRes.json().request.id as string;
        expect(coordRes.json().request.status).toBe('awaiting_owner_approval');
        expect(coordRes.json().request.escalatedReason).toBeNull();
        expect(approvals).toContain(coordId);

        for (const badTok of ['sess:bob-open', 'dev:bob']) {
            expect((await app.inject({
                method: 'POST',
                url: `/v1/lmc/liaison/requests/${coordId}/decision`,
                headers: { authorization: `Bearer ${badTok}` },
                payload: { decision: 'approve_ai' },
            })).statusCode).toBe(403);
            expect((await app.inject({
                method: 'PATCH',
                url: '/v1/lmc/liaison/prefs',
                headers: { authorization: `Bearer ${badTok}` },
                payload: { autoReadOnlyReply: true },
            })).statusCode).toBe(403);
        }

        // If pinned session goes offline while another Bob session is online, readonly_query & approve_ai MUST NOT pin the dead session!
        liveSessions.delete('sess-bob-open');
        liveSessions.add('sess-bob-other');
        const offlineAsk = await app.inject({
            method: 'POST',
            url: '/v1/lmc/liaison/requests',
            headers: { authorization: 'Bearer sess:alice' },
            payload: { toAccountId: 'acct-bob', targetSessionId: 'sess-bob-open', kind: 'readonly_query', subject: '离线测试', question: '在线吗？' },
        });
        expect(offlineAsk.json().request.status).toBe('awaiting_owner_approval');
        expect((await app.inject({
            method: 'POST',
            url: `/v1/lmc/liaison/requests/${coordId}/decision`,
            headers: { authorization: 'Bearer web:bob', origin: ORIGIN },
            payload: { decision: 'approve_ai', targetSessionId: 'sess-bob-open' },
        })).statusCode).toBe(409);

        // Bringing sess-bob-open back online allows approve_ai even after >24h (Monday approving Friday's request!),
        // bumps dispatchAttempt on re-approval after 15m timeout, and preserves hop after escalation!
        liveSessions.add('sess-bob-open');
        advanceMs(25 * 60 * 60_000);
        const approveRes = await app.inject({
            method: 'POST',
            url: `/v1/lmc/liaison/requests/${coordId}/decision`,
            headers: { authorization: 'Bearer web:bob', origin: ORIGIN },
            payload: { decision: 'approve_ai', targetSessionId: 'sess-bob-open' },
        });
        expect(approveRes.statusCode).toBe(200);
        expect(approveRes.json().request.status).toBe('approved_for_ai');
        expect(approveRes.json().request.dispatchAttempt).toBe(2);
        // Next poll MUST claim it (NOT expire it due to createdAt > 24h!)
        const claimedMonday = await app.inject({
            method: 'GET',
            url: '/v1/lmc/liaison/inbox?sessionId=sess-bob-open',
            headers: { authorization: 'Bearer sess:bob-open' },
        });
        expect(claimedMonday.json().inboundTasks.map((t: { id: string }) => t.id)).toEqual([coordId]);
        expect(claimedMonday.json().digestPresent).toBe(true);
        advanceMs(16 * 60_000);
        const afterTimeout = await app.inject({
            method: 'GET',
            url: `/v1/lmc/liaison/requests/${coordId}`,
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(afterTimeout.json().request.status).toBe('awaiting_owner_approval');
        // Re-approving increments dispatchAttempt -> 3 so localId is fresh
        const reApprove = await app.inject({
            method: 'POST',
            url: `/v1/lmc/liaison/requests/${coordId}/decision`,
            headers: { authorization: 'Bearer web:bob', origin: ORIGIN },
            payload: { decision: 'approve_ai', targetSessionId: 'sess-bob-open' },
        });
        expect(reApprove.statusCode).toBe(200);
        expect(reApprove.json().request.dispatchAttempt).toBe(3);

        // Requester can cancel their own active request cleanly
        const cancelRes = await app.inject({
            method: 'POST',
            url: `/v1/lmc/liaison/requests/${coordId}/cancel`,
            headers: { authorization: 'Bearer web:alice', origin: ORIGIN },
        });
        expect(cancelRes.statusCode).toBe(200);
        expect(cancelRes.json().request.status).toBe('expired');

        // Retargeting clears fallbackDigest from original session, and admin disable hides fallbackDigest from requester
        await app.inject({
            method: 'PUT',
            url: '/v1/lmc/liaison/directory',
            headers: { authorization: 'Bearer sess:bob-other' },
            payload: { sessionId: 'sess-bob-other', title: '备用工作会话', status: 'idle' },
        });
        const retargetReq = await app.inject({
            method: 'POST',
            url: '/v1/lmc/liaison/requests',
            headers: { authorization: 'Bearer sess:alice' },
            payload: { toAccountId: 'acct-bob', targetSessionId: 'sess-bob-open', kind: 'coordinate', subject: '改派会话', question: '测试 retarget' },
        });
        const rtId = retargetReq.json().request.id as string;
        expect(retargetReq.json().request.fallbackDigest).toContain('订单导出接口重构');
        // Admin disables Bob -> Alice's view hides fallbackDigest immediately (P3-E)
        actors['acct-bob'].teamLiaisonEnabled = false;
        expect((await app.inject({ method: 'GET', url: `/v1/lmc/liaison/requests/${rtId}`, headers: { authorization: 'Bearer web:alice' } })).json().request.fallbackDigest).toBeNull();
        actors['acct-bob'].teamLiaisonEnabled = true;
        // Bob retargets approve_ai to sess-bob-other -> old sess-bob-open fallbackDigest cleared (P2-C)
        const rtApprove = await app.inject({
            method: 'POST',
            url: `/v1/lmc/liaison/requests/${rtId}/decision`,
            headers: { authorization: 'Bearer web:bob', origin: ORIGIN },
            payload: { decision: 'approve_ai', targetSessionId: 'sess-bob-other' },
        });
        expect(rtApprove.statusCode).toBe(200);
        expect(rtApprove.json().request.fallbackDigest).toBeNull();
        // Cancel rtId to keep subsequent test assertions clean
        await app.inject({ method: 'POST', url: `/v1/lmc/liaison/requests/${rtId}/cancel`, headers: { authorization: 'Bearer web:alice', origin: ORIGIN } });

        // 3) Revoking prefs or admin policy immediately parks pending_auto & blocks claim/reply
        const pendingBeforeOff = await app.inject({
            method: 'POST',
            url: '/v1/lmc/liaison/requests',
            headers: { authorization: 'Bearer sess:alice' },
            payload: { toAccountId: 'acct-bob', targetSessionId: 'sess-bob-open', kind: 'readonly_query', subject: '关闭测试', question: '测试关闭后是否拦截？' },
        });
        const pendingId = pendingBeforeOff.json().request.id as string;
        expect(pendingBeforeOff.json().request.status).toBe('pending_auto');

        expect((await app.inject({
            method: 'PATCH',
            url: '/v1/lmc/liaison/prefs',
            headers: { authorization: 'Bearer web:bob', origin: ORIGIN },
            payload: { autoReadOnlyReply: false },
        })).statusCode).toBe(200);
        expect((await app.inject({
            method: 'GET',
            url: '/v1/lmc/liaison/inbox?sessionId=sess-bob-open',
            headers: { authorization: 'Bearer sess:bob-open' },
        })).json().inboundTasks).toEqual([]);
        expect((await app.inject({
            method: 'GET',
            url: `/v1/lmc/liaison/requests/${pendingId}`,
            headers: { authorization: 'Bearer web:bob' },
        })).json().request.status).toBe('awaiting_owner_approval');

        // Admin disables liaison -> reply rejected with 403
        actors['acct-bob'].teamLiaisonEnabled = false;
        expect((await app.inject({
            method: 'POST',
            url: `/v1/lmc/liaison/requests/${pendingId}/reply`,
            headers: { authorization: 'Bearer sess:bob-open' },
            payload: { sessionId: 'sess-bob-open', action: 'reply', answer: '尝试回复' },
        })).statusCode).toBe(403);
        actors['acct-bob'].teamLiaisonEnabled = true;

        // Guardrail screening catches newline-in-subject, control characters, AND decline messages (P1)
        const newlineBlocked = await app.inject({
            method: 'POST',
            url: '/v1/lmc/liaison/requests',
            headers: { authorization: 'Bearer sess:alice' },
            payload: { toAccountId: 'acct-bob', kind: 'readonly_query', subject: 'child\npornography', question: 'test' },
        });
        expect(newlineBlocked.statusCode).toBe(403);
        const ctrlBlocked = await app.inject({
            method: 'POST',
            url: '/v1/lmc/liaison/requests',
            headers: { authorization: 'Bearer sess:alice' },
            payload: { toAccountId: 'acct-bob', kind: 'readonly_query', subject: 'test', question: '儿童\u0001色情' },
        });
        expect(ctrlBlocked.statusCode).toBe(403);
        const declineBlocked = await app.inject({
            method: 'POST',
            url: `/v1/lmc/liaison/requests/${pendingId}/decision`,
            headers: { authorization: 'Bearer web:bob', origin: ORIGIN },
            payload: { decision: 'decline', message: '儿童\u0001色情' },
        });
        expect(declineBlocked.statusCode).toBe(403);

        // 4) Deleting digest clears fallbackDigest snapshot from requester's view
        await app.inject({
            method: 'DELETE',
            url: '/v1/lmc/liaison/directory/sess-bob-open',
            headers: { authorization: 'Bearer sess:bob-open' },
        });
        const aliceView = await app.inject({
            method: 'GET',
            url: `/v1/lmc/liaison/requests/${pendingId}`,
            headers: { authorization: 'Bearer web:alice' },
        });
        expect(aliceView.json().request.fallbackDigest).toBeNull();
        expect(aliceView.json().request.escalatedReason).toBeNull();
    });

    it('restricts Executive Global Intelligence, honors real authKind/audience/routine-isolation, scrubs all sources, and validates sources param', async () => {
        const { app, sharedAuthKinds } = createHarness();
        await app.ready();

        briefingStore.upsertIssue({
            id: 'issue-53-test',
            issueNumber: 'NO.53',
            periodLabel: '2026 W52',
            title: 'AI 提效与自动化产线战报',
            status: 'published',
            kpis: [{ label: '日均活跃', value: '38', unit: '人/天' }],
        }, 'acct-admin');
        feedbackStore.save([{
            id: 'fb_test1',
            board: 'feedback',
            authorAccountId: 'acct-alice',
            authorName: '张敏',
            authorDepartment: '产品部',
            category: 'feature',
            status: 'resolved',
            title: '回复气泡发到钉钉 token=secret999',
            description: '支持一键发给同事与群聊 /Users/dev/file.txt',
            attachments: [],
            env: null,
            voterIds: ['acct-alice', 'acct-bob'],
            comments: [],
            fixedInVersion: 'v2.10.157',
            adminNote: null,
            pinned: false,
            pinnedAt: null,
            featured: true,
            featuredAt: Date.now(),
            featuredBy: 'acct-admin',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            statusUpdatedAt: Date.now(),
            statusUpdatedBy: 'acct-admin',
        }]);
        teamLiaisonStore.upsertDigest({
            sessionId: 'sess-bob-open',
            accountId: 'acct-bob',
            title: '标签中台字段对齐',
            project: 'label-system',
            engine: 'codex',
            status: 'working',
            summary: '正在联调 85 中台回写接口',
        });

        // Regular member & group bot denied
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/executive/intelligence', headers: { authorization: 'Bearer web:alice' } })).statusCode).toBe(403);
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/executive/intelligence', headers: { authorization: 'Bearer sess:group' } })).statusCode).toBe(403);
        expect(await allowsRuntimeHttp({ sessionId: 'sess-group', machineId: 'm1', botMode: 'group' }, 'GET', '/v1/lmc/liaison/directory')).toBe(false);
        expect(await allowsRuntimeHttp({ sessionId: 'sess-bob-open', machineId: 'm1' }, 'POST', '/v1/lmc/liaison/inbox/ack', { sessionId: 'sess-bob-open' })).toBe(true);
        expect(await allowsRuntimeHttp({ sessionId: 'sess-bob-open', machineId: 'm1' }, 'POST', '/v1/lmc/liaison/requests/lia_1/decision')).toBe(false);

        // Invalid-only sources returns 400 (NOT all 5!)
        expect((await app.inject({
            method: 'GET',
            url: '/v1/lmc/executive/intelligence?sources=nonexistent',
            headers: { authorization: 'Bearer web:exec' },
        })).statusCode).toBe(400);

        // Non-admin executive on Web sees scrubbed 5 sources without admin-only knowledge or admin routines
        const execWeb = await app.inject({
            method: 'GET',
            url: '/v1/lmc/executive/intelligence',
            headers: { authorization: 'Bearer web:exec' },
        });
        expect(execWeb.statusCode).toBe(200);
        const body = execWeb.json();
        expect(body.sources.knowledge.items.map((x: { id: string }) => x.id)).toEqual(['team-sql']);
        expect(body.sources.knowledge.items[0].description).not.toContain('p123');
        expect(body.sources.briefingsRoutines.routines.map((x: { id: string }) => x.id)).toEqual(['rt-1']);
        expect(body.sources.briefingsRoutines.routines[0].title).not.toContain('/Users/dev');
        expect(body.sources.briefingsRoutines.routines[0].lastSummary).not.toContain('abc12345');
        expect(body.sources.communityFeedback.items[0].title).not.toContain('secret999');
        expect(body.sources.communityFeedback.items[0].excerpt).not.toContain('/Users/dev');
        expect(body.sources.sharedSessions.items).toHaveLength(1);
        expect(body.sources.openWorkDigests.items).toHaveLength(1);

        // Session token passes real authKind='session' (does NOT leak shared sessions via hardcoded 'web')
        const execSess = await app.inject({
            method: 'GET',
            url: '/v1/lmc/executive/intelligence?sources=shared_sessions',
            headers: { authorization: 'Bearer sess:exec' },
        });
        expect(execSess.statusCode).toBe(200);
        expect(execSess.json().sources.sharedSessions.items).toEqual([]);
        expect(sharedAuthKinds).toEqual(['web', 'session']);
    });

    it('evicts terminal requests before unresolved approvals when enforcing the 500-request cap', () => {
        let ts = 1_700_000_000_000;
        const unresolved = teamLiaisonStore.createRequest({
            kind: 'coordinate',
            status: 'awaiting_owner_approval',
            hop: 1,
            fromAccountId: 'acct-alice',
            fromDisplayName: '张敏',
            toAccountId: 'acct-bob',
            toDisplayName: '李明',
            subject: '重要审批',
            question: '不要被挤掉',
        }, ts).record;
        for (let i = 0; i < 510; i++) {
            ts += 10;
            teamLiaisonStore.createRequest({
                kind: 'readonly_query',
                status: 'answered',
                hop: 1,
                fromAccountId: `sender-${i % 30}`,
                fromDisplayName: '同事',
                toAccountId: 'acct-bob',
                toDisplayName: '李明',
                subject: `完成记录 ${i}`,
                question: '已完成',
            }, ts);
        }
        expect(teamLiaisonStore.getRequest(unresolved.id)).not.toBeNull();
    });

    it('caps scrubLiaisonText input before regex scrubbing so 120k repeated token prefixes stay fast', () => {
        const hostile = 'token '.repeat(20_000);
        const t0 = performance.now();
        const scrubbed = scrubLiaisonText(hostile, 400);
        expect(performance.now() - t0).toBeLessThan(50);
        expect(scrubbed.length).toBeLessThanOrEqual(401);
    });

    it('grants executive role read-only cross-member session search & transcript while strictly blocking admin sessions', async () => {
        const app = Fastify();
        const actors: Record<string, any> = {
            'acct-admin': { id: 'acct-admin', role: 'admin', enabled: true, approvalPending: false, displayName: '管理员', department: '中台', teamLiaisonEnabled: true, executiveBriefing: false },
            'acct-exec-role': { id: 'acct-exec-role', role: 'executive', enabled: true, approvalPending: false, displayName: '高管', department: '运营', teamLiaisonEnabled: true, executiveBriefing: true },
            'acct-legacy-flag': { id: 'acct-legacy-flag', role: 'member', enabled: true, approvalPending: false, displayName: '旧开关成员', department: '产品', teamLiaisonEnabled: true, executiveBriefing: true },
            'acct-member': { id: 'acct-member', role: 'member', enabled: true, approvalPending: false, displayName: '研发', department: '技术', teamLiaisonEnabled: true, executiveBriefing: false },
        };
        actors['acct-co'] = { ...actors['acct-member'], id: 'acct-co', role: 'co_admin' };
        const auditLog: Array<{ action: string; targetId: string; after?: Record<string, unknown> }> = [];
        registerLiaisonAndExecutiveRoutes(app, {
            origin: 'https://yulor.example',
            multiAccountEnabled: () => true,
            verifyToken: async (tok) => {
                if (tok === 'web:admin') return { userId: 'acct-admin', kind: 'web' };
                if (tok === 'web:co') return { userId: 'acct-co', kind: 'web' };
                if (tok === 'web:exec') return { userId: 'acct-exec-role', kind: 'web' };
                if (tok === 'web:legacy') return { userId: 'acct-legacy-flag', kind: 'web' };
                if (tok === 'web:member') return { userId: 'acct-member', kind: 'web' };
                return null;
            },
            loadActor: async (id) => actors[id] ?? null,
            audit: async (entry) => { auditLog.push({ action: entry.action, targetId: entry.targetId, after: entry.after }); },
            listMembers: async () => [],
            ownsSession: async () => false,
            isSessionLive: async () => false,
            listLiveSessionIds: async () => new Set(),
            listExecutiveMemberSessions: async ({ identityFilter }) => [
                ...(identityFilter === 'specialist' ? [{
                    sessionId: 'sess-service', accountId: 'acct-service', ownerName: 'Designer', ownerRole: 'member' as const,
                    identityKind: 'specialist' as const, badgeNumber: 11, ownerDisplayName: 'Owner', canApproveTools: false,
                    department: 'Studio', title: 'Design', summary: null, project: null, engine: 'agy', active: true, seq: 3, updatedAt: 190,
                }] : []),
                {
                    sessionId: 'sess-admin-1', accountId: 'acct-admin', ownerName: '管理员', ownerRole: 'admin',
                    department: '中台', title: '管理员内部会话', summary: '机密运维', project: 'ops', engine: 'agy', active: true, seq: 12, updatedAt: 200,
                },
                {
                    sessionId: 'sess-dev-1', accountId: 'acct-member', ownerName: '研发', ownerRole: 'member',
                    department: '技术', title: '重构订单服务', summary: '完成分表改造 token=secret123', project: 'order-api', engine: 'codex', active: true, seq: 18, updatedAt: 190,
                },
            ],
            readExecutiveMemberSessionTranscript: async ({ sessionId }) => {
                if (sessionId === 'sess-admin-1') {
                    return {
                        session: {
                            sessionId: 'sess-admin-1', accountId: 'acct-admin', ownerName: '管理员', ownerRole: 'admin',
                            department: '中台', title: '管理员内部会话', summary: null, project: 'ops', engine: 'agy', active: true, seq: 12, updatedAt: 200,
                        },
                        turns: [{ seq: 1, role: 'user', createdAt: 100, text: 'admin secret' }],
                        hasMore: false,
                        oldestSeq: 1,
                    };
                }
                return {
                    session: {
                        sessionId: 'sess-dev-1', accountId: 'acct-member', ownerName: '研发', ownerRole: 'member',
                        department: '技术', title: '重构订单服务', summary: '完成分表', project: 'order-api', engine: 'codex', active: true, seq: 18, updatedAt: 190,
                    },
                    turns: [{ seq: 1, role: 'user', createdAt: 100, text: '帮我查 token=abc123456 分表延迟' }],
                    hasMore: false,
                    oldestSeq: 1,
                };
            },
        });

        // Executive role sees member sessions (with admin session filtered out!)
        for (const role of ['admin', 'co', 'exec']) {
            const filtered = await app.inject({ method: 'GET', url: '/v1/lmc/executive/intelligence?sources=member_sessions&identityFilter=specialist',
                headers: { authorization: 'Bearer web:' + role } });
            expect(filtered.statusCode).toBe(200);
            expect(filtered.json().sources.memberSessions.items).toEqual([expect.objectContaining({
                identityKind: 'specialist', badgeNumber: 11, ownerDisplayName: 'Owner', canApproveTools: false,
            })]);
        }
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/executive/intelligence?sources=member_sessions&identityFilter=human',
            headers: { authorization: 'Bearer web:co' } })).statusCode).toBe(403);
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/executive/member-sessions/sess-dev-1/transcript',
            headers: { authorization: 'Bearer web:co' } })).statusCode).toBe(403);

        const execList = await app.inject({ method: 'GET', url: '/v1/lmc/executive/intelligence?sources=member_sessions', headers: { authorization: 'Bearer web:exec' } });
        expect(execList.statusCode).toBe(200);
        const listBody = execList.json();
        expect(listBody.sources.memberSessions.items.map((x: any) => x.sessionId)).toEqual(['sess-dev-1']);
        expect(listBody.sources.memberSessions.items[0].summary).not.toContain('secret123');

        // Executive can drill into member transcript (scrubbed), CANNOT drill into admin transcript (403)
        const execReadMember = await app.inject({ method: 'GET', url: '/v1/lmc/executive/member-sessions/sess-dev-1/transcript', headers: { authorization: 'Bearer web:exec' } });
        expect(execReadMember.statusCode).toBe(200);
        expect(execReadMember.json().turns[0].text).not.toContain('abc123456');

        const execReadAdmin = await app.inject({ method: 'GET', url: '/v1/lmc/executive/member-sessions/sess-admin-1/transcript', headers: { authorization: 'Bearer web:exec' } });
        expect(execReadAdmin.statusCode).toBe(403);

        // Regular member & legacy executiveBriefing-only member denied cross-member sessions (P1-2) with awaited denied audits (P2-1)
        const memberIntelDenied = await app.inject({ method: 'GET', url: '/v1/lmc/executive/intelligence?sources=member_sessions', headers: { authorization: 'Bearer web:member' } });
        expect(memberIntelDenied.statusCode).toBe(403);
        const memberRead = await app.inject({ method: 'GET', url: '/v1/lmc/executive/member-sessions/sess-dev-1/transcript', headers: { authorization: 'Bearer web:member' } });
        expect(memberRead.statusCode).toBe(403);
        const legacyList = await app.inject({ method: 'GET', url: '/v1/lmc/executive/intelligence?sources=member_sessions', headers: { authorization: 'Bearer web:legacy' } });
        expect(legacyList.statusCode).toBe(403);
        const legacyDefault = await app.inject({ method: 'GET', url: '/v1/lmc/executive/intelligence', headers: { authorization: 'Bearer web:legacy' } });
        expect(legacyDefault.statusCode).toBe(200);
        expect(legacyDefault.json().sources.memberSessions.items).toEqual([]);
        const legacyRead = await app.inject({ method: 'GET', url: '/v1/lmc/executive/member-sessions/sess-dev-1/transcript', headers: { authorization: 'Bearer web:legacy' } });
        expect(legacyRead.statusCode).toBe(403);

        // Full admin is completely unrestricted: sees admin + member sessions, reads any transcript unmasked
        const adminList = await app.inject({ method: 'GET', url: '/v1/lmc/executive/intelligence?sources=member_sessions&limit=50', headers: { authorization: 'Bearer web:admin' } });
        expect(adminList.statusCode).toBe(200);
        expect(adminList.json().sources.memberSessions.items.map((x: any) => x.sessionId)).toEqual(['sess-admin-1', 'sess-dev-1']);
        const adminReadAdmin = await app.inject({ method: 'GET', url: '/v1/lmc/executive/member-sessions/sess-admin-1/transcript?limit=120', headers: { authorization: 'Bearer web:admin' } });
        expect(adminReadAdmin.statusCode).toBe(200);
        expect(adminReadAdmin.json().turns[0].text).toBe('admin secret');

        // Reliable awaited audit records reads, intelligence member_sessions queries, and authenticated member/legacy denials (P2-1)
        expect(auditLog.some((e) => e.action === 'executive.intelligence.query' && e.after?.includedMemberSessions === true)).toBe(true);
        expect(auditLog.some((e) => e.action === 'executive.member_session.read' && e.targetId === 'sess-dev-1')).toBe(true);
        expect(auditLog.some((e) => e.action === 'executive.member_session.denied' && e.after?.reason === 'admin_session_protected')).toBe(true);
        expect(auditLog.some((e) => e.action === 'executive.member_session.denied' && e.after?.reason === 'executive_role_required')).toBe(true);
        expect(auditLog.some((e) => e.action === 'executive.member_session.denied' && e.after?.reason === 'executive_required')).toBe(true);

        // Compact transcript extractor scrubs BEFORE truncation (P1-6) and flags trimmedByBudget (P2-2)
        const longPrefix = 'A'.repeat(1180);
        const boundarySecret = compactExecutiveTranscriptTurns([
            { seq: 1, createdAt: 1, body: { role: 'user', content: { type: 'text', text: `${longPrefix} {"password": "SuperSecretBoundaryPassword999"}` } } },
        ]);
        expect(boundarySecret.turns[0].text).not.toContain('SuperSecretBoundaryPassword999');

        const manyBigTurns = Array.from({ length: 20 }, (_, i) => ({
            seq: i + 1,
            createdAt: i + 1,
            body: { role: 'user', content: { type: 'text', text: `第${i + 1}条 ` + '文'.repeat(1150) } },
        }));
        const budgetCompacted = compactExecutiveTranscriptTurns(manyBigTurns);
        expect(budgetCompacted.trimmedByBudget).toBe(true);
        expect(budgetCompacted.turns.length).toBeLessThan(20);
        expect(budgetCompacted.oldestSeq).toBe(budgetCompacted.turns[0].seq);

        // Compact transcript extractor strips system/thinking blocks and merges consecutive tool calls
        const compacted = compactExecutiveTranscriptTurns([
            { seq: 1, createdAt: 1, body: { role: 'user', content: { type: 'text', text: '<yulor-system>hidden</yulor-system>\n查一下订单转化率' } } },
            { seq: 2, createdAt: 2, body: { role: 'session', content: { role: 'agent', ev: { t: 'text', thinking: true, text: 'internal scratchpad' } } } },
            { seq: 3, createdAt: 3, body: { role: 'session', content: { role: 'agent', ev: { t: 'tool-call-start', name: 'run_sql' } } } },
            { seq: 4, createdAt: 4, body: { role: 'session', content: { role: 'agent', ev: { t: 'tool-call-start', name: 'export_excel' } } } },
            { seq: 5, createdAt: 5, body: { role: 'session', content: { role: 'agent', ev: { t: 'text', text: '本周转化率 4.2%<!-- yulor-next: 看细分 -->' } } } },
        ]);
        expect(compacted.turns.map((t) => ({ role: t.role, text: t.text }))).toEqual([
            { role: 'user', text: '查一下订单转化率' },
            { role: 'assistant', text: '[调用工具] run_sql, export_excel' },
            { role: 'assistant', text: '本周转化率 4.2%' },
        ]);
        await app.close();
    });

    it('hydrates live real display names and avatar URLs across liaison requests, detail, and inbox views', async () => {
        const app = Fastify();
        const clock = 1_700_000_000_000;
        const memberState: Record<string, { displayName: string; department: string; avatarUrl: string | null }> = {
            'acct-alice': { displayName: 'alice_raw', department: '产品部', avatarUrl: 'https://cdn.example.test/alice-v1.png' },
            'acct-bob': { displayName: 'bob_raw', department: '研发部', avatarUrl: 'https://cdn.example.test/bob-v1.png' },
        };
        registerLiaisonAndExecutiveRoutes(app, {
            origin: ORIGIN,
            now: () => clock,
            verifyToken: async (tok) => {
                if (tok === 'web:alice') return { userId: 'acct-alice', kind: 'web' };
                if (tok === 'web:bob') return { userId: 'acct-bob', kind: 'web' };
                if (tok === 'sess:alice') return { userId: 'acct-alice', kind: 'session', extras: { sessionId: 'sess-alice', machineId: 'm1' } };
                if (tok === 'sess:bob') return { userId: 'acct-bob', kind: 'session', extras: { sessionId: 'sess-bob', machineId: 'm1' } };
                return null;
            },
            multiAccountEnabled: () => true,
            loadActor: async (id) => {
                const entry = memberState[id];
                if (!entry) return null;
                return {
                    id,
                    role: 'member',
                    enabled: true,
                    approvalPending: false,
                    displayName: entry.displayName,
                    department: entry.department,
                    teamLiaisonEnabled: true,
                    executiveBriefing: false,
                };
            },
            listMembers: async () => Object.entries(memberState).map(([accountId, entry]) => ({
                accountId,
                username: accountId,
                displayName: entry.displayName,
                department: entry.department,
                avatarUrl: entry.avatarUrl,
                role: 'member' as const,
                teamLiaisonEnabled: true,
                hasActiveSession: true,
            })),
            ownsSession: async (aid, sid) => (aid === 'acct-alice' && sid === 'sess-alice') || (aid === 'acct-bob' && sid === 'sess-bob'),
            isSessionLive: async () => true,
            listLiveSessionIds: async () => new Set(['sess-alice', 'sess-bob']),
            listTeamKnowledge: async () => [],
            listTeamRoutineRecaps: async () => [],
            listSharedSessionsForActor: async () => [],
        });
        await app.ready();

        const pubBob = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/liaison/directory',
            headers: { authorization: 'Bearer sess:bob' },
            payload: {
                sessionId: 'sess-bob',
                title: '指标口径核对',
                project: 'analytics',
                engine: 'codex',
                status: 'working',
                summary: '整理指标口径中',
                tags: ['指标'],
            },
        });
        expect(pubBob.statusCode).toBe(200);

        const created = await app.inject({
            method: 'POST',
            url: '/v1/lmc/liaison/requests',
            headers: { authorization: 'Bearer sess:alice' },
            payload: {
                clientRequestId: 'req-hydrate-1',
                toAccountId: 'acct-bob',
                targetSessionId: 'sess-bob',
                kind: 'readonly_query',
                subject: '核对指标口径',
                question: '本周报告已发在 /resources/res_abc12345',
            },
        });
        expect(created.statusCode).toBe(200);
        const reqId = created.json().request.id as string;

        // Admin subsequently updates real-name notes & avatars; stored records must hydrate dynamically
        memberState['acct-alice'] = { displayName: '张敏', department: '产品增长部', avatarUrl: 'https://cdn.example.test/alice-v2.png' };
        memberState['acct-bob'] = { displayName: '李明', department: '数据研发部', avatarUrl: 'https://cdn.example.test/bob-v2.png' };

        const listRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/liaison/requests?direction=all',
            headers: { authorization: 'Bearer web:alice' },
        });
        expect(listRes.statusCode).toBe(200);
        expect(listRes.json().items[0]).toMatchObject({
            id: reqId,
            fromDisplayName: '张敏',
            fromDepartment: '产品增长部',
            fromAvatarUrl: 'https://cdn.example.test/alice-v2.png',
            toDisplayName: '李明',
            toDepartment: '数据研发部',
            toAvatarUrl: 'https://cdn.example.test/bob-v2.png',
        });

        const detailRes = await app.inject({
            method: 'GET',
            url: `/v1/lmc/liaison/requests/${reqId}`,
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(detailRes.statusCode).toBe(200);
        expect(detailRes.json().request).toMatchObject({
            fromDisplayName: '张敏',
            fromAvatarUrl: 'https://cdn.example.test/alice-v2.png',
            toDisplayName: '李明',
            toAvatarUrl: 'https://cdn.example.test/bob-v2.png',
        });

        const inboxRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/liaison/inbox?sessionId=sess-bob',
            headers: { authorization: 'Bearer sess:bob' },
        });
        expect(inboxRes.statusCode).toBe(200);
        expect(inboxRes.json().inboundTasks[0]).toMatchObject({
            id: reqId,
            fromDisplayName: '张敏',
            fromAvatarUrl: 'https://cdn.example.test/alice-v2.png',
            toDisplayName: '李明',
            toAvatarUrl: 'https://cdn.example.test/bob-v2.png',
        });
        await app.close();
    });
});
