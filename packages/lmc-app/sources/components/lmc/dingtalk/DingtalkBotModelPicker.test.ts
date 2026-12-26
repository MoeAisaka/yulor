import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const language = vi.hoisted(() => ({ zh: true }));
vi.mock('react-native', () => ({ View: 'View', TextInput: 'TextInput', Platform: { OS: 'web', select: (map: any) => map.web ?? map.default } }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/components/lmc/settings/settingsPrimitives', () => ({
    useSettingsTokens: () => ({ border: '#ddd', cardElevatedBg: '#fff', radius: { control: 8 }, tones: { accent: { fg: '#00f', bg: '#eef' } }, theme: { colors: {} } }),
}));
vi.mock('./DingtalkField', () => ({ useFieldInputStyle: () => ({}) }));
vi.mock('@/sync/storage', () => ({ useAllMachines: () => [] }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'zh-Hans', isChineseLanguage: () => language.zh, t: (key: string) => key }));

import { botModelGroups, DingtalkBotModelPicker, isOtherEngineModel, type BotModelGroup } from './DingtalkBotModelPicker';

const groups = botModelGroups([]);

function render(props: { engine?: 'auto' | 'agy' | 'claude' | 'codex'; model?: string; groups?: BotModelGroup[] }) {
    const onChange = vi.fn();
    let tree: any;
    function Harness() {
        const [model, setModel] = React.useState(props.model ?? '');
        return React.createElement(DingtalkBotModelPicker, {
            engine: props.engine ?? 'auto', model, groups: props.groups ?? groups, testIDPrefix: 'bot',
            onChange: (next: string) => { onChange(next); setModel(next); },
        });
    }
    act(() => { tree = create(React.createElement(Harness)); });
    const find = (testID: string) => tree.root.findAll((n: any) => n.props?.testID === testID && typeof n.type === 'string');
    const press = (testID: string) => act(() => { find(testID)[0].props.onPress(); });
    const text = () => JSON.stringify(tree.toJSON());
    return { tree, find, press, text, onChange };
}

describe('DingtalkBotModelPicker', () => {
    it('names the built-in default and offers every engine while the engine is automatic', () => {
        const view = render({});
        expect(view.text()).toContain('自动默认 (Antigravity · Gemini 4 Neon)');
        for (const id of ['gemini-4-neon', 'gemini-helium', 'claude-sonnet-5-6', 'gpt-6-luna']) expect(view.find(`bot-model-option-${id}`), id).toHaveLength(1);
        expect(view.find('bot-model-auto')[0].props.accessibilityState.checked).toBe(true);
        expect(view.find('bot-model')).toHaveLength(0);
    });

    it('offers only the chosen engine, with its own default, and speaks English', () => {
        language.zh = false;
        const view = render({ engine: 'codex' });
        expect(view.text()).toContain('Automatic (Codex · GPT-6 Luna)');
        expect(view.find('bot-model-option-gemini-helium')).toHaveLength(0);
        expect(view.find('bot-model-option-claude-sonnet-5-6')).toHaveLength(0);
        language.zh = true;
    });

    it('picks a listed model and goes back to the default', () => {
        const view = render({});
        view.press('bot-model-option-gemini-4-neon');
        expect(view.onChange).toHaveBeenLastCalledWith('gemini-4-neon');
        expect(view.find('bot-model-option-gemini-4-neon')[0].props.accessibilityState.checked).toBe(true);
        view.press('bot-model-auto');
        expect(view.onChange).toHaveBeenLastCalledWith('');
    });

    it('takes a typed model ID, and shows a saved unlisted one in the field', () => {
        const saved = render({ model: 'my-own-model' });
        expect(saved.find('bot-model')[0].props.value).toBe('my-own-model');
        const view = render({});
        view.press('bot-model-custom');
        act(() => { view.find('bot-model')[0].props.onChangeText('other-model'); });
        expect(view.onChange).toHaveBeenLastCalledWith('other-model');
    });

    it('prefers a published catalog over the offline list', () => {
        const live = botModelGroups([{ metadata: { modelDiscovery: true, modelCatalogs: {
            codex: { runtimeVersion: '1.0.0', capturedAt: 1, models: [{ id: 'gpt-live', name: 'GPT Live' }] },
            agy: { capturedAt: 2, models: [{ id: 'gemini-live', name: 'Gemini Live' }] },
        } } } as any]);
        expect(live.find((group) => group.engine === 'codex')!.models.map((m) => m.id)).toEqual(['gpt-live']);
        expect(live.find((group) => group.engine === 'agy')!.models.map((m) => m.id)).toEqual(['gemini-live']);
        expect(live.find((group) => group.engine === 'claude')!.models.length).toBeGreaterThan(1);
    });

    it('knows when a model belongs to a different engine than the one picked', () => {
        expect(isOtherEngineModel(groups, 'claude', 'gpt-6-luna')).toBe(true);
        expect(isOtherEngineModel(groups, 'codex', 'gpt-6-luna')).toBe(false);
        expect(isOtherEngineModel(groups, 'auto', 'gpt-6-luna')).toBe(false);
        expect(isOtherEngineModel(groups, 'claude', 'my-own-model')).toBe(false);
    });
});
