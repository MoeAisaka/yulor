import { LOCAL_PATH_SCRUB_PATTERN, scrubSecretPatterns } from '../access/secretScrub';
import { MemoryError } from './types';

const rules: Record<string, RegExp> = {
    secret: /(?:ymem_[ps]_[\w-]{43}|\b(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{4,}|BEGIN (?:[A-Z]+ )*PRIVATE KEY|\bBearer\s+\S+|\beyJ[\w-]+\.[\w-]+\.[\w-]+)/i,
    // Clone without the global flag so successive tests never share lastIndex.
    local_path: new RegExp(LOCAL_PATH_SCRUB_PATTERN.re.source
        + String.raw`|\.ssh[\\/]|(?<![a-z0-9._/-])/(?:etc|opt|var|srv|mnt|data)/?(?=\s|$)`, 'i'),
    privileged_command: /\b(?:ssh|scp|sudo|sshpass)\b/i,
    email: /[\w.+-]{1,128}@[\w.-]{1,255}\.[a-z]{2,63}\b/i,
    // A ten-digit sequence requires formatting or a country code. Bare epochs are common.
    phone: /(?<!\d)(?!0\d{9}(?!\d))(?:(?:\+?86[ -]?)?1[3-9]\d(?:[ -]?\d{4}[ -]?\d{4}|[ -]\d{3}[ -]\d{5}|\d{2}[ -]\d{6})|(?:\(0[1-9]\d{1,2}\)|0[1-9]\d{1,2})[ \t]*-?[ \t]*\d{3,4}[ -]?\d{4}|(?:\+?1[ -]?\d{3}[ -]?|\(\d{3}\)[ -]?|\d{3}[ -])\d{3}[ -]?\d{4}|\+[1-9](?:[ ()-]{0,3}\d){8,14})(?!\d)/i,
    personal_id: /(?<!\d)(?:\d{17}[\dx]|\d{3}-\d{2}-\d{4})(?![a-z0-9])/i,
    confidential: /exec[-_ ]?conf\b|高管机密|机密信息|\bconfidential\b|personal:[\w-]+:|family[-_ ]only|家庭私密/i,
};

export function normalizeMemoryText(input: string) {
    return input.normalize('NFKC').replace(/\r\n?/g, '\n').replace(/[\u200b-\u200f\u2060\ufeff]/g, '');
}

// Match whole Latin identifiers, but retain substring checks for names in unsegmented text.
export function authorMatcher(values: Iterable<string | null>) {
    const names = new Set(Array.from(values, value => normalizeMemoryText(value ?? '').trim().toLowerCase()));
    const checks = [...names].flatMap(name => {
        if (!name || /^(?:[a-z]{1,2}|test|tests|run|build|release|merge)$/.test(name)) return [];
        if (!/^[\p{Script=Latin}\d_ .'-]+$/u.test(name)) return [(text: string) => text.includes(name)];
        const escaped = name.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
        const word = new RegExp('(?<![\\p{Script=Latin}\\d_])' + escaped + '(?![\\p{Script=Latin}\\d_])', 'u');
        return [(text: string) => word.test(text)];
    });
    return (input: string) => {
        const text = normalizeMemoryText(input).toLowerCase();
        return checks.some(test => test(text));
    };
}

export function sanitizeMemory(input: string) {
    const value = normalizeMemoryText(input);
    // Only the numeric detectors ignore complete UUIDs. Secrets still see the entire input.
    const numeric = value.replace(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/gi, '#');
    // Mask only complete mixed hex tokens for phone detection. Numeric IDs still reach the ID rule.
    const phoneText = numeric.replace(/\b(?:0x)?[\da-f]{16,}\b/gi, token => /[a-f]/i.test(token) ? '#' : token)
        // Treat positive line-start ordinals as list markers before masking unbroken fractions.
        .replace(/^([ \t]*0*[1-9]\d*)\./gm, '$1:')
        .replace(/(?<=\d\.)\d{11,13}(?!\d)/g, '#');
    const reasons = Object.keys(rules).filter(key => rules[key].test(
        key === 'phone' ? phoneText : key === 'personal_id' ? numeric : value));
    if (!reasons.includes('secret') && scrubSecretPatterns(value, value.length) !== value) reasons.push('secret');
    return { blocked: reasons.length > 0, reasons };
}

// Echo only validated identifiers. An untrusted source reference can itself contain a secret.
export function recordId(raw: unknown, index?: number) {
    if (typeof raw === 'string' && /^[\w.:-]{1,255}$/.test(raw) && !sanitizeMemory(raw).blocked) return raw;
    return index === undefined ? undefined : '#' + (index + 1);
}

export function parseRecords<T>(schema: import('zod').z.ZodType<T>, value: unknown): T {
    const result = schema.safeParse(value);
    if (result.success) return result.data;
    const [field, index] = result.error.issues[0]?.path ?? [];
    if (typeof field === 'string' && typeof index === 'number') {
        const row = (value as Record<string, { id?: unknown; memoryId?: unknown }[]>)[field]?.[index];
        throw new MemoryError(400, 'invalid_memory_input', undefined, recordId(row?.id ?? row?.memoryId, index));
    }
    throw result.error;
}

export function checkSharedWrite(space: string, ...values: unknown[]) {
    checkSharedRecord(space, undefined, ...values);
}

export function checkSharedRecord(space: string, id: string | undefined, ...values: unknown[]) {
    if (space !== 'shared-all' && !space.startsWith('dept:')) return;
    const result = sanitizeMemory(values.flat().join('\n'));
    if (result.blocked) throw new MemoryError(422, 'memory_privacy_blocked', result.reasons, id);
}
