export const COMMUNITY_BOARDS = ['plaza', 'feedback'] as const;
export type CommunityBoard = (typeof COMMUNITY_BOARDS)[number];

export const FEEDBACK_CATEGORIES = ['ux', 'bug', 'feature', 'other'] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

export const PLAZA_TOPICS = ['share', 'playbook', 'showcase', 'lounge'] as const;
export type PlazaTopic = (typeof PLAZA_TOPICS)[number];

export const COMMUNITY_CATEGORIES = [...FEEDBACK_CATEGORIES, ...PLAZA_TOPICS] as const;
export type CommunityCategory = (typeof COMMUNITY_CATEGORIES)[number];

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
    /** Organizational department (e.g. top-level department name) hydrated from directory. */
    authorDepartment: string | null;
    body: string;
    isOfficial: boolean;
    replyToCommentId: string | null;
    replyToAuthorName: string | null;
    replyToAuthorDepartment: string | null;
    replyToExcerpt: string | null;
    createdAt: number;
}

export interface FeedbackCommentView extends FeedbackCommentRecord {
    canDelete: boolean;
}

export interface FeedbackItemRecord {
    id: string;
    /** Board partition: `'plaza'` (member BBS) or `'feedback'` (product feedback triage). Legacy items default to `'feedback'`. */
    board: CommunityBoard;
    authorAccountId: string;
    authorName: string;
    authorDepartment: string | null;
    category: CommunityCategory;
    status: FeedbackStatus;
    title: string;
    description: string;
    env: FeedbackEnvSnapshot | null;
    attachments: FeedbackAttachmentRecord[];
    voterIds: string[];
    comments: FeedbackCommentRecord[];
    fixedInVersion: string | null;
    adminNote: string | null;
    /** Plaza BBS pinning (manager curated). */
    pinned: boolean;
    pinnedAt: number | null;
    /** Plaza BBS featured / essence post (manager curated; grants ecosystem & shop points). */
    featured: boolean;
    featuredAt: number | null;
    featuredBy: string | null;
    createdAt: number;
    updatedAt: number;
    statusUpdatedAt: number | null;
    statusUpdatedBy: string | null;
}

export interface FeedbackItemView {
    id: string;
    board: CommunityBoard;
    authorAccountId: string;
    authorName: string;
    authorDepartment: string | null;
    category: CommunityCategory;
    status: FeedbackStatus;
    title: string;
    description: string;
    env: FeedbackEnvSnapshot | null;
    attachments: FeedbackAttachmentView[];
    voteCount: number;
    votedByMe: boolean;
    commentCount: number;
    comments: FeedbackCommentView[];
    fixedInVersion: string | null;
    adminNote: string | null;
    pinned: boolean;
    pinnedAt: number | null;
    featured: boolean;
    featuredAt: number | null;
    featuredByName: string | null;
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
    /** Plaza BBS counts (populated for plaza queries and summary). */
    plazaTotal: number;
    plazaFeatured: number;
    plazaMine: number;
    byTopic: Record<PlazaTopic, number>;
}

export interface FeedbackListResponse {
    board: CommunityBoard;
    items: FeedbackItemView[];
    counts: FeedbackCounts;
    viewer: {
        accountId: string;
        canManage: boolean;
    };
}
