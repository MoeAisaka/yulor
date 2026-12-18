import type { DingtalkBotEffort, DingtalkBotEngine, DingtalkConfig, DingtalkConfigPatch } from '@/sync/apiDingtalk';

/** Same limits the server enforces, checked here so the form can point at the field. */
export const BOT_NUMBER_LIMITS = {
    maxConcurrent: { min: 1, max: 20, fallback: 3 },
    userCooldownSec: { min: 0, max: 300, fallback: 5 },
    groupRateLimitPerMin: { min: 1, max: 60, fallback: 6 },
} as const;
export type BotNumberField = keyof typeof BOT_NUMBER_LIMITS;

export const BOT_GROUP_LIMIT = 100;
export const DEFAULT_CARD_CONTENT_KEY = 'content';
/** DingTalk defaults to balanced medium effort; sessions opened in Yulor keep their own effort. */
const DEFAULT_EFFORT: DingtalkBotEffort = 'medium';

const GROUP_ID_RE = /^[A-Za-z0-9_+=/.-]{4,128}$/;
const CARD_TEMPLATE_RE = /^[A-Za-z0-9._-]{4,128}$/;
const CARD_KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;

export const isGroupId = (value: string) => GROUP_ID_RE.test(value);

export type BotForm = {
    cardTemplateId: string;
    cardContentKey: string;
    controlCardTemplateId: string;
    engine: DingtalkBotEngine | 'auto';
    model: string;
    effort: DingtalkBotEffort | 'auto';
} & Record<BotNumberField, string>;
export type BotFormField = keyof BotForm;

export function botFormFromConfig(config: DingtalkConfig): BotForm {
    return {
        cardTemplateId: config.botCardTemplateId ?? '',
        cardContentKey: config.botCardContentKey ?? DEFAULT_CARD_CONTENT_KEY,
        controlCardTemplateId: config.botControlCardTemplateId ?? '',
        engine: config.botDefaultEngine ?? 'auto',
        model: config.botDefaultModel ?? '',
        // null is a saved "Auto"; only a missing value takes the default.
        effort: config.botDefaultEffort === undefined ? DEFAULT_EFFORT : config.botDefaultEffort ?? 'auto',
        maxConcurrent: String(config.botMaxConcurrent ?? BOT_NUMBER_LIMITS.maxConcurrent.fallback),
        userCooldownSec: String(config.botUserCooldownSec ?? BOT_NUMBER_LIMITS.userCooldownSec.fallback),
        groupRateLimitPerMin: String(config.botGroupRateLimitPerMin ?? BOT_NUMBER_LIMITS.groupRateLimitPerMin.fallback),
    };
}

/** Builds the patch to save, or lists the fields that need fixing. Blank numbers fall back to their default. */
export function buildBotPatch(form: BotForm): { patch: DingtalkConfigPatch } | { invalid: BotFormField[] } {
    const invalid: BotFormField[] = [];
    const cardTemplateId = form.cardTemplateId.trim();
    if (cardTemplateId && !CARD_TEMPLATE_RE.test(cardTemplateId)) invalid.push('cardTemplateId');
    const cardContentKey = form.cardContentKey.trim() || DEFAULT_CARD_CONTENT_KEY;
    if (!CARD_KEY_RE.test(cardContentKey)) invalid.push('cardContentKey');
    const controlCardTemplateId = form.controlCardTemplateId.trim();
    if (controlCardTemplateId && !CARD_TEMPLATE_RE.test(controlCardTemplateId)) invalid.push('controlCardTemplateId');
    const number = (field: BotNumberField): number => {
        const { min, max, fallback } = BOT_NUMBER_LIMITS[field];
        const text = form[field].trim();
        const value = text ? Number(text) : fallback;
        if (!Number.isInteger(value) || value < min || value > max) invalid.push(field);
        return value;
    };
    const patch: DingtalkConfigPatch = {
        botCardTemplateId: cardTemplateId || null,
        botCardContentKey: cardContentKey,
        botControlCardTemplateId: controlCardTemplateId || null,
        botDefaultEngine: form.engine === 'auto' ? null : form.engine,
        botDefaultModel: form.model.trim() || null,
        botDefaultEffort: form.effort === 'auto' ? null : form.effort,
        botMaxConcurrent: number('maxConcurrent'),
        botUserCooldownSec: number('userCooldownSec'),
        botGroupRateLimitPerMin: number('groupRateLimitPerMin'),
    };
    return invalid.length ? { invalid } : { patch };
}
