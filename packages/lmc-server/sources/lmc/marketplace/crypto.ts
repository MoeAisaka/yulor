import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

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
