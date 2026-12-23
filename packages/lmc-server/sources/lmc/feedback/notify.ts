import type { CommunityCategory, FeedbackItemView } from './types';

export interface FeedbackAdminRecipient {
    accountId: string;
    dingtalkUserId?: string | null;
}

export interface FeedbackNotifyDeps {
    listAdminRecipients: () => Promise<FeedbackAdminRecipient[]>;
    notifyRealtime?: (accountIds: string[]) => void;
    deliverWebPush: (
        accountId: string,
        message: { title: string; body: string; kind: string; sessionId: null; url: string },
    ) => Promise<unknown>;
    deliverDingtalkDm?: (input: { userId: string; title: string; text: string }) => Promise<boolean>;
    origin: string;
}

const CATEGORY_LABELS: Record<CommunityCategory, string> = {
    ux: '体验问题',
    bug: 'Bug',
    feature: '功能建议',
    other: '其他',
    share: '经验分享',
    playbook: 'AI 玩法',
    showcase: '案例拆解',
    lounge: '日常交流',
};

function sanitizeSingleLine(value: string, maxChars: number): string {
    const cleaned = value
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/[\x00-\x1f\x7f]/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
    const chars = Array.from(cleaned);
    return chars.length <= maxChars ? cleaned : `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

function escapeMarkdownText(value: string): string {
    return value.replace(/[\\`*_{}[\]()#+\-!|>~]/g, '\\$&');
}

export function formatFeedbackAdminNotification(
    item: Pick<FeedbackItemView, 'id' | 'category' | 'title' | 'description' | 'authorName' | 'authorDepartment' | 'attachments'>,
    origin: string,
): {
    pushTitle: string;
    pushBody: string;
    dingtalkTitle: string;
    dingtalkMarkdown: string;
} {
    const categoryLabel = CATEGORY_LABELS[item.category] ?? '反馈';
    const titleText = sanitizeSingleLine(item.title, 80);
    const authorBase = sanitizeSingleLine(item.authorName, 40) || '成员';
    const dept = item.authorDepartment ? sanitizeSingleLine(item.authorDepartment, 40) : '';
    const authorLine = dept ? `${authorBase} · ${dept}` : authorBase;
    const excerpt = item.description ? sanitizeSingleLine(item.description, 180) : '';
    const attCount = Array.isArray(item.attachments) ? item.attachments.length : 0;

    const pushTitle = `新产品反馈 · ${categoryLabel}`;
    const pushBody = `${titleText}（${authorLine}）`;

    const safeOrigin = /^https?:\/\//i.test(origin) ? origin.replace(/\/+$/, '') : '';
    const lines: string[] = [
        `### 新产品反馈 · ${categoryLabel}`,
        '',
        `- **标题**：${escapeMarkdownText(titleText)}`,
        `- **提交人**：${escapeMarkdownText(authorLine)}`,
    ];
    if (excerpt) {
        lines.push(`- **描述**：${escapeMarkdownText(excerpt)}`);
    }
    if (attCount > 0) {
        lines.push(`- **截图**：附带 ${attCount} 张截图`);
    }
    lines.push('');
    lines.push(
        safeOrigin
            ? `请打开 [Yulor 产品反馈看板](${safeOrigin}) 查看详情与分诊处理。`
            : '请打开 Yulor 左下角菜单「产品反馈」查看详情与分诊处理。',
    );

    return {
        pushTitle,
        pushBody,
        dingtalkTitle: pushTitle,
        dingtalkMarkdown: lines.join('\n'),
    };
}

/**
 * Best-effort triple notification for administrators & co-administrators when a new
 * feedback item arrives: realtime badge refresh, Web Push, and proactive DingTalk DM.
 * Never throws and never notifies the author about their own submission.
 */
export async function notifyAdminsOfNewFeedback(
    deps: FeedbackNotifyDeps,
    item: FeedbackItemView,
): Promise<{ recipientCount: number; webPushAttempted: number; dingtalkAttempted: number }> {
    let recipients: FeedbackAdminRecipient[] = [];
    try {
        recipients = (await deps.listAdminRecipients()).filter(
            (recipient) => recipient.accountId && recipient.accountId !== item.authorAccountId,
        );
    } catch {
        return { recipientCount: 0, webPushAttempted: 0, dingtalkAttempted: 0 };
    }

    if (recipients.length === 0) {
        return { recipientCount: 0, webPushAttempted: 0, dingtalkAttempted: 0 };
    }

    const accountIds = Array.from(new Set(recipients.map((r) => r.accountId)));
    try {
        deps.notifyRealtime?.(accountIds);
    } catch {
        // Realtime broadcast is best-effort.
    }

    const formatted = formatFeedbackAdminNotification(item, deps.origin);
    const tasks: Array<Promise<unknown>> = [];

    for (const accountId of accountIds) {
        tasks.push(
            deps.deliverWebPush(accountId, {
                title: formatted.pushTitle,
                body: formatted.pushBody,
                kind: 'approval',
                sessionId: null,
                url: '/',
            }).catch(() => undefined),
        );
    }

    let dingtalkAttempted = 0;
    if (deps.deliverDingtalkDm) {
        const seenUserIds = new Set<string>();
        for (const recipient of recipients) {
            const userId = recipient.dingtalkUserId?.trim();
            if (!userId || seenUserIds.has(userId)) continue;
            seenUserIds.add(userId);
            dingtalkAttempted += 1;
            tasks.push(
                deps.deliverDingtalkDm({
                    userId,
                    title: formatted.dingtalkTitle,
                    text: formatted.dingtalkMarkdown,
                }).catch(() => false),
            );
        }
    }

    await Promise.allSettled(tasks);
    return {
        recipientCount: accountIds.length,
        webPushAttempted: accountIds.length,
        dingtalkAttempted,
    };
}
