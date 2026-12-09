import nacl from 'tweetnacl';

export interface SettingsWipeDetectionResult {
    blocked: boolean;
    reason: string;
    summary: {
        prevRenames: number;
        nextRenames: number;
        prevAvatars: number;
        nextAvatars: number;
        prevOrders: number;
        nextOrders: number;
        prevLang: string | null;
        nextLang: string | null;
        resetFlagCount: number;
    };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function countNonNullValues(value: unknown): number {
    if (!isPlainRecord(value)) return 0;
    let count = 0;
    for (const v of Object.values(value)) {
        if (v !== null && v !== undefined && v !== '') count++;
    }
    return count;
}

function countNonEmptyArrayValues(value: unknown): number {
    if (!isPlainRecord(value)) return 0;
    let count = 0;
    for (const v of Object.values(value)) {
        if (Array.isArray(v) && v.length > 0) count++;
    }
    return count;
}

function normalizedLang(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Decrypt a tweetnacl secretbox settings blob using the account's 32-byte key.
 * Returns null if decryption or JSON parsing fails (never throws).
 */
export function decryptSettingsBlob(
    ciphertextB64: string | null | undefined,
    secretBytes: Buffer | null | undefined,
): Record<string, unknown> | null {
    if (!ciphertextB64 || !secretBytes || secretBytes.length !== 32) return null;
    try {
        const box = Buffer.from(ciphertextB64, 'base64');
        if (box.length <= nacl.secretbox.nonceLength) return null;
        const nonce = new Uint8Array(box.subarray(0, nacl.secretbox.nonceLength));
        const ciphertext = new Uint8Array(box.subarray(nacl.secretbox.nonceLength));
        const plaintext = nacl.secretbox.open(ciphertext, nonce, new Uint8Array(secretBytes));
        if (!plaintext) return null;
        const parsed = JSON.parse(Buffer.from(plaintext).toString('utf8'));
        return isPlainRecord(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

const NON_DEFAULT_PREF_CHECKS: Array<[string, (val: unknown) => boolean, (val: unknown) => boolean]> = [
    ['experiments', (v) => v === true, (v) => v === false || v === undefined],
    ['chatWideMode', (v) => v === true, (v) => v === false || v === undefined],
    ['fileDiffsSidebar', (v) => v === true, (v) => v === false || v === undefined],
    ['sessionListGrouping', (v) => v === 'project', (v) => v === 'flat' || v === undefined],
    ['usageLimitShowRemaining', (v) => v === true, (v) => v === false || v === undefined],
    ['alwaysShowContextSize', (v) => v === true, (v) => v === false || v === undefined],
    ['viewInline', (v) => v === true, (v) => v === false || v === undefined],
    ['showLineNumbersInToolViews', (v) => v === true, (v) => v === false || v === undefined],
    ['analyticsOptOut', (v) => v === true, (v) => v === false || v === undefined],
];

/**
 * Detects catastrophic schema-fallback wipes where a stale client fails
 * full-object Zod parsing and overwrites the account's settings with defaults
 * (simultaneously wiping custom session renames, language, avatars, order, and flags).
 */
export function detectCatastrophicSettingsWipe(
    prev: Record<string, unknown>,
    next: Record<string, unknown>,
): SettingsWipeDetectionResult {
    const prevRenames = countNonNullValues(prev.sessionNameOverrides);
    const nextRenames = countNonNullValues(next.sessionNameOverrides);
    const prevAvatars = countNonNullValues(prev.projectAvatarOverrides);
    const nextAvatars = countNonNullValues(next.projectAvatarOverrides);
    const prevOrders = countNonEmptyArrayValues(prev.sessionProjectOrder);
    const nextOrders = countNonEmptyArrayValues(next.sessionProjectOrder);
    const prevLang = normalizedLang(prev.preferredLanguage);
    const nextLang = normalizedLang(next.preferredLanguage);

    let resetFlagCount = 0;
    for (const [key, wasCustom, isDefault] of NON_DEFAULT_PREF_CHECKS) {
        if (wasCustom(prev[key]) && isDefault(next[key])) {
            resetFlagCount++;
        }
    }

    const wipedRenames = prevRenames >= 2 && nextRenames === 0;
    const wipedAvatars = prevAvatars >= 1 && nextAvatars === 0;
    const wipedOrders = prevOrders >= 1 && nextOrders === 0;
    const wipedLang = prevLang !== null && nextLang === null;

    const wipedDomains = [wipedRenames, wipedAvatars, wipedOrders, wipedLang].filter(Boolean).length;
    const summary = {
        prevRenames,
        nextRenames,
        prevAvatars,
        nextAvatars,
        prevOrders,
        nextOrders,
        prevLang,
        nextLang,
        resetFlagCount,
    };

    if (prevRenames >= 5 && nextRenames === 0) {
        return { blocked: true, reason: 'mass-session-renames-wiped', summary };
    }
    if (wipedRenames && (wipedLang || wipedAvatars || wipedOrders || resetFlagCount >= 2)) {
        return { blocked: true, reason: 'multi-domain-settings-wipe', summary };
    }
    if (wipedDomains >= 2 && resetFlagCount >= 2) {
        return { blocked: true, reason: 'schema-fallback-defaults-overwrite', summary };
    }

    return { blocked: false, reason: 'ok', summary };
}
