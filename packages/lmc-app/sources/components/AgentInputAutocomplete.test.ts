import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web', select: (map: any) => map.web ?? map.default }, ScrollView: 'ScrollView', View: 'View' }));
vi.mock('react-native-unistyles', () => ({ StyleSheet: { create: () => ({}), hairlineWidth: 1 }, useUnistyles: () => ({ theme: {} }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('./StyledText', () => ({ Text: 'Text' }));
vi.mock('./MobileGlass', () => ({ MobileGlassSurface: 'Glass' }));
vi.mock('./AnimatedOverlay', () => ({ AnimatedPopup: 'Popup', LocalBlurHalo: 'Halo' }));
vi.mock('./lmc/elevation', () => ({ lmcPopoverRowSelected: () => '', lmcPopoverSurface: () => ({}) }));

import { rowBounds, sectionHeadersOf } from './AgentInputAutocomplete';

describe('grouped menu geometry', () => {
    it('counts headers above a row, and shows a section name with its first row', () => {
        const headers = sectionHeadersOf(['Recent', 'Recent', 'Popular']);
        expect(headers).toEqual(['Recent', null, 'Popular']);
        expect(rowBounds(0, 48, headers)).toEqual({ top: 6, bottom: 82 });
        expect(rowBounds(1, 48, headers)).toEqual({ top: 82, bottom: 130 });
        expect(rowBounds(2, 48, headers)).toEqual({ top: 130, bottom: 206 });
        expect(rowBounds(2, 48, sectionHeadersOf([]))).toEqual({ top: 102, bottom: 150 });
    });
});
