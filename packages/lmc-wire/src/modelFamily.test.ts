import { describe, expect, it } from 'vitest';
import {
    compareModelVersions,
    computeConsensusCatalogModels,
    findBestSameFamilyUpgrade,
    isSameFamilyUpgrade,
    parseModelFamily,
} from './modelFamily';

describe('modelFamily', () => {
    it('parses Claude, Gemini, and GPT versioned model families accurately', () => {
        expect(parseModelFamily('claude-opus-5-5')).toEqual({ family: 'claude-opus', version: [5, 5], variant: '', dated: false });
        expect(parseModelFamily('claude-opus-5-6')).toEqual({ family: 'claude-opus', version: [5, 6], variant: '', dated: false });
        expect(parseModelFamily('claude-opus-5[1m]')).toEqual({ family: 'claude-opus', version: [5], variant: '[1m]', dated: false });
        expect(parseModelFamily('claude-sonnet-5-6')).toEqual({ family: 'claude-sonnet', version: [5, 6], variant: '', dated: false });
        expect(parseModelFamily('claude-fable-5-2')).toEqual({ family: 'claude-fable', version: [5, 2], variant: '', dated: false });
        expect(parseModelFamily('claude-haiku-4-5-20251001')).toEqual({ family: 'claude-haiku', version: [4, 5], variant: '', dated: true });
        expect(parseModelFamily('gemini-4-neon')).toEqual({ family: 'gemini-neon', version: [4], variant: '', dated: false });
        expect(parseModelFamily('gemini-2.5-pro')).toEqual({ family: 'gemini-pro', version: [2, 5], variant: '', dated: false });
        expect(parseModelFamily('gpt-6.1-sol')).toEqual({ family: 'gpt-sol', version: [6, 1], variant: '', dated: false });
        expect(parseModelFamily('gpt-6.3-astra')).toEqual({ family: 'gpt-astra', version: [6, 3], variant: '', dated: false });
        expect(parseModelFamily('gpt-5.5')).toEqual({ family: 'gpt', version: [5, 5], variant: '', dated: false });
    });

    it('returns null for unversioned, alias, effort-suffixed, or custom IDs', () => {
        for (const id of [
            '',
            'default',
            'opus',
            'claude-opus',
            'claude-opus-5-5-high',
            'gemini-4-neon-xhigh',
            'gemini-helium',
            'gemini-pro-orchestrator-neon',
            'gpt-reserve',
            'codex-auto-review',
            'gpt-daybreak-blue-latest',
            'custom-internal-model',
        ]) {
            expect(parseModelFamily(id)).toBeNull();
        }
    });

    it('compares version tuples numerically with trailing zero normalization', () => {
        expect(compareModelVersions([5, 6], [5, 5])).toBe(1);
        expect(compareModelVersions([5, 10], [5, 9])).toBe(1);
        expect(compareModelVersions([5], [5, 0])).toBe(0);
        expect(compareModelVersions([6, 1], [6])).toBe(1);
        expect(compareModelVersions([5, 5], [5, 6])).toBe(-1);
    });

    it('enforces strict same-family, same-variant, non-dated upward-only upgrades', () => {
        // Valid same-family upgrades
        expect(isSameFamilyUpgrade('claude-opus-5-5', 'claude-opus-5-6')).toBe(true);
        expect(isSameFamilyUpgrade('claude-opus-5', 'claude-opus-5-6')).toBe(true);
        expect(isSameFamilyUpgrade('claude-sonnet-5-5', 'claude-sonnet-5-6')).toBe(true);
        expect(isSameFamilyUpgrade('claude-fable-5-1', 'claude-fable-5-2')).toBe(true);
        expect(isSameFamilyUpgrade('claude-haiku-4-5-20251001', 'claude-haiku-5-5')).toBe(true);
        expect(isSameFamilyUpgrade('gemini-4-neon', 'gemini-5-neon')).toBe(true);
        expect(isSameFamilyUpgrade('gpt-6-sol', 'gpt-6.2-sol')).toBe(true);
        expect(isSameFamilyUpgrade('claude-opus-5[1m]', 'claude-opus-5-6[1m]')).toBe(true);

        // Forbidden cross-tier / cross-variant / downgrade / dated-target upgrades
        expect(isSameFamilyUpgrade('claude-haiku-5-5', 'claude-sonnet-5-6')).toBe(false);
        expect(isSameFamilyUpgrade('claude-sonnet-5-5', 'claude-opus-5-6')).toBe(false);
        expect(isSameFamilyUpgrade('claude-opus-5-5', 'claude-fable-5-6')).toBe(false);
        expect(isSameFamilyUpgrade('claude-opus-5-5', 'claude-opus-5-6[1m]')).toBe(false);
        expect(isSameFamilyUpgrade('claude-opus-5[1m]', 'claude-opus-5-6')).toBe(false);
        expect(isSameFamilyUpgrade('claude-opus-5-6', 'claude-opus-5-5')).toBe(false);
        expect(isSameFamilyUpgrade('claude-opus-5-6', 'claude-opus-5-6')).toBe(false);
        expect(isSameFamilyUpgrade('claude-opus-5-5', 'claude-opus-5-6-20261221')).toBe(false);
        expect(isSameFamilyUpgrade('gemini-4-carbon', 'gemini-5-neon')).toBe(false);
        expect(isSameFamilyUpgrade('gpt-6-luna', 'gpt-6.2-sol')).toBe(false);
    });

    it('picks the highest-version canonical same-family upgrade from a catalog', () => {
        const catalog = ['claude-opus-5-5', 'claude-opus-5-7', 'claude-opus-5-6', 'claude-opus-6-0[1m]', 'claude-fable-5-9'];
        expect(findBestSameFamilyUpgrade('claude-opus-5-5', catalog)).toBe('claude-opus-5-7');
        expect(findBestSameFamilyUpgrade('claude-opus-5-7', catalog)).toBeNull();
        expect(findBestSameFamilyUpgrade('claude-opus-5[1m]', catalog)).toBe('claude-opus-6-0[1m]');
    });

    it('computes strict multi-node catalog consensus and fails closed on empty nodes', () => {
        expect(computeConsensusCatalogModels([])).toEqual([]);
        expect(computeConsensusCatalogModels([['claude-opus-5-6'], []])).toEqual([]);
        // Partial rollout: node 1 has 5-6, node 2 only has 5-5 -> consensus excludes 5-6
        expect(computeConsensusCatalogModels([
            ['claude-opus-5-6', 'claude-opus-5-5', 'gemini-4-neon'],
            ['claude-opus-5-5', 'gemini-4-neon'],
        ])).toEqual(['claude-opus-5-5', 'gemini-4-neon']);
        // Full rollout: both nodes have 5-6 -> consensus includes 5-6
        expect(computeConsensusCatalogModels([
            ['claude-opus-5-6', 'gemini-4-neon'],
            ['gemini-4-neon', 'claude-opus-5-6'],
        ])).toEqual(['claude-opus-5-6', 'gemini-4-neon']);
    });
});
