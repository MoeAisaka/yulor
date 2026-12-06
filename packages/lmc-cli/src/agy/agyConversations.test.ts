import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildAgyConversationsCliArgs,
  inspectAgyBackupDirectory,
  parseAgyConversationsActionOutput,
  parseAgyConversationsListOutput,
  parseHumanBytes,
  runAgyConversationsMaintenance,
} from './agyConversations';

const SAMPLE_LIST_STDOUT = `Saved conversations: 298 (total 3.59 GB)

ID                                    SIZE      MODIFIED          STATUS  TITLE
9d123262-6c50-40f3-aa89-a47c62c1c9f3  1.21 GB   2026-12-05 14:31  idle    量化策略研究
559066af-90dd-4c18-b2f9-9fb39d48957c  364.7 MB  2026-12-06 02:34  active  Antigravity Session Handoff

Showing 2 of 298 conversations (use --limit 0 to show all).
`;

const SAMPLE_COMPACT_DRY_RUN = `Matched 34 conversation(s) to compact (2.19 GB on disk):
  ID                                    SIZE      MODIFIED    TITLE
  9d123262-6c50-40f3-aa89-a47c62c1c9f3  1.21 GB   2026-12-05  量化策略研究
  ab702758-4c39-43f5-a0f1-41242d7f5b98  246.4 MB  2026-11-03  Lmc Agy Attachment Support
Skipping 1 conversation(s) modified in the last 10m0s.
Originals are kept as backups in /Users/alice/.gemini/antigravity-cli/conversations_precompact until you delete them.

Dry run only; no changes made.
`;

const SAMPLE_CLEAN_DRY_RUN = `Matched 23 conversation(s) to delete (367.7 MB on disk):
  ID                                    SIZE      MODIFIED    ROLE  TITLE
  ab702758-4c39-43f5-a0f1-41242d7f5b98  246.4 MB  2026-11-03  main  Lmc Agy Attachment Support

Dry run only; no changes made.
`;

describe('agyConversations maintenance helpers', () => {
  it('parses human byte strings and list output accurately', () => {
    expect(parseHumanBytes('3.59 GB')).toBeGreaterThan(3_800_000_000);
    const parsed = parseAgyConversationsListOutput(SAMPLE_LIST_STDOUT);
    expect(parsed.totalCount).toBe(298);
    expect(parsed.totalSizeText).toBe('3.59 GB');
    expect(parsed.items).toHaveLength(2);
    expect(parsed.items[0]).toMatchObject({
      id: '9d123262-6c50-40f3-aa89-a47c62c1c9f3',
      sizeText: '1.21 GB',
      modifiedAt: '2026-12-05 14:31',
      status: 'idle',
      title: '量化策略研究',
    });
  });

  it('parses compact and clean outputs and redacts local home directories', () => {
    const compact = parseAgyConversationsActionOutput(SAMPLE_COMPACT_DRY_RUN, 'compact');
    expect(compact.matchedCount).toBe(34);
    expect(compact.matchedSizeText).toBe('2.19 GB');
    expect(compact.skippedRecentCount).toBe(1);
    expect(compact.items).toHaveLength(2);
    expect(compact.summaryLines.join('\n')).not.toContain('/Users/alice');
    expect(compact.summaryLines.join('\n')).toContain('~/.gemini/antigravity-cli/conversations_precompact');

    const clean = parseAgyConversationsActionOutput(SAMPLE_CLEAN_DRY_RUN, 'clean');
    expect(clean.matchedCount).toBe(23);
    expect(clean.matchedSizeText).toBe('367.7 MB');
    expect(clean.items[0]).toMatchObject({
      id: 'ab702758-4c39-43f5-a0f1-41242d7f5b98',
      role: 'main',
    });
  });

  it('validates CLI arguments strictly and rejects unsafe values', () => {
    expect(buildAgyConversationsCliArgs({ action: 'list', limit: 20, sort: 'size' })).toEqual([
      'conversations',
      'list',
      '--limit',
      '20',
      '--sort',
      'size',
    ]);
    expect(buildAgyConversationsCliArgs({ action: 'compact', dryRun: false })).toEqual([
      'conversations',
      'compact',
      '--yes',
    ]);
    expect(buildAgyConversationsCliArgs({ action: 'compact', deleteBackups: true, dryRun: false })).toEqual([
      'conversations',
      'compact',
      '--delete-backups',
      '--yes',
    ]);
    expect(
      buildAgyConversationsCliArgs({ action: 'clean', olderThan: '30d', keepRecent: 20, dryRun: true }),
    ).toEqual(['conversations', 'clean', '--older-than', '30d', '--keep-recent', '20', '--dry-run']);

    expect(() =>
      buildAgyConversationsCliArgs({ action: 'clean', olderThan: '30d; rm -rf /', dryRun: true }),
    ).toThrow(/olderThan/i);
    expect(() =>
      buildAgyConversationsCliArgs({ action: 'clean', ids: ['../bad'], dryRun: true }),
    ).toThrow(/Invalid conversation ID/i);
  });

  it('inspects precompact backup directory and executes maintenance actions', async () => {
    const tempHome = mkdtempSync(join(tmpdir(), 'agy-conv-test-'));
    try {
      const backupDir = join(tempHome, 'conversations_precompact');
      mkdirSync(backupDir, { recursive: true });
      writeFileSync(join(backupDir, 'backup-1.pb'), Buffer.alloc(2048));

      const stats = inspectAgyBackupDirectory(tempHome);
      expect(stats.count).toBe(1);
      expect(stats.totalBytes).toBe(2048);

      const exec = vi.fn().mockResolvedValue({ stdout: SAMPLE_LIST_STDOUT, stderr: '' });
      const res = await runAgyConversationsMaintenance(
        { action: 'list', limit: 10 },
        { exec, binaryPath: '/usr/local/bin/agy', agyHomeDir: tempHome },
      );
      expect(res.type).toBe('success');
      if (res.type === 'success' && res.action === 'list') {
        expect(res.totalCount).toBe(298);
        expect(res.backupStats.count).toBe(1);
      }
    } finally {
      rmSync(tempHome, { recursive: true, force: true });
    }
  });

  it('returns unsupported when older agy lacks conversations subcommand', async () => {
    const exec = vi.fn().mockRejectedValue({ stderr: 'Error: unknown command "conversations" for "agy"' });
    const res = await runAgyConversationsMaintenance(
      { action: 'list' },
      { exec, binaryPath: '/usr/local/bin/agy' },
    );
    expect(res.type).toBe('unsupported');
  });
});
