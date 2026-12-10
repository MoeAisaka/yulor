import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { db } from '@/storage/db';
import { lmcAuth, authRevocations } from './auth';
import {
    getFirstRunSetupStatus,
    markFirstRunSetupCompleted,
    verifyFirstRunSetupToken,
} from './firstRunSetup';
import { registerLmcIdentityRoute } from './identityRoute';
import { registerInternalIdentityRoutes } from './internalIdentityRoute';
import { registerAccountRoutes } from './access/routes';
import { accountsService } from './access/accounts';
import { registerResourceRoutes } from './access/resourceRoutes';
import { registerCommandRoutes } from './access/commandRoutes';
import { registerDeviceRunRoutes } from './access/deviceRuns';
import { multiAccountEnabled, resourcesService } from './access/resources';
import { notifyAccountAccessChanged } from './access/sessionNotifications';
import { registerMarketplaceRoutes } from './marketplace/routes';
import { AccessError } from './access/policy';
import { sharedMachineTarget } from './access/execution';
import { decryptResourceJson, encryptResourceJson } from './access/resourceCrypto';
import { registerHostNetworkRoutes } from './hostNetworkRoutes';
import { registerBotTriggerRoutes } from './botTriggerRoutes';
import type { Prisma } from '@/generated/client';

const digest = (s:string)=>createHash('sha256').update(s).digest('hex');
function safeHexEqual(a: string, b: string): boolean {
    if (a.length !== b.length || a.length === 0) return false;
    return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}
function checkRateBucket(
    map: Map<string, { count: number; until: number }>,
    key: string,
    maxAttempts: number,
    windowMs: number,
    maxBuckets = 10_000,
): boolean {
    const now = Date.now();
    if (map.size > 1000) {
        for (const [k, v] of map) if (v.until <= now) map.delete(k);
    }
    const existing = map.get(key);
    const bucket = existing && existing.until > now
        ? existing
        : { count: 0, until: now + windowMs };
    if (bucket.count >= maxAttempts) return false;
    if (!map.has(key) && map.size >= maxBuckets) {
        // Evict oldest bucket instead of globally locking out legitimate users.
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
    }
    bucket.count += 1;
    map.delete(key);
    map.set(key, bucket);
    return true;
}
const keySchema=z.string().regex(/^[A-Za-z0-9+/]{43}=$/);
const requestSchema=z.object({publicKey:keySchema,pollSecret:z.string().regex(/^[A-Za-z0-9_-]{43}$/),supportsV2:z.boolean().optional()});
const cookieToken=(request:FastifyRequest)=>request.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith('lmc_session='))?.slice(12)||'';
const bearer=(request:FastifyRequest)=>request.headers.authorization?.replace(/^Bearer /,'')||'';
const expired=(date:Date)=>date.getTime()<Date.now()-10*60_000;

export function lmcAuthRoutes(app:FastifyInstance<any, any, any, any>) {
    const origin=new URL(process.env.LMC_PUBLIC_ORIGIN||'http://127.0.0.1:4193').origin;
    const accessDeps = { enabled: multiAccountEnabled, origin, verifyToken: (token: string) => lmcAuth.verifyToken(token) };
    registerAccountRoutes(app, { ...accessDeps, accounts: accountsService });
    registerResourceRoutes(app, { ...accessDeps, resources: resourcesService });
    registerCommandRoutes(app, accessDeps);
    registerDeviceRunRoutes(app, accessDeps);
    registerMarketplaceRoutes(app, {
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        loadAccountRole: async (userId: string) => {
            const acct = await db.account.findUnique({ where: { id: userId }, select: { id: true, role: true, enabled: true } });
            if (!acct) return null;
            return {
                id: acct.id,
                role: multiAccountEnabled() ? acct.role : 'admin',
                enabled: acct.enabled,
            };
        },
        listTeamAccounts: async () => {
            const rows = await db.account.findMany({
                select: { id: true, username: true, role: true, enabled: true, createdAt: true },
                orderBy: { createdAt: 'asc' },
            });
            const multi = multiAccountEnabled();
            return rows.map((acct) => ({
                id: acct.id,
                username: acct.username ?? null,
                role: multi ? acct.role : 'admin',
                enabled: acct.enabled,
                createdAt: acct.createdAt.getTime(),
            }));
        },
        onAdminMutation: async ({ actorId, targetAccountId, action, detail }) => {
            if (multiAccountEnabled()) {
                try {
                    await db.lmcAccessAudit.create({
                        data: {
                            actorId,
                            targetId: targetAccountId ?? 'marketplace',
                            kind: 'account',
                            action,
                            after: (detail ?? {}) as unknown as Prisma.InputJsonValue,
                        },
                    });
                } catch {
                    // Best-effort audit record; never fail state persistence.
                }
                if (targetAccountId) {
                    notifyAccountAccessChanged([actorId, targetAccountId]);
                }
            }
        },
    });
    registerHostNetworkRoutes(app, {
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        loadAccount: async (userId: string) => {
            const acct = await db.account.findUnique({ where: { id: userId }, select: { id: true, role: true, enabled: true } });
            if (!acct) return null;
            return {
                id: acct.id,
                role: multiAccountEnabled() ? acct.role : 'admin',
                enabled: acct.enabled,
            };
        },
        callMachineHostNetworkRpc: async (actorUserId, machineId, payload, timeoutMs = 20_000) => {
            const machine = await db.machine.findUnique({ where: { id: machineId } });
            if (!machine) {
                throw new AccessError(404, 'machine_not_found', '找不到该宿主机');
            }
            if (!machine.dataEncryptionKey) {
                throw new AccessError(409, 'legacy_machine', '该宿主机密钥版本较旧，请升级 Agent 并重新配对');
            }
            let target;
            try {
                target = await sharedMachineTarget(machine.accountId, machineId);
            } catch (error) {
                if (error instanceof AccessError) {
                    throw new AccessError(
                        503,
                        'machine_offline',
                        '宿主机当前离线或 Agent 未连接，可使用下方离线一键脚本配置',
                    );
                }
                throw error;
            }
            const params = await db.$transaction((tx) =>
                lmcAuth.withResourceKey(
                    tx,
                    { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                    (key) => encryptResourceJson(key, { ...payload, actorUserId }),
                ),
            );
            let raw: unknown;
            try {
                raw = await target.timeout(timeoutMs).emitWithAck('rpc-request', {
                    method: `${machineId}:host-network-env`,
                    params,
                });
            } catch {
                throw new AccessError(504, 'host_network_rpc_timeout', '宿主机响应超时，请确认设备在线后重试或使用离线脚本');
            }
            if (typeof raw !== 'string') {
                throw new AccessError(
                    409,
                    'agent_upgrade_required',
                    '该宿主机 Agent 版本较旧，暂不支持在线风控体检与下发，请先升级 Agent 或使用离线脚本',
                );
            }
            const response = (await db.$transaction((tx) =>
                lmcAuth.withResourceKey(
                    tx,
                    { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                    (key) => decryptResourceJson(key, raw),
                ),
            )) as Record<string, unknown> | null;
            if (!response || typeof response !== 'object') {
                throw new AccessError(502, 'host_network_rpc_invalid', '宿主机返回了无效的网络环境响应');
            }
            if (typeof response.error === 'string' && response.ok !== true) {
                const isOldAgent =
                    response.error.includes('not found')
                    || response.error.includes('Unsupported')
                    || response.error.includes('RPC method not available');
                throw new AccessError(
                    409,
                    isOldAgent ? 'agent_upgrade_required' : 'host_network_rpc_error',
                    isOldAgent
                        ? '该宿主机 Agent 版本较旧，暂不支持在线风控体检与下发，请先升级 Agent 或使用离线脚本'
                        : response.error,
                );
            }
            return response;
        },
        onAudit: async (actorId, action, detail) => {
            try {
                await db.lmcAccessAudit.create({
                    data: {
                        actorId,
                        targetId: typeof detail?.machineId === 'string' ? detail.machineId : 'host-network',
                        kind: typeof detail?.machineId === 'string' ? 'machine' : 'host_network',
                        action,
                        after: (detail ?? {}) as unknown as Prisma.InputJsonValue,
                    },
                });
            } catch {
                // Best-effort audit record; never fail host network operations.
            }
        },
    });
    registerBotTriggerRoutes(app, {
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        loadAccount: async (userId: string) => {
            const acct = await db.account.findUnique({ where: { id: userId }, select: { id: true, role: true, enabled: true } });
            if (!acct) return null;
            return {
                id: acct.id,
                role: multiAccountEnabled() ? acct.role : 'admin',
                enabled: acct.enabled,
            };
        },
        dispatchTrigger: async ({ trigger, prompt, event }) => {
            const machine = await db.machine.findUnique({ where: { id: trigger.machineId } });
            if (!machine) return { ok: false, error: '目标宿主机不存在' };
            if (!machine.dataEncryptionKey) return { ok: false, error: '目标宿主机密钥版本较旧' };
            let target;
            try {
                target = await sharedMachineTarget(machine.accountId, trigger.machineId);
            } catch {
                return { ok: false, error: '目标宿主机当前离线或 Agent 未连接' };
            }
            const title = `【${trigger.provider}】${event.title}`.slice(0, 80);
            const payload = {
                directory: trigger.directory,
                agent: trigger.agent,
                ...(trigger.model ? { modelMode: trigger.model } : {}),
                ...(trigger.effort ? { effortLevel: trigger.effort } : {}),
                useWorktree: trigger.useWorktree,
                title,
                prompt,
                triggerId: trigger.id,
                triggerName: trigger.name,
            };
            const encryptedParams = await db.$transaction((tx) =>
                lmcAuth.withResourceKey(
                    tx,
                    { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                    (key) => encryptResourceJson(key, payload),
                ),
            );
            let raw: unknown;
            try {
                raw = await target.timeout(45_000).emitWithAck('rpc-request', {
                    method: `${trigger.machineId}:bot-trigger-dispatch`,
                    params: encryptedParams,
                });
            } catch {
                return { ok: false, error: '目标宿主机派发超时' };
            }
            if (typeof raw !== 'string') {
                return { ok: false, error: '目标宿主机 Agent 版本较旧，暂不支持 Webhook 自动派发' };
            }
            const decoded = (await db.$transaction((tx) =>
                lmcAuth.withResourceKey(
                    tx,
                    { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                    (key) => decryptResourceJson(key, raw),
                ),
            )) as { ok?: boolean; sessionId?: string; error?: string } | null;
            if (!decoded || decoded.ok !== true) {
                return { ok: false, error: decoded?.error || '宿主机未返回有效会话结果' };
            }
            return { ok: true, sessionId: decoded.sessionId };
        },
        onAudit: async (actorId, action, detail) => {
            try {
                await db.lmcAccessAudit.create({
                    data: {
                        actorId,
                        targetId: typeof detail?.triggerId === 'string' ? detail.triggerId : 'bot-triggers',
                        kind: 'account',
                        action,
                        after: (detail ?? {}) as unknown as Prisma.InputJsonValue,
                    },
                });
            } catch {
                // Best-effort audit record
            }
        },
    });
    if (!origin.startsWith('https:') && !['127.0.0.1','localhost','[::1]'].includes(new URL(origin).hostname)) throw new Error('Public LMC origin requires HTTPS');
    registerLmcIdentityRoute(app, {publicOrigin: origin, verifyToken: token => lmcAuth.verifyToken(token),
        findAccount: id => db.account.findUnique({where: {id}, select: {id: true, username: true}})});
    registerInternalIdentityRoutes(app, {publicOrigin: origin, findLogin: hash => db.lmcLogin.findUnique({
        where: {hash}, select: {kind: true, expiresAt: true, account: {select: {id: true, username: true, enabled: true}}}})});
    const cookie=(token:string,maxAge:number)=>`lmc_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${origin.startsWith('https:')?'; Secure':''}`;
    const attempts=new Map<string,{count:number,until:number}>();
    const accountAttempts=new Map<string,{count:number,until:number}>();
    app.addHook('onRequest',async(req,reply)=>{
        if(req.headers.origin&&req.headers.origin!==origin)return reply.code(403).send({error:'请求来源无效'});
    });
    app.addHook('onRequest',async(req,reply)=>{if(req.url.startsWith('/v1/lmc')||req.url.startsWith('/v1/auth'))reply.header('Cache-Control','no-store');});
    app.get('/v1/lmc/setup/status', async () => {
        return getFirstRunSetupStatus(origin);
    });
    app.post('/v1/lmc/setup', async (req, reply) => {
        if (req.headers.origin !== origin) return reply.code(403).send({ error: '请求来源无效' });
        if (!checkRateBucket(attempts, req.ip, 10, 15 * 60_000)) {
            return reply.code(429).send({ error: '尝试次数过多，请稍后重试' });
        }

        const status = await getFirstRunSetupStatus(origin);
        if (!status.needsSetup) {
            return reply.code(409).send({ error: '初始化已完成', code: 'setup_already_completed' });
        }
        const rawSetup = z.object({
            username: z.string(),
            password: z.string(),
            setupToken: z.string().max(256).optional(),
        }).safeParse(req.body);
        if (!rawSetup.success) {
            return reply.code(400).send({ error: '请输入用户名和密码', code: 'invalid_setup_input' });
        }
        const setupUsername = rawSetup.data.username.trim();
        if (!/^[\p{L}\p{N}_-]{3,64}$/u.test(setupUsername)) {
            return reply.code(400).send({ error: '用户名需为 3–64 位，仅支持字母、数字、汉字、下划线或连字符', code: 'invalid_username' });
        }
        if (rawSetup.data.password.length < 12) {
            return reply.code(400).send({ error: '密码至少需要 12 位字符，建议混合字母、数字与符号', code: 'password_too_short' });
        }
        if (rawSetup.data.password.length > 256) {
            return reply.code(400).send({ error: '密码长度不能超过 256 位', code: 'password_too_long' });
        }
        const parsed = { data: { username: setupUsername, password: rawSetup.data.password, setupToken: rawSetup.data.setupToken } };
        if (status.tokenRequired && !verifyFirstRunSetupToken(origin, parsed.data.setupToken)) {
            return reply.code(403).send({ error: '初始化令牌无效', code: 'invalid_setup_token' });
        }
        const created = await lmcAuth.createFirstAccount(parsed.data.username, parsed.data.password);
        if (!created) {
            markFirstRunSetupCompleted();
            return reply.code(409).send({ error: '初始化已完成', code: 'setup_already_completed' });
        }
        markFirstRunSetupCompleted();
        attempts.delete(req.ip);
        reply.header('Set-Cookie', cookie(created.token, 30 * 86400));
        return { token: created.token, secret: created.secret };
    });
    app.post('/v1/lmc/login',async(req,reply)=>{
        if(req.headers.origin!==origin)return reply.code(403).send({error:'请求来源无效'});
        if(!checkRateBucket(attempts,req.ip,10,15*60_000))return reply.code(429).send({error:'尝试次数过多，请稍后重试'});
        const parsed=z.object({username:z.string().min(1).max(64),password:z.string().max(256)}).safeParse(req.body);
        if(!parsed.success)return reply.code(400).send({error:'请输入账号和密码'});
        const normalizedUser=parsed.data.username.trim().toLowerCase();
        if(!checkRateBucket(accountAttempts,normalizedUser,20,15*60_000))return reply.code(429).send({error:'该账号登录尝试次数过多，请稍后重试'});
        const result=await lmcAuth.login(parsed.data.username,parsed.data.password);
        if(!result)return reply.code(401).send({error:'账号或密码错误'});
        attempts.delete(req.ip);accountAttempts.delete(normalizedUser);reply.header('Set-Cookie',cookie(result.token,30*86400));return result;
    });
    app.get('/v1/lmc/session',async(req,reply)=>{
        const credentials=await lmcAuth.browserCredentials(cookieToken(req));
        return credentials||reply.code(401).send({error:'请登录'});
    });
    app.post('/v1/lmc/logout',async(req,reply)=>{
        if(req.headers.origin!==origin)return reply.code(403).send({error:'请求来源无效'});
        await lmcAuth.invalidateToken(cookieToken(req));reply.header('Set-Cookie',cookie('',0));return {success:true};
    });
    app.post('/v1/auth',async(_req,reply)=>reply.code(410).send({error:'请使用 LMC 账号登录或在浏览器配对设备'}));
    app.post('/v1/auth/request',async(req,reply)=>{
        const parsed=requestSchema.safeParse(req.body);if(!parsed.success)return reply.code(400).send({error:'Invalid pairing request'});
        const {publicKey,pollSecret,supportsV2}=parsed.data,hex=Buffer.from(publicKey,'base64').toString('hex');
        const existing=await db.terminalAuthRequest.findUnique({where:{publicKey:hex}});
        if(existing&&(existing.consumedAt||expired(existing.createdAt)))return reply.code(410).send({error:'配对已失效，请重新发起'});
        // Bound unapproved requests without an unbounded public registration table.
        if(!existing){
            await db.terminalAuthRequest.deleteMany({where:{createdAt:{lt:new Date(Date.now()-10*60_000)}}});
            if(await db.terminalAuthRequest.count()>=1000)return reply.code(429).send({error:'Too many pending requests'});
        }
        const record=await db.terminalAuthRequest.upsert({where:{publicKey:hex},update:{},create:{publicKey:hex,pollHash:digest(pollSecret),supportsV2:supportsV2??false}});
        if(!record.pollHash||!safeHexEqual(record.pollHash,digest(pollSecret)))return reply.code(401).send({error:'Pairing proof invalid'});
        if(!record.response||!record.responseAccountId)return {state:'requested'};
        const claimed=await db.terminalAuthRequest.updateMany({where:{id:record.id,consumedAt:null},data:{consumedAt:new Date()}});
        if(!claimed.count)return reply.code(410).send({error:'配对已完成'});
        return {state:'authorized',response:record.response,token:await lmcAuth.createToken(record.responseAccountId,{pairing:record.id})};
    });
    app.get('/v1/auth/request/status',async(req,reply)=>{
        const user=await lmcAuth.verifyToken(bearer(req));if(!user||user.kind!=='web')return reply.code(401).send({error:'请登录'});
        const parsed=z.object({publicKey:keySchema}).safeParse(req.query);if(!parsed.success)return reply.code(400).send({error:'Invalid public key'});
        const record=await db.terminalAuthRequest.findUnique({where:{publicKey:Buffer.from(parsed.data.publicKey,'base64').toString('hex')}});
        if(!record||expired(record.createdAt)||record.consumedAt)return {status:'not_found',supportsV2:false};
        return {status:record.response?'authorized':'pending',supportsV2:record.supportsV2};
    });
    app.post('/v1/auth/response',async(req,reply)=>{
        const user=await lmcAuth.verifyToken(bearer(req));if(!user||user.kind!=='web')return reply.code(401).send({error:'请登录'});
        const parsed=z.object({publicKey:keySchema,response:z.string().min(1).max(8192)}).safeParse(req.body);if(!parsed.success)return reply.code(400).send({error:'Invalid response'});
        const changed=await db.terminalAuthRequest.updateMany({where:{publicKey:Buffer.from(parsed.data.publicKey,'base64').toString('hex'),createdAt:{gt:new Date(Date.now()-10*60_000)},response:null,consumedAt:null},data:{response:parsed.data.response,responseAccountId:user.userId}});
        return changed.count?{success:true}:reply.code(409).send({error:'配对已失效或已被处理'});
    });
    app.post('/v1/lmc/device/logout',async(req,reply)=>{
        const token=bearer(req), user=await lmcAuth.verifyToken(token);
        if(!user||user.kind!=='device')return reply.code(401).send({error:'设备授权已失效'});
        await lmcAuth.invalidateToken(token);return {success:true};
    });
    app.get('/v1/lmc/devices',async(req,reply)=>{
        const user=await lmcAuth.verifyToken(bearer(req));if(!user||user.kind!=='web')return reply.code(401).send({error:'请登录'});
        const devices=await db.lmcLogin.findMany({where:{accountId:user.userId,kind:'device'},select:{hash:true,createdAt:true,expiresAt:true,extras:true}});
        return {devices:devices.map(({hash,...rest})=>({id:hash,...rest}))};
    });
    app.delete('/v1/lmc/devices/:id',async(req,reply)=>{
        const user=await lmcAuth.verifyToken(bearer(req));if(!user||user.kind!=='web')return reply.code(401).send({error:'请登录'});
        const {id}=req.params as {id:string};
        const result=await db.lmcLogin.deleteMany({where:{hash:id,accountId:user.userId,kind:'device'}});
        if(!result.count)return reply.code(404).send({error:'设备不存在'});
        authRevocations.emit('hash',id);return {success:true};
    });
}
