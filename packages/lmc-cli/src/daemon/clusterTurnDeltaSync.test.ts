import { afterEach, describe, expect, it } from 'vitest';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
    classifyClusterHealthError,
    createClusterTurnSyncer,
    decryptClusterChunk,
    encryptClusterChunk,
    locateClusterNativeSourceFile,
    pullAndRestoreClusterSync,
    pushTurnDelta,
    reportClusterHealthSignal,
    resolveClusterEnginePaths,
    resolveClusterRestoreTarget,
    restoreClusterNativeThreadForRun,
    type ClusterSyncCursor,
    type ClusterSyncHttp,
} from './clusterTurnDeltaSync';

const dirs: string[] = [];
function tempDir(): string {
    const d = mkdtempSync(join(tmpdir(), 'lmc-cluster-sync-'));
    dirs.push(d);
    return d;
}
afterEach(() => {
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

/** Minimal in-memory vault with the server's lease/offset semantics. */
function fakeVault() {
    const state = { leaseEpoch: 0, headSeq: 0, headByteOffset: 0, engine: '', nativeSessionId: '', codexRelPath: undefined as string | undefined, chunks: [] as any[] };
    const posts: Array<{ url: string; body: any }> = [];
    const gets: string[] = [];
    const http: ClusterSyncHttp = {
        async post(url, body: any) {
            posts.push({ url, body });
            if (url.endsWith('/health-signal')) return { status: 200, data: { ok: true } };
            if (body.leaseEpoch < state.leaseEpoch) return { status: 409, data: { code: 'stale_lease', currentLeaseEpoch: state.leaseEpoch } };
            if (state.headSeq === 0 && body.kind !== 'full') return { status: 409, data: { code: 'needs_full' } };
            if (body.kind === 'append' && body.byteOffset !== state.headByteOffset) return { status: 409, data: { code: 'offset_mismatch' } };
            state.headSeq += 1;
            state.leaseEpoch = Math.max(state.leaseEpoch, body.leaseEpoch);
            state.engine = body.engine;
            state.nativeSessionId = body.nativeSessionId;
            if (body.codexRelPath) state.codexRelPath = body.codexRelPath;
            if (body.kind === 'full') state.chunks = [];
            state.chunks.push({ ...body, seq: state.headSeq });
            if (body.kind !== 'agy-steps') state.headByteOffset = body.byteOffset + body.byteLength;
            return { status: 200, data: { seq: state.headSeq, leaseEpoch: state.leaseEpoch, needsCompaction: false } };
        },
        async get(url) {
            gets.push(url);
            if (state.headSeq === 0) return { status: 200, data: { hasVault: false } };
            const m = /[?&]sinceSeq=(\d+)/.exec(url);
            const sinceSeq = m ? Number(m[1]) : 0;
            return {
                status: 200,
                data: {
                    hasVault: true,
                    meta: {
                        engine: state.engine,
                        nativeSessionId: state.nativeSessionId,
                        codexRelPath: state.codexRelPath,
                        headSeq: state.headSeq,
                        leaseEpoch: state.leaseEpoch,
                    },
                    chunks: state.chunks.filter((c) => c.seq > sinceSeq),
                },
            };
        },
    };
    return { state, http, posts, gets };
}

const key = randomBytes(32).toString('base64');
const fresh: ClusterSyncCursor = { lastByteOffset: 0, headHash: null, lastStepIdx: null };

describe('cluster turn delta sync', () => {
    it('encrypts with AES-256-GCM and rejects tampered chunks', () => {
        const enc = encryptClusterChunk(Buffer.from('hello'), key);
        expect(decryptClusterChunk(enc, key).toString()).toBe('hello');
        const tampered = Buffer.from(enc.ciphertextBase64, 'base64');
        tampered[0] ^= 0xff;
        expect(() => decryptClusterChunk({ ...enc, ciphertextBase64: tampered.toString('base64') }, key)).toThrow();
        expect(() => decryptClusterChunk({ ...enc, sha256: 'f'.repeat(64) }, key)).toThrow();
        expect(() => decryptClusterChunk(enc, randomBytes(32).toString('base64'))).toThrow();
    });

    it('pushes a full snapshot first, then only appended bytes, then full again after truncation', async () => {
        const vault = fakeVault();
        const dir = tempDir();
        const file = join(dir, 'native.jsonl');
        writeFileSync(file, '{"a":1}\n'.repeat(50));
        const base = { serverUrl: 'http://server', token: 't', sessionId: 's1', keyBase64: key, leaseEpoch: 1, engine: 'claude' as const, nativeSessionId: 'n1', filePath: file, http: vault.http };
        const first = await pushTurnDelta({ ...base, cursor: fresh });
        expect(first).toMatchObject({ status: 'pushed', kind: 'full' });
        appendFileSync(file, '{"b":2}\n');
        const second = await pushTurnDelta({ ...base, cursor: (first as any).cursor });
        expect(second).toMatchObject({ status: 'pushed', kind: 'append' });
        expect(vault.posts[1].body.byteLength).toBe(8);
        expect(vault.posts[1].body.byteOffset).toBe(400);
        expect((await pushTurnDelta({ ...base, cursor: (second as any).cursor })).status).toBe('noop');
        writeFileSync(file, '{"rotated":true}\n');
        const third = await pushTurnDelta({ ...base, cursor: (second as any).cursor });
        expect(third).toMatchObject({ status: 'pushed', kind: 'full' });
        expect(JSON.stringify(vault.posts.map((p) => p.body))).not.toContain('rotated');
    });

    it('round-trips push -> pull -> atomic restore inside the member store for claude', async () => {
        const vault = fakeVault();
        const src = tempDir();
        const file = join(src, 'n1.jsonl');
        writeFileSync(file, 'line-1\n');
        const syncer = createClusterTurnSyncer({
            serverUrl: 'http://server', token: 't', sessionId: 's1', keyBase64: key, leaseEpoch: 1, engine: 'claude',
            resolveNative: () => ({ nativeSessionId: 'n1', filePath: file }), http: vault.http,
        });
        syncer.onTurnEnd();
        await syncer.flush();
        appendFileSync(file, 'line-2\n');
        syncer.onTurnEnd();
        await syncer.flush();
        expect(vault.state.chunks.map((c) => c.kind)).toEqual(['full', 'append']);

        const home = tempDir();
        const target = resolveClusterRestoreTarget({ engine: 'claude', homeDir: home, workspaceDir: '/work/member/proj', env: {} });
        const restored = await pullAndRestoreClusterSync({
            serverUrl: 'http://server', token: 't2', sessionId: 's1', keyBase64: key, engine: 'claude',
            storeRoot: target.storeRoot, resolveTarget: target.resolveTarget, http: vault.http,
        });
        expect(restored.ok).toBe(true);
        if (!restored.ok) return;
        expect(restored.targetPath.startsWith(target.storeRoot)).toBe(true);
        expect(readFileSync(restored.targetPath, 'utf8')).toBe('line-1\nline-2\n');
    });

    it('stops syncing after a 409 stale_lease (fenced)', async () => {
        const vault = fakeVault();
        vault.state.leaseEpoch = 5;
        const dir = tempDir();
        const file = join(dir, 'x.jsonl');
        writeFileSync(file, 'x\n');
        const syncer = createClusterTurnSyncer({
            serverUrl: 'http://server', token: 't', sessionId: 's1', keyBase64: key, leaseEpoch: 1, engine: 'codex',
            resolveNative: () => ({ nativeSessionId: 'n1', filePath: file }), http: vault.http,
        });
        syncer.onTurnEnd();
        await syncer.flush();
        expect(syncer.fenced).toBe(true);
        appendFileSync(file, 'y\n');
        syncer.onTurnEnd();
        await syncer.flush();
        expect(vault.posts).toHaveLength(1);
    });

    it('rejects traversal / symlinked restore paths and degrades gracefully', async () => {
        const vault = fakeVault();
        const dir = tempDir();
        const file = join(dir, 'x.jsonl');
        writeFileSync(file, 'x\n');
        await pushTurnDelta({ serverUrl: 'http://s', token: 't', sessionId: 's1', keyBase64: key, leaseEpoch: 1, engine: 'codex', nativeSessionId: 'n1', filePath: file, codexRelPath: 'sessions/2026/x.jsonl', cursor: fresh, http: vault.http });
        const home = tempDir();
        const escape = await pullAndRestoreClusterSync({
            serverUrl: 'http://s', token: 't', sessionId: 's1', keyBase64: key, engine: 'codex',
            storeRoot: join(home, '.codex', 'sessions'), resolveTarget: () => join(home, 'evil.jsonl'), http: vault.http,
        });
        expect(escape).toEqual({ ok: false, reason: 'unsafe_path' });
        vault.state.codexRelPath = '../../etc/passwd';
        const traversal = await pullAndRestoreClusterSync({
            serverUrl: 'http://s', token: 't', sessionId: 's1', keyBase64: key, engine: 'codex',
            storeRoot: join(home, '.codex', 'sessions'), resolveTarget: (m) => join(home, '.codex', ...(m.codexRelPath ?? '').split('/')), http: vault.http,
        });
        expect(traversal).toEqual({ ok: false, reason: 'unsafe_path' });
        vault.state.codexRelPath = 'sessions/link/x.jsonl';
        const outside = tempDir();
        mkdirSync(join(home, '.codex', 'sessions'), { recursive: true });
        symlinkSync(outside, join(home, '.codex', 'sessions', 'link'));
        const symlinked = await pullAndRestoreClusterSync({
            serverUrl: 'http://s', token: 't', sessionId: 's1', keyBase64: key, engine: 'codex',
            storeRoot: join(home, '.codex', 'sessions'), resolveTarget: (m) => join(home, '.codex', ...(m.codexRelPath ?? '').split('/')), http: vault.http,
        });
        expect(symlinked.ok).toBe(false);
        expect(existsSync(join(outside, 'x.jsonl'))).toBe(false);
        const wrongKey = await pullAndRestoreClusterSync({
            serverUrl: 'http://s', token: 't', sessionId: 's1', keyBase64: randomBytes(32).toString('base64'), engine: 'codex',
            storeRoot: join(home, '.codex', 'sessions'), resolveTarget: () => join(home, '.codex', 'sessions', 'ok.jsonl'), http: vault.http,
        });
        expect(wrongKey.ok).toBe(false);
        const empty = await pullAndRestoreClusterSync({
            serverUrl: 'http://s', token: 't', sessionId: 's2', keyBase64: key, engine: 'codex',
            storeRoot: home, resolveTarget: () => join(home, 'a'), http: fakeVault().http,
        });
        expect(empty).toEqual({ ok: false, reason: 'no_vault' });
    });

    it('classifies and reports health signals without throwing or false-triggering on prose', async () => {
        expect(classifyClusterHealthError('HTTP 401 Unauthorized')).toBe('auth_failed');
        expect(classifyClusterHealthError('429 Too Many Requests')).toBe('rate_limited');
        expect(classifyClusterHealthError('You have hit your usage limit')).toBe('quota_exhausted');
        expect(classifyClusterHealthError('Error: unsupported_country_region_territory')).toBe('region_restricted');
        expect(classifyClusterHealthError('This service is not available in your region')).toBe('region_restricted');
        expect(classifyClusterHealthError('proxy connect ECONNREFUSED 127.0.0.1:47336')).toBe('egress_unreachable');
        expect(classifyClusterHealthError('connect ECONNREFUSED 127.0.0.1:3000')).toBeNull();
        expect(classifyClusterHealthError('request failed: typeof response invalid')).toBeNull();
        expect(classifyClusterHealthError('Antigravity proxy unavailable on localhost.')).toBe('egress_unreachable');
        expect(classifyClusterHealthError('API error: request failed: Post "https://daily-cloudcode-pa.googleapis.com/...": EOF')).toBe('egress_unreachable');
        expect(classifyClusterHealthError('Let us design the authentication, region, and quota module cleanly')).toBeNull();
        expect(classifyClusterHealthError('syntax error')).toBeNull();
        const vault = fakeVault();
        reportClusterHealthSignal({ serverUrl: 'http://s', token: 't', kind: 'quota_exhausted', machineId: 'm1', engine: 'claude', poolId: 'p1', http: vault.http });
        reportClusterHealthSignal({ serverUrl: 'http://s', token: 't', kind: 'recovered', machineId: 'm1', engine: 'claude', scope: 'engine', http: vault.http });
        const failing: ClusterSyncHttp = { post: async () => { throw new Error('down'); }, get: async () => ({ status: 500, data: null }) };
        expect(() => reportClusterHealthSignal({ serverUrl: 'http://s', token: 't', kind: 'rate_limited', machineId: 'm1', http: failing })).not.toThrow();
        await new Promise((r) => setTimeout(r, 0));
        expect(vault.posts[0].body).toEqual({ kind: 'quota_exhausted', machineId: 'm1', engine: 'claude', poolId: 'p1' });
        expect(vault.posts[1].body).toEqual({ kind: 'recovered', machineId: 'm1', engine: 'claude', scope: 'engine' });
    });

    it('preserves turns on A -> B -> A host return via incremental sinceSeq restore inside isolated member profile', async () => {
        const vault = fakeVault();
        const accountId = 'acct_member_1';
        const hostAHome = tempDir();
        const hostALmc = tempDir();
        const hostBHome = tempDir();
        const hostBLmc = tempDir();
        const wsA = join(hostALmc, 'ws-a');
        const wsB = join(hostBLmc, 'ws-b');
        mkdirSync(wsA, { recursive: true });
        mkdirSync(wsB, { recursive: true });

        // 1. Host A writes turn 1 inside member's isolated claude-home and pushes seq 1 (leaseEpoch 1).
        const pathsA = resolveClusterEnginePaths({ engine: 'claude', workspaceDir: wsA, homeDir: hostAHome, accountId, lmcHomeDir: hostALmc, env: {} });
        const fileA = pathsA.resolveTarget({ nativeSessionId: 'native-aba' });
        mkdirSync(join(fileA, '..'), { recursive: true });
        writeFileSync(fileA, '{"turn":1}\n');
        const syncerA1 = createClusterTurnSyncer({
            serverUrl: 'http://server', token: 'tA1', sessionId: 'sess-aba', keyBase64: key, leaseEpoch: 1, engine: 'claude',
            cursorDir: pathsA.cursorDir, tempDir: pathsA.tempDir,
            resolveNative: () => {
                const loc = locateClusterNativeSourceFile({ engine: 'claude', nativeSessionId: 'native-aba', workspaceDir: wsA, homeDir: hostAHome, accountId, lmcHomeDir: hostALmc, env: {} });
                return loc ? { nativeSessionId: 'native-aba', filePath: loc.absPath } : null;
            },
            http: vault.http,
        });
        syncerA1.onTurnEnd();
        await syncerA1.flush();
        expect(vault.state.headSeq).toBe(1);

        // 2. Rebalance to Host B (leaseEpoch 2): B pulls full vault, runs turn 2, pushes append seq 2.
        vault.state.leaseEpoch = 2;
        const okB = await restoreClusterNativeThreadForRun({
            serverUrl: 'http://server',
            run: { sessionId: 'sess-aba', accountId, engine: 'claude', token: 'tB', key, resume: true, clusterLeaseEpoch: 2, clusterSync: { hasVault: true, headSeq: 1, nativeSessionId: 'native-aba' } },
            workspaceDir: wsB, homeDir: hostBHome, lmcHomeDir: hostBLmc, env: {}, http: vault.http,
        });
        expect(okB).toBe(true);
        const pathsB = resolveClusterEnginePaths({ engine: 'claude', workspaceDir: wsB, homeDir: hostBHome, accountId, lmcHomeDir: hostBLmc, env: {} });
        const fileB = pathsB.resolveTarget({ nativeSessionId: 'native-aba' });
        expect(readFileSync(fileB, 'utf8')).toBe('{"turn":1}\n');
        // Never touches host owner's ~/.claude!
        expect(existsSync(join(hostBHome, '.claude'))).toBe(false);
        appendFileSync(fileB, '{"turn":2}\n');
        const syncerB = createClusterTurnSyncer({
            serverUrl: 'http://server', token: 'tB', sessionId: 'sess-aba', keyBase64: key, leaseEpoch: 2, engine: 'claude',
            cursorDir: pathsB.cursorDir, tempDir: pathsB.tempDir,
            resolveNative: () => ({ nativeSessionId: 'native-aba', filePath: fileB }),
            http: vault.http,
        });
        syncerB.onTurnEnd();
        await syncerB.flush();
        expect(vault.state.headSeq).toBe(2);
        expect(vault.state.chunks[1].kind).toBe('append');

        // 3. Return to Host A (leaseEpoch 3) where Host A STILL has stale turn 1 on disk!
        // Host A MUST NOT skip restore; it must pull ?sinceSeq=1 incrementally, keep turn 1+2, and push turn 3 as append!
        vault.state.leaseEpoch = 3;
        expect(readFileSync(fileA, 'utf8')).toBe('{"turn":1}\n');
        const okAReturn = await restoreClusterNativeThreadForRun({
            serverUrl: 'http://server',
            run: { sessionId: 'sess-aba', accountId, engine: 'claude', token: 'tA2', key, resume: true, clusterLeaseEpoch: 3, clusterSync: { hasVault: true, headSeq: 2, nativeSessionId: 'native-aba' } },
            workspaceDir: wsA, homeDir: hostAHome, lmcHomeDir: hostALmc, env: {}, http: vault.http,
        });
        expect(okAReturn).toBe(true);
        expect(vault.gets[vault.gets.length - 1]).toContain('sinceSeq=1');
        expect(readFileSync(fileA, 'utf8')).toBe('{"turn":1}\n{"turn":2}\n');

        // Turn 3 on returning Host A must append cleanly without clobbering turn 2!
        appendFileSync(fileA, '{"turn":3}\n');
        const syncerA2 = createClusterTurnSyncer({
            serverUrl: 'http://server', token: 'tA2', sessionId: 'sess-aba', keyBase64: key, leaseEpoch: 3, engine: 'claude',
            cursorDir: pathsA.cursorDir, tempDir: pathsA.tempDir,
            resolveNative: () => ({ nativeSessionId: 'native-aba', filePath: fileA }),
            http: vault.http,
        });
        syncerA2.onTurnEnd();
        await syncerA2.flush();
        expect(vault.state.headSeq).toBe(3);
        expect(vault.state.chunks.map((c) => c.kind)).toEqual(['full', 'append', 'append']);
    });

    it('preserves uncheckpointed Antigravity WAL frames on A -> B -> A incremental return and falls back on cursor mismatch', async () => {
        const modName = 'node:sqlite';
        const sqliteMod = await import(modName) as { DatabaseSync?: new (path: string, opts?: { readOnly?: boolean }) => any };
        if (!sqliteMod?.DatabaseSync) return;
        const { DatabaseSync } = sqliteMod;

        const vault = fakeVault();
        const accountId = 'acct_agy_wal';
        const hostAHome = tempDir();
        const hostALmc = tempDir();
        const hostBHome = tempDir();
        const hostBLmc = tempDir();
        const wsA = join(hostALmc, 'ws-a');
        const wsB = join(hostBLmc, 'ws-b');
        mkdirSync(wsA, { recursive: true });
        mkdirSync(wsB, { recursive: true });

        const pathsA = resolveClusterEnginePaths({ engine: 'agy', workspaceDir: wsA, homeDir: hostAHome, accountId, lmcHomeDir: hostALmc, env: {} });
        const dbPathA = pathsA.resolveTarget({ nativeSessionId: 'conv-wal-1' });
        mkdirSync(join(dbPathA, '..'), { recursive: true });

        // 1. Create Antigravity DB on Host A in WAL mode with autocheckpoint disabled so step 2 stays ONLY in `-wal`!
        const dbA = new DatabaseSync(dbPathA);
        dbA.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE steps (idx INTEGER PRIMARY KEY, body TEXT);');
        dbA.prepare('INSERT INTO steps (idx, body) VALUES (?, ?)').run(1, 'step-1-main');
        dbA.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        // Now commit step 2 strictly into the WAL sidecar (NOT checkpointed into main DB!).
        dbA.prepare('INSERT INTO steps (idx, body) VALUES (?, ?)').run(2, 'step-2-wal-only');

        // Keep an open read handle so SQLite does NOT auto-checkpoint on close!
        const walHolder = new DatabaseSync(dbPathA, { readOnly: true });
        walHolder.prepare('SELECT COUNT(*) FROM steps').all();
        dbA.close();
        expect(existsSync(`${dbPathA}-wal`)).toBe(true);

        // Push Host A state (VACUUM INTO captures both step 1 & uncheckpointed step 2 -> seq 1).
        const syncerA = createClusterTurnSyncer({
            serverUrl: 'http://server', token: 'tA', sessionId: 'sess-agy-wal', keyBase64: key, leaseEpoch: 1, engine: 'agy',
            cursorDir: pathsA.cursorDir, tempDir: pathsA.tempDir,
            resolveNative: () => ({ nativeSessionId: 'conv-wal-1', filePath: dbPathA }),
            http: vault.http,
        });
        syncerA.onTurnEnd();
        await syncerA.flush();
        expect(vault.state.headSeq).toBe(1);

        // 2. Failover to Host B (leaseEpoch 2): restore full vault, add step 3, push incremental agy-steps (seq 2).
        vault.state.leaseEpoch = 2;
        const okB = await restoreClusterNativeThreadForRun({
            serverUrl: 'http://server',
            run: { sessionId: 'sess-agy-wal', accountId, engine: 'agy', token: 'tB', key, resume: true, clusterLeaseEpoch: 2, clusterSync: { hasVault: true, headSeq: 1, nativeSessionId: 'conv-wal-1' } },
            workspaceDir: wsB, homeDir: hostBHome, lmcHomeDir: hostBLmc, env: {}, http: vault.http,
        });
        expect(okB).toBe(true);
        const pathsB = resolveClusterEnginePaths({ engine: 'agy', workspaceDir: wsB, homeDir: hostBHome, accountId, lmcHomeDir: hostBLmc, env: {} });
        const dbPathB = pathsB.resolveTarget({ nativeSessionId: 'conv-wal-1' });
        const dbB = new DatabaseSync(dbPathB);
        dbB.prepare('INSERT INTO steps (idx, body) VALUES (?, ?)').run(3, 'step-3-from-B');
        dbB.close();
        const syncerB = createClusterTurnSyncer({
            serverUrl: 'http://server', token: 'tB', sessionId: 'sess-agy-wal', keyBase64: key, leaseEpoch: 2, engine: 'agy',
            cursorDir: pathsB.cursorDir, tempDir: pathsB.tempDir,
            resolveNative: () => ({ nativeSessionId: 'conv-wal-1', filePath: dbPathB }),
            http: vault.http,
        });
        syncerB.onTurnEnd();
        await syncerB.flush();
        expect(vault.state.headSeq).toBe(2);
        expect(vault.state.chunks[1].kind).toBe('agy-steps');

        // 3. Return to Host A while `${dbPathA}-wal` STILL holds uncheckpointed step 2!
        vault.state.leaseEpoch = 3;
        const okAReturn = await restoreClusterNativeThreadForRun({
            serverUrl: 'http://server',
            run: { sessionId: 'sess-agy-wal', accountId, engine: 'agy', token: 'tA2', key, resume: true, clusterLeaseEpoch: 3, clusterSync: { hasVault: true, headSeq: 2, nativeSessionId: 'conv-wal-1' } },
            workspaceDir: wsA, homeDir: hostAHome, lmcHomeDir: hostALmc, env: {}, http: vault.http,
        });
        walHolder.close();
        expect(okAReturn).toBe(true);
        // Verify incremental ?sinceSeq=1 pull succeeded AND step 1 + WAL-only step 2 + B's step 3 are ALL present!
        expect(vault.gets[vault.gets.length - 1]).toContain('sinceSeq=1');
        const verifyA = new DatabaseSync(dbPathA, { readOnly: true });
        const rows = verifyA.prepare('SELECT idx, body FROM steps ORDER BY idx ASC').all();
        verifyA.close();
        expect(rows).toEqual([
            { idx: 1, body: 'step-1-main' },
            { idx: 2, body: 'step-2-wal-only' },
            { idx: 3, body: 'step-3-from-B' },
        ]);
    });
});
