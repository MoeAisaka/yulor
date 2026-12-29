/** Pure rules behind the collaboration capsule in a chat's header: who is shown, in what order, and what it says. */
import type {
    SessionCollaborationColleagueItem, SessionCollaborationColleagueStatus, SessionCollaborationResponse, SessionCollaborationSpecialistItem,
} from '@/sync/apiSessionCollaboration';

export type CollaborationSeverity = 'attention' | 'working' | 'ready';
/** What one face says at a glance. */
export type CollaborationAvatarState = 'attention' | 'working' | 'idle';
export type CollaborationTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

export const COLLABORATION_MAX_AVATARS = 4;
/** Below this the header has no room for a panel hanging under the capsule. */
export const COLLABORATION_POPOVER_MIN_PANE_WIDTH = 760;

export interface CollaborationAvatar {
    key: string;
    kind: 'specialist' | 'colleague';
    name: string;
    avatarUrl: string | null;
    /** A specialist's own icon, drawn when it has no portrait. */
    icon: string | null;
    /** A colleague without a picture is known by these letters. */
    monogram: string;
    state: CollaborationAvatarState;
    /** A ring that breathes, only for work under way or a decision waiting. */
    pulse: boolean;
    updatedAt: number;
}

export interface SessionCollaborationLabels {
    attention: (count: number) => string;
    working: (count: number) => string;
    group: (count: number) => string;
    subtitle: string;
}

export interface SessionCollaborationPillModel {
    visible: boolean;
    severity: CollaborationSeverity;
    avatars: CollaborationAvatar[];
    overflowCount: number;
    totalParticipants: number;
    attentionCount: number;
    activeCount: number;
    headline: string;
    subtitle: string;
    specialists: SessionCollaborationSpecialistItem[];
    colleagues: SessionCollaborationColleagueItem[];
}

/** The words in Chinese or English, for where no translation table is at hand. */
export function sessionCollaborationLabels(zh: boolean): SessionCollaborationLabels {
    return zh
        ? { attention: (count) => `待审批 · ${count}`, working: (count) => `协同中 · ${count}`, group: (count) => `协同群组 · ${count}`, subtitle: '数字员工均在独立服务账号下隔离执行' }
        : { attention: (count) => `Needs approval · ${count}`, working: (count) => `Collaborating · ${count}`, group: (count) => `Collab group · ${count}`, subtitle: 'Digital Specialists run isolated in their own service accounts' };
}

const CJK = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]/;

/** Two letters for a name in Latin script, the last two characters for one in Chinese, Japanese or Korean. */
export function monogram(name: string | null | undefined): string {
    const clean = (name ?? '').trim();
    if (!clean) return '?';
    const letters = Array.from(clean.replace(/\s+/g, ''));
    if (CJK.test(clean)) return letters.slice(-2).join('');
    const words = clean.split(/[\s._-]+/).filter(Boolean);
    const picked = words.length > 1 ? [Array.from(words[0])[0], Array.from(words[words.length - 1])[0]] : letters.slice(0, 2);
    return picked.join('').toLocaleUpperCase();
}

export const specialistAvatarState = (item: Pick<SessionCollaborationSpecialistItem, 'status'>): CollaborationAvatarState =>
    (item.status === 'needs_approval' ? 'attention' : item.status === 'running' || item.status === 'queued' ? 'working' : 'idle');
export const colleagueAvatarState = (item: Pick<SessionCollaborationColleagueItem, 'status'>): CollaborationAvatarState =>
    (item.status === 'needs_approval' ? 'attention' : item.status === 'active' ? 'working' : 'idle');

export const specialistStatusTone = (status: SessionCollaborationSpecialistItem['status']): CollaborationTone =>
    (status === 'needs_approval' ? 'warning' : status === 'running' ? 'accent' : status === 'completed' ? 'success' : status === 'failed' ? 'danger' : 'neutral');
export const colleagueStatusTone = (status: SessionCollaborationColleagueStatus): CollaborationTone =>
    (status === 'needs_approval' ? 'warning' : status === 'active' ? 'accent' : status === 'answered' ? 'success' : 'neutral');

/** The line under a specialist's task: the newest thing known about it. */
export const specialistDetail = (item: Pick<SessionCollaborationSpecialistItem, 'status' | 'pendingApproval' | 'error' | 'progressNote' | 'summary'>): string =>
    ((item.status === 'needs_approval' ? item.pendingApproval?.reason : item.status === 'failed' ? item.error : null) || item.progressNote || item.summary || '').trim();

const RANK: Record<CollaborationAvatarState, number> = { attention: 0, working: 1, idle: 2 };
/** Who needs someone first, then who is at work, then the latest; by key last, so equals never trade places. */
export function compareCollaborationAvatars(a: CollaborationAvatar, b: CollaborationAvatar): number {
    return RANK[a.state] - RANK[b.state] || b.updatedAt - a.updatedAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

const specialistRank = (item: SessionCollaborationSpecialistItem) => RANK[specialistAvatarState(item)];
const colleagueRank = (item: SessionCollaborationColleagueItem) => RANK[colleagueAvatarState(item)];

export function buildSessionCollaborationPillModel(input: {
    data: SessionCollaborationResponse | null | undefined;
    /** A locked chat shows nothing of what goes on inside it. */
    locked?: boolean;
    /** A chat drawn inside another surface has no header of its own to carry this. */
    embedded?: boolean;
    zh?: boolean;
    labels?: SessionCollaborationLabels;
}): SessionCollaborationPillModel {
    const labels = input.labels ?? sessionCollaborationLabels(input.zh !== false);
    const specialists = [...(input.data?.specialists ?? [])].sort((a, b) => specialistRank(a) - specialistRank(b) || b.updatedAt - a.updatedAt || (a.specialistId < b.specialistId ? -1 : 1));
    const colleagues = [...(input.data?.colleagues ?? [])].sort((a, b) => colleagueRank(a) - colleagueRank(b) || b.updatedAt - a.updatedAt || (a.accountId < b.accountId ? -1 : 1));
    const everyone: CollaborationAvatar[] = [
        ...specialists.map((item): CollaborationAvatar => {
            const state = specialistAvatarState(item);
            return { key: `specialist:${item.specialistId}`, kind: 'specialist', name: item.name, avatarUrl: item.avatarUrl || null, icon: item.icon || null, monogram: monogram(item.name), state, pulse: item.status === 'running' || item.status === 'needs_approval', updatedAt: item.updatedAt };
        }),
        ...colleagues.map((item): CollaborationAvatar => {
            const state = colleagueAvatarState(item);
            return { key: `colleague:${item.accountId}`, kind: 'colleague', name: item.displayName, avatarUrl: item.avatarUrl || null, icon: null, monogram: monogram(item.displayName), state, pulse: state !== 'idle', updatedAt: item.updatedAt };
        }),
    ].sort(compareCollaborationAvatars);
    const totalParticipants = everyone.length;
    const attentionCount = everyone.filter((avatar) => avatar.state === 'attention').length;
    const workingCount = everyone.filter((avatar) => avatar.state === 'working').length;
    const severity: CollaborationSeverity = attentionCount > 0 ? 'attention' : workingCount > 0 ? 'working' : 'ready';
    return {
        visible: totalParticipants > 0 && !input.locked && !input.embedded,
        severity,
        avatars: everyone.slice(0, COLLABORATION_MAX_AVATARS),
        overflowCount: Math.max(0, totalParticipants - COLLABORATION_MAX_AVATARS),
        totalParticipants,
        attentionCount,
        activeCount: attentionCount + workingCount,
        headline: severity === 'attention' ? labels.attention(attentionCount) : severity === 'working' ? labels.working(workingCount) : labels.group(totalParticipants),
        subtitle: labels.subtitle,
        specialists,
        colleagues,
    };
}

/** Wide desktop web hangs a panel under the capsule; everything else opens a dialog. */
export function usesCollaborationPopover({ isTablet, isWeb, paneWidth }: { isTablet: boolean; isWeb: boolean; paneWidth: number }): boolean {
    return isTablet && isWeb && paneWidth >= COLLABORATION_POPOVER_MIN_PANE_WIDTH;
}
