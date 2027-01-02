import { configuration } from '@/configuration';
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, writeFile, symlink, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { isUrlLike, resolveResourceFile, readResourceFile, registerResourceHandlers } from './resourceFiles';
const roots: string[] = [];
it('daemon serves bounded absolute reads and refuses relative paths and host actions', async () => {
 const dir = await setup(); const file = join(dir, 'preview.png'); await writeFile(file, 'fixture');
 let handler: any;
 registerResourceHandlers({ registerHandler: (_name: string, fn: any) => { handler = fn; } } as any, null);
 expect(await handler({ path: file, action: 'download' })).toMatchObject({ success: true, size: 7, content: 'Zml4dHVyZQ==', nextOffset: null });
 for (const data of [{ path: 'preview.png', action: 'download' }, { path: file, action: 'open-host' }, { path: dir, action: 'download' }]) {
  expect(await handler(data)).toMatchObject({ success: false });
 }
});
afterEach(async () => { for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true }); });
async function setup() { const dir = await mkdtemp(join(tmpdir(), 'lmc-resource-')); roots.push(dir); return dir; }
describe('scoped resource files', () => {
 it('returns binary contents without changing the file', async () => {
  const dir = await setup(); await writeFile(join(dir, 'a b.bin'), Buffer.from([0, 255, 10]));
  expect(await readResourceFile(dir, 'a b.bin')).toEqual({ name: 'a b.bin', content: 'AP8K', size: 3 });
 });
 it('reads files outside the project, directly and through a symlink', async () => {
  const dir = await setup(); const other = await setup(); await writeFile(join(other,'secret'), 'test');
  await symlink(join(other,'secret'), join(dir,'link'));
  const target = await realpath(join(other,'secret'));
  expect(await resolveResourceFile(dir, join(other,'secret'))).toBe(target);
  expect(await resolveResourceFile(dir, 'link')).toBe(target);
  expect(await resolveResourceFile(dir, join('..', basename(other), 'secret'))).toBe(target);
 });
 it('treats a drive letter as a path and every scheme as a URL', () => {
  for (const path of ['D:/Services/LLM/shot.png', 'C:\\Users\\alice\\shot.png', 'out/shot.png', '/tmp/shot.png']) expect(isUrlLike(path)).toBe(false);
  for (const path of ['https://example.com/a.png', 'file:///tmp/a.png', 'mailto:a@b', 'data:image/png;base64,AA', 'd:relative.png']) expect(isUrlLike(path)).toBe(true);
 });
 it('rejects directories, nonexistent files, URLs and oversized downloads', async () => {
  const dir = await setup(); await writeFile(join(dir,'large'), '12345');
  for (const path of ['.', 'missing', 'https://example.com']) await expect(resolveResourceFile(dir,path)).rejects.toThrow();
  await expect(readResourceFile(dir,'large',4)).rejects.toThrow('文件过大');
 });
});

it('reads bounded chunks and rejects a changed file between chunks', async()=>{
 const dir=await setup();await writeFile(join(dir,'file'),'abcdef');
 const {readResourceChunk}=await import('./resourceFiles');
 const first=await readResourceChunk(dir,'file',0,undefined,3);
 expect(first.content).toBe('YWJj');expect(first.nextOffset).toBe(3);
 await writeFile(join(dir,'file'),'changed length');
 await expect(readResourceChunk(dir,'file',3,first.revision,3)).rejects.toThrow('文件已变化');
});

it('confines shared-scope resource-file reads & open-host strictly inside the session root and requires revision on offset>0', async () => {
 const ws = await setup();
 const outside = await setup();
 await writeFile(join(ws, 'render.jpg'), 'img-bytes');
 await writeFile(join(ws, 'evil.command'), '#!/bin/sh\necho pwn');
 await writeFile(join(outside, 'id_rsa'), 'PRIVATE-KEY');
 await symlink(join(outside, 'id_rsa'), join(ws, 'escape-link'));

 let handler: any;
 registerResourceHandlers({ registerHandler: (_name: string, fn: any) => { handler = fn; } } as any, ws);

 // Inside-workspace download succeeds
 const ok = await handler({ path: 'render.jpg', action: 'download', __lmcSharedScope: true });
 expect(ok).toMatchObject({ success: true, name: 'render.jpg' });

 // Outside absolute path, traversal, and escaping symlink are all blocked
 for (const badPath of [join(outside, 'id_rsa'), join('..', basename(outside), 'id_rsa'), 'escape-link']) {
  const res = await handler({ path: badPath, action: 'download', __lmcSharedScope: true });
  expect(res.success).toBe(false);
  expect(res.error).toContain('工作目录内');
 }

 // offset > 0 without revision is rejected under shared confinement (prevents audit evasion)
 const noRev = await handler({ path: 'render.jpg', action: 'download', offset: 1, __lmcSharedScope: true });
 expect(noRev.success).toBe(false);
 expect(noRev.error).toContain('版本校验');

 // open-host blocks executable/launcher extensions under shared confinement
 if (process.platform === 'darwin') {
  const blockedExec = await handler({ path: 'evil.command', action: 'open-host', __lmcSharedScope: true });
  expect(blockedExec.success).toBe(false);
  expect(blockedExec.error).toContain('可执行');
 }
});

it('allows shared-member owner strictly read-only download of own plan/artifact subdirs while blocking credentials, sibling profiles, escapes, non-owners, and open-host', async ({ onTestFinished }) => {
 const ws = await setup();
 const lmcHome = await setup();
 const prevEnv = {
  LMC_HOME_DIR: process.env.LMC_HOME_DIR,
  LMC_SHARED_ACCOUNT_ID: process.env.LMC_SHARED_ACCOUNT_ID,
  LMC_SHARED_USER_ROOT: process.env.LMC_SHARED_USER_ROOT,
  LMC_SHARED_WORKSPACE_ROOT: process.env.LMC_SHARED_WORKSPACE_ROOT,
 };
 try {
  const { mkdir } = await import('node:fs/promises');
  const ownProfile = join(lmcHome, 'shared-profiles', 'acct-owner-01');
  const siblingProfile = join(lmcHome, 'shared-profiles', 'acct-other-02');
  const agyBrain = join(ownProfile, 'agy-home', '.gemini', 'antigravity-cli', 'brain', 'conv-1');
  const claudePlans = join(ownProfile, 'claude-home', 'plans');
  const codexPlans = join(ownProfile, 'codex-home', 'plans');
  const siblingBrain = join(siblingProfile, 'agy-home', '.gemini', 'antigravity-cli', 'brain', 'conv-2');
  await mkdir(agyBrain, { recursive: true });
  await mkdir(claudePlans, { recursive: true });
  await mkdir(codexPlans, { recursive: true });
  await mkdir(siblingBrain, { recursive: true });

  const agyPlan = join(agyBrain, 'implementation_plan.md');
  const claudePlan = join(claudePlans, 'refactor.md');
  const codexPlan = join(codexPlans, 'rollout.md');
  const oauthSecret = join(ownProfile, 'agy-home', '.gemini', 'oauth_creds.json');
  const claudeSecret = join(ownProfile, 'claude-home', '.credentials.json');
  const siblingPlan = join(siblingBrain, 'implementation_plan.md');
  const escapeLink = join(agyBrain, 'leak-secret.md');
  await writeFile(agyPlan, '# Plan A\n');
  await writeFile(claudePlan, '# Plan B\n');
  await writeFile(codexPlan, '# Plan C\n');
  await writeFile(oauthSecret, '{"token":"TOP_SECRET"}');
  await writeFile(claudeSecret, '{"token":"CLAUDE_SECRET"}');
  await writeFile(siblingPlan, '# Sibling Private Plan\n');
  await symlink(oauthSecret, escapeLink);

  // The Linux mount policy uses the startup configuration, not just the current environment.
  const previousHome = configuration.lmcHomeDir;
  onTestFinished(() => { Object.assign(configuration, { lmcHomeDir: previousHome }); });
  Object.assign(configuration, { lmcHomeDir: lmcHome });
  process.env.LMC_HOME_DIR = lmcHome;
  process.env.LMC_SHARED_ACCOUNT_ID = 'acct-owner-01';
  process.env.LMC_SHARED_USER_ROOT = ws;
  process.env.LMC_SHARED_WORKSPACE_ROOT = ws;

  let handler: any;
  registerResourceHandlers({ registerHandler: (_name: string, fn: any) => { handler = fn; } } as any, ws);

  // Positive: owner reads own plan/artifact files via download
  for (const [planPath, expected] of [
   [agyPlan, '# Plan A\n'],
   [claudePlan, '# Plan B\n'],
   [codexPlan, '# Plan C\n'],
  ] as const) {
   const res = await handler({ path: planPath, action: 'download', __lmcSharedScope: true, __lmcCallerIsOwner: true });
   expect(res.success, planPath).toBe(true);
   expect(Buffer.from(res.content, 'base64').toString('utf8')).toBe(expected);
  }

  // Negative: non-owner collaborator in shared session CANNOT read owner's plan artifacts
  const collabRes = await handler({ path: agyPlan, action: 'download', __lmcSharedScope: true, __lmcCallerIsOwner: false });
  expect(collabRes.success).toBe(false);
  const collabDefaultRes = await handler({ path: agyPlan, action: 'download', __lmcSharedScope: true });
  expect(collabDefaultRes.success).toBe(false);

  // Negative: credentials, sibling profile, and symlink escapes are all blocked even for owner
  for (const badPath of [oauthSecret, claudeSecret, siblingPlan, escapeLink]) {
   const res = await handler({ path: badPath, action: 'download', __lmcSharedScope: true, __lmcCallerIsOwner: true });
   expect(res.success, badPath).toBe(false);
  }

  // Negative: open-host is NEVER allowed on plan artifact dirs
  const openHostRes = await handler({ path: agyPlan, action: 'open-host', __lmcSharedScope: true, __lmcCallerIsOwner: true });
  expect(openHostRes.success).toBe(false);
 } finally {
  for (const [k, v] of Object.entries(prevEnv)) {
   if (v === undefined) delete process.env[k];
   else process.env[k] = v;
  }
 }
});

it('allows bounded prefixOnly head reads on >100MiB files while keeping normal downloads capped at 100MiB', async () => {
 const ws = await setup();
 const { truncate } = await import('node:fs/promises');
 const { RESOURCE_PREFIX_PREVIEW_LIMIT } = await import('./resourceFiles');
 const huge = join(ws, 'huge.log');
 await writeFile(huge, 'LINE-001\nLINE-002\n');
 // Sparse 105 MiB file (> 100 MiB RESOURCE_LIMIT)
 const targetSize = 105 * 1024 * 1024;
 await truncate(huge, targetSize);

 let handler: any;
 registerResourceHandlers({ registerHandler: (_name: string, fn: any) => { handler = fn; } } as any, ws);

 // Normal full download rejects >100 MiB
 const normalRes = await handler({ path: 'huge.log', action: 'download', __lmcSharedScope: true, __lmcCallerIsOwner: true });
 expect(normalRes.success).toBe(false);
 expect(normalRes.error).toContain('文件过大');

 // prefixOnly: true reads bounded leading bytes with exact total size and nextOffset: null
 const prefixRes = await handler({ path: 'huge.log', action: 'download', prefixOnly: true, __lmcSharedScope: true, __lmcCallerIsOwner: true });
 expect(prefixRes.success).toBe(true);
 expect(prefixRes.size).toBe(targetSize);
 expect(prefixRes.nextOffset).toBeNull();
 const prefixBuf = Buffer.from(prefixRes.content, 'base64');
 expect(prefixBuf.byteLength).toBe(RESOURCE_PREFIX_PREVIEW_LIMIT);
 expect(prefixBuf.subarray(0, 18).toString('utf8')).toBe('LINE-001\nLINE-002\n');

 // prefixOnly rejects non-zero offset
 const badOffset = await handler({ path: 'huge.log', action: 'download', prefixOnly: true, offset: 1024, __lmcSharedScope: true, __lmcCallerIsOwner: true });
 expect(badOffset.success).toBe(false);
});
