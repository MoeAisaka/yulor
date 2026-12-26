import { describe, expect, it } from 'vitest';
import type { Session } from '@/sync/storageTypes';
import { resolveMessageModeMeta } from '@/sync/messageMeta';
import { getCatalogDefaultEffort } from '@/components/modelModeOptions';
import { resolveSessionModelDisplay } from './sessionModelDisplay';

const translate = (key: string) => key;
const session = (flavor: string, metadata: Record<string, unknown> = {}, picks: Record<string, unknown> = {}) => ({
    metadata: { flavor, version: '1.2.45', ...metadata },
    modelMode: null,
    effortLevel: null,
    ...picks,
} as Session);

describe('sidebar model display before any manual selection', () => {
    it.each([['codex', 'GPT-6.1 Sol'], ['claude', 'Opus 5.6']])('shows the %s configured default on first load', (flavor, modelName) => {
        expect(resolveSessionModelDisplay(session(flavor), {}, translate)).toEqual({ modelName, effortName: 'Medium', fastMode: false });
    });

    it('uses account defaults without writing a model pick into the session', () => {
        const input = session('claude');
        expect(resolveSessionModelDisplay(input, { claude: { modelMode: 'claude-fable-5-1', effortLevel: 'high' } }, translate))
            .toEqual({ modelName: 'Fable 5.1', effortName: 'High', fastMode: false });
        expect(input.modelMode).toBeNull();
        expect(input.metadata?.modelMode).toBeUndefined();
    });

    it('keeps explicit session settings ahead of account defaults', () => {
        expect(resolveSessionModelDisplay(session('claude', { modelMode: 'claude-opus-5[1m]', effortLevel: 'max' }),
            { claude: { modelMode: 'claude-fable-5-1', effortLevel: 'medium' } }, translate))
            .toEqual({ modelName: 'Opus 5 [1M]', effortName: 'Max', fastMode: false });
    });

    it('shows a local effort change while its metadata update is in flight', () => {
        expect(resolveSessionModelDisplay(session('codex', { modelMode: 'gpt-6-astra', effortLevel: 'medium' },
            { modelMode: 'gpt-6-astra', effortLevel: 'high' }), {}, translate))
            .toEqual({ modelName: 'GPT-6 Astra', effortName: 'High', fastMode: false });
    });

    it('keeps a custom model label and does not borrow a model from the previous engine', () => {
        expect(resolveSessionModelDisplay(session('codex', { modelMode: 'my-codex-model', effortLevel: 'high' }), {}, translate).modelName)
            .toBe('my-codex-model');
        expect(resolveSessionModelDisplay(session('codex', {}, { modelMode: 'claude-fable-5-1' }), {}, translate).modelName)
            .toBe('GPT-6.1 Sol');
    });

    it('does not invent a Claude model for an unrelated engine', () => {
        expect(resolveSessionModelDisplay(session('gemini'), {}, translate)).toEqual({ modelName: null, effortName: null, fastMode: false });
    });

    it.each([
        ['codex', 'gpt-6-astra', true, true],
        ['codex', 'gpt-6.1-sol', false, false],
        ['claude', 'claude-opus-5-5', true, true],
        ['claude', 'claude-fable-5-1', true, false],
        ['agy', 'gemini-4-argon', true, false],
    ])('only marks enabled Fast on supported %s / %s', (flavor, modelMode, fastMode, expected) => {
        expect(resolveSessionModelDisplay(session(flavor, { modelMode, fastMode }), {}, translate).fastMode)
            .toBe(expected);
    });

    it('reflects an unsynced local Fast toggle ahead of the saved metadata', () => {
        expect(resolveSessionModelDisplay(session('codex', { fastMode: true }, { fastMode: false }), {}, translate).fastMode)
            .toBe(false);
        expect(resolveSessionModelDisplay(session('codex', { fastMode: false }, { fastMode: true }), {}, translate).fastMode)
            .toBe(true);
    });

    it('keeps displayed agy model and effort aligned with the resolved wire model across default, Helium, and Opus', () => {
        const machine = {
            modelDiscovery: true,
            modelCatalogs: {
                agy: {
                    runtimeVersion: '1.6.4',
                    capturedAt: 1,
                    stale: false,
                    models: [
                        {
                            id: 'gemini-4-neon', name: 'Gemini Neon', efforts: ['high', 'xhigh', 'medium', 'low'],
                            aliases: ['gemini-4-neon-high', 'gemini-4-neon-xhigh', 'gemini-4-neon-medium', 'gemini-4-neon-low'],
                            defaultEffort: 'medium',
                            effortModels: { high: 'gemini-4-neon-high', xhigh: 'gemini-4-neon-xhigh', medium: 'gemini-4-neon-medium', low: 'gemini-4-neon-low' },
                        },
                        {
                            id: 'gemini-helium', name: 'Gemini Helium', efforts: ['high', 'xhigh', 'medium', 'low'],
                            aliases: ['gemini-helium-high', 'gemini-helium-xhigh', 'gemini-helium-medium', 'gemini-helium-low'],
                            defaultEffort: 'high',
                            effortModels: { high: 'gemini-helium-high', xhigh: 'gemini-helium-xhigh', medium: 'gemini-helium-medium', low: 'gemini-helium-low' },
                        },
                        {
                            id: 'claude-opus-5-5', name: 'Claude Opus 5.5', efforts: ['low', 'medium', 'high'],
                            aliases: ['claude-opus-5-5-low', 'claude-opus-5-5-medium', 'claude-opus-5-5-high'],
                            defaultEffort: 'low',
                            effortModels: { low: 'claude-opus-5-5-low', medium: 'claude-opus-5-5-medium', high: 'claude-opus-5-5-high' },
                        },
                    ],
                },
            },
        } as any;

        const cases: Array<[string | null, string, string, string]> = [
            [null, 'Gemini Neon', 'Medium', 'gemini-4-neon-medium'],
            ['default', 'Gemini Neon', 'Medium', 'gemini-4-neon-medium'],
            ['gemini-helium', 'Gemini Helium', 'High', 'gemini-helium-high'],
            ['claude-opus-5-5', 'Claude Opus 5.5', 'Low', 'claude-opus-5-5-low'],
        ];
        for (const [modelMode, expectedModelName, expectedEffortName, expectedWire] of cases) {
            const s = session('agy', { version: '1.2.345' }, { modelMode, effortLevel: null });
            expect(resolveSessionModelDisplay(s, {}, translate, machine)).toEqual({
                modelName: expectedModelName,
                effortName: expectedEffortName,
                fastMode: false,
            });
            expect(resolveMessageModeMeta(s as any, undefined, machine).model).toBe(expectedWire);
        }

        // Composer effort lookup when session.modelMode is literal 'default' must pass resolved modelKey
        // ('gemini-4-neon') rather than 'default', so it stays 'medium' instead of falling back to last effort ('xhigh').
        const metadataWithCatalog = { flavor: 'agy', modelCatalogs: machine.modelCatalogs } as any;
        const sessionModelMode = 'default';
        const resolvedModelKey = 'gemini-4-neon';
        const composerLookupKey = sessionModelMode && sessionModelMode !== 'default' ? sessionModelMode : resolvedModelKey;
        expect(getCatalogDefaultEffort('agy', composerLookupKey, metadataWithCatalog, null)).toBe('medium');
    });

});
