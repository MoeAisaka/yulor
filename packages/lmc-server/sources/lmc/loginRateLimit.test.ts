import { trustedProxies } from './trustedProxies';
import { it, expect, vi } from 'vitest';
import Fastify from 'fastify';
const { pairingRows } = vi.hoisted(() => ({ pairingRows: new Map<string, any>() }));
vi.mock('@/storage/db', () => ({ db: { terminalAuthRequest: {
 findUnique: vi.fn(async ({ where }: any) => pairingRows.get(where.publicKey) ?? null),
 deleteMany: vi.fn(async () => ({ count: 0 })),
 count: vi.fn(async () => pairingRows.size),
 upsert: vi.fn(async ({ where, create }: any) => {
  const row = pairingRows.get(where.publicKey) ?? { id: `r-${pairingRows.size}`, ...create, createdAt: new Date(), consumedAt: null, response: null, responseAccountId: null };
  pairingRows.set(where.publicKey, row);
  return row;
 }),
} } }));
vi.mock('@/lmc/auth', () => ({ lmcAuth: { login: vi.fn(async (_u: string,p: string) => p === 'valid' ? {token:'synthetic'} : null) }, authRevocations: {} }));
import { lmcAuthRoutes } from './routes';
it('keeps legitimate proxy clients independent after a login lockout',async()=>{
 const origin = new URL(process.env.LMC_PUBLIC_ORIGIN || 'http://127.0.0.1:4193').origin;
 const app=Fastify({trustProxy: trustedProxies()});lmcAuthRoutes(app);
 try {
 for(let i=0;i<10;i++)expect((await app.inject({method:'POST',url:'/v1/lmc/login',remoteAddress:'127.0.0.1',headers:{origin,'x-forwarded-for':'192.0.2.10'},payload:{username:'attacker',password:'wrong'}})).statusCode).toBe(401);
 const response=await app.inject({method:'POST',url:'/v1/lmc/login',remoteAddress:'127.0.0.1',headers:{origin,'x-forwarded-for':'192.0.2.11'},payload:{username:'legitimate',password:'valid'}});

 expect(response.statusCode).toBe(200);
 } finally {await app.close();}
});

it('does not trust forwarded IPs from a direct external client', async () => {
 const app=Fastify({trustProxy: trustedProxies()});
 app.get('/', req => ({ip:req.ip}));
 try {
 const res=await app.inject({url:'/',remoteAddress:'192.0.2.10',headers:{'x-forwarded-for':'192.0.2.11'}});
 expect(res.json().ip).toBe('192.0.2.10');
 } finally {await app.close();}
});

const loginOrigin = () => new URL(process.env.LMC_PUBLIC_ORIGIN || 'http://127.0.0.1:4193').origin;
const loginFrom = (app: ReturnType<typeof Fastify>, ip: string, username: string, password: string) =>
 app.inject({method:'POST',url:'/v1/lmc/login',remoteAddress:'127.0.0.1',headers:{origin:loginOrigin(),'x-forwarded-for':ip},payload:{username,password}});

it('locks a user out per (IP, user) only: an attacker IP cannot lock the member out from their own address or block colleagues behind a shared NAT IP', async () => {
 const app=Fastify({trustProxy: trustedProxies()});lmcAuthRoutes(app);
 try {
 for(let i=0;i<20;i++)expect((await loginFrom(app,'192.0.2.20','victim','wrong')).statusCode).toBe(401);
 expect((await loginFrom(app,'192.0.2.20','victim','wrong')).statusCode).toBe(429);
 // A colleague sharing the same office NAT IP can still sign in cleanly.
 expect((await loginFrom(app,'192.0.2.20','colleague','valid')).statusCode).toBe(200);
 // The victim can still sign in from another address.
 expect((await loginFrom(app,'192.0.2.21','victim','valid')).statusCode).toBe(200);
 } finally {await app.close();}
});

it('caps distributed guessing of one user at 100 attempts per window across all addresses', async () => {
 const app=Fastify({trustProxy: trustedProxies()});lmcAuthRoutes(app);
 try {
 for(let i=0;i<100;i++)expect((await loginFrom(app,`198.51.100.${i+1}`,'Target','wrong')).statusCode).toBe(401);
 // The global per-user cap is case-insensitive and applies from a fresh address too.
 expect((await loginFrom(app,'203.0.113.200','target','valid')).statusCode).toBe(429);
 // Other users are unaffected.
 expect((await loginFrom(app,'203.0.113.201','someone-else','valid')).statusCode).toBe(200);
 } finally {await app.close();}
});

it('rate-limits new device pairing requests per IP (200 / 5 min) while existing requests keep polling', async () => {
 pairingRows.clear();
 const app=Fastify({trustProxy: trustedProxies()});lmcAuthRoutes(app);
 const key = (i: number) => {
  const buf = Buffer.alloc(32, 0);
  buf.writeUInt16BE(i, 0);
  return buf.toString('base64');
 };
 const proof = 'p'.repeat(43);
 const pair = (ip: string, publicKey: string) => app.inject({method:'POST',url:'/v1/auth/request',remoteAddress:'127.0.0.1',headers:{'x-forwarded-for':ip},payload:{publicKey,pollSecret:proof,supportsV2:true}});
 try {
 for(let i=0;i<200;i++)expect((await pair('192.0.2.30',key(i))).statusCode).toBe(200);
 const flooded = await pair('192.0.2.30',key(300));
 expect(flooded.statusCode).toBe(429);
 // A pending request from the same address can still be polled (the CLI polls once a second).
 for(let i=0;i<120;i++)expect((await pair('192.0.2.30',key(0))).json().state).toBe('requested');
 // Another address is unaffected.
 expect((await pair('192.0.2.31',key(301))).statusCode).toBe(200);
 } finally {await app.close();}
});
