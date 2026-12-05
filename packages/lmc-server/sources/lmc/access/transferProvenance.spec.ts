import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transferProvenanceStore } from './transferProvenance';

describe('transferProvenanceStore', () => {
    const prevDataDir = process.env.DATA_DIR;
    let tempDir = '';

    beforeEach(() => {
        tempDir = mkdtempSync(join(tmpdir(), 'lmc-provenance-'));
        process.env.DATA_DIR = tempDir;
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    });

    it('records and strictly scopes server-authoritative transfer provenance to target account', () => {
        const rec = transferProvenanceStore.record({
            sessionId: 'sess_1',
            sourceAccountId: 'acct_host',
            targetAccountId: 'acct_member',
            sourceIsHostOwner: true,
            sourceWorkspaceDir: '/Users/host/project',
            agyConversationId: 'conv-123',
            claudeSessionId: null,
            codexThreadId: null,
        });

        expect(rec.sessionId).toBe('sess_1');
        expect(rec.sourceIsHostOwner).toBe(true);
        expect(rec.agyConversationId).toBe('conv-123');

        const fetched = transferProvenanceStore.getForTarget('sess_1', 'acct_member');
        expect(fetched?.sourceAccountId).toBe('acct_host');
        expect(fetched?.targetAccountId).toBe('acct_member');
        expect(fetched?.sourceWorkspaceDir).toBe('/Users/host/project');

        // Wrong target account cannot read provenance
        expect(transferProvenanceStore.getForTarget('sess_1', 'acct_other')).toBeNull();
    });
});
