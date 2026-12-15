import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ View: 'View', TextInput: 'TextInput', Platform: { OS: 'web' }, ActivityIndicator: 'ActivityIndicator' }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { text: '#111', textSecondary: '#666', surface: '#fff' } } }) }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/text', () => ({ t: (k: string) => k }));
vi.mock('./settingsPrimitives', () => ({
    SettingsButton: ({ label, onPress, testID, disabled }: any) => React.createElement('Button', { testID, onPress, disabled }, label),
    useSettingsTokens: () => ({ tones: { danger: { fg: 'red', border: 'red' } }, borderStrong: '#ccc', inputBg: '#fff' }),
}));

import { UsernameEditor, isValidUsername } from './UsernameEditor';

describe('isValidUsername', () => {
    it('accepts any-language names of 2..64 NFC characters with single spaces, and rejects spoofing/edge punctuation', () => {
        for (const ok of ['bo', '张三', '田中 太郎', 'Åsa_Lind.2', 'Zoë-Mäkelä', 'A\u0301lex', 'a'.repeat(64)]) expect(isValidUsername(ok), ok).toBe(true);
        for (const bad of ['', 'a', ' a ', 'e\u0301', 'a  b', 'a..b', 'a .b', '.lead', 'trail.', 'trail_', 'trail-', 'admin\u3164', 'ad\u034Fmin', 'a'.repeat(65), 'bad/name', 'emoji😀', 'tab\tname', '@x']) expect(isValidUsername(bad), bad).toBe(false);
    });
});

describe('UsernameEditor', () => {
    const mount = async (onSave: (u: string) => Promise<unknown>) => {
        let tree: any;
        await act(async () => { tree = create(React.createElement(UsernameEditor, { value: 'old', language: 'en', onSave, testIDPrefix: 'u' })); });
        return tree;
    };
    const open = async (tree: any) => { await act(async () => { tree.root.findByProps({ testID: 'u-edit' }).props.onPress(); }); };
    const type = async (tree: any, text: string) => { await act(async () => { tree.root.findByProps({ testID: 'u-input' }).props.onChangeText(text); }); };
    const save = async (tree: any) => { await act(async () => { tree.root.findByProps({ testID: 'u-save' }).props.onPress(); await Promise.resolve(); }); };

    it('validates inline before calling the server', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const onSave = vi.fn().mockResolvedValue({});
        const tree = await mount(onSave);
        await open(tree); await type(tree, 'x'); await save(tree);
        expect(onSave).not.toHaveBeenCalled();
        expect(tree.root.findByProps({ testID: 'u-error' }).children.join('')).toContain('2 to 64');
        await act(async () => tree.unmount());
    });

    it('shows the server error (for example 409 taken) and keeps the editor open; success closes it', async () => {
        const onSave = vi.fn().mockRejectedValueOnce(new Error('该用户名已被占用')).mockResolvedValueOnce({});
        const tree = await mount(onSave);
        await open(tree); await type(tree, '田中 太郎'); await save(tree);
        expect(onSave).toHaveBeenCalledWith('田中 太郎');
        expect(tree.root.findByProps({ testID: 'u-error' }).children.join('')).toBe('该用户名已被占用');
        expect(tree.root.findAllByProps({ testID: 'u-editor' })).toHaveLength(1);
        await save(tree);
        expect(onSave).toHaveBeenCalledTimes(2);
        expect(tree.root.findAllByProps({ testID: 'u-editor' })).toHaveLength(0);
        await act(async () => tree.unmount());
    });
});
