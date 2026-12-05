import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    buildSafeShellLaunchCommand,
    deleteCustomCliEngine,
    listCustomCliEnginesWithProbe,
    loadCustomCliEngines,
    upsertCustomCliEngine,
    validateCustomCliEngineInput,
} from './customCliEngines';

describe('customCliEngines', () => {
    it('rejects shell metacharacters in command, args, and invalid env keys', () => {
        expect(validateCustomCliEngineInput({ id: 'bad', name: 'Bad', command: 'qwen; rm -rf /' }).ok).toBe(false);
        expect(validateCustomCliEngineInput({ id: 'bad2', name: 'Bad2', command: 'qwen', args: ['--model', '$(whoami)'] }).ok).toBe(false);
        expect(validateCustomCliEngineInput({ id: 'bad3', name: 'Bad3', command: 'qwen', env: { 'bad-key': '1' } }).ok).toBe(false);
        expect(validateCustomCliEngineInput({ id: 'qwen-code', name: 'Qwen Code', command: 'qwen', args: ['--yolo'], env: { QWEN_API_KEY: 'sk-123' } }).ok).toBe(true);
    });

    it('lists presets with binary probe, upserts with secret preservation, and deletes cleanly', () => {
        const home = mkdtempSync(join(tmpdir(), 'yulor-custom-cli-'));
        const fakeProbe = (cmd: string) => (cmd === 'qwen' || cmd === 'opencode' ? `/usr/local/bin/${cmd}` : null);
        try {
            const initial = listCustomCliEnginesWithProbe(home, fakeProbe);
            expect(initial.engines).toEqual([]);
            expect(initial.presets.find((p) => p.id === 'qwen-code')?.installed).toBe(true);
            expect(initial.presets.find((p) => p.id === 'kimi-cli')?.installed).toBe(false);

            const saved = upsertCustomCliEngine(home, {
                id: 'qwen-code',
                name: 'Qwen Code',
                command: 'qwen',
                args: ['--model', 'qwen3-coder'],
                env: { DASHSCOPE_API_KEY: 'secret-token' },
                description: 'Custom Qwen setup',
            }, fakeProbe);
            expect(saved.ok).toBe(true);
            if (saved.ok) {
                expect(saved.engine.installed).toBe(true);
                expect(saved.engine.envKeys).toEqual(['DASHSCOPE_API_KEY']);
                expect((saved.engine as any).env).toBeUndefined();
            }

            // Updating without env preserves stored env secret
            const updated = upsertCustomCliEngine(home, {
                id: 'qwen-code',
                name: 'Qwen Code Pro',
                command: 'qwen',
                args: ['--model', 'qwen3-coder-plus'],
            }, fakeProbe);
            expect(updated.ok).toBe(true);
            expect(loadCustomCliEngines(home)[0].env?.DASHSCOPE_API_KEY).toBe('secret-token');

            expect(buildSafeShellLaunchCommand({ command: 'qwen', args: ['--prompt', "fix user's bug"] }))
                .toBe("qwen --prompt 'fix user'\\''s bug'");

            expect(deleteCustomCliEngine(home, 'qwen-code').ok).toBe(true);
            expect(loadCustomCliEngines(home)).toEqual([]);
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    });
});
