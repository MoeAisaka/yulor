export const FEEDBACK_CATEGORIES = ['ux', 'bug', 'feature', 'other'] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

export const FEEDBACK_STATUSES = ['open', 'confirmed', 'planned', 'resolved', 'wont_fix'] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export const FEEDBACK_SORTS = ['newest', 'votes', 'updated'] as const;
export type FeedbackSort = (typeof FEEDBACK_SORTS)[number];

export const FEEDBACK_ATTACHMENT_MIMES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type FeedbackAttachmentMime = (typeof FEEDBACK_ATTACHMENT_MIMES)[number];

export interface FeedbackEnvSnapshot {
    appVersion?: string;
    platform?: string;
    theme?: 'light' | 'dark';
    viewport?: string;
    language?: string;
}

export interface FeedbackAttachmentRecord {
    id: string;
    fileName: string;
    mimeType: FeedbackAttachmentMime;
    size: number;
    createdAt: number;
}

export interface FeedbackAttachmentView extends FeedbackAttachmentRecord {
    url: string;
}

export interface FeedbackCommentRecord {
    id: string;
    authorAccountId: string;
    authorName: string;
    body: string;
    isOfficial: boolean;
    createdAt: number;
}

export interface FeedbackItemRecord {
    id: string;
    authorAccountId: string;
    authorName: string;
    authorDepartment: string | null;
    category: FeedbackCategory;
    status: FeedbackStatus;
    title: string;
    description: string;
    env: FeedbackEnvSnapshot | null;
    attachments: FeedbackAttachmentRecord[];
    voterIds: string[];
    comments: FeedbackCommentRecord[];
    fixedInVersion: string | null;
    adminNote: string | null;
    createdAt: number;
    updatedAt: number;
    statusUpdatedAt: number | null;
    statusUpdatedBy: string | null;
}

export interface FeedbackItemView {
    id: string;
    authorAccountId: string;
    authorName: string;
    authorDepartment: string | null;
    category: FeedbackCategory;
    status: FeedbackStatus;
    title: string;
    description: string;
    env: FeedbackEnvSnapshot | null;
    attachments: FeedbackAttachmentView[];
    voteCount: number;
    votedByMe: boolean;
    commentCount: number;
    comments: FeedbackCommentRecord[];
    fixedInVersion: string | null;
    adminNote: string | null;
    canEdit: boolean;
    canDelete: boolean;
    createdAt: number;
    updatedAt: number;
    statusUpdatedAt: number | null;
    statusUpdatedByName: string | null;
}

export interface FeedbackCounts {
    open: number;
    confirmed: number;
    planned: number;
    resolved: number;
    wont_fix: number;
    total: number;
    mine: number;
}

export interface FeedbackListResponse {
    items: FeedbackItemView[];
    counts: FeedbackCounts;
    viewer: {
        accountId: string;
        canManage: boolean;
    };
}
