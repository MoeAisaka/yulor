import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', () => ({ View: 'View', TextInput: 'TextInput' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { dark: false, colors: new Proxy({}, { get: () => '#888' }) } }),
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('../settings/settingsPrimitives', () => ({
    SettingsButton: 'SettingsButton',
    useSettingsTokens: () => ({
        divider: '#ddd', border: '#ddd', borderStrong: '#999', inputBg: '#fff', cardElevatedBg: '#fff',
        radius: { control: 8 },
        tones: { danger: { fg: '#d00', border: '#f99' } },
    }),
}));

import { ClusterMachineTagsRow } from './ClusterMachineTagsRow';

const find = (tree: any, testID: string) =>
    tree.root.findAll((n: any) => n.props?.testID === testID && typeof n.type === 'string');

async function mount(props: { tags?: string[]; onChange?: (next: string[]) => Promise<boolean>; saving?: boolean } = {}) {
    const onChange = props.onChange ?? vi.fn().mockResolvedValue(true);
    let tree: any;
    await act(async () => {
        tree = create(React.createElement(ClusterMachineTagsRow, {
            machineId: 'm1', tags: props.tags ?? [], saving: props.saving ?? false, zh: false, onChange,
        }));
    });
    return { tree, onChange: onChange as ReturnType<typeof vi.fn> };
}
const typeText = (tree: any, text: string) => act(async () => { find(tree, 'cluster-tag-input-m1')[0].props.onChangeText(text); });
const add = (tree: any) => act(async () => { await find(tree, 'cluster-tag-add-m1')[0].props.onPress(); });

describe('ClusterMachineTagsRow', () => {
    it('renders current tags as removable chips and removes one', async () => {
        const { tree, onChange } = await mount({ tags: ['intranet-db', 'gpu'] });
        expect(find(tree, 'cluster-tag-chip-m1-intranet-db')).toHaveLength(1);
        expect(find(tree, 'cluster-tag-chip-m1-gpu')).toHaveLength(1);
        expect(find(tree, 'cluster-tag-input-m1')[0].props.placeholder).toBe('intranet-db / gpu');
        await act(async () => { await find(tree, 'cluster-tag-chip-m1-gpu')[0].props.onPress(); });
        expect(onChange).toHaveBeenCalledWith(['intranet-db']);
        await act(async () => tree.unmount());
    });

    it('normalizes to lowercase, appends, saves the full list, and clears the input', async () => {
        const { tree, onChange } = await mount({ tags: ['gpu'] });
        await typeText(tree, '  Intranet-DB ');
        await add(tree);
        expect(onChange).toHaveBeenCalledWith(['gpu', 'intranet-db']);
        expect(find(tree, 'cluster-tag-input-m1')[0].props.value).toBe('');
        expect(find(tree, 'cluster-tag-error-m1')).toHaveLength(0);
        await act(async () => tree.unmount());
    });

    it('rejects invalid and duplicate tags without calling the API', async () => {
        const { tree, onChange } = await mount({ tags: ['gpu'] });
        await typeText(tree, 'bad!tag');
        await add(tree);
        expect(find(tree, 'cluster-tag-error-m1')).toHaveLength(1);
        await typeText(tree, 'GPU');
        expect(find(tree, 'cluster-tag-error-m1')).toHaveLength(0);
        await add(tree);
        expect(JSON.stringify(find(tree, 'cluster-tag-error-m1')[0].props.children)).toContain('already exists');
        expect(onChange).not.toHaveBeenCalled();
        await act(async () => tree.unmount());
    });

    it('enforces the 12-tag cap', async () => {
        const full = Array.from({ length: 12 }, (_, i) => `t${i}`);
        const { tree, onChange } = await mount({ tags: full });
        expect(find(tree, 'cluster-tag-input-m1')[0].props.editable).toBe(false);
        expect(find(tree, 'cluster-tag-add-m1')[0].props.disabled).toBe(true);
        await act(async () => tree.unmount());

        const near = await mount({ tags: full.slice(0, 11), onChange });
        await typeText(near.tree, 'one two');
        await add(near.tree);
        expect(onChange).not.toHaveBeenCalled();
        expect(JSON.stringify(find(near.tree, 'cluster-tag-error-m1')[0].props.children)).toContain('at most 12');
        await act(async () => near.tree.unmount());
    });

    it('keeps the typed text and shows nothing new when saving fails', async () => {
        const { tree, onChange } = await mount({ tags: ['gpu'], onChange: vi.fn().mockResolvedValue(false) });
        await typeText(tree, 'edge');
        await add(tree);
        expect(onChange).toHaveBeenCalledWith(['gpu', 'edge']);
        expect(find(tree, 'cluster-tag-input-m1')[0].props.value).toBe('edge');
        // Chips come from props only, so they are unchanged.
        expect(find(tree, 'cluster-tag-chip-m1-edge')).toHaveLength(0);
        expect(find(tree, 'cluster-tag-chip-m1-gpu')).toHaveLength(1);
        await act(async () => tree.unmount());
    });

    it('disables editing while a save is in flight', async () => {
        const { tree, onChange } = await mount({ tags: ['gpu'], saving: true });
        await typeText(tree, 'edge');
        expect(find(tree, 'cluster-tag-add-m1')[0].props.disabled).toBe(true);
        await add(tree);
        await act(async () => { await find(tree, 'cluster-tag-chip-m1-gpu')[0].props.onPress(); });
        expect(onChange).not.toHaveBeenCalled();
        await act(async () => tree.unmount());
    });
});
