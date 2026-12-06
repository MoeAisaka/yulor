import { execFile } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { findAgyBin } from './constants';
import { resolveDefaultAgyHomeDir } from './conversationRepair';

const execute = promisify(execFile);

const VALID_CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const VALID_DURATION_RE = /^[1-9]\d{0,3}[hdw]$/;
const VALID_SIZE_RE = /^[1-9]\d{0,4}(?:\.\d{1,2})?(?:B|KB|MB|GB)$/i;

export type AgyConversationsAction = 'list' | 'compact' | 'clean';

export interface AgyConversationsRequest {
  action: AgyConversationsAction;
  limit?: number;
  sort?: 'size' | 'age';
  dryRun?: boolean;
  deleteBackups?: boolean;
  olderThan?: string;
  keepRecent?: number;
  minSize?: string;
  ids?: string[];
}

export interface AgyConversationListItem {
  id: string;
  sizeText: string;
  sizeBytes: number | null;
  modifiedAt: string;
  status: string;
  title: string;
}

export interface AgyConversationMatchedItem {
  id: string;
  sizeText: string;
  sizeBytes: number | null;
  modifiedAt: string;
  role?: string;
  title: string;
}

export interface AgyBackupStats {
  count: number;
  totalBytes: number;
  totalSizeText: string;
}

export interface AgyConversationsListResponse {
  type: 'success';
  action: 'list';
  supported: true;
  totalCount: number;
  totalSizeText: string;
  totalBytes: number | null;
  backupStats: AgyBackupStats;
  items: AgyConversationListItem[];
}

export interface AgyConversationsActionResponse {
  type: 'success';
  action: 'compact' | 'clean';
  supported: true;
  dryRun: boolean;
  deleteBackups?: boolean;
  matchedCount: number;
  matchedSizeText: string | null;
  matchedBytes: number | null;
  skippedRecentCount: number;
  items: AgyConversationMatchedItem[];
  summaryLines: string[];
  backupStats: AgyBackupStats;
}

export interface AgyConversationsUnsupportedResponse {
  type: 'unsupported';
  message: string;
}

export interface AgyConversationsErrorResponse {
  type: 'error';
  errorMessage: string;
}

export type AgyConversationsResponse =
  | AgyConversationsListResponse
  | AgyConversationsActionResponse
  | AgyConversationsUnsupportedResponse
  | AgyConversationsErrorResponse;

export type ExecAgyConversationsFn = (
  file: string,
  args: readonly string[],
  options: {
    cwd: string;
    timeout: number;
    maxBuffer: number;
    windowsHide: boolean;
    encoding: 'utf8';
  },
) => Promise<{ stdout: string; stderr: string }>;

export function parseHumanBytes(sizeText: string): number | null {
  const match = sizeText.trim().match(/^(\d+(?:\.\d+)?)\s*(B|KB|MB|GB|TB)$/i);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 0) return null;
  const unit = match[2].toUpperCase();
  const multiplier =
    unit === 'B' ? 1
      : unit === 'KB' ? 1024
        : unit === 'MB' ? 1024 ** 2
          : unit === 'GB' ? 1024 ** 3
            : 1024 ** 4;
  return Math.round(value * multiplier);
}

export function formatHumanBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return idx === 0 ? `${Math.round(value)} B` : `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${units[idx]}`;
}

export function inspectAgyBackupDirectory(agyHomeDir: string = resolveDefaultAgyHomeDir()): AgyBackupStats {
  const backupDir = join(agyHomeDir, 'conversations_precompact');
  if (!existsSync(backupDir)) {
    return { count: 0, totalBytes: 0, totalSizeText: '0 B' };
  }
  let count = 0;
  let totalBytes = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > 3) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      try {
        if (entry.isDirectory()) {
          if (depth === 0) count += 1;
          walk(fullPath, depth + 1);
        } else if (entry.isFile()) {
          if (depth === 0) count += 1;
          totalBytes += statSync(fullPath).size;
        }
      } catch {
        // Ignore transient or unreadable entries.
      }
    }
  };
  walk(backupDir, 0);
  return {
    count,
    totalBytes,
    totalSizeText: formatHumanBytes(totalBytes),
  };
}

export function parseAgyConversationsListOutput(stdout: string): {
  totalCount: number;
  totalSizeText: string;
  totalBytes: number | null;
  items: AgyConversationListItem[];
} {
  const lines = stdout.split(/\r?\n/);
  let totalCount = 0;
  let totalSizeText = '0 B';
  let totalBytes: number | null = 0;
  const items: AgyConversationListItem[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const headerMatch = line.match(/^Saved conversations:\s*(\d+)\s*\(total\s+([^)]+)\)/i);
    if (headerMatch) {
      totalCount = Number(headerMatch[1]);
      totalSizeText = headerMatch[2].trim();
      totalBytes = parseHumanBytes(totalSizeText);
      continue;
    }
    if (/^No saved conversations/i.test(line)) {
      totalCount = 0;
      totalSizeText = '0 B';
      totalBytes = 0;
      continue;
    }
    // ID                                    SIZE      MODIFIED          STATUS  TITLE
    const rowMatch = line.match(
      /^([A-Za-z0-9][A-Za-z0-9._-]{3,127})\s+(\d+(?:\.\d+)?\s*(?:B|KB|MB|GB|TB))\s+(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?)\s+(\S+)(?:\s+(.*))?$/i,
    );
    if (rowMatch) {
      const sizeText = rowMatch[2].replace(/\s+/g, ' ').trim();
      items.push({
        id: rowMatch[1],
        sizeText,
        sizeBytes: parseHumanBytes(sizeText),
        modifiedAt: rowMatch[3].trim(),
        status: rowMatch[4].trim(),
        title: (rowMatch[5] ?? '').trim() || '(untitled)',
      });
    }
  }

  return { totalCount, totalSizeText, totalBytes, items };
}

export function parseAgyConversationsActionOutput(
  stdout: string,
  action: 'compact' | 'clean',
): {
  matchedCount: number;
  matchedSizeText: string | null;
  matchedBytes: number | null;
  skippedRecentCount: number;
  items: AgyConversationMatchedItem[];
  summaryLines: string[];
} {
  const lines = stdout.split(/\r?\n/);
  let matchedCount = 0;
  let matchedSizeText: string | null = null;
  let matchedBytes: number | null = null;
  let skippedRecentCount = 0;
  const items: AgyConversationMatchedItem[] = [];
  const summaryLines: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const matchedMatch = line.match(
      /^Matched\s+(\d+)\s+conversation\(s\)\s+to\s+(?:compact|delete)(?:\s*\(([^)]+?)(?:\s+on disk)?\))?/i,
    );
    if (matchedMatch) {
      matchedCount = Number(matchedMatch[1]);
      if (matchedMatch[2]) {
        matchedSizeText = matchedMatch[2].trim();
        matchedBytes = parseHumanBytes(matchedSizeText);
      }
      summaryLines.push(line);
      continue;
    }

    const skippedMatch = line.match(/^Skipping\s+(\d+)\s+conversation\(s\)/i);
    if (skippedMatch) {
      skippedRecentCount = Number(skippedMatch[1]);
      summaryLines.push(line);
      continue;
    }

    if (action === 'clean') {
      // ID  SIZE  MODIFIED  ROLE  TITLE
      const cleanRow = line.match(
        /^([A-Za-z0-9][A-Za-z0-9._-]{3,127})\s+(\d+(?:\.\d+)?\s*(?:B|KB|MB|GB|TB))\s+(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?)\s+(\S+)(?:\s+(.*))?$/i,
      );
      if (cleanRow) {
        const sizeText = cleanRow[2].replace(/\s+/g, ' ').trim();
        if (items.length < 40) {
          items.push({
            id: cleanRow[1],
            sizeText,
            sizeBytes: parseHumanBytes(sizeText),
            modifiedAt: cleanRow[3].trim(),
            role: cleanRow[4].trim(),
            title: (cleanRow[5] ?? '').trim() || '(untitled)',
          });
        }
        continue;
      }
    } else {
      // ID  SIZE  MODIFIED  TITLE
      const compactRow = line.match(
        /^([A-Za-z0-9][A-Za-z0-9._-]{3,127})\s+(\d+(?:\.\d+)?\s*(?:B|KB|MB|GB|TB))\s+(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?)(?:\s+(.*))?$/i,
      );
      if (compactRow) {
        const sizeText = compactRow[2].replace(/\s+/g, ' ').trim();
        if (items.length < 40) {
          items.push({
            id: compactRow[1],
            sizeText,
            sizeBytes: parseHumanBytes(sizeText),
            modifiedAt: compactRow[3].trim(),
            title: (compactRow[4] ?? '').trim() || '(untitled)',
          });
        }
        continue;
      }
    }

    if (/^ID\s+SIZE\s+MODIFIED/i.test(line)) continue;
    // Keep concise non-table summary lines, redacting any local absolute home directory path.
    if (summaryLines.length < 8) {
      summaryLines.push(line.replace(/\/Users\/[^/\s]+/g, '~').replace(/\/home\/[^/\s]+/g, '~'));
    }
  }

  return {
    matchedCount,
    matchedSizeText,
    matchedBytes,
    skippedRecentCount,
    items,
    summaryLines,
  };
}

function isConversationsSubcommandUnsupported(error: any): boolean {
  const combined = `${String(error?.stderr ?? '')}\n${String(error?.stdout ?? '')}\n${String(error?.message ?? '')}`;
  return /unknown\s+(?:sub)?command|unrecognized\s+(?:command|arguments?)|invalid\s+choice|usage:\s+agy/i.test(combined);
}

function validateIds(ids: unknown): string[] {
  if (ids === undefined) return [];
  if (!Array.isArray(ids)) throw new Error('ids must be an array of conversation IDs');
  if (ids.length > 50) throw new Error('At most 50 conversation IDs can be specified at once');
  const validated: string[] = [];
  for (const raw of ids) {
    if (typeof raw !== 'string' || !VALID_CONVERSATION_ID.test(raw.trim())) {
      throw new Error('Invalid conversation ID in ids');
    }
    validated.push(raw.trim());
  }
  return validated;
}

export function buildAgyConversationsCliArgs(request: AgyConversationsRequest): string[] {
  if (request.action === 'list') {
    const limit = typeof request.limit === 'number' && Number.isFinite(request.limit)
      ? Math.max(1, Math.min(200, Math.floor(request.limit)))
      : 30;
    const sort = request.sort === 'age' ? 'age' : 'size';
    return ['conversations', 'list', '--limit', String(limit), '--sort', sort];
  }

  if (request.action === 'compact') {
    const args = ['conversations', 'compact'];
    if (request.deleteBackups) {
      args.push('--delete-backups');
    }
    if (request.dryRun) {
      args.push('--dry-run');
    } else {
      args.push('--yes');
    }
    const ids = validateIds(request.ids);
    if (ids.length > 0 && !request.deleteBackups) {
      args.push(...ids);
    }
    return args;
  }

  if (request.action === 'clean') {
    const args = ['conversations', 'clean'];
    if (request.olderThan !== undefined) {
      const olderThan = request.olderThan.trim();
      if (!VALID_DURATION_RE.test(olderThan)) {
        throw new Error('olderThan must match a duration like 7d, 30d, 12h, or 4w');
      }
      args.push('--older-than', olderThan);
    }
    if (request.keepRecent !== undefined) {
      if (typeof request.keepRecent !== 'number' || !Number.isFinite(request.keepRecent)) {
        throw new Error('keepRecent must be a finite number');
      }
      const clamped = Math.max(0, Math.min(500, Math.floor(request.keepRecent)));
      args.push('--keep-recent', String(clamped));
    }
    if (request.minSize !== undefined) {
      const minSize = request.minSize.trim();
      if (!VALID_SIZE_RE.test(minSize)) {
        throw new Error('minSize must match a size like 50MB or 1GB');
      }
      args.push('--min-size', minSize);
    }
    if (request.dryRun) {
      args.push('--dry-run');
    } else {
      args.push('--yes');
    }
    const ids = validateIds(request.ids);
    if (ids.length > 0) {
      args.push(...ids);
    }
    return args;
  }

  throw new Error(`Unsupported agy conversations action: ${String((request as any).action)}`);
}

export async function runAgyConversationsMaintenance(
  request: AgyConversationsRequest,
  deps: {
    exec?: ExecAgyConversationsFn;
    binaryPath?: string | null;
    agyHomeDir?: string;
  } = {},
): Promise<AgyConversationsResponse> {
  const binary = deps.binaryPath !== undefined ? deps.binaryPath : findAgyBin();
  if (!binary) {
    return {
      type: 'unsupported',
      message: 'Antigravity CLI (agy) is not installed on this machine.',
    };
  }

  let args: string[];
  try {
    args = buildAgyConversationsCliArgs(request);
  } catch (error) {
    return {
      type: 'error',
      errorMessage: error instanceof Error ? error.message : 'Invalid conversations maintenance request',
    };
  }

  const execFn = deps.exec ?? execute;
  const timeout = request.action === 'list' || request.dryRun ? 25_000 : 120_000;
  try {
    const { stdout } = await execFn(binary, args, {
      cwd: tmpdir(),
      timeout,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      encoding: 'utf8',
    });

    const backupStats = inspectAgyBackupDirectory(deps.agyHomeDir);
    if (request.action === 'list') {
      const parsed = parseAgyConversationsListOutput(stdout);
      return {
        type: 'success',
        action: 'list',
        supported: true,
        ...parsed,
        backupStats,
      };
    }

    const parsed = parseAgyConversationsActionOutput(stdout, request.action);
    return {
      type: 'success',
      action: request.action,
      supported: true,
      dryRun: Boolean(request.dryRun),
      ...(request.action === 'compact' ? { deleteBackups: Boolean(request.deleteBackups) } : {}),
      ...parsed,
      backupStats,
    };
  } catch (error: any) {
    if (isConversationsSubcommandUnsupported(error)) {
      return {
        type: 'unsupported',
        message: 'Installed Antigravity CLI does not support `agy conversations`. Upgrade agy to 1.5.19 or newer.',
      };
    }
    const detail = String(error?.stderr || error?.stdout || error?.message || 'Failed to run agy conversations')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(-2)
      .join(' ');
    return {
      type: 'error',
      errorMessage: detail || 'Failed to run agy conversations maintenance',
    };
  }
}
