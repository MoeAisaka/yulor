import Fastify from 'fastify';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dispatchSessionEventPush, setSessionDingtalkNotifier } from '@/app/push/pushDispatch';
import { registerNotificationRoutes, resetNotificationRateLimitsForTests } from './routes';
import {
    canMemberReceiveDingtalkDm,
    escapeDingtalkMarkdown,
    notifyCommunityPostFeatured,
    notifyCommunityPostReply,
    notifyFeedbackProgress,
    notifyWorkshopSubmitted,
    notifyMarketplaceComment,
    notifyMarketplacePendingReview,
    notifyMarketplaceReviewOutcome,
    notifyMissionApprovalRequired,
    notifyNewProductFeedback,
    notifyPendingMemberApproval,
    notifySessionEventDingtalk,
    notifyConsoleDm,
    notifySpecialistRunFinished,
    notifySpecialistApprovalRequired,
    notifySpecialMedalGranted,
    resetNotificationCooldownsForTests,
    type NotificationRecipient,
    type UnifiedNotifierDeps,
} from './service';
import {
    DEFAULT_ACCOUNT_NOTIFICATION_PREFS,
    DEFAULT_NOTIFICATION_GLOBAL_POLICY,
    notificationPrefsStore,
    resetNotificationStoreCacheForTests,
} from './store';

vi.mock('@/storage/db', () => ({ db: { accountPushToken: { findMany: vi.fn(async () => []), deleteMany: vi.fn() } } }));
vi.mock('@/app/push/focusTracker', () => ({ isUserActive: vi.fn(async () => false) }));
vi.mock('@/app/push/pushSend', () => ({ sendPushNotifications: vi.fn(async () => []) }));
vi.mock('@/app/push/webPushRepo', () => ({ prismaWebPushRepo: {} }));
vi.mock('@/app/push/webPushSend', () => ({
    buildSessionWebPushMessage: vi.fn(() => ({ title: 't', body: 'b', kind: 'done', sessionId: 's1', url: '/session/s1' })),
    deliverWebPush: vi.fn(async () => ({ attempted: 0, delivered: 0, gone: 0, failed: 0, unavailable: false })),
}));
vi.mock('@/utils/log', () => ({ log: vi.fn() }));
vi.mock('../access/pendingApproval', () => ({
    isPendingApprovalBlocked: vi.fn(async () => false),
    PENDING_APPROVAL_CODE: 'pending_approval',
    PENDING_APPROVAL_MESSAGE: 'pending',
}));

const ORIGIN = 'https://yulor.example.com';

describe('unified notifications store, service & routes', () => {
    let dir: string;
    const prevEnvPath = process.env.LMC_NOTIFICATIONS_PATH;

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'lmc-notif-'));
        process.env.LMC_NOTIFICATIONS_PATH = join(dir, 'lmc-notifications.json');
        resetNotificationStoreCacheForTests();
        resetNotificationCooldownsForTests();
        resetNotificationRateLimitsForTests();
        setSessionDingtalkNotifier(null);
    });

    afterEach(() => {
        setSessionDingtalkNotifier(null);
        resetNotificationStoreCacheForTests();
        if (prevEnvPath === undefined) delete process.env.LMC_NOTIFICATIONS_PATH;
        else process.env.LMC_NOTIFICATIONS_PATH = prevEnvPath;
        rmSync(dir, { recursive: true, force: true });
    });

    it('uses safe defaults (dingtalkSessionDone OFF, attention & progress ON) and fails closed on corrupt disk file', () => {
        const defaults = notificationPrefsStore.getAccountPrefs('u1');
        expect(defaults).toEqual(DEFAULT_ACCOUNT_NOTIFICATION_PREFS);
        expect(defaults.dingtalkSessionDone).toBe(false);
        expect(defaults.dingtalkSessionAttention).toBe(true);
        expect(defaults.dingtalkOnlyWhenAway).toBe(true);
        expect(notificationPrefsStore.getGlobalPolicy()).toEqual(DEFAULT_NOTIFICATION_GLOBAL_POLICY);

        // Write corrupt JSON without prior lastKnownGood -> fail closed on display reads
        resetNotificationStoreCacheForTests();
        writeFileSync(process.env.LMC_NOTIFICATIONS_PATH!, '{broken json', { mode: 0o600 });
        const corruptPolicy = notificationPrefsStore.getGlobalPolicy();
        const corruptPrefs = notificationPrefsStore.getAccountPrefs('u1');
        expect(corruptPolicy.allowMemberDingtalkNotifications).toBe(false);
        expect(corruptPolicy.adminPendingMemberDingtalk).toBe(false);
        expect(corruptPrefs.dingtalkEnabled).toBe(false);
        expect(corruptPrefs.adminPendingMember).toBe(false);
    });

    it('escapes DingTalk markdown and enforces global policy on non-admin recipients', () => {
        expect(escapeDingtalkMarkdown('[test](http://evil) *bold* _x_')).toContain('\\[test\\]\\(http://evil\\)');
        const policy = { ...DEFAULT_NOTIFICATION_GLOBAL_POLICY, allowMemberDingtalkNotifications: false };
        const prefs = { ...DEFAULT_ACCOUNT_NOTIFICATION_PREFS, dingtalkEnabled: true };
        expect(canMemberReceiveDingtalkDm('member', policy, prefs)).toBe(false);
        expect(canMemberReceiveDingtalkDm('co_admin', policy, prefs)).toBe(false);
        expect(canMemberReceiveDingtalkDm('admin', policy, prefs)).toBe(true);
    });

    it('labels new shell skin submissions in admin review messages', async () => {
        const messages: string[] = [];
        await notifyWorkshopSubmitted({
            origin: ORIGIN, deliverWebPush: async () => {},
            listAdmins: async () => [{ accountId: 'admin', role: 'admin', dingtalkUserId: 'dt_admin' }],
            deliverDingtalkDm: async ({ text }) => { messages.push(text); return true; },
        }, { creatorAccountId: 'author', creatorName: 'Member', itemName: 'Sky', kind: 'shell_skin' });
        expect(messages[0]).toContain('Sky（主界面皮肤）');
    });

    it('delivers all 6 governance/member flows and respects actor exclusion & switches', async () => {
        const webPushes: Array<{ accountId: string; title: string; body: string }> = [];
        const dms: Array<{ userId: string; title: string; text: string }> = [];
        const realtime: string[][] = [];

        const recipients: Record<string, NotificationRecipient> = {
            admin1: { accountId: 'admin1', role: 'admin', dingtalkUserId: 'dt_admin1' },
            coadmin1: { accountId: 'coadmin1', role: 'co_admin', dingtalkUserId: 'dt_coadmin1' },
            member1: { accountId: 'member1', role: 'member', dingtalkUserId: 'dt_member1' },
            member2: { accountId: 'member2', role: 'member', dingtalkUserId: null },
        };

        const deps: UnifiedNotifierDeps = {
            origin: ORIGIN,
            deliverWebPush: async (accountId, msg) => {
                webPushes.push({ accountId, title: msg.title, body: msg.body });
            },
            deliverDingtalkDm: async (input) => {
                dms.push(input);
                return true;
            },
            loadRecipient: async (id) => recipients[id] ?? null,
            listAdmins: async () => [recipients.admin1],
            listManagers: async () => [recipients.admin1, recipients.coadmin1],
            notifyRealtime: (ids) => { realtime.push(ids); },
        };

        // 1. Pending member approval: PII stays out of Web Push, appears in enterprise DingTalk DM
        const r1 = await notifyPendingMemberApproval(deps, {
            source: 'dingtalk',
            displayName: '张三',
            department: '产品部',
        });
        expect(r1).toEqual({ webPushAttempted: 1, dingtalkAttempted: 1 });
        expect(webPushes[0].body).not.toContain('张三');
        expect(dms[0].text).toContain('张三 · 产品部');
        expect(realtime.length).toBe(1);

        // 2. Marketplace pending review: excludes author if co_admin submits
        const r2 = await notifyMarketplacePendingReview(deps, {
            sharedItemId: 'comm_1',
            itemName: 'SQL 助手',
            kind: 'mcp',
            authorAccountId: 'coadmin1',
            authorName: '李四',
            authorDepartment: '研发部',
        });
        expect(r2).toEqual({ webPushAttempted: 1, dingtalkAttempted: 1 });
        expect(dms[1].userId).toBe('dt_admin1');
        expect(dms[1].text).toContain('SQL 助手');

        // 3. Marketplace review outcome (promote_to_team & self-review excluded)
        const r3Self = await notifyMarketplaceReviewOutcome(deps, {
            actorAccountId: 'member1',
            authorAccountId: 'member1',
            itemName: 'SQL 助手',
            action: 'approve',
        });
        expect(r3Self).toEqual({ webPushAttempted: 0, dingtalkAttempted: 0 });

        const r3 = await notifyMarketplaceReviewOutcome(deps, {
            actorAccountId: 'admin1',
            authorAccountId: 'member1',
            itemName: 'SQL 助手',
            action: 'promote_to_team',
        });
        expect(r3).toEqual({ webPushAttempted: 1, dingtalkAttempted: 1 });
        expect(dms[2].userId).toBe('dt_member1');
        expect(dms[2].text).toContain('已入选团队官方目录');

        // 4. New product feedback: respects per-manager adminNewFeedback toggle
        notificationPrefsStore.updateAccountPrefs('coadmin1', { adminNewFeedback: false });
        const r4 = await notifyNewProductFeedback(deps, {
            authorAccountId: 'member1',
            category: 'bug',
            title: '菜单卡顿',
            description: '点击后延迟',
            authorName: '王五',
            attachmentCount: 2,
        });
        expect(r4).toEqual({ webPushAttempted: 1, dingtalkAttempted: 1 });
        expect(dms[3].userId).toBe('dt_admin1');
        expect(dms[3].text).toContain('附带 2 张截图');

        // 5. Feedback progress & official reply
        const r5 = await notifyFeedbackProgress(deps, {
            actorAccountId: 'admin1',
            authorAccountId: 'member1',
            title: '菜单卡顿',
            kind: 'status',
            status: 'resolved',
            fixedInVersion: '2.10.116',
            noteOrComment: '已修复并上线',
        });
        expect(r5).toEqual({ webPushAttempted: 1, dingtalkAttempted: 1 });
        expect(dms[4].text).toContain('v2.10.116');

        // 6. Special medal granted: notifies member1 (DM + Push) & member2 (Push only, no DT), skips actor admin1
        const r6 = await notifySpecialMedalGranted(deps, {
            actorAccountId: 'admin1',
            recipientAccountIds: ['admin1', 'member1', 'member2'],
            medalName: '公测纪念勋章',
            hasFrame: true,
            note: '感谢共创',
        });
        expect(r6).toEqual({ webPushAttempted: 2, dingtalkAttempted: 1 });
        expect(dms[5].userId).toBe('dt_member1');
        expect(dms[5].text).toContain('公测纪念勋章');

        // 7. Marketplace comment notification: notifies author on teammate comment, skips self-comment
        const r7Self = await notifyMarketplaceComment(deps, {
            actorAccountId: 'member1',
            authorAccountId: 'member1',
            itemName: 'SQL 助手',
            body: '自评测试',
        });
        expect(r7Self).toEqual({ webPushAttempted: 0, dingtalkAttempted: 0 });

        const r7 = await notifyMarketplaceComment(deps, {
            actorAccountId: 'member2',
            actorName: '李四',
            actorDepartment: '研发部',
            authorAccountId: 'member1',
            itemName: 'SQL 助手',
            body: '非常好用，帮省了很多时间',
        });
        expect(r7).toEqual({ webPushAttempted: 1, dingtalkAttempted: 1 });
        expect(dms[6].userId).toBe('dt_member1');
        expect(dms[6].text).toContain('能力市场新评论通知');
        expect(dms[6].text).toContain('非常好用');

        // 8. Community Plaza comment/reply notification: notifies both post author & replied commenter, skips self, lock-screen-safe push
        const r8Self = await notifyCommunityPostReply(deps, {
            board: 'plaza',
            actorAccountId: 'member1',
            actorName: '张三',
            authorAccountId: 'member1',
            title: 'AI 提效分享',
            commentBody: '自评',
        });
        expect(r8Self).toEqual({ webPushAttempted: 0, dingtalkAttempted: 0 });

        const r8 = await notifyCommunityPostReply(deps, {
            board: 'plaza',
            actorAccountId: 'coadmin1',
            actorName: '李四',
            actorDepartment: '研发部',
            authorAccountId: 'member1',
            replyToAuthorAccountId: 'admin1',
            title: 'AI 提效分享',
            commentBody: '这个提示词模板非常实用',
        });
        expect(r8).toEqual({ webPushAttempted: 2, dingtalkAttempted: 2 });
        const pushBodies = webPushes.slice(-2).map((p) => p.body);
        expect(pushBodies.every((b) => !b.includes('这个提示词模板非常实用'))).toBe(true);
        const plazaDms = dms.slice(-2);
        expect(plazaDms.map((d) => d.userId).sort()).toEqual(['dt_admin1', 'dt_member1']);
        expect(plazaDms[0].text).toContain('AI 提效分享');
        expect(plazaDms[0].text).toContain('李四 · 研发部');

        // 9. Community Plaza featured notification: skips self-feature, notifies author
        expect(await notifyCommunityPostFeatured(deps, {
            actorAccountId: 'admin1',
            authorAccountId: 'admin1',
            title: '自选精华',
        })).toEqual({ webPushAttempted: 0, dingtalkAttempted: 0 });

        const r9 = await notifyCommunityPostFeatured(deps, {
            actorAccountId: 'admin1',
            authorAccountId: 'member1',
            title: 'AI 提效分享',
        });
        expect(r9).toEqual({ webPushAttempted: 1, dingtalkAttempted: 1 });
        expect(dms[dms.length - 1].userId).toBe('dt_member1');
        expect(dms[dms.length - 1].text).toContain('Yulor 社区精华帖通知');
    });

    it('silences hub receipts while retaining real incidents, approvals and independent results', async () => {
        const recordInbox = vi.fn(), notifyInboxRealtime = vi.fn(), deliverWebPush = vi.fn(async () => undefined);
        const deps: UnifiedNotifierDeps = {
            origin: ORIGIN, recordInbox, notifyInboxRealtime, deliverWebPush,
            loadRecipient: async accountId => ({ accountId, role: 'admin' }),
        };
        const hub = { runId: 'run', specialistName: 'QA', inputTitle: 'Review', recipientAccountIds: ['admin'],
            triggerKind: 'manual' as const, sourceSessionId: 'hub' };
        for (const status of ['completed', 'cancelled'] as const) await notifySpecialistRunFinished(deps, { ...hub, status });
        await notifySpecialistRunFinished(deps, { ...hub, status: 'failed', reviewReturned: true });
        expect(recordInbox).not.toHaveBeenCalled();
        expect(notifyInboxRealtime).not.toHaveBeenCalled();
        expect(deliverWebPush).not.toHaveBeenCalled();
        await notifySpecialistRunFinished(deps, { ...hub, status: 'failed', sourceSessionId: null, reviewReturned: true, error: 'CR 退回' });
        expect(recordInbox.mock.calls[0][0][0]).toMatchObject({ kind: 'specialist_completed', statusBadge: '评审退回', body: 'CR 退回' });
        expect(deliverWebPush).not.toHaveBeenCalled();
        await notifySpecialistRunFinished(deps, { ...hub, status: 'failed', error: '执行超时' });
        expect(recordInbox.mock.calls[1][0][0]).toMatchObject({ kind: 'specialist_failed', statusBadge: '执行异常' });
        expect(deliverWebPush).toHaveBeenCalledOnce();
        await notifySpecialistApprovalRequired(deps, { ...hub, specialistRole: 'QA', reason: 'reason', proposedAction: 'action' });
        expect(recordInbox.mock.calls[2][0][0].kind).toBe('specialist_approval');
        for (const triggerKind of ['manual', 'schedule', 'webhook'] as const) {
            const independent = { ...hub, triggerKind, sourceSessionId: triggerKind === 'manual' ? null : 'hub' };
            const priorPushes = deliverWebPush.mock.calls.length;
            await notifySpecialistRunFinished(deps, { ...independent, status: 'failed', reviewReturned: true });
            expect(recordInbox.mock.calls.at(-1)![0][0]).toMatchObject({ kind: 'specialist_completed', statusBadge: '评审退回' });
            await notifySpecialistRunFinished(deps, { ...independent, status: 'completed' });
            expect(recordInbox.mock.calls.at(-1)![0][0]).toMatchObject({ kind: 'specialist_completed', statusBadge: '已结单' });
            expect(deliverWebPush).toHaveBeenCalledTimes(priorPushes);
            await notifySpecialistRunFinished(deps, { ...independent, status: 'cancelled' });
        }
        expect(recordInbox).toHaveBeenCalledTimes(12);
        expect(notifyInboxRealtime).toHaveBeenCalledTimes(12);
    });

    it('keeps web specialist results in the inbox and delivers a private console summary only to its recipient', async () => {
        const deliveries: string[] = [];
        const deps: UnifiedNotifierDeps = {
            origin: ORIGIN, deliverWebPush: async () => undefined,
            loadRecipient: async id => ({ accountId: id, role: 'admin', dingtalkUserId: 'dm-' + id }),
            deliverDingtalkDm: async msg => { deliveries.push(msg.userId + '/' + msg.text); return true; },
        };
        for (const status of ['completed', 'cancelled', 'failed'] as const) {
            await notifySpecialistRunFinished(deps, { status, specialistName: 'Guide', runId: 'run', inputTitle: 'work',
                recipientAccountIds: ['requester'], summary: 'Internal step' });
        }
        expect(deliveries).toEqual([]);
        expect(await notifyConsoleDm(deps, 'requester', 'Result', 'Final answer')).toBe(true);
        expect(deliveries).toEqual(['dm-requester/Final answer']);
        notificationPrefsStore.updateAccountPrefs('requester', { dingtalkEnabled: false });
        expect(await notifyConsoleDm(deps, 'requester', 'Result', 'Muted')).toBe(false);
        expect(deliveries).toHaveLength(1);
    });

    it('keeps console attachments lazy until DM consent, rechecking the binding and opt-out during delivery', async () => {
        const read = vi.fn(async () => null);
        const recipient: NotificationRecipient = { accountId: 'requester', role: 'admin', dingtalkUserId: 'staff' };
        const send = vi.fn<NonNullable<UnifiedNotifierDeps['deliverDingtalkDm']>>(async () => true);
        const deps: UnifiedNotifierDeps = {
            origin: ORIGIN, deliverWebPush: async () => undefined, loadRecipient: async () => recipient, deliverDingtalkDm: send,
        };
        expect(await notifyConsoleDm(deps, 'other', 'Result', 'Private', [read])).toBe(false);
        expect(send).not.toHaveBeenCalled();
        expect(await notifyConsoleDm(deps, 'requester', 'Result', 'Ready', [read])).toBe(true);
        const delivery = send.mock.calls[0][0];
        expect(delivery).toMatchObject({ userId: 'staff', accountId: 'requester', attachments: [read] });
        expect(await delivery.recipientCurrent!()).toBe(true);
        recipient.dingtalkUserId = 'different';
        expect(await delivery.recipientCurrent!()).toBe(false);
        recipient.dingtalkUserId = 'staff';
        notificationPrefsStore.updateAccountPrefs('requester', { dingtalkEnabled: false });
        expect(await delivery.recipientCurrent!()).toBe(false);
        expect(await notifyConsoleDm(deps, 'requester', 'Result', 'Muted', [read])).toBe(false);
        expect(send).toHaveBeenCalledTimes(1);
        expect(read).not.toHaveBeenCalled();
    });

    it('enforces session-event DingTalk rules (done OFF by default, onlyWhenAway, 60s cooldown, bot anti-loop)', async () => {
        let nowMs = 1_000_000;
        let userActive = false;
        const sentDms: Array<{ userId: string; title: string; text: string }> = [];

        const deps: UnifiedNotifierDeps = {
            origin: ORIGIN,
            deliverWebPush: async () => undefined,
            deliverDingtalkDm: async (input) => {
                sentDms.push(input);
                return true;
            },
            loadRecipient: async (id) => ({ accountId: id, role: 'member', dingtalkUserId: `dt_${id}` }),
            isUserActive: async () => userActive,
            now: () => nowMs,
        };

        // Done is OFF by default
        expect(await notifySessionEventDingtalk(deps, {
            userId: 'm1', sessionId: 's1', kind: 'done', title: '任务A', body: '已完成',
        })).toEqual({ sent: false, reason: 'session_done_disabled' });

        // Blocking permission & question ALWAYS send even while userActive=true + onlyWhenAway=true
        userActive = true;
        expect(await notifySessionEventDingtalk(deps, {
            userId: 'm1', sessionId: 's1', kind: 'permission', title: '任务A', body: '等待确认',
        })).toEqual({ sent: true, reason: 'sent' });
        expect(await notifySessionEventDingtalk(deps, {
            userId: 'm1', sessionId: 's1', kind: 'question', title: '任务A', body: '请确认方案',
        })).toEqual({ sent: true, reason: 'sent' });
        expect(sentDms).toHaveLength(2);
        expect(sentDms[0].title).toContain('等待审批确认');
        expect(sentDms[1].title).toContain('等待你的回答');

        // Done IS suppressed while userActive=true + onlyWhenAway=true
        notificationPrefsStore.updateAccountPrefs('m1', { dingtalkSessionDone: true, dingtalkOnlyWhenAway: true });
        expect(await notifySessionEventDingtalk(deps, {
            userId: 'm1', sessionId: 's1', kind: 'done', title: '任务A', body: '已完成',
        })).toEqual({ sent: false, reason: 'user_active' });

        // Turning off dingtalkOnlyWhenAway sends done even while active
        notificationPrefsStore.updateAccountPrefs('m1', { dingtalkOnlyWhenAway: false });
        expect(await notifySessionEventDingtalk(deps, {
            userId: 'm1', sessionId: 's1', kind: 'done', title: '任务A', body: '已完成',
        })).toEqual({ sent: true, reason: 'sent' });
        expect(sentDms).toHaveLength(3);
        expect(sentDms[2].text).toContain(`${ORIGIN}/session/s1`);

        // 60s cooldown blocks duplicates
        nowMs += 5_000;
        expect(await notifySessionEventDingtalk(deps, {
            userId: 'm1', sessionId: 's1', kind: 'done', title: '任务A', body: '已完成',
        })).toEqual({ sent: false, reason: 'cooldown' });
        nowMs += 54_999;
        expect((await notifySessionEventDingtalk(deps, {
            userId: 'm1', sessionId: 's1', kind: 'done', title: '任务A', body: '已完成',
        })).reason).toBe('cooldown');
        nowMs += 1;
        expect(await notifySessionEventDingtalk(deps, {
            userId: 'm1', sessionId: 's1', kind: 'done', title: '任务A', body: '已完成',
        })).toEqual({ sent: true, reason: 'sent' });

        for (const requestId of ['first', 'second']) {
            expect((await notifySessionEventDingtalk(deps, {
                userId: 'm1', sessionId: 's1', kind: 'question', title: '确认', body: '继续', data: { requestId },
            })).sent).toBe(true);
        }
        // DingTalk-bot-originated session never echo-notifies
        expect(await notifySessionEventDingtalk(deps, {
            userId: 'm1', sessionId: 's2', kind: 'permission', title: '钉钉会话', body: '确认',
            data: { channel: 'dingtalk-dm' },
        })).toEqual({ sent: false, reason: 'dingtalk_origin_skipped' });
    });

    it('delivers Autopilot Mission Red-Gate approval via both lock-screen-safe Web Push and proactive DingTalk DM', async () => {
        let nowMs = 3_000_000;
        const webPushes: Array<{ accountId: string; title: string; body: string; kind: string; url: string }> = [];
        const sentDms: Array<{ accountId?: string; userId: string; title: string; text: string }> = [];
        const deps: UnifiedNotifierDeps = {
            origin: ORIGIN,
            deliverWebPush: async (accountId, msg) => {
                webPushes.push({ accountId, title: msg.title, body: msg.body, kind: msg.kind, url: msg.url });
            },
            deliverDingtalkDm: async (input) => {
                sentDms.push(input);
                return true;
            },
            loadRecipient: async (id) => ({ accountId: id, role: 'admin', dingtalkUserId: `dt_${id}` }),
            isUserActive: async () => true,
            now: () => nowMs,
        };

        const r1 = await notifyMissionApprovalRequired(deps, {
            accountId: 'admin1',
            missionId: 'mis_001',
            missionTitle: '发布流水线',
            approvalId: 'apr_001',
            toolName: 'git_push',
            displaySummary: 'git push origin main --force',
            reason: '命中高危推送红灯规则',
            sessionId: 'sess_42',
        });
        expect(r1).toEqual({ webPushAttempted: 1, dingtalkAttempted: 1 });
        expect(webPushes[0]).toMatchObject({ kind: 'permission', url: '/session/sess_42' });
        expect(webPushes[0].body).not.toContain('git push');
        expect(sentDms[0].accountId).toBe('admin1');
        expect(sentDms[0].title).toContain('自主任务待审批');
        expect(sentDms[0].text).toContain('git\\_push');
        expect(sentDms[0].text).not.toContain('--force');
        expect(sentDms[0].text).toContain(`${ORIGIN}/session/sess_42`);

        // Duplicate approval within 15s is deduplicated
        nowMs += 3_000;
        const rDup = await notifyMissionApprovalRequired(deps, {
            accountId: 'admin1',
            missionId: 'mis_001',
            missionTitle: '发布流水线',
            approvalId: 'apr_001',
            toolName: 'git_push',
        });
        expect(rDup).toEqual({ webPushAttempted: 0, dingtalkAttempted: 0 });

        // Respects dingtalkSessionAttention=false (still sends Web Push, skips DingTalk DM)
        notificationPrefsStore.updateAccountPrefs('admin1', { dingtalkSessionAttention: false });
        nowMs += 20_000;
        const rMuted = await notifyMissionApprovalRequired(deps, {
            accountId: 'admin1',
            missionId: 'mis_001',
            missionTitle: '发布流水线',
            approvalId: 'apr_002',
            toolName: 'run_command',
        });
        expect(rMuted).toEqual({ webPushAttempted: 1, dingtalkAttempted: 0 });
    });

    it('invokes DingTalk session hook from dispatchSessionEventPush even when Web/Expo push is suppressed', async () => {
        const hook = vi.fn(async () => ({ sent: true }));
        setSessionDingtalkNotifier(hook);
        const outcome = await dispatchSessionEventPush(
            { userId: 'u1', sessionId: 's9', kind: 'done', title: 'Done', body: 'Finished', data: { kind: 'done' } } as never,
            { isActive: async () => true },
        );
        expect(outcome).toEqual({ result: 'suppressed', reason: 'dingtalk' });
        await new Promise((r) => setTimeout(r, 10));
        expect(hook).toHaveBeenCalledWith(expect.objectContaining({
            userId: 'u1',
            sessionId: 's9',
            kind: 'done',
        }));
    });

    it('enforces RBAC, global policy, and rate limits on notification HTTP routes', async () => {
        const app = Fastify();
        const sentTests: Array<{ userId: string; title: string; text: string }> = [];
        let nowMs = 2_000_000;
        const users: Record<string, { id: string; role: 'admin' | 'co_admin' | 'member'; enabled: boolean }> = {
            admin: { id: 'admin', role: 'admin', enabled: true },
            coadmin: { id: 'coadmin', role: 'co_admin', enabled: true },
            member: { id: 'member', role: 'member', enabled: true },
        };
        registerNotificationRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (tok) => (users[tok] ? { userId: tok, kind: 'web' } : null),
            loadAccountRole: async (id) => users[id] ?? null,
            resolveDingtalkStatus: async (id) => ({
                botActive: true,
                bound: id !== 'coadmin',
                userId: id !== 'coadmin' ? `dt_${id}` : null,
            }),
            sendDingtalkTestDm: async (input) => {
                sentTests.push(input);
                return true;
            },
            now: () => nowMs,
        });
        await app.ready();

        // Member reads preferences
        const getRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/notifications/preferences',
            headers: { authorization: 'Bearer member' },
        });
        expect(getRes.statusCode).toBe(200);
        expect(getRes.json()).toMatchObject({
            prefs: { dingtalkSessionDone: false, dingtalkSessionAttention: true },
            capabilities: { dingtalkBotActive: true, dingtalkBound: true, isAdmin: false, canManageGovernance: false },
        });

        // Member cannot update admin-only governance toggles
        const forbidRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/notifications/preferences',
            headers: { authorization: 'Bearer member' },
            payload: { adminPendingMember: false },
        });
        expect(forbidRes.statusCode).toBe(403);

        // Member can opt in to dingtalkSessionDone
        const okMember = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/notifications/preferences',
            headers: { authorization: 'Bearer member' },
            payload: { dingtalkSessionDone: true, dingtalkOnlyWhenAway: false },
        });
        expect(okMember.statusCode).toBe(200);
        expect(okMember.json().prefs).toMatchObject({ dingtalkSessionDone: true, dingtalkOnlyWhenAway: false });

        // Co-admin can toggle marketplace/feedback alerts but not adminPendingMember or global policy
        const coRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/notifications/preferences',
            headers: { authorization: 'Bearer coadmin' },
            payload: { adminMarketplaceReview: false, adminPendingMember: false },
        });
        expect(coRes.statusCode).toBe(200);
        expect(coRes.json().prefs.adminMarketplaceReview).toBe(false);
        expect(coRes.json().prefs.adminPendingMember).toBe(true);

        const coPolicy = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/notifications/admin/policy',
            headers: { authorization: 'Bearer coadmin' },
            payload: { allowMemberDingtalkNotifications: false },
        });
        expect(coPolicy.statusCode).toBe(403);

        // Admin disables member DingTalk notifications -> member test DM returns 403
        const adminPolicy = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/notifications/admin/policy',
            headers: { authorization: 'Bearer admin' },
            payload: { allowMemberDingtalkNotifications: false },
        });
        expect(adminPolicy.statusCode).toBe(200);

        const blockedTest = await app.inject({
            method: 'POST',
            url: '/v1/lmc/notifications/test-dingtalk',
            headers: { authorization: 'Bearer member' },
        });
        expect(blockedTest.statusCode).toBe(403);
        expect(blockedTest.json().code).toBe('member_notifications_disabled');

        // Re-enable -> member test DM works and enforces 5/5min rate limit
        await app.inject({
            method: 'PUT',
            url: '/v1/lmc/notifications/admin/policy',
            headers: { authorization: 'Bearer admin' },
            payload: { allowMemberDingtalkNotifications: true },
        });
        for (let i = 0; i < 5; i += 1) {
            const res = await app.inject({
                method: 'POST',
                url: '/v1/lmc/notifications/test-dingtalk',
                headers: { authorization: 'Bearer member' },
            });
            expect(res.statusCode).toBe(200);
        }
        const limited = await app.inject({
            method: 'POST',
            url: '/v1/lmc/notifications/test-dingtalk',
            headers: { authorization: 'Bearer member' },
        });
        expect(limited.statusCode).toBe(429);
        expect(sentTests).toHaveLength(5);

        // Unbound account gets 409 dingtalk_unbound
        const unbound = await app.inject({
            method: 'POST',
            url: '/v1/lmc/notifications/test-dingtalk',
            headers: { authorization: 'Bearer coadmin' },
        });
        expect(unbound.statusCode).toBe(409);
        expect(unbound.json().code).toBe('dingtalk_unbound');

        await app.close();
    });
});

it('deduplicates scheduled errors for two hours and pairs recovery with delivered alerts', async () => {
    const { scheduledIncidentGate } = await import('./service');
    let at = 0;
    const gate = scheduledIncidentGate(() => at);
    let calls = 0;
    const send = async () => { calls++; return true; };
    await gate('a', null, send);
    await gate('a', 'timeout 10000ms', send);
    at += 7_199_999;
    expect((await gate('a', 'timeout 15000ms', send)).notify).toBe(false);
    at++;
    await gate('a', 'timeout 20000ms', send);
    await gate('a', 'auth failed', send);
    await gate('a', null, send);
    await gate('a', null, send);
    await gate('b', 'offline', async () => false);
    await gate('b', null, send);
    expect(calls).toBe(4);
});

it('pairs scheduled recovery to each confirmed delivery and avoids DM and push duplication', async () => {
    const { notifyScheduledIncident, scheduledIncidentGate } = await import('./service');
    const gate = scheduledIncidentGate();
    const push: string[] = [];
    const deps: import('./service').UnifiedNotifierDeps = {
        origin: ORIGIN, loadRecipient: async accountId => ({ accountId, role: 'admin', dingtalkUserId: 'staff' }),
        deliverDingtalkDm: async () => true,
        deliverWebPush: async accountId => { push.push(accountId); return { delivered: accountId === 'miss' ? 0 : 1 }; },
    };
    const alert = (failure: string | null) => notifyScheduledIncident(deps, gate, {
        specialistId: 's', name: 'Test', owner: 'owner', recipients: ['owner', 'ok', 'miss'], failure,
    });
    expect(await alert('offline')).toBe(true);
    expect(await alert('offline')).toBe(false);
    expect(await alert(null)).toBe(true);
    expect(await alert(null)).toBe(false);
    expect(push).toEqual(['ok', 'miss', 'miss', 'ok']);
});

it('retries an undelivered scheduled failure and locks only after successful delivery', async () => {
    const { scheduledIncidentGate } = await import('./service');
    const gate = scheduledIncidentGate();
    const send = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    expect(await gate('retry', 'offline', send)).toEqual({ notify: true, sent: false });
    expect((await gate('retry', 'offline', send)).sent).toBe(true);
    expect((await gate('retry', 'offline', send)).notify).toBe(false);
    expect((await gate('retry', null, send)).sent).toBe(true);
    expect(send).toHaveBeenCalledTimes(3);
});

it.each(['completed', 'failed'] as const)('records group %s in the owner inbox without a duplicate push', async status => {
    const recordInbox = vi.fn(), deliverWebPush = vi.fn(), deliverDingtalkDm = vi.fn();
    await notifySpecialistRunFinished({
        origin: ORIGIN, recordInbox, deliverWebPush, deliverDingtalkDm,
        loadRecipient: async accountId => ({ accountId, role: 'admin', dingtalkUserId: 'staff' }),
    }, { runId: 'run', status, specialistName: 'Guide', inputTitle: 'Group', recipientAccountIds: ['owner'],
        triggerKind: 'manual', groupReceipt: true, sourceSessionId: 'group' });
    expect(recordInbox).toHaveBeenCalledOnce();
    expect(deliverWebPush).not.toHaveBeenCalled();
    expect(deliverDingtalkDm).not.toHaveBeenCalled();
});
