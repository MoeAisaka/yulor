import * as React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ View: 'View', Platform: { OS: 'web' } }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { text: '#111', textSecondary: '#666' } } }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'zh-Hans' }));
vi.mock('./SessionStatusRing', () => ({ SessionStatusRing: 'SessionStatusRing' }));

import { addMcpSyncWaiter } from '@/sync/autoMcpReloadState';
import { McpSyncStatusRow } from './McpSyncStatusRow';

describe('McpSyncStatusRow', () => {
    it('is there only while a message of this session waits, and takes it back on request', () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const onCancel = vi.fn();
        let tree: any;
        act(() => { tree = create(React.createElement(McpSyncStatusRow, { sessionId: 's', onCancel })); });
        expect(tree.toJSON()).toBeNull();
        let release!: () => void, other!: () => void;
        act(() => { other = addMcpSyncWaiter('another'); });
        expect(tree.toJSON()).toBeNull();
        act(() => { release = addMcpSyncWaiter('s'); });
        expect(tree.root.findAllByType('Text')[0].props.children).toBe('正在同步最新工具配置…');
        tree.root.findByProps({ testID: 'mcp-sync-cancel' }).props.onPress();
        expect(onCancel).toHaveBeenCalledTimes(1);
        act(() => { release(); release(); other(); });
        expect(tree.toJSON()).toBeNull();
        act(() => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('covers the one place the composer sends from, with an id fixed before the wait', () => {
        const view = readFileSync(resolve(__dirname, '../../-session/SessionView.tsx'), 'utf8');
        expect(view.match(/sync\.sendMessage\(/g)).toHaveLength(1);
        expect(view.match(/sendAfterMcpSync\(/g)).toHaveLength(1);
        expect(view.indexOf('const clientMessageId = randomUUID();')).toBeLessThan(view.indexOf('sendAfterMcpSync(sendSessionId'));
        expect(readFileSync(resolve(__dirname, '../../sync/sync.ts'), 'utf8')).toContain('const localId = options?.clientMessageId ?? randomUUID();');
    });
});
