/**
 * Pure rules behind the executive lounge: greeting, issue ordering and filtering, reader zoom,
 * the words sent to a chat, and the publisher form. No React, storage or network here.
 */
import type {
    BriefingAdoption, BriefingAudience, BriefingDigitalStaff, BriefingHighlight, BriefingIssue, BriefingIssueStatus, BriefingIssueUpsertInput, BriefingKpi, BriefingProductionLine,
} from '@/sync/apiBriefings';
import { isSessionArchived } from '@/sync/sessionArchive';
import type { Session } from '@/sync/storageTypes';
import { isSessionLocked } from './lockedChats';
import { isHiddenSpecialistSession } from './specialistSessionVisibility';

export const BRIEFING_IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const BRIEFING_IMAGE_MAX_BYTES = 12 * 1024 * 1024;

/** The lounge and its reader, but not a route that merely starts with the same letters. */
export function isBriefingsPath(pathname: string | null | undefined): boolean {
    return /^\/briefings(?:\/|$)/.test(pathname ?? '');
}

/** The resource center and its entries. */
export function isResourcesPath(pathname: string | null | undefined): boolean {
    return /^\/resources(?:\/|$)/.test(pathname ?? '');
}

/** Null until the account is known, so nobody lands on the wrong page and is moved again. */
export function resolveLandingRoute(input: { ready: boolean; accountLoaded: boolean; executiveBriefing: boolean; waitedOut?: boolean }): '/briefings' | '/new' | null {
    if (!input.ready) return null;
    if (!input.accountLoaded) return input.waitedOut ? '/new' : null;
    return input.executiveBriefing ? '/briefings' : '/new';
}

export type LoungeExit = { kind: 'back'; count: number } | { kind: 'session'; sessionId: string } | { kind: 'new' };

/**
 * Where leaving the lounge leads. `index` is skipped as well as the lounge's own pages: it is the
 * landing page, and it would send an executive straight back here.
 */
export function resolveLoungeExit({ history, sessions, lockedSessionIds, lockedUnlocked }: {
    history: { index?: number; routes: readonly { name: string; params?: object }[] } | undefined;
    sessions: readonly Session[];
    lockedSessionIds: readonly string[];
    lockedUnlocked: boolean;
}): LoungeExit {
    const open = sessions.filter((session) => !isSessionArchived(session) && (lockedUnlocked || !isSessionLocked(session.id, lockedSessionIds)));
    const routes = history?.routes ?? [];
    const here = history?.index ?? routes.length - 1;
    for (let at = here - 1; at >= 0; at -= 1) {
        const { name, params } = routes[at];
        if (name === 'index' || isBriefingsPath(`/${name}`)) continue;
        // A chat that was archived, deleted or locked since is no place to go back to.
        if (/^session\//.test(name) && !open.some((session) => session.id === (params as { id?: string } | undefined)?.id)) continue;
        return { kind: 'back', count: here - at };
    }
    const latest = open
        .filter((session) => session.active && session.metadata?.orchestration?.role !== 'worker' && !isHiddenSpecialistSession(session))
        .reduce<Session | null>((best, session) => (!best || session.updatedAt > best.updatedAt ? session : best), null);
    return latest ? { kind: 'session', sessionId: latest.id } : { kind: 'new' };
}

export function loungeGreeting(hour: number, zh: boolean): string {
    if (hour < 5 || hour >= 23) return zh ? '夜深了' : 'Good evening';
    if (hour < 11) return zh ? '早上好' : 'Good morning';
    if (hour < 13) return zh ? '中午好' : 'Good afternoon';
    if (hour < 18) return zh ? '下午好' : 'Good afternoon';
    return zh ? '晚上好' : 'Good evening';
}

/** A bare number gets the masthead's "NO."; anything the editor already wrote out stays as written. */
export function formatIssueNumber(issueNumber: string): string {
    const text = issueNumber.trim();
    return /^\d+$/.test(text) ? `NO. ${text}` : text;
}

const issueTime = (issue: BriefingIssue) => issue.publishedAt ?? issue.createdAt;

/** What readers see: published only, newest first. */
export function shelfIssues(issues: readonly BriefingIssue[]): BriefingIssue[] {
    return issues.filter((issue) => issue.status === 'published').sort((a, b) => issueTime(b) - issueTime(a));
}

export interface IssueMonth { key: string; label: string }

function monthKey(issue: BriefingIssue): string {
    const date = new Date(issueTime(issue));
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

export function issueMonths(issues: readonly BriefingIssue[], zh: boolean): IssueMonth[] {
    return [...new Set(issues.map(monthKey))].sort().reverse().map((key) => {
        const [year, month] = key.split('-');
        return { key, label: zh ? `${year} 年 ${Number(month)} 月` : `${year}-${month}` };
    });
}

export function filterIssues(issues: readonly BriefingIssue[], query: string, month: string | null): BriefingIssue[] {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return issues.filter((issue) => {
        if (month && monthKey(issue) !== month) return false;
        const text = [formatIssueNumber(issue.issueNumber), issue.periodLabel, issue.title, issue.subtitle, issue.kicker].filter(Boolean).join(' ').toLowerCase();
        return words.every((word) => text.includes(word));
    });
}

/** Shelf order runs newest to oldest, so 1 turns to the older neighbour and -1 to the newer one. */
export function neighbourIssue(issues: readonly BriefingIssue[], id: string, step: 1 | -1): BriefingIssue | null {
    const index = issues.findIndex((issue) => issue.id === id);
    return index < 0 ? null : issues[index + step] ?? null;
}

export function staffOnDuty(staff: readonly BriefingDigitalStaff[]): number {
    return staff.filter((member) => member.status === 'active').length;
}

export function staffStatusLabel(status: BriefingDigitalStaff['status'], zh: boolean): string {
    if (status === 'active') return zh ? '值守中' : 'On duty';
    if (status === 'scheduled') return zh ? '已排班' : 'Scheduled';
    return zh ? '待命' : 'Standby';
}

/** Columns for the duty wall and the shelf at a given content width. */
export function wallColumns(width: number): 1 | 2 | 4 {
    return width >= 960 ? 4 : width >= 560 ? 2 : 1;
}

export function clampPercent(value: number): number {
    return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
}

export function adoptionRate(adoption: BriefingAdoption): number {
    return adoption.totalUsers > 0 ? Math.round(clampPercent((adoption.activeUsers / adoption.totalUsers) * 100)) : 0;
}

// ---- Reader -----------------------------------------------------------------------------------

export type ReaderZoom = 'fit' | '100' | '130';

/** `fit` follows the window up to a comfortable page width; the others are the picture's own size. */
export function readerImageWidth(zoom: ReaderZoom, stageWidth: number, naturalWidth: number): number {
    if (zoom === 'fit') return Math.max(1, Math.round(Math.min(stageWidth, 1080)));
    return Math.max(1, Math.round(naturalWidth * (zoom === '130' ? 1.3 : 1)));
}

export function briefingDownloadName(issue: Pick<BriefingIssue, 'issueNumber' | 'title'>, mimeType: string | null): string {
    const extension = mimeType === 'image/jpeg' ? 'jpg' : mimeType === 'image/webp' ? 'webp' : 'png';
    const name = `${formatIssueNumber(issue.issueNumber)} ${issue.title}`.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
    return `${name || 'briefing'}.${extension}`;
}

// ---- Asking -----------------------------------------------------------------------------------

/**
 * The question first, then the facts the issue states, because the assistant cannot see the page
 * the reader is looking at. The reports behind the issue are named so it can look them up, and the
 * team's shared knowledge is pointed to where there is some (`sharedKnowledge`) or where reports are named.
 */
export function composeBriefingAsk(question: string, issue: BriefingIssue | null, zh: boolean, about?: string, sharedKnowledge = false): string {
    const text = question.trim();
    if (!issue) return text;
    const linked = (issue.linkedResources ?? []).slice(0, 12).map((item) => item.name.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const metric = (item: BriefingKpi) => `- ${item.label}${zh ? '：' : ': '}${item.value}${item.unit ? ` ${item.unit}` : ''}${item.sub ? ` (${item.sub})` : ''}`;
    return [
        text,
        '',
        zh ? `参考：${formatIssueNumber(issue.issueNumber)}《${issue.title}》，${issue.periodLabel}` : `Context: ${formatIssueNumber(issue.issueNumber)} "${issue.title}", ${issue.periodLabel}`,
        ...(about ? [`- ${about}`] : issue.kpis.map(metric)),
        ...(linked.length > 0 ? [zh ? `关联原件（资源中心）：${linked.map((name) => `《${name}》`).join('')}` : `Source documents (resource center): ${linked.map((name) => `"${name}"`).join(', ')}`] : []),
        ...(linked.length > 0 || sharedKnowledge ? [zh ? '如能检索团队共享知识（nmem），可一并参考相关条目。' : 'If you can search the team\'s shared knowledge (nmem), take related entries into account.'] : []),
    ].join('\n').trim();
}

export const LOUNGE_PROMPTS = 4;
export type LoungePromptKind = 'pending' | 'issue' | 'knowledge' | 'staff' | 'week' | 'followUp' | 'risks' | 'meeting';
/** `printed` is the publisher's own; the others are filled in from what the Reading Room has today. */
export interface LoungePrompt { kind: LoungePromptKind | 'printed'; text: string }

const samePrompt = (text: string) => text.toLocaleLowerCase().replace(/[\s?？!！。.,，、]+/g, '');

/** The issue's own questions first, then whatever today's room can answer, so there are always at least four. */
export function resolveLoungeAskPrompts({ latest, pendingReviewCount, hasSharedKnowledge, hasDigitalStaff, words }: {
    latest: Pick<BriefingIssue, 'askPrompts'> | null;
    pendingReviewCount: number;
    hasSharedKnowledge: boolean;
    hasDigitalStaff: boolean;
    words: Record<LoungePromptKind, string>;
}): LoungePrompt[] {
    const prompts: LoungePrompt[] = [];
    const seen = new Set<string>();
    const add = (kind: LoungePrompt['kind'], raw: string) => {
        const text = raw.trim();
        const same = samePrompt(text);
        if (!same || seen.has(same)) return;
        seen.add(same);
        prompts.push({ kind, text });
    };
    for (const prompt of latest?.askPrompts ?? []) add('printed', prompt);
    const fitting: Array<[LoungePromptKind, boolean]> = [
        ['pending', pendingReviewCount > 0], ['issue', latest !== null], ['knowledge', hasSharedKnowledge], ['staff', hasDigitalStaff],
        ['week', true], ['followUp', true], ['risks', true], ['meeting', true],
    ];
    for (const [kind, fits] of fitting) if (fits && prompts.length < LOUNGE_PROMPTS) add(kind, words[kind]);
    return prompts;
}

/** Puts what is on the page behind a question, so the answer starts from it instead of asking back. */
export function withLoungeFacts(question: string, title: string, facts: readonly string[]): string {
    const lines = facts.map((fact) => fact.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 8);
    return lines.length > 0 ? `${question}\n\n${title}\n${lines.map((line) => `- ${line.slice(0, 240)}`).join('\n')}` : question;
}

export function staffAsk(member: BriefingDigitalStaff, zh: boolean): { question: string; about: string } {
    const metric = `${member.metricValue}${member.metricUnit ? ` ${member.metricUnit}` : ''}`;
    return {
        question: member.askPrompt?.trim() || (zh ? `${member.name}最近在做什么？有哪些进展和需要我关注的事？` : `What has ${member.name} been working on, and what needs my attention?`),
        about: zh ? `${member.name}（${member.role}）：${member.duty}，${metric}` : `${member.name} (${member.role}): ${member.duty}, ${metric}`,
    };
}

export function highlightAsk(highlight: BriefingHighlight, zh: boolean): { question: string; about: string } {
    return {
        question: highlight.askPrompt?.trim() || (zh ? `「${highlight.title}」具体是怎么做到的？还能推广到哪些场景？` : `How did "${highlight.title}" work, and where else could it apply?`),
        about: zh ? `${highlight.title}（${highlight.impactTag}）：${highlight.summary}` : `${highlight.title} (${highlight.impactTag}): ${highlight.summary}`,
    };
}

/** Keeps words the person had already typed on the new-session page when a question has to go there. */
export function mergeDraftInput(question: string, existing: string): string {
    const kept = existing.trim();
    return !kept || question.includes(kept) ? question : `${question}\n\n${kept}`;
}

/** Where an issue opens for whoever is sent the link. */
export const briefingAddress = (origin: string, id: string): string => `${origin.replace(/\/+$/, '')}/briefings/${encodeURIComponent(id)}`;

// ---- Publisher --------------------------------------------------------------------------------

export function briefingImageProblem(file: { type: string; size: number }): 'type' | 'size' | null {
    if (!BRIEFING_IMAGE_MIMES.includes(file.type as (typeof BRIEFING_IMAGE_MIMES)[number])) return 'type';
    return file.size > BRIEFING_IMAGE_MAX_BYTES ? 'size' : null;
}

export interface BriefingForm {
    id: string | null;
    issueNumber: string;
    periodLabel: string;
    title: string;
    subtitle: string;
    kicker: string;
    editionTag: string;
    coverImageFile: string | null;
    fullImageFile: string | null;
    kpis: BriefingKpi[];
    /** One prompt per line. */
    askPrompts: string;
    audience: BriefingAudience;
    linkedResourceIds: string[];
    /** Production line, staff, highlights and adoption, edited as JSON. */
    sections: string;
}

interface BriefingSections {
    productionLine: BriefingProductionLine | null;
    digitalStaff: Array<Omit<BriefingDigitalStaff, 'avatarUrl'>>;
    highlights: BriefingHighlight[];
    adoption: BriefingAdoption | null;
}

const SECTION_KEYS = ['productionLine', 'digitalStaff', 'highlights', 'adoption'] as const;

export function briefingForm(issue: BriefingIssue | null): BriefingForm {
    const sections: BriefingSections = {
        productionLine: issue?.productionLine ?? null,
        // The picture's address is worked out by the server and is refused when sent back.
        digitalStaff: (issue?.digitalStaff ?? []).map(({ avatarUrl: _avatarUrl, ...member }) => member),
        highlights: issue?.highlights ?? [],
        adoption: issue?.adoption ?? null,
    };
    return {
        id: issue?.id ?? null,
        issueNumber: issue?.issueNumber ?? '',
        periodLabel: issue?.periodLabel ?? '',
        title: issue?.title ?? '',
        subtitle: issue?.subtitle ?? '',
        kicker: issue?.kicker ?? '',
        editionTag: issue?.editionTag ?? '',
        coverImageFile: issue?.coverImageFile ?? null,
        fullImageFile: issue?.fullImageFile ?? null,
        kpis: issue?.kpis ?? [],
        askPrompts: (issue?.askPrompts ?? []).join('\n'),
        audience: issue?.audience ?? 'all',
        linkedResourceIds: issue?.linkedResourceIds ?? [],
        sections: JSON.stringify(sections, null, 2),
    };
}

export type BriefingFormProblem = 'issueNumber' | 'periodLabel' | 'title' | 'kpis' | 'sections';

export function briefingFormInput(form: BriefingForm, status: BriefingIssueStatus): { input: BriefingIssueUpsertInput } | { problem: BriefingFormProblem } {
    for (const field of ['issueNumber', 'periodLabel', 'title'] as const) if (!form[field].trim()) return { problem: field };
    const kpis = form.kpis.filter((kpi) => kpi.label.trim() || kpi.value.trim());
    if (kpis.some((kpi) => !kpi.label.trim() || !kpi.value.trim())) return { problem: 'kpis' };
    let sections: BriefingSections;
    try {
        const parsed: unknown = JSON.parse(form.sections.trim() || '{}');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { problem: 'sections' };
        const value = parsed as Partial<BriefingSections>;
        if (Object.keys(value).some((key) => !SECTION_KEYS.includes(key as (typeof SECTION_KEYS)[number]))) return { problem: 'sections' };
        sections = { productionLine: value.productionLine ?? null, digitalStaff: value.digitalStaff ?? [], highlights: value.highlights ?? [], adoption: value.adoption ?? null };
        if (!Array.isArray(sections.digitalStaff) || !Array.isArray(sections.highlights)) return { problem: 'sections' };
    } catch {
        return { problem: 'sections' };
    }
    return {
        input: {
            ...(form.id ? { id: form.id } : {}),
            issueNumber: form.issueNumber.trim(),
            periodLabel: form.periodLabel.trim(),
            title: form.title.trim(),
            subtitle: form.subtitle.trim(),
            kicker: form.kicker.trim(),
            editionTag: form.editionTag.trim(),
            status,
            coverImageFile: form.coverImageFile,
            fullImageFile: form.fullImageFile,
            kpis,
            askPrompts: form.askPrompts.split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 6),
            audience: form.audience,
            linkedResourceIds: [...new Set(form.linkedResourceIds)].slice(0, 12),
            ...sections,
        },
    };
}

/** How far a page is read, from 0 to 1. A page that fits on the screen has no progress to show. */
export function scrollProgress(top: number, contentHeight: number, viewHeight: number): number {
    const travel = contentHeight - viewHeight;
    if (!(travel > 1) || !Number.isFinite(top)) return 0;
    return Math.min(1, Math.max(0, top / travel));
}

/** Which way the reader turns between two issues. The shelf runs newest first, so an older issue comes in from the right. */
export function turnDirection(issues: readonly Pick<BriefingIssue, 'id'>[], fromId: string, toId: string): 'next' | 'prev' | null {
    const from = issues.findIndex((item) => item.id === fromId);
    const to = issues.findIndex((item) => item.id === toId);
    if (from < 0 || to < 0 || from === to) return null;
    return to > from ? 'next' : 'prev';
}

/** Where a zoomed page starts settling from: the way it changed, never far enough to swing. */
export function zoomSettleScale(previousWidth: number, width: number): number {
    if (!(previousWidth > 0) || !(width > 0)) return 1;
    return Math.min(1.04, Math.max(0.94, previousWidth / width));
}

/** Left edge of the thumb in a strip of equal segments. */
export function segmentOffset(index: number, segmentWidth: number, gap: number): number {
    return Math.max(0, index) * (segmentWidth + gap);
}

/** After a section is chosen, its tab stays chosen while the page travels there and rests, instead of lighting every tab it passes. */
export function holdsSection(goal: { y: number; until: number } | null, y: number, maxY: number, now: number): boolean {
    if (!goal) return false;
    return now < goal.until || Math.abs(y - Math.min(goal.y, Math.max(0, maxY))) < 3;
}
