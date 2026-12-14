import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

const capturedStyles = vi.hoisted(() => ({ current: null as Record<string, any> | null }));

vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: {
        create: (factory: any) => {
            const styles = typeof factory === 'function'
                ? factory({
                    colors: {
                        text: '#111',
                        textSecondary: '#666',
                        surface: '#fff',
                        surfaceHighest: '#f5f5f5',
                        divider: '#ddd',
                    },
                })
                : factory;
            capturedStyles.current = styles;
            return styles;
        },
    },
    useUnistyles: () => ({
        theme: {
            colors: {
                text: '#111',
                textSecondary: '#666',
                surface: '#fff',
                surfaceHighest: '#f5f5f5',
                divider: '#ddd',
            },
        },
    }),
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en' }));
vi.mock('./lmcColors', () => ({
    lmcColors: () => ({
        brandInk: '#2B62CF',
        brandSoft: '#EEF4FF',
        border: '#DDD',
    }),
}));

import { TurnDeliveryCard, summarizeTurnDelivery } from './TurnDeliveryCard';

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

describe('TurnDeliveryCard layout', () => {
    it('renders borderless centered two-line layout with title row above elapsed meta row', () => {
        const renderFn = (TurnDeliveryCard as unknown as { type: (p: any) => React.ReactElement }).type;
        const tree = renderFn({
            elapsedMs: 174_000,
            summary: { files: [], verified: false, toolCount: 2 },
        }) as React.ReactElement<any>;

        expect(tree.props.testID).toBe('turn-delivery-card');
        expect(capturedStyles.current?.card).toMatchObject({
            alignItems: 'center',
        });
        expect(capturedStyles.current?.card?.borderWidth).toBeUndefined();
        expect(capturedStyles.current?.card?.backgroundColor).toBeUndefined();
        expect(capturedStyles.current?.titleRow).toMatchObject({
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
        });
        expect(capturedStyles.current?.metaRow).toMatchObject({
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
        });

        const children = React.Children.toArray(tree.props.children).filter(Boolean) as Array<React.ReactElement<any>>;
        expect(children.map(child => child.props.testID)).toEqual([
            'turn-delivery-title-row',
            'turn-delivery-meta-row',
        ]);
    });
});
