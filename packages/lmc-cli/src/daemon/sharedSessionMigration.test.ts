import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    migrateAgyConversationIfAbsent,
    migrateClaudeSessionIfAbsent,
    migrateCodexThreadIfAbsent,
    prepareAgySharedAccountIsolation,
} from './sharedAccountIsolation';
import { claudeCheckSession } from '@/claude/utils/claudeCheckSession';

const tempDirs: string[] = [];
const linkCleanups: Array<() => void> = [];
const originalClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR;

function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

afterEach(() => {
    while (linkCleanups.length > 0) {
        try { linkCleanups.pop()?.(); } catch {}
    }
    if (originalClaudeConfigDir === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR;
    } else {
        process.env.CLAUDE_CONFIG_DIR = originalClaudeConfigDir;
    }
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop()!;
        try { rmSync(dir, { recursive: true, force: true }); } catch {}
    }
});

describe('3-engine native session storage migration on ownership transfer', () => {
    describe('Antigravity (agy)', () => {
        it('migrates Host -> Member, Member A -> Member B (preferring A over stale host), and Member A -> Host idempotently', () => {
            const root = makeTempDir('lmc-migrate-agy-');
            const hostHome = join(root, 'host-home');
            const lmcHome = join(root, 'lmc-home');
            const hostAgyCli = join(hostHome, '.gemini', 'antigravity-cli');
            const convId = '559066af-90dd-4c18-b2f9-9fb39d48957c';

            mkdirSync(join(hostAgyCli, 'conversations'), { recursive: true });
            mkdirSync(join(hostAgyCli, 'annotations'), { recursive: true });
            mkdirSync(join(hostAgyCli, 'brain', convId, 'artifacts'), { recursive: true });
            mkdirSync(join(hostAgyCli, 'presence'), { recursive: true });

            writeFileSync(join(hostAgyCli, 'conversations', `${convId}.db`), 'HOST_DB_V1');
            writeFileSync(join(hostAgyCli, 'conversations', `${convId}.db-wal`), 'HOST_WAL_V1');
            writeFileSync(join(hostAgyCli, 'annotations', `${convId}.pbtxt`), 'HOST_ANNOT_V1');
            writeFileSync(join(hostAgyCli, 'brain', convId, 'artifacts', 'plan.md'), 'HOST_PLAN_V1');
            writeFileSync(join(hostAgyCli, 'presence', `${convId}.lock`), 'LOCK');

            // 1) Host -> Member A via prepareAgySharedAccountIsolation
            const wsA = join(lmcHome, 'shared-workspaces', 'acct_a', 'default');
            mkdirSync(wsA, { recursive: true });
            // Fail-closed: omitting preserveConversationAllowHostSource must NOT read host state
            expect(migrateAgyConversationIfAbsent({
                conversationId: convId,
                targetAgyCliDir: join(lmcHome, 'shared-profiles', 'acct_blocked', 'agy-home', '.gemini', 'antigravity-cli'),
                sourceAccountId: 'acct_host',
                targetAccountId: 'acct_blocked',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
            })).toBe(false);

            const isoA = prepareAgySharedAccountIsolation({
                accountId: 'acct_a',
                workspaceDir: wsA,
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                platform: 'darwin',
                nodeExecutable: '/usr/local/bin/node',
                bridgeScriptPath: '/opt/lmc/antigravity-mcp.cjs',
                preserveHostConversationId: convId,
                preserveConversationSourceAccountId: 'acct_host',
                preserveConversationAllowHostSource: true,
            });
            linkCleanups.push(() => isoA.cleanupLinksForTesting?.());

            const dbA = join(isoA.agyCliHomeDir, 'conversations', `${convId}.db`);
            expect(readFileSync(dbA, 'utf8')).toBe('HOST_DB_V1');
            expect(readFileSync(join(isoA.agyCliHomeDir, 'conversations', `${convId}.db-wal`), 'utf8')).toBe('HOST_WAL_V1');
            expect(readFileSync(join(isoA.agyCliHomeDir, 'annotations', `${convId}.pbtxt`), 'utf8')).toBe('HOST_ANNOT_V1');
            expect(readFileSync(join(isoA.agyCliHomeDir, 'brain', convId, 'artifacts', 'plan.md'), 'utf8')).toBe('HOST_PLAN_V1');
            expect(existsSync(join(isoA.agyCliHomeDir, 'presence', `${convId}.lock`))).toBe(false);

            // Member A progresses the conversation
            writeFileSync(dbA, 'MEMBER_A_DB_V2');
            writeFileSync(join(isoA.agyCliHomeDir, 'brain', convId, 'artifacts', 'plan.md'), 'MEMBER_A_PLAN_V2');

            // 2) Member A -> Member B must pick Member A's V2 state, NOT stale host V1
            const wsB = join(lmcHome, 'shared-workspaces', 'acct_b', 'default');
            mkdirSync(wsB, { recursive: true });
            const isoB = prepareAgySharedAccountIsolation({
                accountId: 'acct_b',
                workspaceDir: wsB,
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                platform: 'darwin',
                nodeExecutable: '/usr/local/bin/node',
                bridgeScriptPath: '/opt/lmc/antigravity-mcp.cjs',
                preserveHostConversationId: convId,
                preserveConversationSourceAccountId: 'acct_a',
            });
            linkCleanups.push(() => isoB.cleanupLinksForTesting?.());

            const dbB = join(isoB.agyCliHomeDir, 'conversations', `${convId}.db`);
            expect(readFileSync(dbB, 'utf8')).toBe('MEMBER_A_DB_V2');
            expect(readFileSync(join(isoB.agyCliHomeDir, 'brain', convId, 'artifacts', 'plan.md'), 'utf8')).toBe('MEMBER_A_PLAN_V2');

            // Idempotency: updating B and re-running migration must NOT overwrite B
            writeFileSync(dbB, 'MEMBER_B_DB_V3');
            const rerun = migrateAgyConversationIfAbsent({
                conversationId: convId,
                targetAgyCliDir: isoB.agyCliHomeDir,
                sourceAccountId: 'acct_a',
                targetAccountId: 'acct_b',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
            });
            expect(rerun).toBe(false);
            expect(readFileSync(dbB, 'utf8')).toBe('MEMBER_B_DB_V3');

            // 3) Member B -> Host Owner (brand-new conversation originally created by Member B)
            const convBOnly = '999066af-90dd-4c18-b2f9-9fb39d48957c';
            writeFileSync(join(isoB.agyCliHomeDir, 'conversations', `${convBOnly}.db`), 'MEMBER_B_ORIGIN');
            writeFileSync(join(isoB.agyCliHomeDir, 'annotations', `${convBOnly}.pbtxt`), 'ANNOT_B');
            const migratedToHost = migrateAgyConversationIfAbsent({
                conversationId: convBOnly,
                targetAgyCliDir: hostAgyCli,
                sourceAccountId: 'acct_b',
                targetAccountId: null,
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
            });
            expect(migratedToHost).toBe(true);
            expect(readFileSync(join(hostAgyCli, 'conversations', `${convBOnly}.db`), 'utf8')).toBe('MEMBER_B_ORIGIN');
            expect(readFileSync(join(hostAgyCli, 'annotations', `${convBOnly}.pbtxt`), 'utf8')).toBe('ANNOT_B');
        });

        it('rejects unsafe IDs and skips symlinked files inside brain/', () => {
            const root = makeTempDir('lmc-migrate-agy-sec-');
            const hostHome = join(root, 'host-home');
            const lmcHome = join(root, 'lmc-home');
            const hostAgyCli = join(hostHome, '.gemini', 'antigravity-cli');
            const targetAgyCli = join(lmcHome, 'shared-profiles', 'acct_b', 'agy-home', '.gemini', 'antigravity-cli');
            const convId = 'safe-conv-1';
            const secretFile = join(root, 'host-secret.txt');

            writeFileSync(secretFile, 'TOP_SECRET');
            mkdirSync(join(hostAgyCli, 'conversations'), { recursive: true });
            mkdirSync(join(hostAgyCli, 'brain', convId), { recursive: true });
            writeFileSync(join(hostAgyCli, 'conversations', `${convId}.db`), 'DB_OK');
            writeFileSync(join(hostAgyCli, 'brain', convId, 'note.md'), 'OK_NOTE');
            symlinkSync(secretFile, join(hostAgyCli, 'brain', convId, 'leak.txt'));

            expect(migrateAgyConversationIfAbsent({
                conversationId: '../escape',
                targetAgyCliDir: targetAgyCli,
                targetAccountId: 'acct_b',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
            })).toBe(false);
            expect(migrateAgyConversationIfAbsent({
                conversationId: '..',
                targetAgyCliDir: targetAgyCli,
                targetAccountId: 'acct_b',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
            })).toBe(false);

            const migrated = migrateAgyConversationIfAbsent({
                conversationId: convId,
                targetAgyCliDir: targetAgyCli,
                targetAccountId: 'acct_b',
                allowHostSource: true,
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
            });
            expect(migrated).toBe(true);
            expect(readFileSync(join(targetAgyCli, 'brain', convId, 'note.md'), 'utf8')).toBe('OK_NOTE');
            expect(existsSync(join(targetAgyCli, 'brain', convId, 'leak.txt'))).toBe(false);
        });
    });

    describe('Claude Code (claude)', () => {
        it('migrates Host -> Member (re-encoding cwd + companion subdir), Member A -> Member B, and Member A -> Host idempotently', () => {
            const root = realpathSync(makeTempDir('lmc-migrate-claude-'));
            const hostHome = join(root, 'host-home');
            const lmcHome = join(root, 'lmc-home');
            const hostClaudeDir = join(hostHome, '.claude');
            const hostRepoDir = join(root, 'host-repo');
            const wsA = join(lmcHome, 'shared-workspaces', 'acct_a', 'default');
            const wsB = join(lmcHome, 'shared-workspaces', 'acct_b', 'default');
            mkdirSync(hostRepoDir, { recursive: true });
            mkdirSync(wsA, { recursive: true });
            mkdirSync(wsB, { recursive: true });

            const sessionId = '63edb828-a997-4c0a-8d17-39ddd44fd315';
            const otherId = '11111111-1111-4111-8111-111111111111';
            const encodedHostRepo = hostRepoDir.replace(/[^a-zA-Z0-9-]/g, '-');
            const hostProjectDir = join(hostClaudeDir, 'projects', encodedHostRepo);
            mkdirSync(join(hostProjectDir, sessionId, 'subagents'), { recursive: true });

            const hostLine = JSON.stringify({ type: 'user', uuid: 'u-1', sessionId, message: { role: 'user', content: 'from host' } });
            writeFileSync(join(hostProjectDir, `${sessionId}.jsonl`), `${hostLine}\n`);
            writeFileSync(join(hostProjectDir, sessionId, 'subagents', 'agent-1.jsonl'), '{"sub":1}\n');
            writeFileSync(join(hostProjectDir, `${otherId}.jsonl`), '{"other":true}\n');
            writeFileSync(join(hostClaudeDir, '.credentials.json'), '{"secret":"host-only"}');

            // 1) Host -> Member A
            const claudeHomeA = join(lmcHome, 'shared-profiles', 'acct_a', 'claude-home');
            const migratedA = migrateClaudeSessionIfAbsent({
                claudeSessionId: sessionId,
                targetClaudeConfigDir: claudeHomeA,
                targetWorkspaceDir: wsA,
                sourceWorkspaceDir: hostRepoDir,
                sourceAccountId: 'acct_host',
                targetAccountId: 'acct_a',
                allowHostSource: true,
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                hostClaudeConfigDir: hostClaudeDir,
            });
            expect(migratedA).toBe(true);

            const encodedWsA = wsA.replace(/[^a-zA-Z0-9-]/g, '-');
            const targetJsonlA = join(claudeHomeA, 'projects', encodedWsA, `${sessionId}.jsonl`);
            expect(readFileSync(targetJsonlA, 'utf8')).toBe(`${hostLine}\n`);
            expect(readFileSync(join(claudeHomeA, 'projects', encodedWsA, sessionId, 'subagents', 'agent-1.jsonl'), 'utf8')).toBe('{"sub":1}\n');
            expect(existsSync(join(claudeHomeA, 'projects', encodedWsA, `${otherId}.jsonl`))).toBe(false);
            expect(existsSync(join(claudeHomeA, '.credentials.json'))).toBe(false);

            // Confirm claudeCheckSession recognizes the migrated session under isolated CLAUDE_CONFIG_DIR
            process.env.CLAUDE_CONFIG_DIR = claudeHomeA;
            expect(claudeCheckSession(sessionId, wsA)).toBe(true);

            // Member A appends a new turn
            const memberALine = JSON.stringify({ type: 'user', uuid: 'u-2', sessionId, message: { role: 'user', content: 'from member A' } });
            writeFileSync(targetJsonlA, `${hostLine}\n${memberALine}\n`);

            // 2) Member A -> Member B requires authoritative sourceWorkspaceDir (no wildcard projects/* scan)
            const claudeHomeB = join(lmcHome, 'shared-profiles', 'acct_b', 'claude-home');
            expect(migrateClaudeSessionIfAbsent({
                claudeSessionId: sessionId,
                targetClaudeConfigDir: claudeHomeB,
                targetWorkspaceDir: wsB,
                sourceAccountId: 'acct_a',
                targetAccountId: 'acct_b',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                hostClaudeConfigDir: hostClaudeDir,
            })).toBe(false);
            const migratedB = migrateClaudeSessionIfAbsent({
                claudeSessionId: sessionId,
                targetClaudeConfigDir: claudeHomeB,
                targetWorkspaceDir: wsB,
                sourceWorkspaceDir: wsA,
                sourceAccountId: 'acct_a',
                targetAccountId: 'acct_b',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                hostClaudeConfigDir: hostClaudeDir,
            });
            expect(migratedB).toBe(true);
            const encodedWsB = wsB.replace(/[^a-zA-Z0-9-]/g, '-');
            const targetJsonlB = join(claudeHomeB, 'projects', encodedWsB, `${sessionId}.jsonl`);
            expect(readFileSync(targetJsonlB, 'utf8')).toBe(`${hostLine}\n${memberALine}\n`);

            // Idempotency: modifying B and re-migrating must not overwrite B
            writeFileSync(targetJsonlB, `${hostLine}\n${memberALine}\n{"uuid":"u-3"}\n`);
            expect(migrateClaudeSessionIfAbsent({
                claudeSessionId: sessionId,
                targetClaudeConfigDir: claudeHomeB,
                targetWorkspaceDir: wsB,
                sourceAccountId: 'acct_a',
                targetAccountId: 'acct_b',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                hostClaudeConfigDir: hostClaudeDir,
            })).toBe(false);
            expect(readFileSync(targetJsonlB, 'utf8')).toContain('"u-3"');

            // 3) Member B -> Host Owner (brand-new session created by B)
            const bSessionId = '22222222-2222-4222-8222-222222222222';
            const bLine = JSON.stringify({ type: 'user', uuid: 'ub-1', sessionId: bSessionId, message: { role: 'user', content: 'created by B' } });
            writeFileSync(join(claudeHomeB, 'projects', encodedWsB, `${bSessionId}.jsonl`), `${bLine}\n`);

            const migratedToHost = migrateClaudeSessionIfAbsent({
                claudeSessionId: bSessionId,
                targetClaudeConfigDir: hostClaudeDir,
                targetWorkspaceDir: wsB,
                sourceWorkspaceDir: wsB,
                sourceAccountId: 'acct_b',
                targetAccountId: null,
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                hostClaudeConfigDir: hostClaudeDir,
            });
            expect(migratedToHost).toBe(true);
            expect(readFileSync(join(hostClaudeDir, 'projects', encodedWsB, `${bSessionId}.jsonl`), 'utf8')).toBe(`${bLine}\n`);
        });

        it('refuses unsafe session IDs and skips symlinked transcripts', () => {
            const root = realpathSync(makeTempDir('lmc-migrate-claude-sec-'));
            const hostHome = join(root, 'host-home');
            const lmcHome = join(root, 'lmc-home');
            const hostClaudeDir = join(hostHome, '.claude');
            const targetClaudeDir = join(lmcHome, 'shared-profiles', 'acct_b', 'claude-home');
            const ws = join(lmcHome, 'shared-workspaces', 'acct_b', 'default');
            mkdirSync(ws, { recursive: true });

            const secretFile = join(root, 'secret.jsonl');
            writeFileSync(secretFile, '{"secret":true}\n');
            const projDir = join(hostClaudeDir, 'projects', '-any-proj');
            mkdirSync(projDir, { recursive: true });
            symlinkSync(secretFile, join(projDir, 'symlink-session.jsonl'));

            expect(migrateClaudeSessionIfAbsent({
                claudeSessionId: '../bad',
                targetClaudeConfigDir: targetClaudeDir,
                targetWorkspaceDir: ws,
                targetAccountId: 'acct_b',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                hostClaudeConfigDir: hostClaudeDir,
            })).toBe(false);

            expect(migrateClaudeSessionIfAbsent({
                claudeSessionId: 'symlink-session',
                targetClaudeConfigDir: targetClaudeDir,
                targetWorkspaceDir: ws,
                targetAccountId: 'acct_b',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                hostClaudeConfigDir: hostClaudeDir,
            })).toBe(false);
        });
    });

    describe('Codex (codex)', () => {
        it('migrates Host -> Member, archived_sessions, Member A -> Member B, and Member A -> Host without copying SQLite/auth', () => {
            const root = makeTempDir('lmc-migrate-codex-');
            const hostHome = join(root, 'host-home');
            const lmcHome = join(root, 'lmc-home');
            const hostCodexHome = join(hostHome, '.codex');
            const threadId = '01a126a4-6f49-7932-8941-2d84f84eb1a3';
            const otherThreadId = '01a126a4-0000-7000-8000-000000000000';
            const archivedId = '01a126a4-9999-7999-8999-999999999999';

            mkdirSync(join(hostCodexHome, 'sessions', '2026', '12', '03'), { recursive: true });
            mkdirSync(join(hostCodexHome, 'archived_sessions'), { recursive: true });
            writeFileSync(
                join(hostCodexHome, 'sessions', '2026', '12', '03', `rollout-2026-12-03T01-00-00-${threadId}.jsonl`),
                '{"type":"session_meta","payload":{"id":"host-v1"}}\n',
            );
            writeFileSync(
                join(hostCodexHome, 'sessions', '2026', '12', '03', `rollout-2026-12-03T01-00-00-${otherThreadId}.jsonl`),
                '{"other":true}\n',
            );
            writeFileSync(
                join(hostCodexHome, 'archived_sessions', `rollout-2026-11-01T00-00-00-${archivedId}.jsonl`),
                '{"archived":true}\n',
            );
            writeFileSync(join(hostCodexHome, 'state_5.sqlite'), 'HOST_SQLITE');
            writeFileSync(join(hostCodexHome, 'auth.json'), '{"token":"secret"}');

            // 1) Host -> Member A
            const codexHomeA = join(lmcHome, 'shared-profiles', 'acct_a', 'codex-home');
            expect(migrateCodexThreadIfAbsent({
                codexThreadId: threadId,
                targetCodexHomeDir: codexHomeA,
                sourceAccountId: 'acct_host',
                targetAccountId: 'acct_a',
                allowHostSource: true,
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                hostCodexHomeDir: hostCodexHome,
            })).toBe(true);

            const rolloutA = join(codexHomeA, 'sessions', '2026', '12', '03', `rollout-2026-12-03T01-00-00-${threadId}.jsonl`);
            expect(readFileSync(rolloutA, 'utf8')).toBe('{"type":"session_meta","payload":{"id":"host-v1"}}\n');
            expect(existsSync(join(codexHomeA, 'state_5.sqlite'))).toBe(false);
            expect(existsSync(join(codexHomeA, 'auth.json'))).toBe(false);
            expect(existsSync(join(codexHomeA, 'sessions', '2026', '12', '03', `rollout-2026-12-03T01-00-00-${otherThreadId}.jsonl`))).toBe(false);

            // Archived thread also migrates cleanly
            expect(migrateCodexThreadIfAbsent({
                codexThreadId: archivedId,
                targetCodexHomeDir: codexHomeA,
                sourceAccountId: 'acct_host',
                targetAccountId: 'acct_a',
                allowHostSource: true,
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                hostCodexHomeDir: hostCodexHome,
            })).toBe(true);
            expect(readFileSync(join(codexHomeA, 'archived_sessions', `rollout-2026-11-01T00-00-00-${archivedId}.jsonl`), 'utf8')).toBe('{"archived":true}\n');

            // Member A updates rollout
            writeFileSync(rolloutA, '{"type":"session_meta","payload":{"id":"member-a-v2"}}\n');

            // 2) Member A -> Member B prefers Member A over stale host
            const codexHomeB = join(lmcHome, 'shared-profiles', 'acct_b', 'codex-home');
            expect(migrateCodexThreadIfAbsent({
                codexThreadId: threadId,
                targetCodexHomeDir: codexHomeB,
                sourceAccountId: 'acct_a',
                targetAccountId: 'acct_b',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                hostCodexHomeDir: hostCodexHome,
            })).toBe(true);
            const rolloutB = join(codexHomeB, 'sessions', '2026', '12', '03', `rollout-2026-12-03T01-00-00-${threadId}.jsonl`);
            expect(readFileSync(rolloutB, 'utf8')).toBe('{"type":"session_meta","payload":{"id":"member-a-v2"}}\n');

            // Idempotency: even if B has newer rollout under a different date path, must not duplicate/overwrite
            writeFileSync(rolloutB, '{"type":"session_meta","payload":{"id":"member-b-v3"}}\n');
            expect(migrateCodexThreadIfAbsent({
                codexThreadId: threadId,
                targetCodexHomeDir: codexHomeB,
                sourceAccountId: 'acct_a',
                targetAccountId: 'acct_b',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                hostCodexHomeDir: hostCodexHome,
            })).toBe(false);
            expect(readFileSync(rolloutB, 'utf8')).toBe('{"type":"session_meta","payload":{"id":"member-b-v3"}}\n');

            // 3) Member B -> Host Owner (brand-new thread created by B)
            const bThreadId = '01a126a4-bbbb-7bbb-8bbb-bbbbbbbbbbbb';
            mkdirSync(join(codexHomeB, 'sessions', '2026', '12', '04'), { recursive: true });
            writeFileSync(
                join(codexHomeB, 'sessions', '2026', '12', '04', `rollout-2026-12-04T09-00-00-${bThreadId}.jsonl`),
                '{"createdBy":"member-b"}\n',
            );
            expect(migrateCodexThreadIfAbsent({
                codexThreadId: bThreadId,
                targetCodexHomeDir: hostCodexHome,
                sourceAccountId: 'acct_b',
                targetAccountId: null,
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                hostCodexHomeDir: hostCodexHome,
            })).toBe(true);
            expect(readFileSync(
                join(hostCodexHome, 'sessions', '2026', '12', '04', `rollout-2026-12-04T09-00-00-${bThreadId}.jsonl`),
                'utf8',
            )).toBe('{"createdBy":"member-b"}\n');
        });

        it('rejects unsafe thread IDs and skips symlinked rollout files', () => {
            const root = makeTempDir('lmc-migrate-codex-sec-');
            const hostHome = join(root, 'host-home');
            const lmcHome = join(root, 'lmc-home');
            const hostCodexHome = join(hostHome, '.codex');
            const targetCodexHome = join(lmcHome, 'shared-profiles', 'acct_b', 'codex-home');
            const secretFile = join(root, 'secret.jsonl');
            writeFileSync(secretFile, '{"secret":true}\n');
            mkdirSync(join(hostCodexHome, 'sessions', '2026', '12', '03'), { recursive: true });
            symlinkSync(secretFile, join(hostCodexHome, 'sessions', '2026', '12', '03', 'rollout-2026-12-03-symlink-thread.jsonl'));

            expect(migrateCodexThreadIfAbsent({
                codexThreadId: '../escape',
                targetCodexHomeDir: targetCodexHome,
                targetAccountId: 'acct_b',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                hostCodexHomeDir: hostCodexHome,
            })).toBe(false);

            expect(migrateCodexThreadIfAbsent({
                codexThreadId: 'symlink-thread',
                targetCodexHomeDir: targetCodexHome,
                targetAccountId: 'acct_b',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                hostCodexHomeDir: hostCodexHome,
            })).toBe(false);
        });
    });
});
