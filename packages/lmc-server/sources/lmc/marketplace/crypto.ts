import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { SAFE_SECRET_KEY_RE } from './types';

const SECRET_PLACEHOLDER_RE = /\$\{secret:([A-Z][A-Z0-9_]{1,63}(?:\.[A-Za-z][A-Za-z0-9_]{0,31})?)\}/g;

/** Protected process environment variables that managed secret env injection may never override. */
export const PROTECTED_ENV_KEYS = new Set([
    'HOME',
    'USERPROFILE',
    'PATH',
    'PATHEXT',
    'COMSPEC',
    'SHELL',
    'TERM',
    'PWD',
    'TMPDIR',
    'TEMP',
    'TMP',
    'CLAUDE_CONFIG_DIR',
    'CODEX_HOME',
    'LMC_HOME_DIR',
    'LMC_SESSION_RUNTIME_FILE',
    'LMC_MASTER_KEY',
    'LMC_ISOLATED_BROWSER_URL',
    'LMC_ISOLATED_BROWSER_PROFILE_DIR',
    'LMC_ISOLATED_BROWSER_DOWNLOADS_DIR',
    'NMEM_API_URL',
    'NMEM_API_KEY',
    'NMEM_SPACE',
    'NMEM_AGENT_ID',
    'NMEM_HOST_AGENT_ID',
    'NODE_OPTIONS',
    'NODE_EXTRA_CA_CERTS',
    'LD_PRELOAD',
    'LD_LIBRARY_PATH',
    'DYLD_INSERT_LIBRARIES',
    'DYLD_LIBRARY_PATH',
    'DYLD_FRAMEWORK_PATH',
    'PYTHONPATH',
    'PYTHONSTARTUP',
    'RUBYOPT',
    'PERL5OPT',
    'BASH_ENV',
    'ENV',
    'ZDOTDIR',
    'IFS',
    'GIT_SSH_COMMAND',
    'GIT_EXEC_PATH',
    'GIT_EXTERNAL_DIFF',
    'GIT_PAGER',
    'SSLKEYLOGFILE',
]);

export function isProtectedEnvKey(key: string): boolean {
    const upper = String(key || '').trim().toUpperCase();
    return !upper || PROTECTED_ENV_KEYS.has(upper);
}

function deriveMarketplaceKey(): Buffer {
    const raw = process.env.LMC_MASTER_KEY;
    if (!raw || !/^[a-f0-9]{64}$/i.test(raw)) {
        throw new Error('LMC_MASTER_KEY must contain 32 random bytes encoded as hex');
    }
    const master = Buffer.from(raw, 'hex');
    try {
        return Buffer.from(
            hkdfSync('sha256', master, Buffer.alloc(0), Buffer.from('lmc-marketplace-secrets-v1'), 32),
        );
    } finally {
        master.fill(0);
    }
}

export function sealMarketplaceSecret(plaintext: string, aadContext: string): string {
    const key = deriveMarketplaceKey();
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from(aadContext, 'utf8'));
    const input = Buffer.from(plaintext, 'utf8');
    try {
        const encrypted = Buffer.concat([
            Buffer.from([1]),
            nonce,
            cipher.update(input),
            cipher.final(),
            cipher.getAuthTag(),
        ]);
        return encrypted.toString('base64');
    } finally {
        key.fill(0);
        input.fill(0);
    }
}

export function openMarketplaceSecret(sealed: string, aadContext: string): string {
    const raw = Buffer.from(sealed, 'base64');
    if (raw.length < 30 || raw[0] !== 1) {
        throw new Error('Invalid sealed marketplace secret');
    }
    const key = deriveMarketplaceKey();
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(1, 13));
    decipher.setAAD(Buffer.from(aadContext, 'utf8'));
    decipher.setAuthTag(raw.subarray(-16));
    const plaintext = Buffer.concat([decipher.update(raw.subarray(13, -16)), decipher.final()]);
    try {
        return plaintext.toString('utf8');
    } finally {
        key.fill(0);
        plaintext.fill(0);
    }
}

export function isValidSecretKey(key: string): boolean {
    return SAFE_SECRET_KEY_RE.test(key) && !PROTECTED_ENV_KEYS.has(key);
}

export function interpolateSecretTemplates(
    raw: string,
    secretLookup: ReadonlyMap<string, string>,
): { value: string; usedManagedSecret: boolean; missingSecrets: string[] } {
    let usedManagedSecret = false;
    const missing = new Set<string>();
    const value = raw.replace(SECRET_PLACEHOLDER_RE, (full, keyName: string) => {
        if (secretLookup.has(keyName)) {
            usedManagedSecret = true;
            return secretLookup.get(keyName)!;
        }
        missing.add(keyName);
        return full;
    });
    return { value, usedManagedSecret, missingSecrets: [...missing] };
}
