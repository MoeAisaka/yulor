import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ back: vi.fn(), replace: vi.fn(), canGoBack: true, beneath: 'index' as string | null }));
vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', View: 'View' }));
vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
vi.mock('expo-router', () => ({
    useRouter: () => ({ back: state.back, replace: state.replace, canGoBack: () => state.canGoBack, setParams: vi.fn() }),
    useNavigation: () => ({ getState: () => { const routes = [...(state.beneath ? [{ name: state.beneath }] : []), { name: 'resources/[id]' }]; return { index: routes.length - 1, routes }; } }),
}));
vi.mock('@/sync/apiNativeHub', () => ({ fetchHubResource: async () => {}, loadHubLibrary: async () => {}, findHubResource: () => ({ id: 'r1' }), useNativeHubStore: () => ({ library: { resources: [] } }) }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('../../briefings/ExecutiveLounge', () => ({ Notice: 'Notice' }));
vi.mock('../../briefings/loungeTheme', () => ({ isWeb: true, useLoungePalette: () => ({}), useLoungeSerifFont: () => {} }));
vi.mock('../../briefings/LoungeQuickAskOverlay', () => ({ LoungeQuickAskOverlay: 'Overlay' }));
vi.mock('../../briefings/loungeMotion', () => ({ installLoungeStyle: () => {} }));
vi.mock('../../briefings/useExecutiveAsk', () => ({ useExecutiveAsk: () => ({ ask: vi.fn() }) }));
vi.mock('./hubActions', () => ({ useHubAsk: () => ({ busy: null, askAbout: vi.fn() }) }));
vi.mock('./hubModel', () => ({ EVERYTHING: {}, filterHubResources: () => [], hubDays: () => [] }));
vi.mock('./hubDialogs', () => ({ openHubEditor: vi.fn() }));
vi.mock('./HubInspector', () => ({ HubDetailsSheet: 'HubDetailsSheet' }));
vi.mock('./HubReader', () => ({ HubReader: 'HubReader' }));

import { HubEntryPage } from './HubEntryPage';

describe('closing an entry', () => {
    beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.clearAllMocks(); });
    it.each([
        ['a list', 'resources/index', true, 'back'],
        ['the landing page of a direct link', 'index', true, 'replace'],
        ['nothing', null, false, 'replace'],
    ] as const)('with %s beneath it', async (_name, beneath, canGoBack, way) => {
        Object.assign(state, { beneath, canGoBack });
        let tree: any;
        await act(async () => { tree = create(React.createElement(HubEntryPage, { id: 'r1' })); });
        tree.root.findByType('HubReader').props.onClose();
        expect(state.back).toHaveBeenCalledTimes(way === 'back' ? 1 : 0);
        expect(state.replace.mock.calls).toEqual(way === 'back' ? [] : [['/resources']]);
        await act(async () => tree.unmount());
    });
});
