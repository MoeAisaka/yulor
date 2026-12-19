import { describe, expect, it } from 'vitest';
import { getFileLanguage } from './codeLanguage';

describe('getFileLanguage', () => {
    it.each([
        ['src/a.tsx', 'typescript'], ['App.vue', 'html'], ['schema.prisma', 'graphql'], ['main.tf', 'hcl'], ['Cargo.lock', 'toml'], ['yarn.lock', 'yaml'],
        ['deploy/Dockerfile', 'docker'], ['C:\\repo\\.env.local', 'bash'], ['.env', 'bash'], ['app.properties', 'ini'], ['a.srt', 'subtitles'], ['fix.patch', 'diff'],
        ['notes.txt', null], ['constructor', null], ['a.unknown', null],
    ])('%s -> %s', (path, language) => {
        expect(getFileLanguage(path)).toBe(language);
    });
});
