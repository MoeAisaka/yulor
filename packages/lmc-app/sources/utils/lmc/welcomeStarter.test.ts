import { describe, it, expect } from 'vitest';
import { buildWelcomeStarters, hasProjectWorkspace, selectWelcomeStarterIds, shortWorkspaceLabel, welcomeEngineLabel } from './welcomeStarter';

describe('welcomeStarter', () => {
    it('detects real project folders', () => {
        expect(hasProjectWorkspace({ path: '/Users/a/repo', homeDir: '/Users/a' })).toBe(true);
        expect(hasProjectWorkspace({ path: '/Users/a/', homeDir: '/Users/a' })).toBe(false);
        expect(hasProjectWorkspace({ path: '' })).toBe(false);
        expect(hasProjectWorkspace({ path: 'C:' })).toBe(false);
    });

    it('picks four context-aware starters', () => {
        expect(selectWelcomeStarterIds({ path: '/srv/app' })).toEqual(['explore', 'plan', 'review', 'debug']);
        expect(selectWelcomeStarterIds({})).toEqual(['draft', 'research', 'plan', 'debug']);
        const starters = buildWelcomeStarters({ path: '/srv/app' }, 'zh-Hans');
        expect(starters).toHaveLength(4);
        expect(starters.every(s => s.title && s.prompt)).toBe(true);
        expect(buildWelcomeStarters({}, 'en')[0].title).toBe('Draft a document');
    });

    it('labels engines and shortens workspace paths', () => {
        expect(welcomeEngineLabel('codex')).toBe('Codex');
        expect(welcomeEngineLabel('agy')).toBe('Antigravity');
        expect(welcomeEngineLabel(null)).toBeNull();
        expect(shortWorkspaceLabel('/Users/a/work/yulor/app', '/Users/a')).toBe('yulor/app');
        expect(shortWorkspaceLabel('/Users/a/repo', '/Users/a')).toBe('~/repo');
        expect(shortWorkspaceLabel('')).toBeNull();
    });
});
