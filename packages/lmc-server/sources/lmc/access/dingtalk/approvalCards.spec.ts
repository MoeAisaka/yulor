import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signDingtalkApproval, dingtalkConfigView, resetDingtalkConfigCacheForTest, updateDingtalkConfig } from './config';
import { personalBotStore, resetPersonalBotStoreCacheForTest } from './personalBots';
import { executeDingtalkGroupApproval } from './routes';
import { notificationInboxStore } from '../../notifications/inboxStore';
import {
    buildApprovalCardParamMap,
    buildSpecialistPublishCard,
    groupAuthorization,
    namedGroupApproval,
    selectApprovalChannel,
    buildDingtalkGroupApprovalCardDescriptor,
    dingtalkGroupTargetKey,
    buildSessionApprovalCardDescriptor,
    createDingtalkApprovalCardManager,
    type ApprovalCardActionOutcome,
    type ApprovalCardDescriptor,
} from './approvalCards';
import {
    notifyLiaisonApprovalRequired,
    notifyDingtalkGroupAllowlistRequest,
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

    describe('group allowlist approvals', () => {
        const group = { conversationId: 'cidTEAM01', conversationTitle: '设计[组]\n测试', senderNick: '张小明' };
        const owner = 'member-1';
        const hour = 3600_000;

        beforeEach(() => {
            const dir = mkdtempSync(join(tmpdir(), 'yulor-dt-group-'));
            tempDirs.push(dir);
            vi.stubEnv('DATA_DIR', dir);
            vi.stubEnv('LMC_NOTIFICATIONS_PATH', join(dir, 'prefs.json'));
            vi.stubEnv('LMC_INBOX_PATH', join(dir, 'inbox.json'));
            vi.stubEnv('LMC_MULTI_ACCOUNT_ENABLED', '1');
            vi.stubEnv('LMC_MASTER_KEY', 'ab'.repeat(32));
            const app = { appKey: 'dingTEST0001', appSecret: 'TEST-secret-0001', corpId: 'dingCORP1', enabled: true };
            updateDingtalkConfig({ ...app, botEnabled: true, botAllowedGroups: ['cidOLD01'] }, 'admin');
            personalBotStore.update(owner, { ...app, allowedGroupIds: ['cidOLD02'] }, owner);
        });

        afterEach(() => {
            vi.unstubAllEnvs();
            resetDingtalkConfigCacheForTest();
            resetPersonalBotStoreCacheForTest();
            notificationInboxStore.resetCacheForTests();
        });

        function approvalWorld(ownerAccountId: string | null, legacy = false) {
            const { fetch, calls } = mockFetchOk();
            const audit = vi.fn(async () => {});
            const clearBlockedGroup = vi.fn();
            const personalAccess = vi.fn(async () => ({ enabled: true, personalBot: true, role: 'member' as const, approvalPending: false }));
            const descriptor = buildDingtalkGroupApprovalCardDescriptor({ ...group, ownerAccountId, adminUrl: '' });
            let clock = 1_798_200_000_000;
            const roles = new Map<string, 'admin' | 'co_admin' | 'member'>();
            const manager = createDingtalkApprovalCardManager({
                fetch: fetch as any, now: () => clock, signApproval: legacy ? undefined : signDingtalkApproval,
                resolveDeliveryChannel: async () => ({
                    botScope: 'company', corpId: 'dingCORP1', robotCode: 'dingTEST0001',
                    cardTemplateId: 'tpl-ctrl-1.schema', getAppToken: async () => 'test-token',
                }),
                resolveCardToken: async () => async () => 'test-token',
                verifyActor: async ({ accountId }) => ({ accountId, displayName: accountId, role: roles.get(accountId) ?? 'admin' }),
                executeAction: (input) => executeDingtalkGroupApproval(input, { audit, clearBlockedGroup, personalAccess }),
            });
            const reserve = () => manager.reserveGroupRequest(descriptor.targetKey);
            const send = async () => {
                const isPending = reserve();
                expect(isPending).toBeTypeOf('function');
                for (const n of [1, 2]) {
                    expect(await manager.deliverCard({
                        accountId: `admin-${n}`, staffId: `staff00${n}`, descriptor: { ...descriptor, isPending: isPending! },
                    })).toBe(true);
                }
            };
            const click = (n: number, slot = 'b0') => manager.handleCallback(
                callbackPayload(String(calls[n - 1].body.outTrackId), { userId: `staff00${n}`, slot }), { botScope: 'company' });
            return { manager, descriptor, audit, clearBlockedGroup, personalAccess, roles, calls, reserve, send, click, advance: (ms: number) => { clock += ms; } };
        }

        it('retires unsigned legacy cards only for their recipient without executing a decision', async () => {
            const legacy = approvalWorld(null, true);
            const options = { botScope: 'company' as const };
            await legacy.send();
            const track = String(legacy.calls[0].body.outTrackId);
            expect(track).not.toContain('.');
            const upgraded = approvalWorld(null);
            await upgraded.manager.handleCallback(callbackPayload(track, { userId: 'staff002' }), options);
            expect(upgraded.calls).toHaveLength(0);
            await upgraded.manager.handleCallback(callbackPayload(track), options);
            expect(JSON.stringify(upgraded.calls)).toContain('旧版审批卡已失效');
            expect(upgraded.audit).not.toHaveBeenCalled();
            expect(upgraded.reserve()).toBeTypeOf('function');
            await upgraded.manager.handleCallback(callbackPayload(track), options);
            expect(upgraded.reserve()).toBeNull();
        });

        it('rejects a changed signature, missing corp and a tampered grant even for the intended administrator', async () => {
            const w = approvalWorld(null);
            await w.send();
            const track = String(w.calls[0].body.outTrackId);
            expect(track).toMatch(/\.[A-Za-z0-9_-]{43}$/);
            await w.manager.handleCallback(callbackPayload(track + 'x'), { botScope: 'company' });
            await w.manager.handleCallback(callbackPayload(track, { corpId: '' }), { botScope: 'company' });
            const record = w.manager.getRecordForTest(track)!;
            record.meta.conversationId = 'cidTAMPERED';
            await w.click(1);
            expect(w.audit).not.toHaveBeenCalled();
            expect(dingtalkConfigView().botAllowedGroups).toEqual(['cidOLD01']);
            await w.click(2);
            expect(w.audit).toHaveBeenCalledTimes(1);
        });

        it('notifies only admins by Web Push, persisted inbox and private card with masked Markdown fallback', async () => {
            const cards: ApprovalCardDescriptor[] = [];
            const dm = vi.fn(async (_message: { text: string; userId: string }) => true);
            const push = vi.fn(async (_id: string) => {});
            const listManagers = vi.fn(async () => []);
            await notifyDingtalkGroupAllowlistRequest({
                origin: 'https://yulor.example', deliverWebPush: push, deliverDingtalkDm: dm, listManagers,
                listAdmins: async () => [
                    { accountId: 'admin-1', role: 'admin', dingtalkUserId: 'staff001' },
                    { accountId: 'admin-2', role: 'admin', dingtalkUserId: 'staff002' },
                    { accountId: 'co', role: 'co_admin', dingtalkUserId: 'coStaff' },
                    { accountId: owner, role: 'member', dingtalkUserId: 'ownerStaff' },
                ],
                deliverDingtalkApprovalCard: async ({ descriptor, accountId }) => {
                    cards.push(descriptor);
                    return accountId === 'admin-1';
                },
                recordInbox: (items) => { notificationInboxStore.appendMany(items); },
            }, { ...group, ownerAccountId: owner, ownerName: '李经理' });
            expect(listManagers).not.toHaveBeenCalled();
            expect(push.mock.calls.map(([id]) => id)).toEqual(['admin-1', 'admin-2']);
            expect(cards).toHaveLength(2);
            expect(cards[0]).toMatchObject({
                kind: 'dingtalk_group', targetKey: 'dingtalk_group:personal:member-1:cidTEAM01',
                buttons: [{ action: 'approve', label: '批准加白', primary: true }, { action: 'reject', label: '暂不开启' }],
            });
            expect(dm).toHaveBeenCalledTimes(1);
            expect(dm.mock.calls[0][0].userId).toBe('staff002');
            for (const value of ['设计\\[组\\] 测试', 'cidTEAM01', '张＊＊', '个人机器人', '李经理', 'https://yulor.example/settings?section=members']) {
                expect(cards[0].body).toContain(value);
                expect(dm.mock.calls[0][0].text).toContain(value);
            }
            expect(JSON.stringify([cards, dm.mock.calls, push.mock.calls])).not.toContain('张小明');
            notificationInboxStore.resetCacheForTests();
            expect(notificationInboxStore.list('admin-2').items[0]).toMatchObject({ kind: 'admin_action', statusBadge: '待审批' });
            expect(notificationInboxStore.list('co').total).toBe(0);
            expect(notificationInboxStore.list(owner).total).toBe(0);
        });

        it.each([null, owner])('requires live admin and approves only the recorded scope (%s), clearing block and cooldown', async (scope) => {
            const w = approvalWorld(scope);
            await w.send();
            w.roles.set('admin-1', 'co_admin');
            await w.click(1);
            expect(w.audit).not.toHaveBeenCalled();
            expect(w.clearBlockedGroup).not.toHaveBeenCalled();
            expect(dingtalkConfigView().botAllowGroup).toBe(false);
            expect(personalBotStore.view(owner, true).allowGroup).toBe(false);
            expect(w.reserve()).toBeNull();
            await w.click(2);
            expect(w.clearBlockedGroup).toHaveBeenCalledWith(scope, group.conversationId);
            expect(w.audit).toHaveBeenCalledWith(expect.objectContaining({
                action: 'dingtalk.group.allowlist.approve', actorId: 'admin-2', targetId: scope ?? 'dingtalk',
            }));
            expect(dingtalkConfigView().botAllowGroup).toBe(scope === null);
            expect(personalBotStore.view(owner, true).allowGroup).toBe(scope !== null);
            if (scope === null) {
                expect(dingtalkConfigView()).toMatchObject({ botAllowedGroups: ['cidOLD01', 'cidTEAM01'], botAllowedGroupNames: { cidTEAM01: '设计[组] 测试' } });
            } else {
                expect(personalBotStore.view(owner, true)).toMatchObject({ allowedGroupIds: ['cidOLD02', 'cidTEAM01'], allowedGroupNames: { cidTEAM01: '设计[组] 测试' } });
            }
            expect(w.reserve()).toBeTypeOf('function');
            await w.click(2, 'b1');
            expect(w.audit).toHaveBeenCalledTimes(1);
        });

        it('resolves committed approvals even when the audit sink fails', async () => {
            const w = approvalWorld(null);
            const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
            try {
                await w.send();
                w.audit.mockRejectedValueOnce(new Error('private error'));
                await w.click(1);
                expect(dingtalkConfigView().botAllowedGroups).toContain(group.conversationId);
                expect(warning).toHaveBeenCalledWith('[dingtalk] Failed to audit group allowlist decision', 'approve');
                expect(w.reserve()).toBeTypeOf('function');
                expect(w.calls.filter(call => call.method === 'PUT')).toHaveLength(2);
            } finally {
                warning.mockRestore();
            }
        });

        it('approves once across two concurrent administrator clicks and clears both cards', async () => {
            const w = approvalWorld(null);
            expect(w.descriptor.body).toContain('公司机器人');
            await w.send();
            await Promise.all([w.click(1), w.click(2, 'b1')]);
            expect(w.audit).toHaveBeenCalledTimes(1);
            expect(w.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'dingtalk.group.allowlist.approve' }));
            const updates = w.calls.filter((call) => call.method === 'PUT');
            expect(updates).toHaveLength(2);
            for (const update of updates) expect(update.body.cardData).toMatchObject({ cardParamMap: { b0: '', b1: '' } });
        });

        it('refuses an old personal request after the owner loses permission', async () => {
            const w = approvalWorld(owner);
            await w.send();
            w.personalAccess.mockResolvedValueOnce({ enabled: true, personalBot: false, role: 'member', approvalPending: false });
            await w.click(1);
            expect(w.audit).not.toHaveBeenCalled();
            expect(personalBotStore.view(owner, true).allowGroup).toBe(false);
            expect(w.calls.filter((call) => call.method === 'PUT')).toHaveLength(2);
        });

        it('keeps the 12h notify interval independent by group and owner, then mutes 24h from rejection across restarts', async () => {
            const w = approvalWorld(owner);
            await w.send();
            expect(w.manager.reserveGroupRequest(dingtalkGroupTargetKey(null, group.conversationId))).toBeTypeOf('function');
            expect(w.manager.reserveGroupRequest(dingtalkGroupTargetKey('owner-2', group.conversationId))).toBeTypeOf('function');
            expect(w.manager.reserveGroupRequest(dingtalkGroupTargetKey(owner, 'cidOTHER'))).toBeTypeOf('function');
            w.advance(12 * hour - 1);
            expect(w.reserve()).toBeNull();
            w.advance(1);
            expect(w.reserve()).toBeTypeOf('function');
            await w.click(1, 'b1');
            expect(w.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'dingtalk.group.allowlist.reject' }));
            expect(w.clearBlockedGroup).not.toHaveBeenCalled();
            expect(personalBotStore.view(owner, true).allowGroup).toBe(false);
            expect(w.calls.filter((call) => call.method === 'PUT')).toHaveLength(2);
            w.manager.resetForTest();
            await w.click(2);
            expect(w.audit).toHaveBeenCalledTimes(1);
            w.advance(24 * hour - 1);
            expect(w.reserve()).toBeNull();
            w.advance(1);
            expect(w.reserve()).toBeTypeOf('function');
        });

        it('resolves Web approval during verification without letting an old reject click re-mute the group', async () => {
            const w = approvalWorld(null);
            await w.send();
            const click = w.click(1, 'b1');
            await w.manager.resolveByTargetKey(w.descriptor.targetKey, '已在管理后台加入群白名单', 'web-admin');
            await click;
            expect(w.audit).not.toHaveBeenCalled();
            expect(w.calls.filter((call) => call.method === 'PUT')).toHaveLength(2);
            expect(w.reserve()).toBeTypeOf('function');
        });

        it('does not deliver a stale prompt if Web approved before the delivery channel was ready', async () => {
            const w = approvalWorld(owner);
            const isPending = w.reserve()!;
            const pending = w.manager.deliverCard({
                accountId: 'admin-1', staffId: 'staff001', descriptor: { ...w.descriptor, isPending },
            });
            await w.manager.resolveByTargetKey(w.descriptor.targetKey, '已处理', 'admin-2');
            expect(await pending).toBe(false);
            expect(w.calls).toHaveLength(0);
            expect(isPending()).toBe(false);
        });

        it('does not overflow the personal allowlist or clear buttons on a retryable failure', async () => {
            const w = approvalWorld(owner);
            const ids = Array.from({ length: 50 }, (_, i) => `cidGROUP${i}`);
            personalBotStore.update(owner, { allowedGroupIds: ids }, 'admin');
            await w.send();
            await w.click(1);
            expect(w.audit).not.toHaveBeenCalled();
            expect(personalBotStore.view(owner, true).allowedGroupIds).toEqual(ids);
            expect(w.manager.getRecordForTest(String(w.calls[0].body.outTrackId))?.resolved).toBeUndefined();
        });
    });

    it('only offers a named group authorization for the bound requester and original turn', () => {
        const run = { id: 'work', specialistName: '助手', triggeredByAccountId: 'member', triggeredByName: '李经理',
            dingtalkGroupReplyTarget: { conversationId: 'cidTEAM01', turnId: 'turn', senderStaffId: 'staff', senderNick: '伪造身份' },
            pendingApproval: { id: 'approval' } } as import('../../specialists/types').SpecialistRun;
        const card: ApprovalCardDescriptor = { kind: 'specialist', title: '', body: '', buttons: [],
            targetKey: 'specialist:work:approval', meta: { runId: 'work', approvalId: 'approval' } };
        const named = namedGroupApproval(card, run)!;
        expect(named.body).toContain('李经理');
        expect(named.body).not.toContain('伪造身份');
        expect(named.meta.groupAuthorization).toBe(groupAuthorization(run));
        expect(namedGroupApproval(card, { ...run, triggeredByAccountId: null })).toBeNull();
        expect(namedGroupApproval({ ...card, meta: { ...card.meta, approvalId: 'stale' } }, run)).toBeNull();
        expect(groupAuthorization({ ...run, dingtalkGroupReplyTarget: { ...run.dingtalkGroupReplyTarget!, turnId: 'new' } }))
            .not.toBe(named.meta.groupAuthorization);
    });

    it('chooses a matching interactive channel per reviewer, with same-tenant Markdown fallback only', () => {
        const company = { botScope: 'company' as const, corpId: 'corp', robotCode: 'app', cardTemplateId: '', getAppToken: async () => 'test' };
        const personal = { ...company, botScope: 'personal' as const, personalOwnerAccountId: 'owner', cardTemplateId: 'card' };
        expect(selectApprovalChannel('corp', company, personal)).toBe(personal);
        expect(selectApprovalChannel('corp', company, null)).toBe(company);
        expect(selectApprovalChannel('other', company, personal)).toBeNull();
        expect(selectApprovalChannel('corp', null, personal)).toBe(personal);
    });

    it('binds public specialist approval decisions to one revision and escapes applicant text', () => {
        const input = { id: 'sp_0123456789', name: '设计', requesterName: '@全员', role: '设计', duty: '[点击](fake)', updatedAt: 20 };
        const descriptor = buildSpecialistPublishCard(input);
        expect(descriptor).toMatchObject({ kind: 'specialist_publish', meta: { specialistId: input.id, updatedAt: 20 } });
        expect(descriptor.buttons.map(b => b.action)).toEqual(['approve', 'reject']);
        expect(descriptor.body).not.toContain('@全员');
        expect(descriptor.body).not.toContain('[点击](fake)');
        expect(buildSpecialistPublishCard({ ...input, updatedAt: 21 }).targetKey).not.toBe(descriptor.targetKey);
    });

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
