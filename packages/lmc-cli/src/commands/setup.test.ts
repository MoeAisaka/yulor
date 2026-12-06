import { describe, expect, it } from 'vitest';
import { buildCliReadinessItems } from './setup';

describe('yulor setup CLI readiness check', () => {
    it('maps detected CLI availability to actionable readiness items', () => {
        const items = buildCliReadinessItems({
            claude: true,
            codex: false,
            agy: true,
            gemini: false,
            openclaw: false,
            detectedAt: 1796000000000,
        });

        expect(items.map((i) => ({ key: i.key, installed: i.installed }))).toEqual([
            { key: 'claude', installed: true },
            { key: 'codex', installed: false },
            { key: 'agy', installed: true },
        ]);
        expect(items.find((i) => i.key === 'codex')?.installHint).toContain('@openai/codex');
    });
});
