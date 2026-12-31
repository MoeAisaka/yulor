import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { buildSessionCollaborationView, registerSessionCollaborationRoutes } from './collaboration';
import type { DigitalSpecialist, SpecialistRun } from './specialists/types';
import type { LiaisonRequestRecord } from './liaison/store';

function makeSpecialist(overrides: Partial<DigitalSpecialist> = {}): DigitalSpecialist {
    return {
        id: 'sp_xiaoren0001',
        badgeNumber: 1,
        slug: 'xiaoren',
        name: '研发小仁',
        role: '缺陷自动值守',
        duty: '巡检缺陷并定位根因',
        description: '',
        icon: 'code',
        avatarFile: '1046cf43c63241eeb7f8b722b7afe77f.webp',
        enabled: true,
        ownerAccountId: 'acct-owner',
        serviceAccountId: 'acct-svc-xiaoren',
        approverAccountIds: ['acct-approver'],
        audience: { mode: 'all', deptIds: [], accountIds: [], excludeAccountIds: [] },
        execution: {
            machineId: 'm-1',
            directory: '/repo',
            agent: 'agy',
            useWorktree: false,
            permissionMode: 'read-only',
            allowedMarketplaceItemIds: [],
            systemInstructions: '',
        },
        triggers: { manualEnabled: true, schedule: null, webhook: null },
        delivery: { showInReadingRoom: true, notifyOwnerOnComplete: false },
        createdAt: 1000,
        updatedAt: 1000,
        createdBy: 'acct-owner',
        ...overrides,
    };
}

function makeRun(overrides: Partial<SpecialistRun> = {}): SpecialistRun {
    return {
        id: 'sr_run0000000001',
        specialistId: 'sp_xiaoren0001',
        specialistName: '研发小仁',
        specialistRole: '缺陷自动值守',
        specialistIcon: 'code',
        triggerKind: 'manual',
        triggeredByAccountId: 'acct-member',
        triggeredByName: 'Alice',
        sourceSessionId: 'sess-main',
        inputTitle: '排查报错日志',
        inputPrompt: 'secret prompt',
        contextSummary: null,
        status: 'running',
        machineId: 'm-1',
        sessionId: 'sess-spec-1',
        progressNote: '正在拉取日志',
        summary: null,
        error: null,
        deliverables: [],
        pendingApproval: null,
        approvalHistory: [],
        createdAt: 2000,
        updatedAt: 3000,
        completedAt: null,
        ...overrides,
    };
}

function makeLiaison(overrides: Partial<LiaisonRequestRecord> = {}): LiaisonRequestRecord {
    return {
        id: 'lia_1',
        clientRequestId: null,
        kind: 'readonly_query',
        status: 'pending_auto',
        hop: 1,
        dispatchAttempt: 1,
        fromAccountId: 'acct-member',
        fromSessionId: 'sess-main',
        fromDisplayName: 'Alice',
        fromDepartment: '研发部',
        toAccountId: 'acct-bob',
        toDisplayName: 'Bob',
        toDepartment: '产品部',
        targetSessionId: 'sess-bob-1',
        approvedTargetSessionId: null,
        subject: '确认发版窗口',
        question: '今晚发版吗？',
        contextSnippet: null,
        fallbackDigest: null,
        fallbackDigestSessionId: null,
        escalatedReason: null,
        answer: null,
        answerSource: null,
        answeredBySessionId: null,
        inboundClaimedBySessionId: null,
        inboundFirstClaimedAt: null,
        inboundClaimedAt: null,
        inboundAckedAt: null,
        outboundClaimedAt: null,
        outboundAckedAt: null,
        approvedAt: null,
        deliveredToTargetAt: null,
        replyDeliveredToSenderAt: null,
        createdAt: 2000,
        updatedAt: 4000,
        resolvedAt: null,
        ...overrides,
    };
}

describe('session collaboration aggregation', () => {
    it('returns empty summary when session has no specialist runs or liaison threads', () => {
        const view = buildSessionCollaborationView({
            sessionId: 'sess-solo',
            viewerAccountId: 'acct-member',
            viewerRole: 'member',
            specialistsById: new Map(),
            runsForSession: [],
            liaisonRequestsForSession: [],
            nowMs: 10_000,
        });
        expect(view.summary).toEqual({
            totalParticipants: 0,
            activeCount: 0,
            needsAttentionCount: 0,
            specialistCount: 0,
            colleagueCount: 0,
        });
        expect(view.specialists).toEqual([]);
        expect(view.colleagues).toEqual([]);
    });

    it('omits deleted specialists even for admins and leaves the audit runs untouched', () => {
        const runs = [makeRun({ status: 'needs_approval' })];
        const view = buildSessionCollaborationView({
            sessionId: 'sess-main', viewerAccountId: 'admin', viewerRole: 'admin',
            specialistsById: new Map(), runsForSession: runs, liaisonRequestsForSession: [],
        });
        expect(view.specialists).toEqual([]);
        expect(view.summary).toMatchObject({ specialistCount: 0, activeCount: 0, needsAttentionCount: 0, totalParticipants: 0 });
        expect(runs).toHaveLength(1);
    });

    it('prefers a newer completed specialist run over an older failed run for the same specialist', () => {
        const spec = makeSpecialist();
        const view = buildSessionCollaborationView({
            sessionId: 'sess-main',
            viewerAccountId: 'acct-owner',
            viewerRole: 'admin',
            specialistsById: new Map([[spec.id, spec]]),
            runsForSession: [
                makeRun({
                    id: 'sr_old_failed',
                    status: 'failed',
                    inputTitle: 'Older failed run',
                    summary: null,
                    error: 'Old historical blocker',
                    updatedAt: 4_000,
                }),
                makeRun({
                    id: 'sr_new_completed',
                    status: 'completed',
                    inputTitle: 'Newer completed run',
                    summary: 'Latest task succeeded cleanly',
                    error: null,
                    updatedAt: 9_000,
                }),
            ],
            liaisonRequestsForSession: [],
        });
        expect(view.specialists).toHaveLength(1);
        expect(view.specialists[0]).toMatchObject({
            status: 'completed',
            latestRunId: 'sr_new_completed',
            latestTitle: 'Newer completed run',
            summary: 'Latest task succeeded cleanly',
            error: null,
            totalRuns: 2,
        });
    });

    it('keeps the parent visible when the child worker query fails', async () => {
        const app = Fastify();
        const listChildWorkers = vi.fn(async () => { throw new Error('unavailable'); });
        registerSessionCollaborationRoutes(app, {
            authenticate: async () => ({ accountId: 'acct-owner', role: 'member', kind: 'web' }),
            canReadSession: async () => true, listSpecialists: () => [makeSpecialist()],
            listSpecialistRunsForSession: () => [makeRun()], listLiaisonRequestsForSession: () => [],
            listChildWorkers, resolveReadableSessionIds: async () => new Set(['sess-spec-1']),
        });
        try {
            const res = await app.inject({ method: 'GET', url: '/v1/lmc/sessions/sess-main/collaboration' });
            expect(listChildWorkers).toHaveBeenCalledOnce();
            expect(res.statusCode).toBe(200);
            expect(res.json().specialists).toMatchObject([{ specialistSessionId: 'sess-spec-1', activeCount: 1 }]);
            expect(res.json().specialists[0].childWorkers ?? []).toEqual([]);
        } finally { await app.close(); }
    });

    it('joins exact child slots across orders and checks readability separately from run detail access', async () => {
        const app = Fastify();
        const spec = makeSpecialist({ serviceAccountId: 'service' });
        const runs = [
            makeRun({ sessionId: 'primary', updatedAt: 6000 }),
            makeRun({ id: 'earlier', sessionId: 'previous', triggeredByAccountId: 'another' }),
            makeRun({ id: 'unbound', sessionId: null, status: 'completed' }),
            makeRun({ id: 'deleted', sessionId: 'gone', specialistId: 'missing' }),
            makeRun({ id: 'unrelated', sessionId: 'unrelated', sourceSessionId: 'other' }),
        ];
        const worker = (id: string, tag: string, accountId = 'service', active = true) =>
            ({ id, accountId, tag, active, updatedAt: new Date(5400) });
        const listChildWorkers = vi.fn(async () => [
            worker('closed', 'closed-worker:primary:0'),
            worker('invalid', 'specialist-worker:primary:2'),
            worker('older', 'specialist-worker:previous:1'),
            worker('second', 'specialist-worker:primary:1', 'service', false),
            worker('first', 'specialist-worker:primary:0'),
            worker('wrong-owner', 'specialist-worker:primary:0', 'wrong'),
            worker('nested', 'specialist-worker:first:0'),
        ]);
        const resolveReadableSessionIds = vi.fn(async (viewer: string, _kind: string, _ids: string[]) => {
            if (viewer === 'failed-lookup') throw new Error('unavailable');
            return new Set(viewer === 'reader' ? ['primary', 'second'] : ['first', 'older']);
        });
        registerSessionCollaborationRoutes(app, {
            authenticate: async auth => ({ accountId: auth!, role: auth === 'failed-lookup' ? 'admin' : 'member', kind: 'web' }),
            canReadSession: async () => true, listSpecialists: () => [spec], listSpecialistRunsForSession: () => runs,
            listLiaisonRequestsForSession: () => [], listChildWorkers, resolveReadableSessionIds,
        });
        const view = async (viewer: string) => {
            const res = await app.inject({ method: 'GET', url: '/v1/lmc/sessions/sess-main/collaboration',
                headers: { authorization: viewer } });
            expect(res.statusCode).toBe(200);
            expect(res.json().specialists).toHaveLength(1);
            return res.json().specialists[0];
        };
        try {
            const owner = await view('acct-owner');
            expect(listChildWorkers).toHaveBeenCalledWith([{ accountId: 'service', tags: [
                'specialist-worker:primary:0', 'specialist-worker:primary:1',
                'specialist-worker:previous:0', 'specialist-worker:previous:1',
            ] }]);
            expect(new Set(resolveReadableSessionIds.mock.calls[0][2])).toEqual(
                new Set(['primary', 'previous', 'first', 'second', 'older']));
            expect(owner.childWorkers).toEqual([
                { sessionId: 'first', slot: 0, active: true, updatedAt: 5400, canOpenSession: true },
                { sessionId: 'second', slot: 1, active: false, updatedAt: 5400, canOpenSession: false },
                { sessionId: 'older', slot: 1, active: true, updatedAt: 5400, canOpenSession: true },
            ]);
            expect((await view('acct-member')).childWorkers).toEqual(owner.childWorkers.slice(0, 2));
            expect((await view('reader')).childWorkers).toMatchObject([
                { sessionId: 'first', canOpenSession: false }, { sessionId: 'second', canOpenSession: true },
            ]);
            expect((await view('bystander')).childWorkers).toBeUndefined();
            expect((await view('failed-lookup')).childWorkers.map((w: any) => w.canOpenSession)).toEqual([false, false, false]);
        } finally { await app.close(); }
    });

    it('aggregates specialists and colleagues with priority ordering, bidirectional direction, and ACL enforcement', () => {
        const sp1 = makeSpecialist({ id: 'sp_xiaoren0001', name: '研发小仁' });
        const sp2 = makeSpecialist({
            id: 'sp_xiaorui0002',
            slug: 'xiaorui',
            name: '数分小瑞',
            role: '数据分析',
            icon: 'analytics',
            serviceAccountId: 'acct-svc-xiaorui',
            avatarFile: null,
        });
        const runs: SpecialistRun[] = [
            makeRun({ id: 'sr_completed0001', specialistId: 'sp_xiaoren0001', status: 'completed', summary: '已完成排查', updatedAt: 2500 }),
            makeRun({ id: 'sr_running000002', specialistId: 'sp_xiaoren0001', status: 'running', sessionId: 'sess-spec-run', updatedAt: 5000 }),
            makeRun({
                id: 'sr_approval0003',
                specialistId: 'sp_xiaorui0002',
                specialistName: '数分小瑞',
                specialistRole: '数据分析',
                specialistIcon: 'analytics',
                triggeredByAccountId: 'acct-other',
                status: 'needs_approval',
                sessionId: 'sess-spec-approval',
                pendingApproval: {
                    id: 'ap_123456',
                    reason: '需要写库授权',
                    proposedAction: '执行数据导出',
                    requestedAt: 6000,
                    resolvedAt: null,
                    resolvedByAccountId: null,
                    resolvedByName: null,
                    decision: null,
                    note: null,
                },
                updatedAt: 6000,
            }),
            // Unrelated source session run must be ignored
            makeRun({ id: 'sr_other00000004', sourceSessionId: 'sess-other', status: 'running' }),
        ];

        const liaisons: LiaisonRequestRecord[] = [
            makeLiaison({ id: 'lia_out', fromSessionId: 'sess-main', toAccountId: 'acct-bob', toDisplayName: 'Bob', status: 'answered', updatedAt: 3000 }),
            makeLiaison({
                id: 'lia_in_same_colleague',
                fromAccountId: 'acct-bob',
                fromSessionId: 'sess-bob-9',
                fromDisplayName: 'Bob',
                fromDepartment: '产品部',
                toAccountId: 'acct-member',
                toDisplayName: 'Alice',
                targetSessionId: 'sess-main',
                status: 'awaiting_owner_approval',
                kind: 'coordinate',
                subject: '请协助核对接口字段',
                updatedAt: 7000,
            }),
            makeLiaison({
                id: 'lia_out_carol',
                fromAccountId: 'acct-member',
                fromSessionId: 'sess-main',
                toAccountId: 'acct-carol',
                toDisplayName: 'Carol',
                toDepartment: '设计部',
                status: 'pending_auto',
                subject: '确认图标规范',
                updatedAt: 5500,
            }),
        ];

        const view = buildSessionCollaborationView({
            sessionId: 'sess-main',
            viewerAccountId: 'acct-member',
            viewerRole: 'member',
            specialistsById: new Map([[sp1.id, sp1], [sp2.id, sp2]]),
            runsForSession: runs,
            liaisonRequestsForSession: liaisons,
            avatarUrlsByAccountId: new Map([['acct-bob', 'https://cdn.example.test/bob.png']]),
            readableSpecialistSessionIds: new Set(['sess-spec-run']),
            nowMs: 9000,
        });

        expect(view.summary).toEqual({
            totalParticipants: 4,
            activeCount: 4,
            needsAttentionCount: 2,
            specialistCount: 2,
            colleagueCount: 2,
        });

        // Needs approval specialist ranks first, but member did not trigger it and lacks approval/read grant -> details redacted
        expect(view.specialists[0]).toMatchObject({
            specialistId: 'sp_xiaorui0002',
            status: 'needs_approval',
            serviceAccountId: 'acct-svc-xiaorui',
            canOpenSession: false,
            specialistSessionId: null,
            canApprove: false,
            latestRunId: '',
            latestTitle: '',
            progressNote: null,
            summary: null,
            error: null,
            pendingApproval: null,
        });
        // Running specialist ranks second, with read grant and avatar URL
        expect(view.specialists[1]).toMatchObject({
            specialistId: 'sp_xiaoren0001',
            status: 'running',
            totalRuns: 2,
            activeCount: 1,
            serviceAccountId: 'acct-svc-xiaoren',
            avatarUrl: '/v1/lmc/specialists/assets/1046cf43c63241eeb7f8b722b7afe77f.webp',
            canOpenSession: true,
            specialistSessionId: 'sess-spec-run',
        });

        // Bidirectional colleague with needs_approval ranks first
        expect(view.colleagues[0]).toMatchObject({
            accountId: 'acct-bob',
            displayName: 'Bob',
            avatarUrl: 'https://cdn.example.test/bob.png',
            direction: 'both',
            status: 'needs_approval',
            requestCount: 2,
            activeCount: 1,
            latestSubject: '请协助核对接口字段',
        });
        expect(view.colleagues[1]).toMatchObject({
            accountId: 'acct-carol',
            direction: 'outbound',
            status: 'active',
            requestCount: 1,
        });
    });

    it('enforces auth, session readability, and confidential fail-closed behavior on HTTP route', async () => {
        const app = Fastify();
        const sp = makeSpecialist();
        registerSessionCollaborationRoutes(app, {
            authenticate: async (auth) => {
                if (auth === 'Bearer web:alice') return { accountId: 'acct-member', role: 'member', kind: 'web' };
                if (auth === 'Bearer bot:group') return { accountId: 'acct-member', role: 'member', kind: 'session', isConfidentialOrBot: true };
                return null;
            },
            canReadSession: async (_acct, sid) => sid === 'sess-main',
            listSpecialists: () => [sp],
            listSpecialistRunsForSession: (sid) => sid === 'sess-main' ? [makeRun()] : [],
            listLiaisonRequestsForSession: () => [],
        });

        const unauth = await app.inject({ method: 'GET', url: '/v1/lmc/sessions/sess-main/collaboration' });
        expect(unauth.statusCode).toBe(401);

        const missing = await app.inject({
            method: 'GET',
            url: '/v1/lmc/sessions/sess-foreign/collaboration',
            headers: { authorization: 'Bearer web:alice' },
        });
        expect(missing.statusCode).toBe(404);

        const botRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/sessions/sess-main/collaboration',
            headers: { authorization: 'Bearer bot:group' },
        });
        expect(botRes.statusCode).toBe(200);
        expect(botRes.json().summary.totalParticipants).toBe(0);

        const okRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/sessions/sess-main/collaboration',
            headers: { authorization: 'Bearer web:alice' },
        });
        expect(okRes.statusCode).toBe(200);
        expect(okRes.json().summary.specialistCount).toBe(1);
        expect(okRes.json().specialists[0].serviceAccountId).toBe('acct-svc-xiaoren');
        await app.close();
    });

    it('redacts specialist run details and colleague liaison subjects for unauthorized read-only shared session viewers', () => {
        const sp = makeSpecialist();
        const run = makeRun({
            triggeredByAccountId: 'acct-alice',
            status: 'failed',
            inputTitle: '机密数据库告警',
            progressNote: '内部日志详情',
            summary: '泄露的汇总内容',
            error: '敏感连接串报错',
            pendingApproval: null,
        });
        const liaison = makeLiaison({
            fromAccountId: 'acct-alice',
            toAccountId: 'acct-bob',
            subject: '绝密薪资核对议题',
            status: 'answered',
        });

        const bystanderView = buildSessionCollaborationView({
            sessionId: 'sess-main',
            viewerAccountId: 'acct-bystander',
            viewerRole: 'member',
            specialistsById: new Map([[sp.id, sp]]),
            runsForSession: [run],
            liaisonRequestsForSession: [liaison],
            readableSpecialistSessionIds: new Set(),
        });

        expect(bystanderView.specialists[0]).toMatchObject({
            specialistId: sp.id,
            status: 'failed',
            latestRunId: '',
            latestTitle: '',
            progressNote: null,
            summary: null,
            error: null,
            pendingApproval: null,
            specialistSessionId: null,
            canOpenSession: false,
            canApprove: false,
        });
        expect(bystanderView.colleagues[0]).toMatchObject({
            accountId: 'acct-bob',
            status: 'answered',
            latestRequestId: '',
            latestSubject: '',
        });

        // Approver/admin still sees full details
        const adminView = buildSessionCollaborationView({
            sessionId: 'sess-main',
            viewerAccountId: 'acct-admin',
            viewerRole: 'admin',
            specialistsById: new Map([[sp.id, sp]]),
            runsForSession: [run],
            liaisonRequestsForSession: [liaison],
            readableSpecialistSessionIds: new Set(['sess-spec-1']),
        });
        expect(adminView.specialists[0].summary).toBe('泄露的汇总内容');
        expect(adminView.specialists[0].error).toBe('敏感连接串报错');
        expect(adminView.colleagues[0].latestSubject).toBe('绝密薪资核对议题');

        // Primary run with null sessionId must NOT inherit read permission from a sibling run's readable sessionId
        const olderReadableRun = makeRun({
            id: 'sr_old_readable',
            triggeredByAccountId: 'acct-bystander',
            status: 'completed',
            sessionId: 'sess-spec-old',
            updatedAt: 1000,
        });
        const newerPrimaryNoSession = makeRun({
            id: 'sr_new_secret',
            triggeredByAccountId: 'acct-alice',
            status: 'failed',
            sessionId: null,
            error: '不应泄露的新错误',
            updatedAt: 5000,
        });
        const splitGrantView = buildSessionCollaborationView({
            sessionId: 'sess-main',
            viewerAccountId: 'acct-bystander',
            viewerRole: 'member',
            specialistsById: new Map([[sp.id, sp]]),
            runsForSession: [olderReadableRun, newerPrimaryNoSession],
            liaisonRequestsForSession: [],
            readableSpecialistSessionIds: new Set(['sess-spec-old']),
        });
        expect(splitGrantView.specialists[0]).toMatchObject({
            specialistId: sp.id,
            status: 'failed',
            latestRunId: '',
            latestTitle: '',
            error: null,
            specialistSessionId: null,
            canOpenSession: false,
        });

        // Live real-name map overrides stale stored colleague displayName
        const hydratedView = buildSessionCollaborationView({
            sessionId: 'sess-main',
            viewerAccountId: 'acct-alice',
            viewerRole: 'member',
            specialistsById: new Map(),
            runsForSession: [],
            liaisonRequestsForSession: [liaison],
            displayNamesByAccountId: new Map([['acct-bob', '李明']]),
            avatarUrlsByAccountId: new Map([['acct-bob', 'https://cdn.example.test/liming.png']]),
        });
        expect(hydratedView.colleagues[0]).toMatchObject({
            accountId: 'acct-bob',
            displayName: '李明',
            avatarUrl: 'https://cdn.example.test/liming.png',
        });
    });
});
