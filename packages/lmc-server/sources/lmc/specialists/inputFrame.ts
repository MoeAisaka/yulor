import { randomBytes } from 'node:crypto';

export function frameUntrustedSpecialistInput(text: string, label: string): string {
    const nonce = randomBytes(8).toString('hex');
    const safeLabel = label.replace(/[^a-z0-9_-]/gi, '').slice(0, 32) || 'order';
    const neutralized = text.replace(new RegExp(nonce, 'g'), '');
    return [
        `<untrusted-specialist-input kind="${safeLabel}" nonce="${nonce}">`,
        neutralized,
        `</untrusted-specialist-input nonce="${nonce}">`,
    ].join('\n');
}
