import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { db } from '@/storage/db';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
let generatedToken: string | null = null;
let setupCompleted = false;

export function isLoopbackOrigin(origin: string): boolean {
    try {
        return LOOPBACK_HOSTS.has(new URL(origin).hostname.toLowerCase());
    } catch {
        return false;
    }
}

function configuredSetupToken(): string | null {
    const raw = process.env.LMC_SETUP_TOKEN?.trim();
    return raw && raw.length >= 8 ? raw : null;
}

export function getOrCreateSetupToken(origin: string): string | null {
    if (setupCompleted) return null;
    const fromEnv = configuredSetupToken();
    if (fromEnv) return fromEnv;
    if (isLoopbackOrigin(origin)) return null;
    if (!generatedToken) {
        generatedToken = randomBytes(16).toString('hex');
    }
    return generatedToken;
}

export function markFirstRunSetupCompleted(): void {
    setupCompleted = true;
    generatedToken = null;
}

export function resetFirstRunSetupStateForTest(): void {
    setupCompleted = false;
    generatedToken = null;
}

export function verifyFirstRunSetupToken(origin: string, provided: string | undefined): boolean {
    const expected = getOrCreateSetupToken(origin);
    if (!expected) return true;
    if (typeof provided !== 'string' || !provided.trim()) return false;
    const a = createHash('sha256').update(expected).digest();
    const b = createHash('sha256').update(provided.trim()).digest();
    return timingSafeEqual(a, b);
}

export async function getFirstRunSetupStatus(
    origin: string,
    countAccounts: () => Promise<number> = () => db.account.count(),
): Promise<{ needsSetup: boolean; tokenRequired: boolean }> {
    if (setupCompleted) {
        return { needsSetup: false, tokenRequired: false };
    }
    const count = await countAccounts();
    if (count > 0) {
        markFirstRunSetupCompleted();
        return { needsSetup: false, tokenRequired: false };
    }
    const token = getOrCreateSetupToken(origin);
    return { needsSetup: true, tokenRequired: Boolean(token) };
}

export async function logFirstRunSetupBannerIfNeeded(origin: string): Promise<void> {
    const status = await getFirstRunSetupStatus(origin);
    if (!status.needsSetup) return;
    const token = getOrCreateSetupToken(origin);
    const lines = [
        '============================================================',
        '  Yulor first-time setup is ready',
        `  Open in browser: ${origin}`,
    ];
    if (token) {
        lines.push(`  One-time setup token: ${token}`);
        lines.push(`  Direct setup link: ${origin}/?setup=${encodeURIComponent(token)}`);
    } else {
        lines.push('  Create your first admin account right in the browser.');
    }
    lines.push('============================================================');
    console.log('\n' + lines.join('\n') + '\n');
}
