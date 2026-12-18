import { describe, expect, it } from 'vitest';
import {
    DEFAULT_CODEX_MODEL,
    DEFAULT_CODEX_EFFORT,
    reconcileImplicitDefaultCodexModel,
    resolveDefaultCodexModel,
} from './runCodex';
import { assertCodexModelEffort } from './modelEffort';

/**
 * The model a Codex session runs when nothing chose one — no `--model` flag and
 * no model on the app's spawn. It is the value the CLI puts in session metadata
 * and sends to the app-server, so it has to name a model this engine can run
 * and an effort that model actually publishes.
 *
 * No request is made here: the constants are read straight from the launch
 * path, and the pairing is checked against the same catalog the send path uses.
 */
describe('the Codex launch default', () => {
    it('falls back to GPT-6.3 Astra when uncached', () => {
        expect(DEFAULT_CODEX_MODEL).toBe('gpt-6.3-astra');
    });

    it('pairs with an effort that model publishes', () => {
        expect(() => assertCodexModelEffort(DEFAULT_CODEX_MODEL, DEFAULT_CODEX_EFFORT)).not.toThrow();
    });

    it('is not a model belonging to the other engine', () => {
        expect(() => assertCodexModelEffort(DEFAULT_CODEX_MODEL, null)).not.toThrow();
        expect(DEFAULT_CODEX_MODEL.startsWith('claude-')).toBe(false);
        expect(resolveDefaultCodexModel().startsWith('claude-')).toBe(false);
    });

    it('reconciles a stale implicit fallback against the live ChatGPT account catalog', () => {
        const liveCatalog = [
            { model: 'gpt-reserve', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] },
            { model: 'gpt-6-luna', isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }] },
        ];
        expect(reconcileImplicitDefaultCodexModel('gpt-6.3-astra', 'medium', liveCatalog)).toEqual({
            model: 'gpt-6-luna',
            effort: 'medium',
        });
        // Unsupported inherited effort falls back to model's defaultReasoningEffort
        expect(reconcileImplicitDefaultCodexModel('gpt-6.3-astra', 'ultra', liveCatalog)).toEqual({
            model: 'gpt-6-luna',
            effort: 'medium',
        });
        // Already supported model is left untouched
        expect(reconcileImplicitDefaultCodexModel('gpt-6-luna', 'high', liveCatalog)).toBeNull();
        // Empty catalog is a no-op
        expect(reconcileImplicitDefaultCodexModel('gpt-6.3-astra', 'medium', [])).toBeNull();
    });
});
