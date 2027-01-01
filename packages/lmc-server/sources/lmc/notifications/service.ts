import type { BotAttachment } from '../access/dingtalk/botPresentation';
import type { AccountRole } from '../access/policy';
import { buildDingtalkGroupApprovalCardDescriptor, type ApprovalCardDescriptor } from '../access/dingtalk/approvalCards';
import type { DingtalkGroupAllowlistRequest } from '../access/dingtalk/botBridge';
import type { CommunityBoard, FeedbackCategory, FeedbackStatus } from '../feedback/types';
import { notificationPrefsStore, type AccountNotificationPrefs, type NotificationGlobalPolicy } from './store';
import type {
    AppendInboxNotificationInput,
    InboxNotificationKind,
    InboxNotificationTarget,
} from './inboxStore';

/**
 * Unified best-effort notification dispatcher for Yulor (Web Push + proactive DingTalk DM).
 *
 * Covers:
 * - Admin governance alerts: pending member approval, marketplace community item pending review, new feedback
 * - Member progress alerts: marketplace review outcomes, feedback triage/official replies, special medal awards
 * - Member session alerts: turn completion (opt-in, default OFF) and blocking attention (permission / question)
 *
 * Pure formatting helpers sanitize control chars and escape DingTalk Markdown; all network sends are
 * best-effort and never throw into caller flows.
 */

export interface NotificationRecipient {
    accountId: string;
    role: AccountRole;
    dingtalkUserId?: string | null;
}

export interface UnifiedNotifierDeps {
    origin: string;
    deliverWebPush: (
        accountId: string,
        message: { title: string; body: string; kind: string; sessionId: string | null; url: string },
    ) => Promise<unknown>;
    deliverDingtalkDm?: (input: { userId: string; title: string; text: string; accountId?: string;
        attachments?: readonly BotAttachment[]; recipientCurrent?: () => Promise<boolean> }) => Promise<boolean>;
    /** Optional interactive approval card sender; returns true on card delivery, false to fall back to Markdown DM. */
    deliverDingtalkApprovalCard?: (input: {
        accountId: string;
        userId: string;
        descriptor: ApprovalCardDescriptor;
    }) => Promise<boolean>;
    /** Optional builder resolving pending permission / <=4-option question metadata into an interactive card. */
    resolveSessionApprovalCard?: (input: {
        userId: string;
        sessionId: string;
        kind: 'permission' | 'question';
        title: string;
        body: string;
        data?: Record<string, unknown>;
        sessionUrl: string;
    }) => Promise<ApprovalCardDescriptor | null>;
    loadRecipient?: (accountId: string) => Promise<NotificationRecipient | null>;
    listAdmins?: () => Promise<NotificationRecipient[]>;
    listManagers?: () => Promise<NotificationRecipient[]>;
    notifyRealtime?: (accountIds: string[]) => void;
    recordInbox?: (inputs: readonly AppendInboxNotificationInput[], nowMs?: number) => void;
    notifyInboxRealtime?: (accountIds: string[]) => void;
    isUserActive?: (userId: string) => Promise<boolean>;
    log?: (message: string) => void;
    now?: () => number;
}

const SESSION_DM_COOLDOWN_MS = 60_000;
const SESSION_COOLDOWN_MAX = 2_000;
const sessionDmCooldowns = new Map<string, number>();

export function resetNotificationCooldownsForTests(): void {
    sessionDmCooldowns.clear();
}

export function sanitizeNotificationLine(value: string | null | undefined, maxChars: number): string {
    if (typeof value !== 'string') return '';
    const cleaned = value
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/[\x00-\x1f\x7f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
    const chars = Array.from(cleaned);
    return chars.length <= maxChars ? cleaned : `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

export function escapeDingtalkMarkdown(value: string): string {
    return value.replace(/[\\`*_{}[\]()#+\-!|>~]/g, '\\$&');
}

function safeOriginUrl(origin: string, path = ''): string {
    if (!/^https?:\/\//i.test(origin)) return '';
    const base = origin.replace(/\/+$/, '');
    if (!path) return base;
    return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

export function canMemberReceiveDingtalkDm(
    role: AccountRole,
    policy: NotificationGlobalPolicy,
    prefs: AccountNotificationPrefs,
): boolean {
    if (!prefs.dingtalkEnabled) return false;
    if (role === 'admin') return true;
    return policy.allowMemberDingtalkNotifications;
}

const KIND_LABELS: Record<string, string> = {
    mcp: 'MCP',
    skill: 'Skill',
    workflow: '工作流',
    context: '上下文规范',
};

const FEEDBACK_STATUS_LABELS: Record<FeedbackStatus, string> = {
    open: '待处理',
    confirmed: '已确认',
    planned: '已排期',
    resolved: '已修复上线',
    wont_fix: '暂不处理',
};

const FEEDBACK_CATEGORY_LABELS: Record<FeedbackCategory, string> = {
    ux: '体验问题',
    bug: 'Bug',
    feature: '功能建议',
    other: '其他',
};

const REVIEW_ACTION_LABELS: Record<string, string> = {
    approve: '已通过审核并发布',
    reject: '审核未通过',
    takedown: '已下架处理',
    restore: '已恢复上架',
    promote: '已设为社区精选推荐',
    promote_to_team: '已入选团队官方目录',
};

function markdownLink(label: string, url: string, fallback: string): string {
    return url ? `[${label}](${url})` : fallback;
}

async function fanOutToRecipients(
    deps: UnifiedNotifierDeps,
    recipients: readonly NotificationRecipient[],
    options: {
        excludeAccountId?: string | null;
        pushTitle: string;
        pushBody: string;
        pushKind?: string;
        pushUrl?: string;
        dingtalkTitle: string;
        dingtalkMarkdown: string;
        approvalCard?: ApprovalCardDescriptor | null;
        shouldSendWebPush?: (recipient: NotificationRecipient, prefs: AccountNotificationPrefs, policy: NotificationGlobalPolicy) => boolean;
        shouldSendDingtalk: (recipient: NotificationRecipient, prefs: AccountNotificationPrefs, policy: NotificationGlobalPolicy) => boolean;
        realtimeRefresh?: boolean;
        inbox?: {
            kind: InboxNotificationKind;
            title: string;
            body: string;
            statusBadge?: string | null;
            target?: InboxNotificationTarget | null;
        };
    },
): Promise<{ webPushAttempted: number; dingtalkAttempted: number }> {
    const policy = notificationPrefsStore.getGlobalPolicy();
    const filtered = recipients.filter((r) => r.accountId && r.accountId !== options.excludeAccountId);
    if (filtered.length === 0) return { webPushAttempted: 0, dingtalkAttempted: 0 };

    const seenAccounts = new Set<string>();
    const uniqueRecipients: NotificationRecipient[] = [];
    for (const r of filtered) {
        if (seenAccounts.has(r.accountId)) continue;
        seenAccounts.add(r.accountId);
        uniqueRecipients.push(r);
    }

    if (options.inbox && deps.recordInbox) {
        const nowMs = deps.now?.() ?? Date.now();
        try {
            deps.recordInbox(
                uniqueRecipients.map((r) => ({
                    accountId: r.accountId,
                    kind: options.inbox!.kind,
                    title: options.inbox!.title,
                    body: options.inbox!.body,
                    statusBadge: options.inbox!.statusBadge ?? null,
                    target: options.inbox!.target ?? null,
                    createdAt: nowMs,
                })),
                nowMs,
            );
            deps.notifyInboxRealtime?.(uniqueRecipients.map((r) => r.accountId));
        } catch (err) {
            deps.log?.(`Failed to record inbox notification: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    if (options.realtimeRefresh && deps.notifyRealtime) {
        try {
            deps.notifyRealtime(uniqueRecipients.map((r) => r.accountId));
        } catch {
            // Best-effort realtime signal.
        }
    }

    const tasks: Array<Promise<unknown>> = [];
    let webPushAttempted = 0;
    let dingtalkAttempted = 0;
    const seenDtUsers = new Set<string>();

    for (const recipient of uniqueRecipients) {
        const prefs = notificationPrefsStore.getAccountPrefs(recipient.accountId);
        const allowPush = options.shouldSendWebPush ? options.shouldSendWebPush(recipient, prefs, policy) : true;
        if (allowPush) {
            webPushAttempted += 1;
            tasks.push(
                deps.deliverWebPush(recipient.accountId, {
                    title: options.pushTitle,
                    body: options.pushBody,
                    kind: options.pushKind ?? 'approval',
                    sessionId: null,
                    url: options.pushUrl ?? '/',
                }).catch(() => undefined),
            );
        }

        const dtUserId = recipient.dingtalkUserId?.trim();
        const canSendDingtalk = Boolean(deps.deliverDingtalkDm || (options.approvalCard && deps.deliverDingtalkApprovalCard));
        if (
            canSendDingtalk
            && dtUserId
            && !seenDtUsers.has(dtUserId)
            && options.shouldSendDingtalk(recipient, prefs, policy)
        ) {
            seenDtUsers.add(dtUserId);
            dingtalkAttempted += 1;
            tasks.push((async () => {
                if (options.approvalCard && deps.deliverDingtalkApprovalCard) {
                    try {
                        const cardSent = await deps.deliverDingtalkApprovalCard({
                            accountId: recipient.accountId,
                            userId: dtUserId,
                            descriptor: options.approvalCard,
                        });
                        if (cardSent) return true;
                    } catch {
                        deps.log?.(`DingTalk approval card delivery threw for account=${recipient.accountId.slice(0, 12)}; falling back to DM`);
                    }
                }
                if (!deps.deliverDingtalkDm || (options.approvalCard?.isPending && !options.approvalCard.isPending())) return false;
                try {
                    const ok = await deps.deliverDingtalkDm({
                        accountId: recipient.accountId,
                        userId: dtUserId,
                        title: options.dingtalkTitle,
                        text: options.dingtalkMarkdown,
                    });
                    if (!ok) {
                        deps.log?.(`DingTalk notification delivery returned false for account=${recipient.accountId.slice(0, 12)}`);
                    }
                    return ok;
                } catch {
                    deps.log?.(`DingTalk notification delivery threw for account=${recipient.accountId.slice(0, 12)}`);
                    return false;
                }
            })());
        }
    }

    await Promise.allSettled(tasks);
    return { webPushAttempted, dingtalkAttempted };
}

/** Only full administrators may see or decide group access. Never include the original message. */
export async function notifyDingtalkGroupAllowlistRequest(
    deps: UnifiedNotifierDeps,
    input: DingtalkGroupAllowlistRequest & { ownerName?: string | null; isPending?: () => boolean },
): Promise<{ webPushAttempted: number; dingtalkAttempted: number }> {
    const admins = await deps.listAdmins?.().catch(() => []) ?? [];
    if (input.isPending && !input.isPending()) return { webPushAttempted: 0, dingtalkAttempted: 0 };
    const pushUrl = input.ownerAccountId === null ? '/settings?section=access' : '/settings?section=members';
    const approvalCard = buildDingtalkGroupApprovalCardDescriptor({ ...input, adminUrl: safeOriginUrl(deps.origin, pushUrl) });
    if (input.isPending) approvalCard.isPending = input.isPending;
    const channel = input.ownerAccountId === null ? '公司机器人' : `个人机器人（${sanitizeNotificationLine(input.ownerName, 40) || input.ownerAccountId}）`;
    const group = sanitizeNotificationLine(input.conversationTitle, 64) || input.conversationId;
    const body = `${channel}收到「${group}」的群聊请求，请在管理后台审核。`;
    return fanOutToRecipients(deps, admins.filter((admin) => admin.role === 'admin'), {
        pushTitle: approvalCard.title,
        pushBody: body,
        pushUrl,
        dingtalkTitle: approvalCard.title,
        dingtalkMarkdown: `### ${approvalCard.title}\n\n${approvalCard.body}`,
        approvalCard,
        shouldSendDingtalk: (_recipient, prefs) => prefs.dingtalkEnabled,
        inbox: {
            kind: 'admin_action', title: approvalCard.title, statusBadge: '待审批',
            body: group === input.conversationId ? body : `${body} 群 ID：${input.conversationId}`,
        },
    });
}

/** 1. Admin alert: a new member registered via DingTalk or OIDC and awaits manual approval. */
export async function notifyPendingMemberApproval(
    deps: UnifiedNotifierDeps,
    input: { source: 'dingtalk' | 'oidc'; pendingAccountId?: string | null; displayName?: string | null; department?: string | null },
): Promise<{ webPushAttempted: number; dingtalkAttempted: number }> {
    const admins = await deps.listAdmins?.().catch(() => []) ?? [];
    const sourceLabel = input.source === 'oidc' ? '统一登录 OIDC' : '钉钉扫码';
    const name = sanitizeNotificationLine(input.displayName, 40);
    const dept = sanitizeNotificationLine(input.department, 40);
    const who = [name, dept].filter(Boolean).join(' · ');
    const pushTitle = '新成员待分配权限';
    const pushBody = `有新成员通过${sourceLabel}加入，请在成员管理中分配权限`;

    const lines = [
        '### 新成员待分配权限',
        '',
        `- **来源**：${escapeDingtalkMarkdown(sourceLabel)}`,
    ];
    if (who) lines.push(`- **成员**：${escapeDingtalkMarkdown(who)}`);
    lines.push('');
    lines.push(`请前往 ${markdownLink('Yulor 成员与权限', safeOriginUrl(deps.origin), 'Yulor 成员与权限')} 完成审核与权限分配。`);

    const pendingAccountId = input.pendingAccountId?.trim() || null;
    const approvalCard: ApprovalCardDescriptor | null = pendingAccountId
        ? {
            kind: 'member',
            targetKey: `member:${pendingAccountId}`,
            title: pushTitle,
            body: [
                `- **来源**：${escapeDingtalkMarkdown(sourceLabel)}`,
                ...(who ? [`- **成员**：${escapeDingtalkMarkdown(who)}`] : []),
                '',
                `可直接点击下方按钮按默认预设批准，或前往 ${markdownLink('Yulor 成员管理', safeOriginUrl(deps.origin), 'Yulor 成员管理')} 精细配置。`,
            ].join('\n'),
            buttons: [
                { action: 'approve_default', label: '按默认预设批准', primary: true },
                { action: 'disable', label: '暂不通过（停用）' },
            ],
            meta: { pendingAccountId, who: who || pendingAccountId },
        }
        : null;

    return fanOutToRecipients(deps, admins, {
        pushTitle,
        pushBody,
        dingtalkTitle: pushTitle,
        dingtalkMarkdown: lines.join('\n'),
        approvalCard,
        realtimeRefresh: true,
        shouldSendWebPush: (_r, prefs) => prefs.adminPendingMember,
        shouldSendDingtalk: (_r, prefs, policy) =>
            policy.adminPendingMemberDingtalk && prefs.dingtalkEnabled && prefs.adminPendingMember,
    });
}

/** 2. Admin & co-admin alert: a shared capability entered `pending_review`. */
export async function notifyMarketplacePendingReview(
    deps: UnifiedNotifierDeps,
    input: {
        sharedItemId: string;
        itemName: string;
        kind: string;
        authorAccountId: string;
        authorName?: string | null;
        authorDepartment?: string | null;
        isResubmission?: boolean;
    },
): Promise<{ webPushAttempted: number; dingtalkAttempted: number }> {
    const managers = await deps.listManagers?.().catch(() => []) ?? [];
    const itemName = sanitizeNotificationLine(input.itemName, 60) || '未命名能力';
    const kindLabel = KIND_LABELS[input.kind] ?? input.kind;
    const author = [
        sanitizeNotificationLine(input.authorName, 40) || '团队成员',
        sanitizeNotificationLine(input.authorDepartment, 40),
    ].filter(Boolean).join(' · ');
    const heading = input.isResubmission ? '能力市场变更待复审' : '能力市场共创待审核';
    const pushBody = `${itemName} · ${kindLabel}（${author}）`;

    const lines = [
        `### ${heading}`,
        '',
        `- **能力**：${escapeDingtalkMarkdown(itemName)}（${escapeDingtalkMarkdown(kindLabel)}）`,
        `- **提交人**：${escapeDingtalkMarkdown(author)}`,
        '',
        `请前往 ${markdownLink('Yulor 能力市场', safeOriginUrl(deps.origin), 'Yulor 能力市场')} 审核处理。`,
    ];

    const approvalCard: ApprovalCardDescriptor = {
        kind: 'marketplace',
        targetKey: `marketplace:${input.sharedItemId}`,
        title: heading,
        body: [
            `- **能力**：${escapeDingtalkMarkdown(itemName)}（${escapeDingtalkMarkdown(kindLabel)}）`,
            `- **提交人**：${escapeDingtalkMarkdown(author)}`,
            '',
            `可直接在下方审核，或前往 ${markdownLink('Yulor 能力市场', safeOriginUrl(deps.origin), 'Yulor 能力市场')} 查看完整内容。`,
        ].join('\n'),
        buttons: [
            { action: 'approve', label: '审核通过并发布', primary: true },
            { action: 'reject', label: '退回修改' },
        ],
        meta: { sharedItemId: input.sharedItemId, itemName, kind: input.kind },
    };

    return fanOutToRecipients(deps, managers, {
        excludeAccountId: input.authorAccountId,
        pushTitle: heading,
        pushBody,
        dingtalkTitle: heading,
        dingtalkMarkdown: lines.join('\n'),
        approvalCard,
        realtimeRefresh: true,
        shouldSendWebPush: (_r, prefs) => prefs.adminMarketplaceReview,
        shouldSendDingtalk: (_r, prefs, policy) =>
            policy.adminMarketplaceReviewDingtalk && prefs.dingtalkEnabled && prefs.adminMarketplaceReview,
    });
}

/** 3. Author alert: a shared capability was approved, rejected, taken down, restored, or promoted to team. */
export async function notifyMarketplaceReviewOutcome(
    deps: UnifiedNotifierDeps,
    input: {
        actorAccountId: string;
        authorAccountId: string;
        itemId?: string | null;
        itemName: string;
        kind?: string;
        action: 'approve' | 'reject' | 'takedown' | 'restore' | 'promote' | 'promote_to_team';
        reason?: string | null;
    },
): Promise<{ webPushAttempted: number; dingtalkAttempted: number }> {
    if (!input.authorAccountId || input.authorAccountId === input.actorAccountId) {
        return { webPushAttempted: 0, dingtalkAttempted: 0 };
    }
    const recipient = await deps.loadRecipient?.(input.authorAccountId).catch(() => null);
    if (!recipient) return { webPushAttempted: 0, dingtalkAttempted: 0 };

    const itemName = sanitizeNotificationLine(input.itemName, 60) || '共享能力';
    const actionLabel = REVIEW_ACTION_LABELS[input.action] ?? input.action;
    const reason = sanitizeNotificationLine(input.reason, 160);
    const pushTitle = `能力审核结果 · ${actionLabel}`;
    const pushBody = reason ? `${itemName}：${reason}` : itemName;

    const lines = [
        '### 能力市场审核通知',
        '',
        `- **能力**：${escapeDingtalkMarkdown(itemName)}`,
        `- **结果**：${escapeDingtalkMarkdown(actionLabel)}`,
    ];
    if (reason) lines.push(`- **说明**：${escapeDingtalkMarkdown(reason)}`);
    lines.push('');
    lines.push(`前往 ${markdownLink('Yulor 能力市场', safeOriginUrl(deps.origin), 'Yulor 能力市场')} 查看详情。`);

    return fanOutToRecipients(deps, [recipient], {
        excludeAccountId: input.actorAccountId,
        pushTitle,
        pushBody,
        pushKind: 'done',
        dingtalkTitle: pushTitle,
        dingtalkMarkdown: lines.join('\n'),
        inbox: {
            kind: 'marketplace_review',
            title: itemName,
            body: reason ? `${actionLabel} · ${reason}` : actionLabel,
            statusBadge: input.action,
            target: { type: 'marketplace', id: input.itemId ?? null },
        },
        shouldSendDingtalk: (r, prefs, policy) =>
            canMemberReceiveDingtalkDm(r.role, policy, prefs) && prefs.dingtalkMarketplaceReviewResult,
    });
}

/** 3b. Author & reply-target alert: a teammate commented on or replied inside a Marketplace discussion thread. */
export async function notifyMarketplaceComment(
    deps: UnifiedNotifierDeps,
    input: {
        actorAccountId: string;
        actorName?: string | null;
        actorDepartment?: string | null;
        authorAccountId?: string | null;
        replyToAuthorAccountId?: string | null;
        itemId?: string | null;
        itemName: string;
        kind?: string;
        tag?: string | null;
        body: string;
    },
): Promise<{ webPushAttempted: number; dingtalkAttempted: number }> {
    const recipientIds = Array.from(new Set(
        [input.authorAccountId, input.replyToAuthorAccountId].filter(
            (id): id is string => Boolean(id && id !== input.actorAccountId),
        ),
    ));
    if (recipientIds.length === 0 || !deps.loadRecipient) {
        return { webPushAttempted: 0, dingtalkAttempted: 0 };
    }
    const loaded = await Promise.all(recipientIds.map((id) => deps.loadRecipient!(id).catch(() => null)));
    const recipients = loaded.filter((r): r is NotificationRecipient => Boolean(r));
    if (recipients.length === 0) return { webPushAttempted: 0, dingtalkAttempted: 0 };

    const itemName = sanitizeNotificationLine(input.itemName, 60) || '共享能力';
    const actorLine = [
        sanitizeNotificationLine(input.actorName, 40) || '团队成员',
        sanitizeNotificationLine(input.actorDepartment, 40),
    ].filter(Boolean).join(' · ');
    const excerpt = sanitizeNotificationLine(input.body, 180);
    const isReply = Boolean(input.replyToAuthorAccountId);
    const pushTitle = isReply ? '能力市场收到新回复' : '能力市场收到新评论';
    const pushBody = isReply
        ? `「${itemName}」收到一条新回复，打开 Yulor 查看`
        : `「${itemName}」收到一条新评论，打开 Yulor 查看`;

    const lines = [
        isReply ? '### 能力市场新回复通知' : '### 能力市场新评论通知',
        '',
        `- **能力**：${escapeDingtalkMarkdown(itemName)}`,
        `- **${isReply ? '回复人' : '评论人'}**：${escapeDingtalkMarkdown(actorLine)}`,
    ];
    if (excerpt) lines.push(`- **内容**：${escapeDingtalkMarkdown(excerpt)}`);
    lines.push('');
    lines.push(`前往 ${markdownLink('Yulor 能力市场', safeOriginUrl(deps.origin), 'Yulor 能力市场')} 查看与回复。`);

    return fanOutToRecipients(deps, recipients, {
        excludeAccountId: input.actorAccountId,
        pushTitle,
        pushBody,
        pushKind: 'done',
        dingtalkTitle: pushTitle,
        dingtalkMarkdown: lines.join('\n'),
        inbox: {
            kind: 'marketplace_comment',
            title: itemName,
            body: excerpt ? `${actorLine}：${excerpt}` : `${actorLine} 发表了评论`,
            statusBadge: isReply ? 'reply' : 'comment',
            target: { type: 'marketplace', id: input.itemId ?? null },
        },
        shouldSendDingtalk: (r, prefs, policy) =>
            canMemberReceiveDingtalkDm(r.role, policy, prefs) && prefs.dingtalkMarketplaceReviewResult,
    });
}

/** 4. Admin & co-admin alert: new product feedback submitted (respects global + per-manager switches). */
export async function notifyNewProductFeedback(
    deps: UnifiedNotifierDeps,
    input: {
        authorAccountId: string;
        category: FeedbackCategory;
        title: string;
        description?: string;
        authorName: string;
        authorDepartment?: string | null;
        attachmentCount?: number;
    },
): Promise<{ webPushAttempted: number; dingtalkAttempted: number }> {
    const managers = await deps.listManagers?.().catch(() => []) ?? [];
    const categoryLabel = FEEDBACK_CATEGORY_LABELS[input.category] ?? '反馈';
    const titleText = sanitizeNotificationLine(input.title, 80) || '新产品反馈';
    const authorLine = [
        sanitizeNotificationLine(input.authorName, 40) || '成员',
        sanitizeNotificationLine(input.authorDepartment, 40),
    ].filter(Boolean).join(' · ');
    const excerpt = sanitizeNotificationLine(input.description, 180);
    const attCount = input.attachmentCount ?? 0;

    const pushTitle = `新产品反馈 · ${categoryLabel}`;
    const pushBody = `${titleText}（${authorLine}）`;
    const lines = [
        `### 新产品反馈 · ${categoryLabel}`,
        '',
        `- **标题**：${escapeDingtalkMarkdown(titleText)}`,
        `- **提交人**：${escapeDingtalkMarkdown(authorLine)}`,
    ];
    if (excerpt) lines.push(`- **描述**：${escapeDingtalkMarkdown(excerpt)}`);
    if (attCount > 0) lines.push(`- **截图**：附带 ${attCount} 张截图`);
    lines.push('');
    lines.push(`请打开 ${markdownLink('Yulor 产品反馈看板', safeOriginUrl(deps.origin), 'Yulor 产品反馈看板')} 查看详情与分诊处理。`);

    return fanOutToRecipients(deps, managers, {
        excludeAccountId: input.authorAccountId,
        pushTitle,
        pushBody,
        dingtalkTitle: pushTitle,
        dingtalkMarkdown: lines.join('\n'),
        realtimeRefresh: true,
        shouldSendWebPush: (_r, prefs) => prefs.adminNewFeedback,
        shouldSendDingtalk: (_r, prefs, policy) =>
            policy.adminFeedbackDingtalk && prefs.dingtalkEnabled && prefs.adminNewFeedback,
    });
}

/** 5. Author alert: feedback status changed or received an official admin/co-admin reply. */
export async function notifyFeedbackProgress(
    deps: UnifiedNotifierDeps,
    input: {
        actorAccountId: string;
        authorAccountId: string;
        itemId?: string | null;
        title: string;
        kind: 'status' | 'official_comment';
        status?: FeedbackStatus;
        fixedInVersion?: string | null;
        noteOrComment?: string | null;
    },
): Promise<{ webPushAttempted: number; dingtalkAttempted: number }> {
    if (!input.authorAccountId || input.authorAccountId === input.actorAccountId) {
        return { webPushAttempted: 0, dingtalkAttempted: 0 };
    }
    const recipient = await deps.loadRecipient?.(input.authorAccountId).catch(() => null);
    if (!recipient) return { webPushAttempted: 0, dingtalkAttempted: 0 };

    const titleText = sanitizeNotificationLine(input.title, 80) || '产品反馈';
    const noteText = sanitizeNotificationLine(input.noteOrComment, 180);
    const statusLabel = input.status ? (FEEDBACK_STATUS_LABELS[input.status] ?? input.status) : '';
    const version = sanitizeNotificationLine(input.fixedInVersion, 32);

    const pushTitle = input.kind === 'official_comment'
        ? '产品反馈收到官方回复'
        : `产品反馈进展 · ${statusLabel || '已更新'}`;
    const pushBody = noteText ? `${titleText}：${noteText}` : titleText;

    const lines = [
        `### ${escapeDingtalkMarkdown(pushTitle)}`,
        '',
        `- **反馈**：${escapeDingtalkMarkdown(titleText)}`,
    ];
    if (statusLabel) {
        lines.push(`- **当前状态**：${escapeDingtalkMarkdown(statusLabel)}${version ? `（v${escapeDingtalkMarkdown(version)}）` : ''}`);
    }
    if (noteText) {
        lines.push(`- **${input.kind === 'official_comment' ? '回复内容' : '处理说明'}**：${escapeDingtalkMarkdown(noteText)}`);
    }
    lines.push('');
    lines.push(`打开 ${markdownLink('Yulor 产品反馈看板', safeOriginUrl(deps.origin), 'Yulor 产品反馈看板')} 查看详情。`);

    const inboxBodyParts: string[] = [];
    if (input.kind === 'official_comment') {
        inboxBodyParts.push(noteText ? `官方回复：${noteText}` : '收到一条官方回复');
    } else {
        if (statusLabel) inboxBodyParts.push(version ? `${statusLabel} · v${version}` : statusLabel);
        if (noteText) inboxBodyParts.push(noteText);
    }

    return fanOutToRecipients(deps, [recipient], {
        excludeAccountId: input.actorAccountId,
        pushTitle,
        pushBody,
        pushKind: 'done',
        dingtalkTitle: pushTitle,
        dingtalkMarkdown: lines.join('\n'),
        inbox: {
            kind: input.kind === 'official_comment' ? 'feedback_reply' : 'feedback_status',
            title: titleText,
            body: inboxBodyParts.join(' · ') || '反馈状态已更新',
            statusBadge: input.kind === 'official_comment' ? 'official_reply' : (input.status ?? null),
            target: { type: 'feedback', id: input.itemId ?? null },
        },
        shouldSendDingtalk: (r, prefs, policy) =>
            canMemberReceiveDingtalkDm(r.role, policy, prefs) && prefs.dingtalkFeedbackProgress,
    });
}

/** 5b. Community author & reply-target alert: a teammate commented on a Plaza post or replied to a comment. */
export async function notifyCommunityPostReply(
    deps: UnifiedNotifierDeps,
    input: {
        board: CommunityBoard;
        actorAccountId: string;
        actorName?: string | null;
        actorDepartment?: string | null;
        authorAccountId: string;
        replyToAuthorAccountId?: string | null;
        itemId?: string | null;
        title: string;
        commentBody: string;
    },
): Promise<{ webPushAttempted: number; dingtalkAttempted: number }> {
    const recipientIds = Array.from(new Set(
        [input.authorAccountId, input.replyToAuthorAccountId].filter(
            (id): id is string => Boolean(id && id !== input.actorAccountId),
        ),
    ));
    if (recipientIds.length === 0 || !deps.loadRecipient) {
        return { webPushAttempted: 0, dingtalkAttempted: 0 };
    }
    const loaded = await Promise.all(recipientIds.map((id) => deps.loadRecipient!(id).catch(() => null)));
    const recipients = loaded.filter((r): r is NotificationRecipient => Boolean(r));
    if (recipients.length === 0) return { webPushAttempted: 0, dingtalkAttempted: 0 };

    const titleText = sanitizeNotificationLine(input.title, 80) || '社区帖子';
    const actorLine = [
        sanitizeNotificationLine(input.actorName, 40) || '团队成员',
        sanitizeNotificationLine(input.actorDepartment, 40),
    ].filter(Boolean).join(' · ');
    const excerpt = sanitizeNotificationLine(input.commentBody, 180);
    const isReply = Boolean(input.replyToAuthorAccountId);
    const boardLabel = input.board === 'plaza' ? 'Yulor 社区广场' : '产品反馈';
    const pushTitle = isReply ? `${boardLabel}收到新回复` : `${boardLabel}收到新评论`;
    const pushBody = isReply
        ? '你的社区互动收到一条新回复，打开 Yulor 查看'
        : '你的社区帖子收到一条新评论，打开 Yulor 查看';

    const lines = [
        `### ${escapeDingtalkMarkdown(pushTitle)}`,
        '',
        `- **帖子**：${escapeDingtalkMarkdown(titleText)}`,
        `- **${isReply ? '回复人' : '评论人'}**：${escapeDingtalkMarkdown(actorLine)}`,
    ];
    if (excerpt) lines.push(`- **内容**：${escapeDingtalkMarkdown(excerpt)}`);
    lines.push('');
    lines.push(`前往 ${markdownLink('Yulor 社区', safeOriginUrl(deps.origin), 'Yulor 社区')} 查看与回复。`);

    return fanOutToRecipients(deps, recipients, {
        excludeAccountId: input.actorAccountId,
        pushTitle,
        pushBody,
        pushKind: 'done',
        dingtalkTitle: pushTitle,
        dingtalkMarkdown: lines.join('\n'),
        inbox: {
            kind: input.board === 'plaza' ? 'community_reply' : 'feedback_reply',
            title: titleText,
            body: excerpt ? `${actorLine}：${excerpt}` : `${actorLine} 发表了回复`,
            statusBadge: isReply ? 'reply' : 'comment',
            target: { type: input.board === 'plaza' ? 'plaza' : 'feedback', id: input.itemId ?? null },
        },
        shouldSendDingtalk: (r, prefs, policy) =>
            canMemberReceiveDingtalkDm(r.role, policy, prefs) && prefs.dingtalkFeedbackProgress,
    });
}

/** 7. Admin alert: a member submitted a Creative Workshop cosmetic for review. */
export async function notifyWorkshopSubmitted(
    deps: UnifiedNotifierDeps,
    input: {
        creatorAccountId: string;
        creatorName: string;
        creatorDepartment?: string | null;
        itemName: string;
        kind: string;
    },
): Promise<{ webPushAttempted: number; dingtalkAttempted: number }> {
    const admins = await deps.listAdmins?.().catch(() => []) ?? [];
    if (admins.length === 0) return { webPushAttempted: 0, dingtalkAttempted: 0 };
    const itemName = sanitizeNotificationLine(input.itemName, 40) || '创意工坊装扮';
    const creatorLine = [
        sanitizeNotificationLine(input.creatorName, 40) || '团队成员',
        sanitizeNotificationLine(input.creatorDepartment, 40),
    ].filter(Boolean).join(' · ');
    const kindLabel = input.kind === 'frame' ? '头像框'
        : input.kind === 'banner' ? '名片背景'
            : input.kind === 'bubble' ? '聊天气泡'
                : input.kind === 'shell_skin' ? '主界面皮肤' : '称号';
    const pushTitle = '创意工坊有新投稿待审核';
    const pushBody = '有成员通过创意工坊提交了新装扮，请打开 Yulor 积分商店审核';
    const lines = [
        '### 创意工坊待审核投稿',
        '',
        `- **作品**：${escapeDingtalkMarkdown(itemName)}（${kindLabel}）`,
        `- **作者**：${escapeDingtalkMarkdown(creatorLine)}`,
        '',
        `前往 ${markdownLink('Yulor 社区管理', safeOriginUrl(deps.origin), 'Yulor 社区管理')} 预览并审核上架。`,
    ];
    return fanOutToRecipients(deps, admins, {
        excludeAccountId: input.creatorAccountId,
        pushTitle,
        pushBody,
        pushKind: 'done',
        dingtalkTitle: pushTitle,
        dingtalkMarkdown: lines.join('\n'),
        realtimeRefresh: true,
        shouldSendWebPush: (_r, prefs) => prefs.adminMarketplaceReview,
        shouldSendDingtalk: (_r, prefs, policy) =>
            policy.adminMarketplaceReviewDingtalk && prefs.dingtalkEnabled && prefs.adminMarketplaceReview,
    });
}

/** 8. Creator alert: admin approved or rejected a Creative Workshop submission. */
export async function notifyWorkshopReviewed(
    deps: UnifiedNotifierDeps,
    input: {
        actorAccountId: string;
        creatorAccountId: string;
        itemName: string;
        decision: 'approve' | 'reject';
        note?: string | null;
    },
): Promise<{ webPushAttempted: number; dingtalkAttempted: number }> {
    if (!input.creatorAccountId || input.creatorAccountId === input.actorAccountId || !deps.loadRecipient) {
        return { webPushAttempted: 0, dingtalkAttempted: 0 };
    }
    const recipient = await deps.loadRecipient(input.creatorAccountId).catch(() => null);
    if (!recipient) return { webPushAttempted: 0, dingtalkAttempted: 0 };
    const itemName = sanitizeNotificationLine(input.itemName, 40) || '创意工坊装扮';
    const note = sanitizeNotificationLine(input.note, 160);
    const approved = input.decision === 'approve';
    const pushTitle = approved ? '创意工坊作品已过审上架' : '创意工坊作品审核未通过';
    const pushBody = approved
        ? '你的创意工坊作品已上架积分商店并免费为你解锁，队友每兑换 1 份你将获得 20% 积分分成'
        : '你的创意工坊作品未通过审核，可按反馈修改后重新提交';
    const lines = [
        `### ${escapeDingtalkMarkdown(pushTitle)}`,
        '',
        `- **作品**：${escapeDingtalkMarkdown(itemName)}`,
        `- **结果**：${approved ? '已过审上架，已为你免费解锁并开启 20% 积分分成' : '未通过审核，可修改后重新提交'}`,
        ...(note ? [`- **备注**：${escapeDingtalkMarkdown(note)}`] : []),
        '',
        `前往 ${markdownLink('Yulor 积分商店', safeOriginUrl(deps.origin), 'Yulor 积分商店')} 查看。`,
    ];
    return fanOutToRecipients(deps, [recipient], {
        excludeAccountId: input.actorAccountId,
        pushTitle,
        pushBody,
        pushKind: 'done',
        dingtalkTitle: pushTitle,
        dingtalkMarkdown: lines.join('\n'),
        inbox: {
            kind: 'workshop_review',
            title: itemName,
            body: approved
                ? '已过审上架积分商店，免费解锁并开启 20% 积分分成'
                : (note ? `审核未通过 · ${note}` : '审核未通过，可修改后重新提交'),
            statusBadge: input.decision,
            target: { type: 'workshop', id: null },
        },
        shouldSendDingtalk: (r, prefs, policy) =>
            canMemberReceiveDingtalkDm(r.role, policy, prefs) && prefs.dingtalkFeedbackProgress,
    });
}

/** 9. Creator alert: a teammate redeemed their Creative Workshop item and credited 20% royalty points. */
export async function notifyWorkshopRoyaltyEarned(
    deps: UnifiedNotifierDeps,
    input: {
        buyerAccountId: string;
        buyerName: string;
        creatorAccountId: string;
        itemName: string;
        royaltyPoints: number;
        salesCount: number;
    },
): Promise<{ webPushAttempted: number; dingtalkAttempted: number }> {
    if (!input.creatorAccountId || input.creatorAccountId === input.buyerAccountId || !deps.loadRecipient) {
        return { webPushAttempted: 0, dingtalkAttempted: 0 };
    }
    const recipient = await deps.loadRecipient(input.creatorAccountId).catch(() => null);
    if (!recipient) return { webPushAttempted: 0, dingtalkAttempted: 0 };
    const itemName = sanitizeNotificationLine(input.itemName, 40) || '创意工坊装扮';
    const buyerName = sanitizeNotificationLine(input.buyerName, 40) || '团队成员';
    const pts = Math.max(0, Math.floor(input.royaltyPoints));
    const pushTitle = '创意工坊分成到账';
    const pushBody = `你的创意工坊作品售出 1 份，获得 +${pts} 可用积分分成`;
    const lines = [
        '### 创意工坊分成到账',
        '',
        `- **作品**：${escapeDingtalkMarkdown(itemName)}`,
        `- **兑换成员**：${escapeDingtalkMarkdown(buyerName)}`,
        `- **分成收益**：+${pts} 商城可用积分（累计售出 ${Math.max(1, Math.floor(input.salesCount))} 份，不计入天梯排名）`,
        '',
        `前往 ${markdownLink('Yulor 积分商店', safeOriginUrl(deps.origin), 'Yulor 积分商店')} 查看余额。`,
    ];
    return fanOutToRecipients(deps, [recipient], {
        excludeAccountId: input.buyerAccountId,
        pushTitle,
        pushBody,
        pushKind: 'done',
        dingtalkTitle: pushTitle,
        dingtalkMarkdown: lines.join('\n'),
        inbox: {
            kind: 'workshop_royalty',
            title: itemName,
            body: `${buyerName} 兑换了你的作品，获得 +${pts} 商城可用积分分成`,
            statusBadge: 'royalty',
            target: { type: 'workshop', id: null },
        },
        shouldSendDingtalk: (r, prefs, policy) =>
            canMemberReceiveDingtalkDm(r.role, policy, prefs) && prefs.dingtalkFeedbackProgress,
    });
}

/** 5c. Community author alert: a Plaza post was curated as Featured / Essence (+40 ecosystem & shop points). */
export async function notifyCommunityPostFeatured(
    deps: UnifiedNotifierDeps,
    input: {
        actorAccountId: string;
        authorAccountId: string;
        itemId?: string | null;
        title: string;
    },
): Promise<{ webPushAttempted: number; dingtalkAttempted: number }> {
    if (!input.authorAccountId || input.authorAccountId === input.actorAccountId || !deps.loadRecipient) {
        return { webPushAttempted: 0, dingtalkAttempted: 0 };
    }
    const recipient = await deps.loadRecipient(input.authorAccountId).catch(() => null);
    if (!recipient) return { webPushAttempted: 0, dingtalkAttempted: 0 };

    const titleText = sanitizeNotificationLine(input.title, 80) || '社区帖子';
    const pushTitle = '社区帖子入选精华';
    const pushBody = '你在 Yulor 社区发布的帖子已入选精华，已同步计入生态分与积分商店余额';

    const lines = [
        '### Yulor 社区精华帖通知',
        '',
        `- **帖子**：${escapeDingtalkMarkdown(titleText)}`,
        '- **激励**：已入选社区精华，同步计入天梯生态影响与积分商店可用积分',
        '',
        `前往 ${markdownLink('Yulor 社区', safeOriginUrl(deps.origin), 'Yulor 社区')} 查看。`,
    ];

    return fanOutToRecipients(deps, [recipient], {
        excludeAccountId: input.actorAccountId,
        pushTitle,
        pushBody,
        pushKind: 'done',
        dingtalkTitle: pushTitle,
        dingtalkMarkdown: lines.join('\n'),
        inbox: {
            kind: 'community_featured',
            title: titleText,
            body: '已入选社区精华，同步计入天梯生态影响与商城可用积分',
            statusBadge: 'featured',
            target: { type: 'plaza', id: input.itemId ?? null },
        },
        shouldSendDingtalk: (r, prefs, policy) =>
            canMemberReceiveDingtalkDm(r.role, policy, prefs) && prefs.dingtalkFeedbackProgress,
    });
}

/** 6. Recipient alert: admin awarded a special, commemorative, or anniversary medal. */
export async function notifySpecialMedalGranted(
    deps: UnifiedNotifierDeps,
    input: {
        actorAccountId: string;
        recipientAccountIds: readonly string[];
        medalName: string;
        note?: string | null;
        hasFrame?: boolean;
    },
): Promise<{ webPushAttempted: number; dingtalkAttempted: number }> {
    const targetIds = Array.from(new Set(input.recipientAccountIds.filter((id) => id && id !== input.actorAccountId)));
    if (targetIds.length === 0 || !deps.loadRecipient) return { webPushAttempted: 0, dingtalkAttempted: 0 };

    const loaded = await Promise.all(targetIds.map((id) => deps.loadRecipient!(id).catch(() => null)));
    const recipients = loaded.filter((r): r is NotificationRecipient => Boolean(r));
    if (recipients.length === 0) return { webPushAttempted: 0, dingtalkAttempted: 0 };

    const medalName = sanitizeNotificationLine(input.medalName, 40) || '特别纪念勋章';
    const note = sanitizeNotificationLine(input.note, 160);
    const pushTitle = `获颁勋章 · ${medalName}`;
    const pushBody = note || (input.hasFrame ? '已同步解锁专属头像框，可在设置「社区功能」装备展示' : '可在设置「社区功能」装备到个人展柜');

    const lines = [
        `### 获颁特别勋章 · ${escapeDingtalkMarkdown(medalName)}`,
        '',
        `- **勋章**：${escapeDingtalkMarkdown(medalName)}`,
    ];
    if (input.hasFrame) lines.push('- **附带权益**：已同步解锁专属荣誉头像框');
    if (note) lines.push(`- **颁发寄语**：${escapeDingtalkMarkdown(note)}`);
    lines.push('');
    lines.push(`前往 ${markdownLink('Yulor 社区功能', safeOriginUrl(deps.origin), 'Yulor 设置 → 社区功能')} 装备并展示你的新勋章。`);

    return fanOutToRecipients(deps, recipients, {
        excludeAccountId: input.actorAccountId,
        pushTitle,
        pushBody,
        pushKind: 'done',
        dingtalkTitle: pushTitle,
        dingtalkMarkdown: lines.join('\n'),
        inbox: {
            kind: 'special_medal',
            title: medalName,
            body: note || (input.hasFrame ? '获颁特别勋章并解锁专属头像框' : '获颁特别勋章，可在社区功能中装备展示'),
            statusBadge: 'medal',
            target: { type: 'honors', id: null },
        },
        shouldSendDingtalk: (r, prefs, policy) =>
            canMemberReceiveDingtalkDm(r.role, policy, prefs) && prefs.dingtalkSpecialMedal,
    });
}

export async function notifyConsoleDm(deps: UnifiedNotifierDeps, accountId: string, title: string, body: string,
    attachments: readonly BotAttachment[] = []) {
    const activeRecipient = async () => {
        const recipient = await deps.loadRecipient?.(accountId);
        if (!recipient?.dingtalkUserId || recipient.accountId !== accountId) return null;
        const prefs = notificationPrefsStore.getAccountPrefs(accountId);
        return canMemberReceiveDingtalkDm(recipient.role, notificationPrefsStore.getGlobalPolicy(), prefs)
            ? recipient.dingtalkUserId : null;
    };
    const userId = await activeRecipient();
    if (!userId || !deps.deliverDingtalkDm) return false;
    return deps.deliverDingtalkDm({ accountId, userId, title, text: body.slice(0, 4000),
        ...(attachments.length ? { attachments, recipientCurrent: async () => await activeRecipient() === userId } : {}) });
}

/**
 * 7. Session event alert via proactive DingTalk DM (`done` | `permission` | `question`).
 * - `done` defaults OFF (opt-in per member) and respects `dingtalkOnlyWhenAway`
 * - `permission` / `question` default ON and are NEVER suppressed by `dingtalkOnlyWhenAway`
 *   (matching Web Push: an open tab on another device must never swallow a blocking approval/question)
 * - 60s cooldown per (user, session, kind), and skips DingTalk-bot-originated sessions to avoid echo loops.
 */
export async function notifySessionEventDingtalk(
    deps: UnifiedNotifierDeps,
    input: {
        userId: string;
        sessionId: string;
        kind: 'done' | 'permission' | 'question';
        title: string;
        body: string;
        data?: Record<string, unknown>;
    },
): Promise<{ sent: boolean; reason: string }> {
    if ((!deps.deliverDingtalkDm && !deps.deliverDingtalkApprovalCard) || !deps.loadRecipient) {
        return { sent: false, reason: 'dingtalk_unconfigured' };
    }
    const channel = typeof input.data?.channel === 'string' ? input.data.channel.toLowerCase() : '';
    if (channel.includes('dingtalk') || input.data?.isDingtalkBot === true) {
        return { sent: false, reason: 'dingtalk_origin_skipped' };
    }

    const recipient = await deps.loadRecipient(input.userId).catch(() => null);
    if (!recipient) return { sent: false, reason: 'recipient_not_found' };
    const dtUserId = recipient.dingtalkUserId?.trim();
    if (!dtUserId) return { sent: false, reason: 'dingtalk_unbound' };

    const policy = notificationPrefsStore.getGlobalPolicy();
    const prefs = notificationPrefsStore.getAccountPrefs(input.userId);
    if (!canMemberReceiveDingtalkDm(recipient.role, policy, prefs)) {
        return { sent: false, reason: 'disabled_by_policy_or_pref' };
    }
    if (input.kind === 'done' && !prefs.dingtalkSessionDone) {
        return { sent: false, reason: 'session_done_disabled' };
    }
    const blocking = input.kind === 'permission' || input.kind === 'question';
    if (blocking && !prefs.dingtalkSessionAttention) {
        return { sent: false, reason: 'session_attention_disabled' };
    }

    if (!blocking && prefs.dingtalkOnlyWhenAway && deps.isUserActive) {
        try {
            if (await deps.isUserActive(input.userId)) {
                return { sent: false, reason: 'user_active' };
            }
        } catch {
            // Fail open when presence cannot be proven.
        }
    }

    const nowMs = (deps.now ?? Date.now)();
    const cooldownKey = JSON.stringify([input.userId, input.sessionId, input.kind,
        blocking ? [input.data?.requestId, input.data?.toolCallId].find(id => typeof id === 'string' && id) ?? '' : '']);
    const lastSent = sessionDmCooldowns.get(cooldownKey) ?? -Infinity;
    if (nowMs - lastSent < SESSION_DM_COOLDOWN_MS) {
        return { sent: false, reason: 'cooldown' };
    }
    if (sessionDmCooldowns.size >= SESSION_COOLDOWN_MAX) {
        for (const [k, ts] of sessionDmCooldowns.entries()) {
            if (nowMs - ts >= SESSION_DM_COOLDOWN_MS) sessionDmCooldowns.delete(k);
        }
        if (sessionDmCooldowns.size >= SESSION_COOLDOWN_MAX) sessionDmCooldowns.clear();
    }
    sessionDmCooldowns.set(cooldownKey, nowMs);

    const kindLabel = input.kind === 'permission'
        ? '等待审批确认'
        : input.kind === 'question'
            ? '等待你的回答'
            : '会话回复完成';
    const titleText = sanitizeNotificationLine(input.title, 80) || kindLabel;
    const bodyText = sanitizeNotificationLine(input.body, 180);
    const sessionUrl = safeOriginUrl(deps.origin, `/session/${encodeURIComponent(input.sessionId)}`);

    const lines = [
        `### Yulor · ${kindLabel}`,
        '',
        `- **会话**：${escapeDingtalkMarkdown(titleText)}`,
    ];
    if (bodyText) lines.push(`- **摘要**：${escapeDingtalkMarkdown(bodyText)}`);
    lines.push('');
    lines.push(`点击 ${markdownLink('回到该会话处理', sessionUrl, '打开 Yulor 查看该会话')}。`);

    if (blocking && deps.deliverDingtalkApprovalCard && deps.resolveSessionApprovalCard) {
        const descriptor = await deps.resolveSessionApprovalCard({
            userId: recipient.accountId,
            sessionId: input.sessionId,
            kind: input.kind as 'permission' | 'question',
            title: titleText,
            body: bodyText,
            data: input.data,
            sessionUrl,
        }).catch(() => null);
        if (descriptor) {
            const cardOk = await deps.deliverDingtalkApprovalCard({
                accountId: recipient.accountId,
                userId: dtUserId,
                descriptor,
            }).catch(() => false);
            if (cardOk) {
                return { sent: true, reason: 'sent_card' };
            }
        }
    }

    if (!deps.deliverDingtalkDm) {
        sessionDmCooldowns.delete(cooldownKey);
        return { sent: false, reason: 'send_failed' };
    }

    const ok = await deps.deliverDingtalkDm({
        accountId: recipient.accountId,
        userId: dtUserId,
        title: `${kindLabel} · ${titleText}`,
        text: lines.join('\n'),
    }).catch(() => false);
    if (!ok) {
        sessionDmCooldowns.delete(cooldownKey);
        deps.log?.(`Session-event DingTalk DM failed for account=${recipient.accountId.slice(0, 12)} kind=${input.kind}`);
        return { sent: false, reason: 'send_failed' };
    }
    return { sent: true, reason: 'sent' };
}

/**
 * 8. Autopilot Mission Red-Gate approval alert (Web Push + proactive DingTalk DM).
 * Blocking human-in-the-loop approval: never suppressed by `dingtalkOnlyWhenAway`.
 */
export async function notifyMissionApprovalRequired(
    deps: UnifiedNotifierDeps,
    input: {
        accountId: string;
        missionId: string;
        missionTitle: string;
        approvalId: string;
        toolName: string;
        displaySummary?: string | null;
        reason?: string | null;
        sessionId?: string | null;
    },
): Promise<{ webPushAttempted: number; dingtalkAttempted: number }> {
    if (!input.accountId || !deps.loadRecipient) {
        return { webPushAttempted: 0, dingtalkAttempted: 0 };
    }
    const nowMs = (deps.now ?? Date.now)();
    const cooldownKey = `mission|${input.accountId}|${input.missionId}|${input.approvalId}`;
    const lastSent = sessionDmCooldowns.get(cooldownKey) ?? 0;
    if (nowMs - lastSent < SESSION_DM_COOLDOWN_MS) {
        return { webPushAttempted: 0, dingtalkAttempted: 0 };
    }
    if (sessionDmCooldowns.size >= SESSION_COOLDOWN_MAX) {
        for (const [k, ts] of sessionDmCooldowns.entries()) {
            if (nowMs - ts >= SESSION_DM_COOLDOWN_MS) sessionDmCooldowns.delete(k);
        }
        if (sessionDmCooldowns.size >= SESSION_COOLDOWN_MAX) sessionDmCooldowns.clear();
    }
    sessionDmCooldowns.set(cooldownKey, nowMs);

    const recipient = await deps.loadRecipient(input.accountId).catch(() => null);
    if (!recipient) return { webPushAttempted: 0, dingtalkAttempted: 0 };

    const titleText = sanitizeNotificationLine(input.missionTitle, 80) || '自主任务';
    const toolText = sanitizeNotificationLine(input.toolName, 60) || '高风险操作';
    const reasonText = sanitizeNotificationLine(input.reason, 160);
    const targetPath = input.sessionId ? `/session/${encodeURIComponent(input.sessionId)}` : '/';
    const targetUrl = safeOriginUrl(deps.origin, targetPath);

    // Keep raw shell/command summaries inside authenticated Yulor Web so secrets in command args never leave the center.
    const lines = [
        '### Yulor · 自主任务等待红灯审批',
        '',
        `- **任务**：${escapeDingtalkMarkdown(titleText)}`,
        `- **操作**：${escapeDingtalkMarkdown(toolText)}`,
    ];
    if (reasonText) lines.push(`- **原因**：${escapeDingtalkMarkdown(reasonText)}`);
    lines.push('');
    lines.push(`请前往 ${markdownLink('Yulor 自主任务审批', targetUrl, 'Yulor 自主任务')} 查看详情并批准或拒绝。`);

    const approvalCard: ApprovalCardDescriptor = {
        kind: 'mission',
        targetKey: `mission:${input.missionId}:${input.approvalId}`,
        title: `自主任务红灯审批 · ${titleText}`,
        body: [
            `- **任务**：${escapeDingtalkMarkdown(titleText)}`,
            `- **操作**：${escapeDingtalkMarkdown(toolText)}`,
            ...(reasonText ? [`- **原因**：${escapeDingtalkMarkdown(reasonText)}`] : []),
            '',
            `可点击下方直接放行或暂停，也可前往 ${markdownLink('Yulor 自主任务', targetUrl, 'Yulor 自主任务')} 查看完整详情。`,
        ].join('\n'),
        buttons: [
            { action: 'approve', label: '批准放行', primary: true },
            { action: 'reject', label: '拒绝并暂停' },
        ],
        meta: {
            missionId: input.missionId,
            approvalId: input.approvalId,
            missionTitle: titleText,
        },
    };

    return fanOutToRecipients(deps, [recipient], {
        pushTitle: '自主任务待审批',
        pushBody: '有自主任务触发红灯审批，请打开 Yulor 确认',
        pushKind: 'permission',
        pushUrl: targetPath,
        dingtalkTitle: `自主任务待审批 · ${titleText}`,
        dingtalkMarkdown: lines.join('\n'),
        approvalCard,
        shouldSendDingtalk: (r, prefs, policy) =>
            canMemberReceiveDingtalkDm(r.role, policy, prefs) && prefs.dingtalkSessionAttention,
    });
}

/**
 * 9. Colleague AI Liaison notifications:
 *   - Blocking coordination / owner-approval requests fan out to Message Box + Web Push + DingTalk DM.
 *   - Auto read-only replies and completed replies write a clean audit/result card into Message Box.
 */
export async function notifyLiaisonApprovalRequired(
    deps: UnifiedNotifierDeps,
    input: {
        requestId: string;
        toAccountId: string;
        fromAccountId: string;
        fromName: string;
        fromDepartment?: string | null;
        kind: 'readonly_query' | 'coordinate';
        subject: string;
        question: string;
        escalatedReason?: string | null;
    },
): Promise<{ webPushAttempted: number; dingtalkAttempted: number }> {
    if (!input.toAccountId || !deps.loadRecipient) return { webPushAttempted: 0, dingtalkAttempted: 0 };
    const recipient = await deps.loadRecipient(input.toAccountId).catch(() => null);
    if (!recipient) return { webPushAttempted: 0, dingtalkAttempted: 0 };

    const sender = sanitizeNotificationLine(input.fromName, 40) || '同事';
    const dept = sanitizeNotificationLine(input.fromDepartment, 40);
    const senderLabel = dept ? `${sender} · ${dept}` : sender;
    const subject = sanitizeNotificationLine(input.subject, 80) || '同事 AI 协同请求';
    const preview = sanitizeNotificationLine(input.question, 160);
    const escalated = sanitizeNotificationLine(input.escalatedReason, 120);
    const badge = input.kind === 'coordinate' ? '协同待确认' : '待确认应答';
    const url = safeOriginUrl(deps.origin, '/');

    const lines = [
        `### Yulor · ${badge}`,
        '',
        `- **发起人**：${escapeDingtalkMarkdown(senderLabel)}`,
        `- **主题**：${escapeDingtalkMarkdown(subject)}`,
    ];
    if (preview) lines.push(`- **内容**：${escapeDingtalkMarkdown(preview)}`);
    if (escalated) lines.push(`- **转人工原因**：${escapeDingtalkMarkdown(escalated)}`);
    lines.push('');
    lines.push(`请前往 ${markdownLink('Yulor 自动化中心 · AI 互联', url, 'Yulor 自动化中心 · AI 互联')} 确认交由 AI 应答、亲自回复或婉拒。`);

    const approvalCard: ApprovalCardDescriptor = {
        kind: 'liaison',
        targetKey: `liaison:${input.requestId}`,
        title: `${badge} · ${sender}`,
        body: [
            `- **发起人**：${escapeDingtalkMarkdown(senderLabel)}`,
            `- **主题**：${escapeDingtalkMarkdown(subject)}`,
            ...(preview ? [`- **内容**：${escapeDingtalkMarkdown(preview)}`] : []),
            ...(escalated ? [`- **转确认原因**：${escapeDingtalkMarkdown(escalated)}`] : []),
            '',
            `可直接批准由你的在线开放会话 AI 应答，或前往 ${markdownLink('Yulor AI 互联', url, 'Yulor AI 互联')} 亲自回复。`,
        ].join('\n'),
        buttons: [
            { action: 'approve_ai', label: '批准 AI 应答', primary: true },
            { action: 'decline', label: '婉拒' },
        ],
        meta: {
            requestId: input.requestId,
            subject,
            fromName: sender,
        },
    };

    return fanOutToRecipients(deps, [recipient], {
        excludeAccountId: input.fromAccountId,
        pushTitle: `${sender} 发来 AI 协同请求`,
        pushBody: preview ? `${subject}：${preview}` : subject,
        pushKind: 'question',
        pushUrl: '/',
        dingtalkTitle: `${badge} · ${sender}：${subject}`,
        dingtalkMarkdown: lines.join('\n'),
        approvalCard,
        shouldSendDingtalk: (r, prefs, policy) =>
            canMemberReceiveDingtalkDm(r.role, policy, prefs) && prefs.dingtalkSessionAttention,
        inbox: {
            kind: 'liaison_request',
            title: `${sender} 请求协同：${subject}`,
            body: escalated ? `${preview}（转确认：${escalated}）` : preview,
            statusBadge: badge,
            target: { type: 'liaison', id: input.requestId },
        },
    });
}

export async function notifyLiaisonAutoAnswered(
    deps: UnifiedNotifierDeps,
    input: {
        requestId: string;
        ownerAccountId: string;
        fromAccountId: string;
        fromName: string;
        subject: string;
        answerPreview: string;
    },
): Promise<{ webPushAttempted: number; dingtalkAttempted: number }> {
    if (!input.ownerAccountId || !deps.loadRecipient) return { webPushAttempted: 0, dingtalkAttempted: 0 };
    const recipient = await deps.loadRecipient(input.ownerAccountId).catch(() => null);
    if (!recipient) return { webPushAttempted: 0, dingtalkAttempted: 0 };
    const sender = sanitizeNotificationLine(input.fromName, 40) || '同事';
    const subject = sanitizeNotificationLine(input.subject, 80) || '开放工作询问';
    const answer = sanitizeNotificationLine(input.answerPreview, 180);

    return fanOutToRecipients(deps, [recipient], {
        excludeAccountId: input.fromAccountId,
        pushTitle: `已自动只读应答 ${sender}`,
        pushBody: answer || subject,
        pushKind: 'done',
        pushUrl: '/',
        dingtalkTitle: `已自动只读应答 ${sender}`,
        dingtalkMarkdown: '',
        shouldSendWebPush: () => false,
        shouldSendDingtalk: () => false,
        inbox: {
            kind: 'liaison_auto_reply',
            title: `已自动只读应答 ${sender}：${subject}`,
            body: answer || '已按你的开放工作内容只读回复，可点开查看完整记录或关闭自动应答。',
            statusBadge: '自动只读应答',
            target: { type: 'liaison', id: input.requestId },
        },
    });
}

export async function notifyLiaisonReplyReceived(
    deps: UnifiedNotifierDeps,
    input: {
        requestId: string;
        requesterAccountId: string;
        responderAccountId: string;
        responderName: string;
        subject: string;
        outcome: 'answered' | 'declined' | 'expired';
        preview: string;
    },
): Promise<{ webPushAttempted: number; dingtalkAttempted: number }> {
    if (!input.requesterAccountId || !deps.loadRecipient) return { webPushAttempted: 0, dingtalkAttempted: 0 };
    const recipient = await deps.loadRecipient(input.requesterAccountId).catch(() => null);
    if (!recipient) return { webPushAttempted: 0, dingtalkAttempted: 0 };
    const responder = sanitizeNotificationLine(input.responderName, 40) || '同事';
    const subject = sanitizeNotificationLine(input.subject, 80) || 'AI 互联请求';
    const preview = sanitizeNotificationLine(input.preview, 180);
    const badge = input.outcome === 'answered' ? '已回复' : input.outcome === 'declined' ? '已婉拒' : '已过期';
    const pushTitle = input.outcome === 'answered'
        ? `${responder} 回复了协同请求`
        : input.outcome === 'declined'
            ? `${responder} 婉拒了协同请求`
            : `发给 ${responder} 的协同请求已过期`;

    return fanOutToRecipients(deps, [recipient], {
        excludeAccountId: input.responderAccountId,
        pushTitle,
        pushBody: preview || subject,
        pushKind: 'done',
        pushUrl: '/',
        dingtalkTitle: `${responder} ${badge} · ${subject}`,
        dingtalkMarkdown: '',
        shouldSendDingtalk: () => false,
        inbox: {
            kind: 'liaison_reply',
            title: `${responder} ${badge}：${subject}`,
            body: preview || subject,
            statusBadge: badge,
            target: { type: 'liaison', id: input.requestId },
        },
    });
}

/**
 * 10. Digital Specialist human-in-the-loop approval & run completion notifications.
 * Escalations fan out to Message Box + Web Push + DingTalk DM so owners/approvers
 * can approve or reject promptly in Yulor Web.
 */
export async function notifySpecialistApprovalRequired(
    deps: UnifiedNotifierDeps,
    input: {
        runId: string;
        approvalId?: string | null;
        specialistName: string;
        specialistRole: string;
        inputTitle: string;
        reason: string;
        proposedAction: string;
        recipientAccountIds: string[];
    },
): Promise<{ webPushAttempted: number; dingtalkAttempted: number }> {
    if (!deps.loadRecipient || input.recipientAccountIds.length === 0) {
        return { webPushAttempted: 0, dingtalkAttempted: 0 };
    }
    const loaded = await Promise.all(
        [...new Set(input.recipientAccountIds)].map((id) => deps.loadRecipient!(id).catch(() => null)),
    );
    const recipients = loaded.filter((r): r is NotificationRecipient => Boolean(r));
    if (recipients.length === 0) return { webPushAttempted: 0, dingtalkAttempted: 0 };

    const name = sanitizeNotificationLine(input.specialistName, 40) || '数字专员';
    const role = sanitizeNotificationLine(input.specialistRole, 40);
    const taskTitle = sanitizeNotificationLine(input.inputTitle, 80) || '专员任务';
    const reason = sanitizeNotificationLine(input.reason, 160);
    const proposed = sanitizeNotificationLine(input.proposedAction, 200);
    const url = safeOriginUrl(deps.origin, '/');

    const lines = [
        `### Yulor · 数字专员待审批`,
        '',
        `- **专员**：${escapeDingtalkMarkdown(role ? `${name} · ${role}` : name)}`,
        `- **任务**：${escapeDingtalkMarkdown(taskTitle)}`,
    ];
    if (reason) lines.push(`- **挂起原因**：${escapeDingtalkMarkdown(reason)}`);
    if (proposed) lines.push(`- **拟执行方案**：${escapeDingtalkMarkdown(proposed)}`);
    lines.push('');
    lines.push(`请前往 ${markdownLink('Yulor 自动化中心 · 数字专员', url, 'Yulor 自动化中心 · 数字专员')} 查看详情并批准继续或拒绝中止。`);

    const approvalId = input.approvalId?.trim() || null;
    const approvalCard: ApprovalCardDescriptor | null = approvalId
        ? {
            kind: 'specialist',
            targetKey: `specialist:${input.runId}:${approvalId}`,
            title: `数字专员待审批 · ${name}`,
            body: [
                `- **专员**：${escapeDingtalkMarkdown(role ? `${name} · ${role}` : name)}`,
                `- **任务**：${escapeDingtalkMarkdown(taskTitle)}`,
                ...(reason ? [`- **挂起原因**：${escapeDingtalkMarkdown(reason)}`] : []),
                ...(proposed ? [`- **拟执行方案**：${escapeDingtalkMarkdown(proposed)}`] : []),
                '',
                `可直接审批，或前往 ${markdownLink('Yulor 数字专员', url, 'Yulor 数字专员')} 查看上下文。`,
            ].join('\n'),
            buttons: [
                { action: 'approve', label: '批准继续', primary: true },
                { action: 'reject', label: '拒绝并中止' },
            ],
            meta: { runId: input.runId, approvalId, specialistName: name },
        }
        : null;

    return fanOutToRecipients(deps, recipients, {
        pushTitle: `${name} 等待审批`,
        pushBody: reason ? `${taskTitle}：${reason}` : taskTitle,
        pushKind: 'permission',
        pushUrl: '/',
        dingtalkTitle: `数字专员待审批 · ${name}`,
        dingtalkMarkdown: lines.join('\n'),
        approvalCard,
        shouldSendDingtalk: (r, prefs, policy) =>
            canMemberReceiveDingtalkDm(r.role, policy, prefs) && prefs.dingtalkSessionAttention,
        inbox: {
            kind: 'specialist_approval',
            title: `${name} 等待审批：${taskTitle}`,
            body: reason || proposed || '数字专员遇到高风险或决策点，等待你确认是否继续执行。',
            statusBadge: '待审批',
            target: { type: 'specialist', id: input.runId },
        },
    });
}

// Keep retries, changed errors and recovery paired to the same specialist/owner.
// Serialize delivery so a racing recovery cannot precede its warning.
export function scheduledIncidentGate(now = Date.now) {
    const open = new Map<string, { error: string; at: number }>();
    const tails = new Map<string, Promise<unknown>>();
    return async (key: string, failure: string | null, send: () => Promise<boolean>) => {
        const pending = (tails.get(key) ?? Promise.resolve()).then(async () => {
            const last = open.get(key);
            if (failure === null) {
                open.delete(key);
                return { notify: !!last, sent: !!last && await send().catch(() => false) };
            }
            const error = failure.toLowerCase().replace(/\b(?:sr_|sp_)[\w-]+|[a-f\d-]{12,}|\d{4,}|\d+(?=\s*(?:ms|s|秒))/g, '#')
                .replace(/\s+/g, ' ').trim().slice(0, 300);
            if (last?.error === error && now() - last.at < 2 * 60 * 60_000) return { notify: false, sent: false };
            const sent = await send().catch(() => false);
            if (!sent) return { notify: true, sent: false };
            open.delete(key);
            open.set(key, { error, at: now() });
            if (open.size > 4096) open.delete(open.keys().next().value!);
            return { notify: true, sent };
        });
        tails.set(key, pending);
        try { return await pending; } finally { if (tails.get(key) === pending) tails.delete(key); }
    };
}

// A missed DM can fall back to Web Push. Only recover recipients who saw a warning.
export async function notifyScheduledIncident(deps: UnifiedNotifierDeps, gate: ReturnType<typeof scheduledIncidentGate>, input: {
    specialistId: string; name: string; owner: string; recipients: string[]; failure: string | null;
}) {
    const title = '数字员工运行提醒';
    const body = sanitizeNotificationLine(input.name, 40) + (input.failure === null ? ' 已恢复运行。' : ' 运行失败，请查看运行记录。');
    const decisions = await Promise.all([...new Set(input.recipients)].map(accountId =>
        gate(JSON.stringify([input.specialistId, input.owner, accountId]), input.failure, async () => {
            if (accountId === input.owner && await notifyConsoleDm(deps, accountId, title, body).catch(() => false)) return true;
            const recipient = await deps.loadRecipient?.(accountId);
            if (!recipient || recipient.accountId !== accountId) return false;
            const outcome = await deps.deliverWebPush(accountId, { title, body, kind: 'done', sessionId: null, url: '/' });
            return !!outcome && typeof outcome === 'object' && 'delivered' in outcome && Number(outcome.delivered) > 0;
        })));
    // Keep the first inbox record even when all transports are unavailable.
    // Retrying a missed recipient alone should not repeat everyone else's inbox.
    return decisions.some(decision => decision.sent) || (decisions.length > 0 && decisions.every(decision => decision.notify));
}

export async function notifySpecialistRunFinished(
    deps: UnifiedNotifierDeps,
    input: {
        runId: string;
        skipPushFor?: string;
        incidentHandled?: boolean;
        groupReceipt?: boolean;
        triggerKind?: 'manual' | 'schedule' | 'webhook';
        sourceSessionId?: string | null;
        reviewReturned?: boolean;
        specialistName: string;
        inputTitle: string;
        status: 'completed' | 'failed' | 'cancelled';
        summary?: string | null;
        error?: string | null;
        recipientAccountIds: string[];
    },
): Promise<{ webPushAttempted: number; dingtalkAttempted: number }> {
    const internal = !input.groupReceipt && input.triggerKind === 'manual' && Boolean(input.sourceSessionId);
    const reviewReturned = input.status === 'failed' && input.reviewReturned === true;
    if ((internal && (input.status !== 'failed' || reviewReturned)) || !deps.loadRecipient || input.recipientAccountIds.length === 0) {
        return { webPushAttempted: 0, dingtalkAttempted: 0 };
    }
    const loaded = await Promise.all(
        [...new Set(input.recipientAccountIds)].map((id) => deps.loadRecipient!(id).catch(() => null)),
    );
    const recipients = loaded.filter((r): r is NotificationRecipient => Boolean(r));
    if (recipients.length === 0) return { webPushAttempted: 0, dingtalkAttempted: 0 };

    const name = sanitizeNotificationLine(input.specialistName, 40) || '数字专员';
    const taskTitle = sanitizeNotificationLine(input.inputTitle, 80) || '专员任务';
    const detail = sanitizeNotificationLine(input.status === 'completed' ? input.summary : (input.error || input.summary), 180);
    const isOk = input.status === 'completed' || reviewReturned;
    const badge = reviewReturned ? '评审退回' : isOk ? '已结单' : input.status === 'cancelled' ? '已中止' : '执行异常';
    const inboxKind: InboxNotificationKind = isOk ? 'specialist_completed' : 'specialist_failed';

    return fanOutToRecipients(deps, recipients, {
        pushTitle: `${name} ${badge}`,
        pushBody: detail || taskTitle,
        pushKind: 'done',
        pushUrl: '/',
        dingtalkTitle: `${name} ${badge} · ${taskTitle}`,
        dingtalkMarkdown: '',
        shouldSendWebPush: recipient => !input.groupReceipt && !input.incidentHandled && !isOk && recipient.accountId !== input.skipPushFor,
        shouldSendDingtalk: () => false,
        inbox: {
            kind: inboxKind,
            title: `${name} ${badge}：${taskTitle}`,
            body: detail || taskTitle,
            statusBadge: badge,
            target: { type: 'specialist', id: input.runId },
        },
    });
}
