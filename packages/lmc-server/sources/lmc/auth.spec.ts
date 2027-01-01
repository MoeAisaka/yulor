import { afterAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { db } from '@/storage/db';
import { lmcAuth, PERMANENT_LOGIN_EXPIRES_AT } from './auth';
const users: string[]=[];
afterAll(async()=> { for(const id of users) { await db.lmcLogin.deleteMany({where:{accountId:id}}); await db.account.delete({where:{id}}); } await db.$disconnect(); });
describe('LMC local authentication',()=> {
 it('uses a stable encrypted account secret and revokes durable tokens',async()=> {
  const username='test-'+randomBytes(8).toString('hex');
  const password=randomBytes(24).toString('hex');
  const id=await lmcAuth.createAccount(username,password); users.push(id);
  expect(await lmcAuth.login(username,'wrong-password')).toBeNull();
  const first=await lmcAuth.login(username,password); expect(first).not.toBeNull();
  const second=await lmcAuth.login(username,password); expect(second!.secret).toBe(first!.secret);
  const account=await db.account.findUniqueOrThrow({where:{id}});
  expect(account.lmcSecret).not.toContain(first!.secret);
  expect(account.lmcPasswordHash).not.toContain(password);
  expect(await lmcAuth.verifyToken(first!.token)).toMatchObject({userId:id});
  await lmcAuth.invalidateToken(first!.token);
  expect(await lmcAuth.verifyToken(first!.token)).toBeNull();
  expect(await lmcAuth.verifyToken(second!.token)).toMatchObject({userId:id});
  await lmcAuth.invalidateUserTokens(id);
  expect(await lmcAuth.verifyToken(second!.token)).toBeNull();
 });
 it('revokes the finished order without invalidating the new order on the same specialist session', async () => {
  const id = await lmcAuth.createServiceAccount({ username: '__specialist__sp_' + randomBytes(8).toString('hex'), firstName: 'Test' });
  users.push(id);
  const mint = (run: string) => db.$transaction(tx => lmcAuth.createSessionToken(tx, id, 'session', 'machine',
   { specialistService: true, specialistRunId: run }));
  const old = await mint('sr_1234567890');
  const current = await mint('sr_1234567891');
  expect(await lmcAuth.revokeSpecialistSessionTokens(id, 'session', 'sr_1234567890')).toBe(1);
  expect(await lmcAuth.verifyToken(old)).toBeNull();
  expect(await lmcAuth.verifyToken(current)).toMatchObject({ userId: id, kind: 'session' });
 });
 it('rejects expired web tokens even while a prior lookup succeeded',async()=> {
  const id=await lmcAuth.createAccount('test-'+randomBytes(8).toString('hex'),randomBytes(24).toString('hex'));users.push(id);
  const token=await lmcAuth.createToken(id,undefined,'web');
  expect(await lmcAuth.verifyToken(token)).toMatchObject({userId:id,kind:'web'});
  await db.lmcLogin.updateMany({where:{accountId:id,kind:'web'},data:{expiresAt:new Date(0)}});
  expect(await lmcAuth.verifyToken(token)).toBeNull();
 });
 it('keeps device authorizations permanently valid until manually revoked',async()=> {
  const id=await lmcAuth.createAccount('test-'+randomBytes(8).toString('hex'),randomBytes(24).toString('hex'));users.push(id);
  const token=await lmcAuth.createToken(id,{pairing:'p1'},'device');
  const row=await db.lmcLogin.findFirstOrThrow({where:{accountId:id,kind:'device'}});
  expect(row.expiresAt.toISOString()).toBe(PERMANENT_LOGIN_EXPIRES_AT.toISOString());
  await db.lmcLogin.updateMany({where:{accountId:id,kind:'device'},data:{expiresAt:new Date(0)}});
  expect(await lmcAuth.verifyToken(token)).toMatchObject({userId:id,kind:'device',extras:{pairing:'p1'}});
  await lmcAuth.invalidateToken(token);
  expect(await lmcAuth.verifyToken(token)).toBeNull();
 });
});
