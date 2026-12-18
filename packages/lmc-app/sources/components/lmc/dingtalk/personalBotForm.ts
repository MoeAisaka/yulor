import type {
    DingtalkBotEffort,
    DingtalkBotEngine,
    DingtalkMe,
    PersonalDingtalkBotPatch,
    PersonalDingtalkBotView,
} from '@/sync/apiDingtalk';
import { DEFAULT_CARD_CONTENT_KEY, isGroupId } from './dingtalkBotForm';

/** Same limits the server enforces for a personal robot, checked here so the form can point at the field. */
export const PERSONAL_BOT_NUMBER_LIMITS = {
    maxConcurrent: { min: 1, max: 5, fallback: 2 },
    sessionTtlHours: { min: 1, max: 168, fallback: 24 },
} as const;
export type PersonalBotNumberField = keyof typeof PERSONAL_BOT_NUMBER_LIMITS;

/** Administrators may allow at most this many groups per personal robot. */
export const PERSONAL_BOT_GROUP_LIMIT = 50;

const CARD_TEMPLATE_RE = /^[A-Za-z0-9._-]{4,128}$/;
const CARD_KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;

export type PersonalBotForm = {
    appKey: string;
    /** Write-only: never prefilled, and only sent when typed. */
    appSecret: string;
    corpId: string;
    cardTemplateId: string;
    cardContentKey: string;
    controlCardTemplateId: string;
    engine: DingtalkBotEngine | 'auto';
    model: string;
    effort: DingtalkBotEffort | 'auto';
} & Record<PersonalBotNumberField, string>;
export type PersonalBotFormField = keyof PersonalBotForm;

/** The card is for members with the permission, and for administrators, who always have it. */
export function canUsePersonalBot(me: Pick<DingtalkMe, 'botAccess'> | null | undefined, role: string | null | undefined): boolean {
    return role === 'admin' || me?.botAccess?.personalBot === true;
}

export function personalBotFormFromConfig(config: PersonalDingtalkBotView): PersonalBotForm {
    return {
        appKey: config.appKey ?? '',
        appSecret: '',
        corpId: config.corpId ?? '',
        cardTemplateId: config.cardTemplateId ?? '',
        cardContentKey: config.cardContentKey || DEFAULT_CARD_CONTENT_KEY,
        controlCardTemplateId: config.controlCardTemplateId ?? '',
        engine: config.defaultEngine ?? 'auto',
        model: config.defaultModel ?? '',
        effort: config.defaultEffort ?? 'auto',
        maxConcurrent: String(config.maxConcurrent ?? PERSONAL_BOT_NUMBER_LIMITS.maxConcurrent.fallback),
        sessionTtlHours: String(config.sessionTtlHours ?? PERSONAL_BOT_NUMBER_LIMITS.sessionTtlHours.fallback),
    };
}

/**
 * Builds the member's own patch, or lists the fields to fix. It is assembled field by
 * field, so group access (`allowGroup`, `allowedGroupIds`) cannot ride along: those
 * belong to administrators. A blank secret keeps the stored one.
 */
export function buildPersonalBotPatch(form: PersonalBotForm): { patch: PersonalDingtalkBotPatch } | { invalid: PersonalBotFormField[] } {
    const invalid: PersonalBotFormField[] = [];
    const cardTemplateId = form.cardTemplateId.trim();
    if (cardTemplateId && !CARD_TEMPLATE_RE.test(cardTemplateId)) invalid.push('cardTemplateId');
    const cardContentKey = form.cardContentKey.trim() || DEFAULT_CARD_CONTENT_KEY;
    if (!CARD_KEY_RE.test(cardContentKey)) invalid.push('cardContentKey');
    const controlCardTemplateId = form.controlCardTemplateId.trim();
    if (controlCardTemplateId && !CARD_TEMPLATE_RE.test(controlCardTemplateId)) invalid.push('controlCardTemplateId');
    const number = (field: PersonalBotNumberField): number => {
        const { min, max, fallback } = PERSONAL_BOT_NUMBER_LIMITS[field];
        const text = form[field].trim();
        const value = text ? Number(text) : fallback;
        if (!Number.isInteger(value) || value < min || value > max) invalid.push(field);
        return value;
    };
    const patch: PersonalDingtalkBotPatch = {
        appKey: form.appKey.trim() || null,
        corpId: form.corpId.trim() || null,
        cardTemplateId: cardTemplateId || null,
        cardContentKey,
        controlCardTemplateId: controlCardTemplateId || null,
        defaultEngine: form.engine === 'auto' ? null : form.engine,
        defaultModel: form.model.trim() || null,
        defaultEffort: form.effort === 'auto' ? null : form.effort,
        maxConcurrent: number('maxConcurrent'),
        sessionTtlHours: number('sessionTtlHours'),
    };
    if (form.appSecret) patch.appSecret = form.appSecret;
    return invalid.length ? { invalid } : { patch };
}

/** What the member sees about groups: read-only, because an administrator owns the list. */
export function summarizePersonalBotGroups(config: Pick<PersonalDingtalkBotView, 'allowGroup' | 'allowedGroupIds'>):
    { kind: 'off' } | { kind: 'empty' } | { kind: 'on'; count: number } {
    if (!config.allowGroup) return { kind: 'off' };
    const count = config.allowedGroupIds?.length ?? 0;
    return count > 0 ? { kind: 'on', count } : { kind: 'empty' };
}

/** Adds one group to an administrator's draft list, or says why it cannot be added. */
export function addPersonalBotGroup(groups: readonly string[], input: string):
    { groups: string[] } | { problem: 'invalid' | 'duplicate' | 'limit' } {
    const id = input.trim();
    if (!isGroupId(id)) return { problem: 'invalid' };
    if (groups.includes(id)) return { problem: 'duplicate' };
    if (groups.length >= PERSONAL_BOT_GROUP_LIMIT) return { problem: 'limit' };
    return { groups: [...groups, id] };
}
