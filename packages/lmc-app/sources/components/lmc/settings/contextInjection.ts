/** Pinned context injection modes: what the form saves and what each mode costs per turn. No React. */
import { estimateContextTokens, type ContextInjectionMode, type MarketplaceContextSpec, type MarketplaceItemView } from '@/sync/apiMarketplace';

export const LONG_CONTEXT_CHARS = 4000;
export const TRIGGER_HINT_MAX = 240;
export const CORE_RULE_MAX = 320;

export interface ContextDraft {
    injectionMode: ContextInjectionMode;
    triggerHint: string;
    coreRule: string;
}

export const createContextDraft = (stored?: MarketplaceContextSpec): ContextDraft => ({
    injectionMode: stored?.injectionMode ?? 'always_on',
    triggerHint: stored?.triggerHint ?? '',
    coreRule: stored?.coreRule ?? '',
});

/** Only what differs from the default is sent, so older servers, which refuse unknown fields, keep working. */
export function buildContextMeta(draft: ContextDraft): Pick<MarketplaceContextSpec, 'injectionMode' | 'triggerHint' | 'coreRule'> {
    const triggerHint = draft.triggerHint.trim();
    const coreRule = draft.coreRule.trim();
    return {
        ...(draft.injectionMode === 'skill_index' ? { injectionMode: 'skill_index' as const } : {}),
        ...(triggerHint ? { triggerHint } : {}),
        ...(coreRule ? { coreRule } : {}),
    };
}

const oneLine = (raw: string, max: number) => raw.replace(/\s+/g, ' ').trim().slice(0, max);

export const suggestTriggerHint = (description: string, name: string): string =>
    oneLine(description, TRIGGER_HINT_MAX) || oneLine(name, TRIGGER_HINT_MAX);

/** Switches to the index, filling an empty trigger from what is already written. */
export const toSkillIndex = (draft: ContextDraft, description: string, name: string): ContextDraft => ({
    ...draft,
    injectionMode: 'skill_index',
    triggerHint: draft.triggerHint.trim() ? draft.triggerHint : suggestTriggerHint(description, name),
});

/** Tokens of the one-line pointer left in every turn; mirrors the server's wording closely enough to preview it. */
export function estimateIndexTokens(draft: ContextDraft, names: { slug: string; name: string; description: string }): number {
    const skill = `ctx-${names.slug || 'rule'}`.replace(/^ctx-ctx-/, 'ctx-').slice(0, 63);
    const trigger = oneLine(draft.triggerHint, TRIGGER_HINT_MAX) || suggestTriggerHint(names.description, names.name) || skill;
    const rule = oneLine(draft.coreRule, CORE_RULE_MAX);
    return estimateContextTokens(`[按需外置固定上下文 · 必读 Skill: \`${skill}\`] 触发场景：${trigger}。命中该场景或长对话压缩后，必须先读取 Skill \`${skill}\` 全文再执行。${rule ? ` 核心底线：${rule}` : ''}`);
}

export const savingsPercent = (full: number, index: number): number =>
    full > 0 ? Math.max(0, Math.round((1 - index / full) * 100)) : 0;

/** What an item costs in each mode, and the share saved. Null unless it is offloaded. */
export function offloadStats(item: MarketplaceItemView): { index: number; full: number; saved: number } | null {
    if (item.kind !== 'context' || item.context?.injectionMode !== 'skill_index') return null;
    const full = item.fullEstimatedTokens ?? estimateContextTokens(item.context.content);
    const index = item.estimatedTokens ?? estimateIndexTokens(createContextDraft(item.context), { slug: item.context.slug, name: item.name, description: item.description });
    return { index, full, saved: savingsPercent(full, index) };
}

/** A long context still injected in full. Whether this account may change it is the caller's question. */
export const isLongAlwaysOn = (item: MarketplaceItemView): boolean =>
    item.kind === 'context' && item.context?.injectionMode !== 'skill_index' && (item.context?.content?.trim().length ?? 0) > LONG_CONTEXT_CHARS;
