import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    Linking: { openURL: vi.fn() },
    Platform: { OS: 'web' },
}));
vi.mock('./isTauri', () => ({
    isTauri: () => false,
}));

import { isSafeExternalUrl } from './openExternalUrl';
import { sanitizeMermaidSvg } from '../components/markdown/sanitizeMermaidSvg';

describe('isSafeExternalUrl', () => {
    it('allows standard http, https, and mailto URLs', () => {
        expect(isSafeExternalUrl('https://github.com/MoeAisaka/yulor')).toBe(true);
        expect(isSafeExternalUrl('http://localhost:3000/docs')).toBe(true);
        expect(isSafeExternalUrl('mailto:security@example.com')).toBe(true);
    });

    it('rejects javascript, file, data, vbscript, and custom OS protocol handlers', () => {
        expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false);
        expect(isSafeExternalUrl('  JAVASCRIPT:void(0)')).toBe(false);
        expect(isSafeExternalUrl('file:///etc/passwd')).toBe(false);
        expect(isSafeExternalUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
        expect(isSafeExternalUrl('vbscript:msgbox(1)')).toBe(false);
        expect(isSafeExternalUrl('smb://attacker.invalid/share/payload')).toBe(false);
        expect(isSafeExternalUrl('not-a-url')).toBe(false);
        expect(isSafeExternalUrl('')).toBe(false);
    });
});

describe('sanitizeMermaidSvg', () => {
    it('strips scripts, iframes, inline event handlers, and javascript/data hrefs while preserving valid SVG', () => {
        const dirty = [
            '<svg xmlns="http://www.w3.org/2000/svg">',
            '<script>alert(document.cookie)</script>',
            '<iframe src="https://evil.example"></iframe>',
            '<g onclick="fetch(\'https://evil.example\')"><a href="javascript:alert(1)"><text>Click</text></a></g>',
            '<a xlink:href="data:text/html;base64,PHNjcmlwdD4="><rect width="10" height="10" onload="alert(2)"/></a>',
            '<rect width="100" height="40" fill="#2563eb"/>',
            '</svg>',
        ].join('');

        const clean = sanitizeMermaidSvg(dirty);
        expect(clean).not.toContain('<script');
        expect(clean).not.toContain('<iframe');
        expect(clean).not.toContain('onclick');
        expect(clean).not.toContain('onload');
        expect(clean).not.toContain('javascript:');
        expect(clean).not.toContain('data:text/html');
        expect(clean).toContain('<rect width="100" height="40" fill="#2563eb"/>');
        expect(clean).toContain('<text>Click</text>');
    });
});
