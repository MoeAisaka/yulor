/**
 * Skills for the composer's mention menu: which ones were used lately on this account, and one
 * grouped, searchable list built from the Marketplace and the skills of linked project folders.
 */

import Fuse from 'fuse.js';
import type { MarketplaceItemView } from './apiMarketplace';
import { storage } from './storage';
import type { CachedWorkspaceSkill } from './workspaceSkillsStore';

export type WorkspaceSkillEntry = Pick<CachedWorkspaceSkill, 'name' | 'alias'> & Partial<Pick<CachedWorkspaceSkill, 'description' | 'relativePath'>>;
export type SkillMentionSectionId = 'recent' | 'installed' | 'popular';

export interface SkillMentionItem {
    /** The Marketplace item id, or `workspace:<pc>:<name>`. */
    id: string;
    slug: string;
    title: string;
    description: string;
    origin: 'marketplace' | 'workspace';
    /** The PC a workspace skill lives on. */
    alias?: string;
    enabled: boolean;
    /** Not ready for use until required fields are filled in. */
    needsConfig: boolean;
    /** This account cannot switch it on by itself. */
    requiresAdminGrant: boolean;
    popularity: number;
    /** How well it matches the query (0 without one); from `STRONG_SKILL_MATCH` up, by name or tag. */
    score: number;
}

export interface SkillMentionSection {
    id: SkillMentionSectionId;
    title: string;
    items: SkillMentionItem[];
}

export const RECENT_SKILLS_MAX = 12;
export const POPULAR_SKILLS_MAX = 20;
export const STRONG_SKILL_MATCH = 50;

const STORAGE_PREFIX = 'yulor:recent-skills:';
const memory = new Map<string, string[]>();
/** Accounts whose last write did not reach the disk, where memory is newer. */
const memoryOnly = new Set<string>();

/** The account id only names the list. Before the profile is known, nothing is written to disk. */
function accountScope(): string | null {
    try {
        return storage.getState().profile?.id || null;
    } catch {
        return null;
    }
}

export function getRecentSkillKeys(): string[] {
    const account = accountScope();
    if (!account) return [];
    if (!memoryOnly.has(account)) {
        try {
            const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_PREFIX + account) ?? 'null');
            if (Array.isArray(saved)) return saved.filter((key): key is string => typeof key === 'string' && key.length > 0).slice(0, RECENT_SKILLS_MAX);
        } catch {
            // No storage here, or unreadable: this run's own list is the next best.
        }
    }
    return [...(memory.get(account) ?? [])];
}

export function recordRecentSkillUse(slugOrId: string): void {
    const key = slugOrId.trim();
    const account = accountScope();
    if (!key || !account) return;
    const next = [key, ...getRecentSkillKeys().filter((other) => other !== key)].slice(0, RECENT_SKILLS_MAX);
    memory.set(account, next);
    try {
        localStorage.setItem(STORAGE_PREFIX + account, JSON.stringify(next));
        memoryOnly.delete(account);
    } catch {
        memoryOnly.add(account);
    }
}

export function resetRecentSkillsForTests(): void {
    memory.clear();
    memoryOnly.clear();
    try {
        for (const key of Object.keys(localStorage)) if (key.startsWith(STORAGE_PREFIX)) localStorage.removeItem(key);
    } catch {
        // Nothing was stored.
    }
}

const fold = (text: string | null | undefined) => (text ?? '').normalize('NFKC').toLowerCase().trim();
/** `data-work`, `data_work` and `data work` are one word. */
const squash = (text: string) => text.replace(/[\s\-_:/.]+/g, '');

interface Candidate {
    item: SkillMentionItem;
    names: string[];
    tags: string[];
    descriptions: string[];
}

function matchScore(candidate: Candidate, query: string): number {
    const whole = squash(query);
    if (!whole) return 0;
    const names = candidate.names.map(squash);
    if (names.includes(whole)) return 100;
    if (names.some((name) => name.startsWith(whole))) return 80;
    if (names.some((name) => name.includes(whole))) return 65;
    if (candidate.tags.some((tag) => squash(tag).includes(whole))) return STRONG_SKILL_MATCH;
    // Every word has to be found somewhere.
    const all = [...candidate.names, ...candidate.tags, ...candidate.descriptions];
    return query.split(/\s+/).every((word) => all.some((text) => text.includes(word))) ? 30 : 0;
}

const popularityOf = (item: MarketplaceItemView) => (item.community?.subscriberCount ?? 0) * 3
    + (item.community?.invocationCount ?? 0)
    + (item.community?.likeCount ?? 0) * 2
    + (item.community?.promoted ? 20 : 0)
    + (item.policy === 'default_on' || item.policy === 'required' ? 15 : 0);

/** Someone else's skill that can be offered: a person's own or this PC's local skills are not "popular". */
const isOffered = (item: MarketplaceItemView) => item.scope !== 'personal' && item.scope !== 'local'
    && (!item.community || item.community.status === 'published');

/**
 * Recent, Installed and Popular, in that order and without empty ones. A skill appears once, in the
 * first section it belongs to. With a query, better matches lead each section.
 */
export function buildGroupedSkillSuggestions(input: {
    items: readonly MarketplaceItemView[];
    workspaceSkills: readonly WorkspaceSkillEntry[];
    recentKeys: readonly string[];
    query: string;
    isZh: boolean;
}): SkillMentionSection[] {
    const { items, workspaceSkills, recentKeys, isZh } = input;
    const query = fold(input.query);
    const installed: Candidate[] = [];
    const popular: Candidate[] = [];

    for (const item of items) {
        if (item.kind !== 'skill' || item.policy === 'disabled' || item.audienceMatched === false) continue;
        if (!item.enabled && !isOffered(item)) continue;
        const slug = item.skill?.slug || item.id;
        const candidate: Candidate = {
            item: {
                id: item.id,
                slug,
                title: (isZh ? item.name || item.nameEn : item.nameEn || item.name) || slug,
                description: (isZh ? item.description || item.descriptionEn : item.descriptionEn || item.description) || '',
                origin: 'marketplace',
                enabled: item.enabled,
                needsConfig: item.configured === false || (item.missingRequiredFields?.length ?? 0) > 0,
                requiresAdminGrant: item.lockReason === 'admin_grant_required' || (!item.enabled && Boolean(item.locked)),
                popularity: popularityOf(item),
                score: 0,
            },
            names: [slug, item.name, item.nameEn].map(fold).filter(Boolean),
            tags: (item.skill?.tags ?? []).map(fold).filter(Boolean),
            descriptions: [item.description, item.descriptionEn].map(fold).filter(Boolean),
        };
        (item.enabled ? installed : popular).push(candidate);
    }
    for (const skill of workspaceSkills) {
        installed.push({
            item: {
                id: `workspace:${skill.alias}:${skill.name}`,
                slug: skill.name,
                title: skill.name,
                description: skill.description || skill.relativePath || '',
                origin: 'workspace',
                alias: skill.alias,
                enabled: true,
                needsConfig: false,
                requiresAdminGrant: false,
                popularity: 0,
                score: 0,
            },
            names: [fold(skill.name)],
            tags: [fold(skill.alias)],
            descriptions: [fold(skill.description)].filter(Boolean),
        });
    }
    popular.sort((a, b) => b.item.popularity - a.item.popularity);

    // One entry per slug; an installed copy wins over one that is only offered.
    const bySlug = new Map<string, Candidate>();
    for (const candidate of [...installed, ...popular]) {
        const key = fold(candidate.item.slug);
        if (!bySlug.has(key)) bySlug.set(key, candidate);
    }
    let found = [...bySlug.values()];
    if (query) {
        // A slip of the finger still finds a name, below everything that matches as typed.
        const typos = query.length < 3 ? new Set<Candidate>() : new Set(
            new Fuse(found, { keys: ['names', 'tags'], threshold: 0.34, minMatchCharLength: 2 }).search(query).map((hit) => hit.item),
        );
        found = found
            .map((candidate) => ({ ...candidate, item: { ...candidate.item, score: matchScore(candidate, query) || (typos.has(candidate) ? 10 : 0) } }))
            .filter((candidate) => candidate.item.score > 0);
    }

    const taken = new Set<string>();
    const recent: SkillMentionItem[] = [];
    for (const key of recentKeys) {
        const hit = found.find(({ item }) => !taken.has(item.id) && (fold(item.slug) === fold(key) || item.id === key));
        if (!hit) continue;
        taken.add(hit.item.id);
        recent.push(hit.item);
    }
    const rest = found.map(({ item }) => item).filter((item) => !taken.has(item.id));
    // Array.sort is stable, so equal matches keep the order above.
    const ranked = (list: SkillMentionItem[]) => [...list].sort((a, b) => b.score - a.score);
    const sections: SkillMentionSection[] = [
        { id: 'recent', title: isZh ? '最近使用' : 'Recent', items: ranked(recent) },
        { id: 'installed', title: isZh ? '我已安装' : 'Installed', items: ranked(rest.filter((item) => item.enabled)) },
        { id: 'popular', title: isZh ? '热门 Skill' : 'Popular', items: ranked(rest.filter((item) => !item.enabled)).slice(0, POPULAR_SKILLS_MAX) },
    ];
    return sections.filter((section) => section.items.length > 0);
}
