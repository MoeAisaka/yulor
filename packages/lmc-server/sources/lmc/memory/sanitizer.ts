import { scrubSecretPatterns } from '../access/secretScrub';
import { MemoryError } from './types';

const rules: Record<string, RegExp> = {
    secret: /(?:\b(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{4,}|BEGIN (?:[A-Z]+ )*PRIVATE KEY|\bBearer\s+\S+|\beyJ[\w-]+\.[\w-]+\.[\w-]+)/i,
    local_path: /(?:\/(?:Users|home|Volumes|root|private|tmp)\/|(?<![a-z0-9])[a-z]:[\\/]|~\/|\.ssh[\\/])/i,
    privileged_command: /\b(?:ssh|scp|sudo|sshpass)\b/i,
    email: /[\w.+-]{1,128}@[\w.-]{1,255}\.[a-z]{2,63}\b/i,
    phone: /(?:^|[^\d])(?:\+?\d[\s()-]*){10,15}(?!\d)/,
    personal_id: /(?:^|\D)\d{17}[\dxX](?!\d)|\b\d{3}-\d{2}-\d{4}\b/,
    confidential: /exec[-_ ]?conf\b|高管机密|机密信息|\bconfidential\b|personal:[\w-]+:|family[-_ ]only|家庭私密/i,
};

export function sanitizeMemory(input: string) {
    const value = input.normalize('NFKC').replace(/\r\n?/g, '\n').replace(/[\u200b-\u200f\ufeff]/g, '');
    const reasons = Object.keys(rules).filter(key => rules[key].test(value));
    if (!reasons.includes('secret') && scrubSecretPatterns(value, value.length) !== value) reasons.push('secret');
    return { blocked: reasons.length > 0, reasons };
}

export function checkSharedWrite(space: string, ...values: unknown[]) {
    if (space !== 'shared-all' && !space.startsWith('dept:')) return;
    const result = sanitizeMemory(values.flat().join('\n'));
    if (result.blocked) throw new MemoryError(422, 'memory_privacy_blocked', result.reasons);
}
