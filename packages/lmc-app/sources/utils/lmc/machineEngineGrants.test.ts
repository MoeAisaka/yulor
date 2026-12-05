import { describe, expect, it } from 'vitest';
import {
    buildMachineGrantActions,
    canExecuteMachine,
    formatAllowedMachineEnginesSummary,
    resolveAllowedMachineEngines,
    toggleMachineGrantEngine,
} from './machineEngineGrants';

describe('machineEngineGrants', () => {
    it('resolves legacy and scoped machine actions consistently with server policy', () => {
        expect(resolveAllowedMachineEngines(['read'])).toEqual([]);
        expect(canExecuteMachine(['read'])).toBe(false);

        expect(resolveAllowedMachineEngines(['read', 'execute'])).toEqual(['agy', 'codex', 'claude']);
        expect(canExecuteMachine(['read', 'execute'])).toBe(true);

        expect(resolveAllowedMachineEngines(['read', 'execute', 'execute:agy'])).toEqual(['agy']);
        expect(resolveAllowedMachineEngines(['read', 'execute:claude', 'execute:agy'])).toEqual(['agy', 'claude']);
        expect(resolveAllowedMachineEngines(['read', 'execute:unknown'])).toEqual([]);
    });

    it('builds minimal canonical action arrays', () => {
        expect(buildMachineGrantActions(false, ['agy'])).toEqual(['read']);
        expect(buildMachineGrantActions(true, [])).toEqual(['read']);
        expect(buildMachineGrantActions(true, ['claude', 'agy', 'codex'])).toEqual(['read', 'execute']);
        expect(buildMachineGrantActions(true, ['agy'])).toEqual(['read', 'execute', 'execute:agy']);
        expect(buildMachineGrantActions(true, ['claude', 'codex'])).toEqual(['read', 'execute', 'execute:codex', 'execute:claude']);
    });

    it('toggles engines while preserving at least one selected CLI when execution stays enabled', () => {
        // From all 3 -> disable codex -> leaves agy + claude
        expect(toggleMachineGrantEngine(['read', 'execute'], 'codex')).toEqual([
            'read',
            'execute',
            'execute:agy',
            'execute:claude',
        ]);
        // Narrow down to agy only
        expect(toggleMachineGrantEngine(['read', 'execute', 'execute:agy', 'execute:claude'], 'claude')).toEqual([
            'read',
            'execute',
            'execute:agy',
        ]);
        // Clicking the last remaining engine keeps it selected
        expect(toggleMachineGrantEngine(['read', 'execute', 'execute:agy'], 'agy')).toEqual([
            'read',
            'execute',
            'execute:agy',
        ]);
        // Re-enabling codex + claude collapses back to full ['read', 'execute']
        const withCodex = toggleMachineGrantEngine(['read', 'execute', 'execute:agy'], 'codex');
        expect(withCodex).toEqual(['read', 'execute', 'execute:agy', 'execute:codex']);
        expect(toggleMachineGrantEngine(withCodex, 'claude')).toEqual(['read', 'execute']);
    });

    it('formats concise engine summaries', () => {
        expect(formatAllowedMachineEnginesSummary([], 'All CLIs')).toBe('');
        expect(formatAllowedMachineEnginesSummary(['agy', 'codex', 'claude'], 'All CLIs')).toBe('All CLIs');
        expect(formatAllowedMachineEnginesSummary(['agy'], 'All CLIs')).toBe('Antigravity');
        expect(formatAllowedMachineEnginesSummary(['claude', 'agy'], 'All CLIs')).toBe('Antigravity / Claude Code');
    });
});
