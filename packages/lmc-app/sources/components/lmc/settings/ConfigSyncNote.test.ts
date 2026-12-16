import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ View: 'View', Platform: { OS: 'web' } }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { colors: {} } }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('../YulorIcon', () => ({ YulorIcon: 'YulorIcon' }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'zh-Hans' }));

import { MCP_SYNC_COPY } from '@/utils/lmc/mcpSyncCopy';
import { resolveConfigSyncState } from './ConfigSyncNote';

const session = (appliedMcpRevision?: string, extra: object = {}) => ({ active: true, metadata: { appliedMcpRevision, marketplaceSummary: { revision: 3 } }, ...extra });

describe('resolveConfigSyncState', () => {
    it('says tools sync before the next message, with a shortcut', () => {
        expect(resolveConfigSyncState({ session: session('m1'), localChange: null, revision: 5, mcpRevision: 'm2' }))
            .toEqual({ text: '工具配置已更新，下一条消息前自动同步', canSyncNow: true });
    });

    it('asks for nothing after any other change', () => {
        expect(resolveConfigSyncState({ session: session('m2'), localChange: 'other', revision: 5, mcpRevision: 'm2' }))
            .toEqual({ text: '已保存，下一轮对话自动生效', canSyncNow: false });
        // Behind on the overall revision only: it takes care of itself.
        expect(resolveConfigSyncState({ session: session('m2'), localChange: null, revision: 5, mcpRevision: 'm2' })).toBeNull();
    });

    it('never promises an automatic sync the running agent or server cannot do', () => {
        for (const [applied, mcpRevision] of [[undefined, 'm2'], ['m1', null]] as const) {
            expect(resolveConfigSyncState({ session: session(applied), localChange: null, revision: 5, mcpRevision })).toEqual({ text: '已保存，当前会话的 Agent 需同步一次', canSyncNow: true });
            expect(resolveConfigSyncState({ session: session(applied), localChange: null, revision: 3, mcpRevision })).toBeNull();
        }
    });

    it('offers no sync for a session that is not the reader\'s own, or not running', () => {
        for (const other of [null, session('m1', { shared: true }), session('m1', { active: false })]) {
            expect(resolveConfigSyncState({ session: other, localChange: null, revision: 5, mcpRevision: 'm2' })).toBeNull();
            expect(resolveConfigSyncState({ session: other, localChange: 'tools', revision: 5, mcpRevision: 'm2' })).toMatchObject({ canSyncNow: false });
        }
    });

    it('has every line in every language, and no CJK outside CJK locales', () => {
        for (const [language, copy] of Object.entries(MCP_SYNC_COPY)) {
            const lines = Object.values(copy).map((value) => typeof value === 'function' ? value('x') : value);
            expect(lines.every((line) => line.trim().length > 0), language).toBe(true);
            if (!/^(zh|ja)/.test(language)) expect(lines.join(''), language).not.toMatch(/[\u3000-\u9fff\uff00-\uffef]/);
        }
    });
});
