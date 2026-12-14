import { it, expect } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RefreshJournal } from './refreshJournal';
it('retains accepted handoffs across daemon restart and updates atomically', async () => {
 const dir = await mkdtemp(join(tmpdir(), 'lmc-refresh-'));
 try {
  const first = new RefreshJournal(dir);
  await first.put({ sessionId:'test', pid:123, options:{receiveSeq:9}, state:'waiting', updatedAt:1 });
  const restarted = new RefreshJournal(dir);
  expect(await restarted.list()).toEqual([{sessionId:'test',pid:123,options:{receiveSeq:9},state:'waiting',updatedAt:1}]);
  await restarted.put({sessionId:'test',pid:123,options:{receiveSeq:9},state:'error',error:'认证失败',updatedAt:2});
  expect((await first.list())[0].state).toBe('error');
  await first.remove('test'); expect(await restarted.list()).toEqual([]);
 } finally { await rm(dir,{recursive:true,force:true}); }
});
it('rejects invalid job identities instead of writing outside its journal', async () => {
 const dir = await mkdtemp(join(tmpdir(), 'lmc-refresh-'));
 try { await expect(new RefreshJournal(dir).put({sessionId:'../bad',pid:1,options:{},state:'waiting',updatedAt:1})).rejects.toThrow(); }
 finally { await rm(dir,{recursive:true,force:true}); }
});
it('tolerates corrupt journal files in list() and prunes expired/corrupt entries while preserving active jobs', async () => {
 const dir = await mkdtemp(join(tmpdir(), 'lmc-refresh-'));
 try {
  const journal = new RefreshJournal(dir);
  const now = 10_000_000_000;
  await journal.put({ sessionId: 'old-error', pid: 100, options: {}, state: 'error', updatedAt: now - 25 * 60 * 60_000, error: 'old' });
  await journal.put({ sessionId: 'fresh-error', pid: 101, options: {}, state: 'error', updatedAt: now - 60_000, error: 'fresh' });
  await journal.put({ sessionId: 'dead-waiting', pid: 102, options: {}, state: 'waiting', updatedAt: now - 2 * 60 * 60_000 });
  await journal.put({ sessionId: 'alive-waiting', pid: 103, options: {}, state: 'waiting', updatedAt: now - 2 * 60 * 60_000 });
  await journal.put({ sessionId: 'inflight-waiting', pid: 104, options: {}, state: 'waiting', updatedAt: now - 2 * 60 * 60_000 });
  await writeFile(join(dir, 'corrupt.json'), '{not-valid-json');

  const listed = await journal.list();
  expect(listed.map(j => j.sessionId).sort()).toEqual(['alive-waiting', 'dead-waiting', 'fresh-error', 'inflight-waiting', 'old-error']);

  const removed = await journal.pruneStale({
   now,
   isAlive: pid => pid === 103,
   isInFlight: id => id === 'inflight-waiting',
  });
  expect(removed).toBe(3); // old-error, dead-waiting, corrupt.json
  expect((await journal.list()).map(j => j.sessionId).sort()).toEqual(['alive-waiting', 'fresh-error', 'inflight-waiting']);
 } finally { await rm(dir, { recursive: true, force: true }); }
});
