import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    buildApprovalCardParamMap,
    buildSessionApprovalCardDescriptor,
    createDingtalkApprovalCardManager,
    type ApprovalCardActionOutcome,
    type ApprovalCardDescriptor,
} from './approvalCards';
import {
    notifyLiaisonApprovalRequired,
    notifyMarketplacePendingReview,
    notifyMissionApprovalRequired,
    notifyPendingMemberApproval,
    notifySessionEventDingtalk,
    notifySpecialistApprovalRequired,
    resetNotificationCooldownsForTests,
    type UnifiedNotifierDeps,
} from '../../notifications/service';
import { notificationPrefsStore } from '../../notifications/store';

function mockFetchOk() {
    const calls: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
    const fetch = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        calls.push({
            url,
            method: init?.method ?? 'GET',
            body: init?.body ? JSON.parse(init.body) : {},
        });
        return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ success: true }),
        };
    });
    return { fetch, calls };
}

function callbackPayload(outTrackId: string, opts: {
    userId?: string;
    corpId?: string;
    spaceType?: string;
    slot?: string;
} = {}): Record<string, unknown> {
    return {
        outTrackId,
        userId: opts.userId ?? 'staff001',
        corpId: opts.corpId ?? 'dingCORP1',
        spaceType: opts.spaceType ?? 'IM_ROBOT',
        content: {
            cardPrivateData: {
                params: { slot: opts.slot ?? 'b0' },
            },
        },
    };
}

describe('DingTalk interactive approval cards', () => {
    const tempDirs: string[] = [];

    afterEach(() => {
        resetNotificationCooldownsForTests();
        for (const dir of tempDirs.splice(0)) {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    function makeStorePath(): string {
        const dir = mkdtempSync(join(tmpdir(), 'yulor-dt-appr-'));
        tempDirs.push(dir);
        return join(dir, 'approval-cards.json');
    }

    it('builds flat control-card params with cleared unused slots and clean labels', () => {
        const params = buildApprovalCardParamMap({
            title: '新成员待分配权限',
            body: '成员信息',
            buttons: [
                { label: '按默认预设批准', primary: true },
                { label: '暂不通过（停用）' },
            ],
        });
        expect(params.b0).toBe('按默认预设批准');
        expect(params.c0).toBe('blue');
        expect(params.b1).toBe('暂不通过（停用）');
        expect(params.c1).toBe('gray');
        expect(params.b2).toBe('');
        expect(params.b11).toBe('');
        expect(params.f0).toBe('');
        expect(params.f3).toBe('');
    });

    it('delivers, persists across restarts, executes action, and clears all sibling cards', async () => {
        const storePath = makeStorePath();
        const { fetch, calls } = mockFetchOk();
        const executeAction = vi.fn(async (): Promise<ApprovalCardActionOutcome> => ({
            outcome: 'resolved',
            statusLine: '已由 管理员A 审核通过并发布',
        }));

        const makeManager = () => createDingtalkApprovalCardManager({
            storePath,
            fetch: fetch as any,
            resolveDeliveryChannel: async () => ({
                botScope: 'company',
                corpId: 'dingCORP1',
                robotCode: 'dingAPP1',
                cardTemplateId: 'tpl-ctrl-1.schema',
                getAppToken: async () => 'tok-1',
            }),
            resolveCardToken: async () => async () => 'tok-1',
            verifyActor: async ({ accountId }) => ({
                accountId,
                role: 'admin',
                displayName: accountId === 'admin-1' ? '管理员A' : '管理员B',
            }),
            executeAction,
        });

        const mgr1 = makeManager();
        const descriptor: ApprovalCardDescriptor = {
            kind: 'marketplace',
            targetKey: 'marketplace:item-42',
            title: '能力市场共创待审核',
            body: '- **能力**：SQL 助手',
            buttons: [
                { action: 'approve', label: '审核通过并发布', primary: true },
                { action: 'reject', label: '退回修改' },
            ],
            meta: { sharedItemId: 'item-42' },
        };

        // Deliver to two admins (sibling cards)
        expect(await mgr1.deliverCard({ accountId: 'admin-1', staffId: 'staff001', descriptor })).toBe(true);
        expect(await mgr1.deliverCard({ accountId: 'admin-2', staffId: 'staff002', descriptor })).toBe(true);
        expect(calls).toHaveLength(2);
        const track1 = String(calls[0].body.outTrackId);
        const track2 = String(calls[1].body.outTrackId);

        // Simulate server restart: new manager loads persisted store
        const mgr2 = makeManager();
        // Unknown card falls through to normal bot control panel
        expect(await mgr2.handleCallback(callbackPayload('unrelated-control-card'), { botScope: 'company' })).toBe(false);

        // Admin 1 clicks b0 (approve)
        expect(await mgr2.handleCallback(callbackPayload(track1, { userId: 'staff001', slot: 'b0' }), { botScope: 'company' })).toBe(true);
        expect(executeAction).toHaveBeenCalledTimes(1);

        // Both sibling cards received PUT updates with cleared buttons and verdict banner
        const updates = calls.filter((c) => c.method === 'PUT');
        expect(updates).toHaveLength(2);
        const updatedTracks = updates.map((u) => u.body.outTrackId).sort();
        expect(updatedTracks).toEqual([track1, track2].sort());
        for (const u of updates) {
            const map = (u.body.cardData as { cardParamMap: Record<string, string> }).cardParamMap;
            expect(map.b0).toBe('');
            expect(map.b1).toBe('');
            expect(map.body).toContain('已由 管理员A 审核通过并发布');
        }

        // Late click by Admin 2 on sibling card does NOT re-execute action
        expect(await mgr2.handleCallback(callbackPayload(track2, { userId: 'staff002', slot: 'b1' }), { botScope: 'company' })).toBe(true);
        expect(executeAction).toHaveBeenCalledTimes(1);
    });

    it('rejects group callbacks, wrong staffId, wrong botScope, expired cards, and concurrent double-taps', async () => {
        const storePath = makeStorePath();
        const { fetch, calls } = mockFetchOk();
        let nowMs = 1_700_000_000_000;
        let releaseFirst!: () => void;
        const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
        const executeAction = vi.fn(async (): Promise<ApprovalCardActionOutcome> => {
            await firstGate;
            return { outcome: 'resolved', statusLine: '已批准放行' };
        });

        const mgr = createDingtalkApprovalCardManager({
            storePath,
            fetch: fetch as any,
            now: () => nowMs,
            resolveDeliveryChannel: async () => ({
                botScope: 'company',
                corpId: 'dingCORP1',
                robotCode: 'dingAPP1',
                cardTemplateId: 'tpl-ctrl-1.schema',
                getAppToken: async () => 'tok-1',
            }),
            resolveCardToken: async () => async () => 'tok-1',
            verifyActor: async ({ accountId }) => ({ accountId, role: 'member', displayName: '成员' }),
            executeAction,
        });

        await mgr.deliverCard({
            accountId: 'u-1',
            staffId: 'staff001',
            descriptor: {
                kind: 'mission',
                targetKey: 'mission:m1:a1',
                title: '自主任务红灯审批',
                body: '待审批',
                buttons: [{ action: 'approve', label: '批准放行', primary: true }],
                meta: { missionId: 'm1', approvalId: 'a1' },
                ttlMs: 60_000,
            },
        });
        const track = String(calls[0].body.outTrackId);

        // Group chat callback swallowed
        expect(await mgr.handleCallback(callbackPayload(track, { spaceType: 'IM_GROUP' }), { botScope: 'company' })).toBe(true);
        // Wrong userId swallowed
        expect(await mgr.handleCallback(callbackPayload(track, { userId: 'staff999' }), { botScope: 'company' })).toBe(true);
        // Wrong corpId swallowed
        expect(await mgr.handleCallback(callbackPayload(track, { corpId: 'dingOTHER' }), { botScope: 'company' })).toBe(true);
        // Wrong botScope swallowed
        expect(await mgr.handleCallback(callbackPayload(track), { botScope: 'personal', personalOwnerAccountId: 'u-1' })).toBe(true);
        // Unknown slot swallowed
        expect(await mgr.handleCallback(callbackPayload(track, { slot: 'b9' }), { botScope: 'company' })).toBe(true);
        expect(executeAction).not.toHaveBeenCalled();

        // Concurrent double-tap executes once only
        const p1 = mgr.handleCallback(callbackPayload(track, { slot: 'b0' }), { botScope: 'company' });
        const p2 = mgr.handleCallback(callbackPayload(track, { slot: 'b0' }), { botScope: 'company' });
        releaseFirst();
        await Promise.all([p1, p2]);
        expect(executeAction).toHaveBeenCalledTimes(1);

        // Expired card refuses execution
        await mgr.deliverCard({
            accountId: 'u-1',
            staffId: 'staff001',
            descriptor: {
                kind: 'mission',
                targetKey: 'mission:m2:a2',
                title: '过期审批',
                body: '待审批',
                buttons: [{ action: 'approve', label: '批准放行', primary: true }],
                meta: { missionId: 'm2', approvalId: 'a2' },
                ttlMs: 10_000,
            },
        });
        const expTrack = String(calls.filter((c) => c.method === 'POST')[1].body.outTrackId);
        nowMs += 20_000;
        expect(await mgr.handleCallback(callbackPayload(expTrack, { slot: 'b0' }), { botScope: 'company' })).toBe(true);
        expect(executeAction).toHaveBeenCalledTimes(1);
    });

    it('keeps buttons on retryable_error and clears on revoked actor', async () => {
        const storePath = makeStorePath();
        const { fetch, calls } = mockFetchOk();
        let actorValid = true;
        let mode: 'retry' | 'ok' = 'retry';

        const mgr = createDingtalkApprovalCardManager({
            storePath,
            fetch: fetch as any,
            resolveDeliveryChannel: async () => ({
                botScope: 'company',
                corpId: 'dingCORP1',
                robotCode: 'dingAPP1',
                cardTemplateId: 'tpl-ctrl-1.schema',
                getAppToken: async () => 'tok-1',
            }),
            resolveCardToken: async () => async () => 'tok-1',
            verifyActor: async ({ accountId }) => (actorValid ? { accountId, role: 'member', displayName: '成员' } : null),
            executeAction: async () => mode === 'retry'
                ? { outcome: 'retryable_error', statusLine: '暂无在线开放会话' }
                : { outcome: 'resolved', statusLine: '已批准' },
        });

        await mgr.deliverCard({
            accountId: 'u-1',
            staffId: 'staff001',
            descriptor: {
                kind: 'liaison',
                targetKey: 'liaison:req-1',
                title: '协同待确认',
                body: '协同内容',
                buttons: [
                    { action: 'approve_ai', label: '批准 AI 应答', primary: true },
                    { action: 'decline', label: '婉拒' },
                ],
                meta: { requestId: 'req-1' },
            },
        });
        const track = String(calls[0].body.outTrackId);

        // Retryable error keeps buttons & primary color
        await mgr.handleCallback(callbackPayload(track, { slot: 'b0' }), { botScope: 'company' });
        const retryUpdate = calls.filter((c) => c.method === 'PUT')[0];
        const retryMap = (retryUpdate.body.cardData as { cardParamMap: Record<string, string> }).cardParamMap;
        expect(retryMap.b0).toBe('批准 AI 应答');
        expect(retryMap.c0).toBe('blue');
        expect(retryMap.b1).toBe('婉拒');
        expect(retryMap.body).toContain('暂无在线开放会话');

        // Revoked actor clears buttons and refuses
        actorValid = false;
        mode = 'ok';
        await mgr.handleCallback(callbackPayload(track, { slot: 'b0' }), { botScope: 'company' });
        const revokeUpdate = calls.filter((c) => c.method === 'PUT')[1];
        const revokeMap = (revokeUpdate.body.cardData as { cardParamMap: Record<string, string> }).cardParamMap;
        expect(revokeMap.b0).toBe('');
        expect(revokeMap.body).toContain('操作未执行');
    });

    it('builds session permission and <=4-option question cards without leaking raw args', () => {
        // Permission card (never dumps raw bash command)
        const perm = buildSessionApprovalCardDescriptor({
            sessionId: 'sess-1',
            kind: 'permission',
            sessionTitle: '核心发布会话',
            summaryBody: 'Bash 需要确认',
            sessionUrl: 'https://yulor.example/session/sess-1',
            agentState: {
                requests: {
                    'req-1': {
                        tool: 'Bash',
                        arguments: { command: 'export SECRET_TOKEN=abc123 && deploy.sh' },
                        createdAt: 100,
                    },
                },
            },
        });
        expect(perm).not.toBeNull();
        expect(perm!.kind).toBe('session_permission');
        expect(perm!.buttons.map((b) => b.action)).toEqual(['approve_once', 'approve_session', 'deny']);
        expect(perm!.body).not.toContain('SECRET_TOKEN');

        // ExitPlanMode omits approve_session
        const exitPlan = buildSessionApprovalCardDescriptor({
            sessionId: 'sess-1',
            kind: 'permission',
            sessionTitle: '计划审查',
            summaryBody: '等待确认计划',
            sessionUrl: 'https://yulor.example/session/sess-1',
            agentState: {
                requests: {
                    'req-plan': { tool: 'ExitPlanMode', arguments: {}, createdAt: 200 },
                },
            },
        });
        expect(exitPlan!.buttons.map((b) => b.action)).toEqual(['approve_once', 'deny']);

        // Single-question <=4 options AskUserQuestion -> clickable option buttons
        const ask = buildSessionApprovalCardDescriptor({
            sessionId: 'sess-1',
            kind: 'question',
            sessionTitle: '重构确认',
            summaryBody: '请选择方案',
            sessionUrl: 'https://yulor.example/session/sess-1',
            agentState: {
                requests: {
                    'ask-1': {
                        tool: 'AskUserQuestion',
                        arguments: {
                            questions: [{
                                question: '采用哪种迁移方式？',
                                multiSelect: false,
                                options: [
                                    { label: '灰度切换' },
                                    { label: '一次性切换' },
                                ],
                            }],
                        },
                        createdAt: 300,
                    },
                },
            },
        });
        expect(ask).not.toBeNull();
        expect(ask!.kind).toBe('session_question');
        expect(ask!.buttons.map((b) => b.label)).toEqual(['灰度切换', '一次性切换', '拒绝回答']);
        expect(ask!.meta.questionMode).toBe('permission');

        // >4 options or multiSelect falls back to null (plain Markdown DM)
        const tooMany = buildSessionApprovalCardDescriptor({
            sessionId: 'sess-1',
            kind: 'question',
            sessionTitle: '多选项',
            summaryBody: '',
            sessionUrl: '',
            agentState: {
                requests: {
                    'ask-2': {
                        tool: 'AskUserQuestion',
                        arguments: {
                            questions: [{
                                question: '选择 5 个中的一个',
                                options: [{ label: '1' }, { label: '2' }, { label: '3' }, { label: '4' }, { label: '5' }],
                            }],
                        },
                        createdAt: 400,
                    },
                },
            },
        });
        expect(tooMany).toBeNull();

        // Communication form <=4 options
        const comm = buildSessionApprovalCardDescriptor({
            sessionId: 'sess-2',
            kind: 'question',
            sessionTitle: 'Codex 提问',
            summaryBody: '',
            sessionUrl: 'https://yulor.example/session/sess-2',
            agentState: {
                communications: {
                    'comm-1': {
                        kind: 'form',
                        createdAt: 500,
                        questions: [{
                            id: 'q0',
                            question: '是否继续执行？',
                            options: ['继续', '暂停'],
                        }],
                    },
                },
            },
        });
        expect(comm).not.toBeNull();
        expect(comm!.meta.questionMode).toBe('communication');
        expect(comm!.buttons.map((b) => b.label)).toEqual(['继续', '暂停', '取消提问']);
    });

    it('falls back to plain Markdown DM whenever interactive card delivery returns false across all approval notifiers', async () => {
        notificationPrefsStore.updateGlobalPolicy({
            allowMemberDingtalkNotifications: true,
            adminPendingMemberDingtalk: true,
            adminMarketplaceReviewDingtalk: true,
        });
        notificationPrefsStore.updateAccountPrefs('admin-1', {
            dingtalkEnabled: true,
            adminPendingMember: true,
            adminMarketplaceReview: true,
            dingtalkSessionAttention: true,
        });

        const cardResults: boolean[] = [true, false, true, true, true, false];
        const cardCalls: ApprovalCardDescriptor[] = [];
        const dmCalls: string[] = [];

        const deps: UnifiedNotifierDeps = {
            origin: 'https://yulor.example',
            deliverWebPush: vi.fn(async () => undefined),
            listAdmins: async () => [{ accountId: 'admin-1', role: 'admin', dingtalkUserId: 'staff001' }],
            listManagers: async () => [{ accountId: 'admin-1', role: 'admin', dingtalkUserId: 'staff001' }],
            loadRecipient: async () => ({ accountId: 'admin-1', role: 'admin', dingtalkUserId: 'staff001' }),
            deliverDingtalkApprovalCard: async ({ descriptor }) => {
                cardCalls.push(descriptor);
                return cardResults.shift() ?? false;
            },
            resolveSessionApprovalCard: async ({ sessionId }) => ({
                kind: 'session_permission',
                targetKey: `session_permission:${sessionId}:req-1`,
                title: '会话权限审批',
                body: 'Bash',
                buttons: [{ action: 'approve_once', label: '批准本次', primary: true }],
                meta: { sessionId, requestId: 'req-1', toolName: 'Bash' },
            }),
            deliverDingtalkDm: async ({ title }) => {
                dmCalls.push(title);
                return true;
            },
        };

        await notifyPendingMemberApproval(deps, { source: 'dingtalk', pendingAccountId: 'u-pending', displayName: '新人' });
        await notifyMarketplacePendingReview(deps, { sharedItemId: 's-1', itemName: '测试技能', kind: 'skill', authorAccountId: 'u-2' });
        await notifyMissionApprovalRequired(deps, { accountId: 'admin-1', missionId: 'm-1', missionTitle: '任务', approvalId: 'a-1', toolName: 'git_push' });
        await notifyLiaisonApprovalRequired(deps, { requestId: 'l-1', toAccountId: 'admin-1', fromAccountId: 'u-2', fromName: '同事', kind: 'coordinate', subject: '进度', question: '进展如何' });
        await notifySpecialistApprovalRequired(deps, { runId: 'r-1', approvalId: 'sa-1', specialistName: '巡检员', specialistRole: '运维', inputTitle: '巡检', reason: '需确认', proposedAction: '重启', recipientAccountIds: ['admin-1'] });
        const sessRes = await notifySessionEventDingtalk(deps, { userId: 'admin-1', sessionId: 'sess-1', kind: 'permission', title: '测试会话', body: '等待确认' });

        expect(cardCalls.map((c) => c.kind)).toEqual([
            'member',
            'marketplace',
            'mission',
            'liaison',
            'specialist',
            'session_permission',
        ]);
        // Only the 2nd (marketplace) and 6th (session_permission) returned false from card delivery -> fell back to DM!
        expect(dmCalls).toHaveLength(2);
        expect(sessRes).toEqual({ sent: true, reason: 'sent' });
    });

    it('closes CR P2/P3 regressions: strict requestId matching, Bash label, verbatim question keys, expiry isolation, and session agentState sync', async () => {
        // P2-1: stale supplied requestId returns null even when another request is pending
        const staleReq = buildSessionApprovalCardDescriptor({
            sessionId: 'sess-p2',
            kind: 'permission',
            sessionTitle: '并发测试',
            summaryBody: 'Tool A',
            sessionUrl: 'https://yulor.example/session/sess-p2',
            data: { requestId: 'req-finished' },
            agentState: {
                requests: {
                    'req-other': { tool: 'Edit', arguments: {}, createdAt: 200 },
                },
            },
        });
        expect(staleReq).toBeNull();

        // P2-1: multiple concurrent pending requests with no supplied requestId returns null (falls back to DM)
        const ambiguousReq = buildSessionApprovalCardDescriptor({
            sessionId: 'sess-p2',
            kind: 'permission',
            sessionTitle: '并发测试',
            summaryBody: 'Ambiguous',
            sessionUrl: 'https://yulor.example/session/sess-p2',
            agentState: {
                requests: {
                    'req-1': { tool: 'Edit', arguments: {}, createdAt: 100 },
                    'req-2': { tool: 'Bash', arguments: { command: 'ls' }, createdAt: 200 },
                },
            },
        });
        expect(ambiguousReq).toBeNull();

        // P2-2: Bash uses per-command button label while keeping raw command out of card body
        const bashCard = buildSessionApprovalCardDescriptor({
            sessionId: 'sess-p2',
            kind: 'permission',
            sessionTitle: '命令行测试',
            summaryBody: 'Bash 待确认',
            sessionUrl: 'https://yulor.example/session/sess-p2',
            data: { requestId: 'req-bash' },
            agentState: {
                requests: {
                    'req-bash': { tool: 'Bash', arguments: { command: 'npm run deploy --token=secret999' }, createdAt: 300 },
                },
            },
        });
        expect(bashCard).not.toBeNull();
        expect(bashCard!.buttons[1].label).toBe('本会话允许此命令');
        expect(bashCard!.body).not.toContain('secret999');

        // P3-4: verbatim raw question key and >80-char option answer preserved in payload/meta
        const longRawOpt = 'Option A   with   extra   spaces ' + 'x'.repeat(85);
        const rawQuestion = '  Choose exact  option?  ';
        const qCard = buildSessionApprovalCardDescriptor({
            sessionId: 'sess-q',
            kind: 'question',
            sessionTitle: '精确回传',
            summaryBody: '',
            sessionUrl: '',
            agentState: {
                requests: {
                    'ask-raw': {
                        tool: 'AskUserQuestion',
                        arguments: {
                            questions: [{
                                question: rawQuestion,
                                options: [{ label: longRawOpt }, { label: 'Short B' }],
                            }],
                        },
                        createdAt: 400,
                    },
                },
            },
        });
        expect(qCard).not.toBeNull();
        expect(qCard!.meta.questionKey).toBe(rawQuestion);
        expect(qCard!.buttons[0].payload?.answer).toBe(longRawOpt);
        expect(qCard!.buttons[0].label.length).toBeLessThanOrEqual(22);

        // P3-3 + P2-4 session reconcile: expired card does not close newer valid card; reconcileSessionAgentState clears settled request
        const storePath = makeStorePath();
        const { fetch, calls } = mockFetchOk();
        let nowMs = 1_700_000_000_000;
        const mgr = createDingtalkApprovalCardManager({
            storePath,
            fetch: fetch as any,
            now: () => nowMs,
            resolveDeliveryChannel: async () => ({
                botScope: 'company',
                corpId: 'dingCORP1',
                robotCode: 'dingAPP1',
                cardTemplateId: 'tpl-ctrl-1.schema',
                getAppToken: async () => 'tok-1',
            }),
            resolveCardToken: async () => async () => 'tok-1',
            verifyActor: async ({ accountId }) => ({ accountId, role: 'member', displayName: '成员' }),
            executeAction: async () => ({ outcome: 'resolved', statusLine: '已处理' }),
        });

        await mgr.deliverCard({
            accountId: 'u-1',
            staffId: 'staff001',
            descriptor: {
                kind: 'session_permission',
                targetKey: 'session_permission:sess-x:req-1',
                title: '旧卡片',
                body: '旧',
                buttons: [{ action: 'approve_once', label: '批准本次', primary: true }],
                meta: { sessionId: 'sess-x', requestId: 'req-1', toolName: 'Edit' },
                ttlMs: 10_000,
            },
        });
        const oldTrack = String(calls[0].body.outTrackId);
        nowMs += 15_000;
        await mgr.deliverCard({
            accountId: 'u-1',
            staffId: 'staff001',
            descriptor: {
                kind: 'session_permission',
                targetKey: 'session_permission:sess-x:req-1',
                title: '新卡片',
                body: '新',
                buttons: [{ action: 'approve_once', label: '批准本次', primary: true }],
                meta: { sessionId: 'sess-x', requestId: 'req-1', toolName: 'Edit' },
                ttlMs: 60_000,
            },
        });
        const newTrack = String(calls[1].body.outTrackId);

        // Clicking expired card closes ONLY oldTrack, keeping newTrack unresolved
        await mgr.handleCallback(callbackPayload(oldTrack, { slot: 'b0' }), { botScope: 'company' });
        expect(mgr.getRecordForTest(oldTrack)?.resolved).toBeDefined();
        expect(mgr.getRecordForTest(newTrack)?.resolved).toBeUndefined();
        expect(mgr.hasUnresolvedForSession('sess-x')).toBe(true);

        // Web-side session state update removes req-1 -> reconcileSessionAgentState clears newTrack
        await mgr.reconcileSessionAgentState('sess-x', { requests: {}, completedRequests: { 'req-1': { status: 'approved' } } });
        expect(mgr.getRecordForTest(newTrack)?.resolved).toBeDefined();
        expect(mgr.hasUnresolvedForSession('sess-x')).toBe(false);
    });

    it('builds resource_hub review card descriptor and clears sibling admin cards on Web approval', async () => {
        const { buildResourceHubReviewCardDescriptor } = await import('./approvalCards');
        const desc = buildResourceHubReviewCardDescriptor({
            resourceId: 'res_pending_42',
            resourceName: '周度渠道转化分析报告',
            project: '数据看板',
            type: '分析报告',
            authorName: '研发甲',
            summary: '核心转化率环比提升 3.2%',
            resourceUrl: 'https://yulor.example.test/resources',
        });
        expect(desc.kind).toBe('resource_hub');
        expect(desc.targetKey).toBe('resource_hub:res_pending_42');
        expect(desc.buttons.map((b) => b.action)).toEqual(['approve', 'reject']);
        expect(desc.title).toContain('周度渠道转化分析报告');
        expect(desc.body).toContain('研发甲');
        expect(desc.body).toContain('https://yulor.example.test/resources');

        const storePath = makeStorePath();
        const { fetch, calls } = mockFetchOk();
        const mgr = createDingtalkApprovalCardManager({
            storePath,
            fetch: fetch as any,
            resolveDeliveryChannel: async () => ({
                botScope: 'company',
                corpId: 'dingCORP1',
                robotCode: 'dingAPP1',
                cardTemplateId: 'tpl-ctrl-1.schema',
                getAppToken: async () => 'tok-1',
            }),
            resolveCardToken: async () => async () => 'tok-1',
            verifyActor: async ({ accountId }) => ({ accountId, role: 'admin', displayName: '管理员' }),
            executeAction: async () => ({ outcome: 'resolved', statusLine: '已审批通过' }),
        });

        await mgr.deliverCard({ accountId: 'hubadmin1', staffId: 'staff-a', descriptor: desc });
        await mgr.deliverCard({ accountId: 'admin1', staffId: 'staff-b', descriptor: desc });
        await mgr.markTargetResolved(desc.targetKey, '已由 资源管理员 在网页端审核通过');
        const puts = calls.filter((c) => c.method === 'PUT');
        expect(puts).toHaveLength(2);
        for (const p of puts) {
            const map = (p.body.cardData as { cardParamMap: Record<string, string> }).cardParamMap;
            expect(map.b0).toBe('');
            expect(map.b1).toBe('');
            expect(map.body).toContain('已由 资源管理员 在网页端审核通过');
        }

        // Versioned targetKeys isolate rev1 stale 409 from closing live rev2 card (P1-9)
        const rev1 = buildResourceHubReviewCardDescriptor({
            resourceId: 'res_pending_99',
            resourceName: '季度增长复盘',
            project: '数据看板',
            type: '分析报告',
            authorName: '研发甲',
            resourceUrl: 'https://yulor.example.test/resources',
            editRevision: 'rev_1',
        });
        const rev2 = buildResourceHubReviewCardDescriptor({
            resourceId: 'res_pending_99',
            resourceName: '季度增长复盘',
            project: '数据看板',
            type: '分析报告',
            authorName: '研发甲',
            resourceUrl: 'https://yulor.example.test/resources',
            editRevision: 'rev_2',
        });
        expect(rev1.targetKey).toBe('resource_hub:res_pending_99:rev:rev_1');
        expect(rev2.targetKey).toBe('resource_hub:res_pending_99:rev:rev_2');
        await mgr.deliverCard({ accountId: 'hubadmin1', staffId: 'staff-a', descriptor: rev1 });
        await mgr.deliverCard({ accountId: 'hubadmin1', staffId: 'staff-a', descriptor: rev2 });
        const putsBefore = calls.filter((c) => c.method === 'PUT').length;
        await mgr.markTargetPrefixResolved('resource_hub:res_pending_99', '旧版已失效', 'author1', rev2.targetKey);
        const putsAfterSuperseded = calls.filter((c) => c.method === 'PUT').length;
        expect(putsAfterSuperseded - putsBefore).toBe(1);
    });
});
