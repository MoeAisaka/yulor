import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({ StyleSheet: { create: () => ({}) }, useUnistyles: () => ({ theme: {} }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en' }));
vi.mock('./lmcColors', () => ({ lmcColors: () => ({}) }));

import { summarizeTurnDelivery } from './TurnDeliveryCard';

describe('summarizeTurnDelivery', () => {
    it('collects created and modified files, keeping a new file marked as new', () => {
        const summary = summarizeTurnDelivery([
            { name: 'Write', state: 'completed', input: { file_path: '/a/new.ts' } },
            { name: 'Edit', state: 'completed', input: { file_path: '/a/new.ts' } },
            { name: 'Edit', state: 'completed', input: { file_path: '/a/old.ts' } },
            { name: 'Edit', state: 'error', input: { file_path: '/a/failed.ts' } },
            { name: 'apply_patch', state: 'completed', input: { changes: { '/a/p.ts': { type: 'update' }, '/a/q.ts': { add: {} } } } },
        ]);
        expect(summary.files).toEqual([
            { path: '/a/new.ts', change: 'created' },
            { path: '/a/old.ts', change: 'modified' },
            { path: '/a/p.ts', change: 'modified' },
            { path: '/a/q.ts', change: 'created' },
        ]);
        expect(summary.verified).toBe(false);
        expect(summary.toolCount).toBe(5);
    });

    it('flags verification when tests, type checks or browser checks ran', () => {
        expect(summarizeTurnDelivery([{ name: 'Bash', state: 'completed', input: { command: 'cd app && npx vitest run' } }]).verified).toBe(true);
        expect(summarizeTurnDelivery([{ name: 'Bash', state: 'completed', input: { command: ['pnpm', 'typecheck'] } }]).verified).toBe(true);
        expect(summarizeTurnDelivery([{ name: 'mcp__playwright__browser_navigate', state: 'completed', input: {} }]).verified).toBe(true);
        expect(summarizeTurnDelivery([{ name: 'Bash', state: 'completed', input: { command: 'ls -la' } }]).verified).toBe(false);
        expect(summarizeTurnDelivery([{ name: 'Bash', state: 'error', input: { command: 'pnpm test' } }]).verified).toBe(false);
    });
});
