import { expect, it, vi } from 'vitest';
const { setAnchor, measure } = vi.hoisted(() => ({ setAnchor: vi.fn(), measure: vi.fn((cb: any) => cb(320, 8, 44, 44)) }));
vi.mock('react', async (original) => ({ ...await original<typeof import('react')>(), useState: () => [null, setAnchor], useRef: () => ({ current: { measureInWindow: measure } }) }));
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, Pressable: 'button', View: 'div' }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { colors: { text: '#000', surface: '#fff', radio: { active: '#0060F0' } } } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('@/text', () => ({ t: () => '会话菜单' }));
vi.mock('./SessionActionsPopover', () => ({ SessionActionsPopover: () => null }));
vi.mock('./lmc/MobileHeaderToolbox', () => ({ HANDOFF_AMBER: '#D97706' }));
import { SessionHeaderActions } from './SessionHeaderActions';
import { SessionActionsPopover } from './SessionActionsPopover';

const toolboxItems = [{ id: 'search', icon: 'search-outline', label: 'Search', status: 'idle', testID: 'mobile-toolbox-item-search', onPress: vi.fn() }] as any;

it('opens the shared session actions popover at the header button and closes it', () => {
    const [button, menu] = SessionHeaderActions({ sessionId: 's' }).props.children;
    expect(button.props.accessibilityLabel).toBe('会话菜单');
    expect(button.props.style.width).toBe(44);
    expect(button.props.dataSet).toEqual({ lmcTourAnchor: 'session-actions' });
    button.props.onPress();
    expect(setAnchor).toHaveBeenCalledWith({ type: 'rect', x: 320, y: 8, width: 44, height: 44 });
    expect(menu.type).toBe(SessionActionsPopover);
    expect(menu.props.sessionId).toBe('s');
    menu.props.onClose(); expect(setAnchor).toHaveBeenLastCalledWith(null);
});

it('renders a 36x36 compact button and forwards toolbox items to the popover', () => {
    const [button, menu] = SessionHeaderActions({ sessionId: 's', compact: true, toolboxItems }).props.children;
    expect(button.props.style.width).toBe(36);
    expect(button.props.style.height).toBe(36);
    expect(button.props.dataSet).toEqual({ lmcTourAnchor: 'session-actions' });
    expect(menu.props.toolboxItems).toBe(toolboxItems);
});

it('shows the corner status dot only for active or handoff tones', () => {
    const dotOf = (tone: any) => SessionHeaderActions({ sessionId: 's', compact: true, toolboxItems, toolboxDotTone: tone })
        .props.children[0].props.children[1];
    expect(dotOf(undefined)).toBeFalsy();
    expect(dotOf('none')).toBeFalsy();
    const active = dotOf('active');
    expect(active.props.testID).toBe('session-mobile-toolbox-dot');
    expect(active.props.style.backgroundColor).toBe('#0060F0');
    expect(dotOf('handoff').props.style.backgroundColor).toBe('#D97706');
});
