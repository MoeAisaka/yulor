import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionObserverEvent } from '@/app/events/eventRouter';
import { memberPolicyStore, resolveDingtalkBotAccess, resolveEffectiveMemberPolicy } from '../memberPolicies';
import type { AccountRole } from '../policy';
import { PersonalBotConfigPatchSchema } from './personalBots';
import {
    BOT_COMPANY_ACCESS_DENIED_TEXT,
    BOT_PERSONAL_ACCESS_DENIED_TEXT,
    BOT_PERSONAL_GROUP_BLOCKED_TEXT,
    BOT_PERSONAL_NOT_OWNER_TEXT,
    createBotSessionStore,
    createDingtalkBotBridge,
    type BotOwner,
    type DingtalkBotBackend,
} from './botBridge';
import type { FetchLike } from './client';
import { dingtalkConfigView, openDingtalkSecret, resetDingtalkConfigCacheForTest, sealDingtalkSecret, updateDingtalkConfig, type DingtalkRuntime } from './config';
import {
    createPersonalBotManager,
    installPersonalBotManager,
    personalBotManager,
    personalBotSecretAad,
    personalBotStore,
    resetPersonalBotStoreCacheForTest,
    uninstallPersonalBotManager,
    PersonalBotConfigError,
} from './personalBots';
import { registerDingtalkRoutes } from './routes';
import type { DingtalkService } from './service';
import type { DingtalkStreamClient } from './streamClient';

const CORP = 'dingTESTCORP01';
const ORIGIN = 'https://yulor.example.test';
const WEBHOOK = 'https://oapi.dingtalk.com/robot/sendBySession?session=abc123';
const SECRET = 'TEST-personal-app-secret-0123456789';
const APP_KEY = 'dingPERSONALKEY01';
const MASTER_KEY = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';

let dataDir = '';
const savedEnv = { key: process.env.LMC_MASTER_KEY, dir: process.env.DATA_DIR, multi: process.env.LMC_MULTI_ACCOUNT_ENABLED };
beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'lmc-dingtalk-personal-'));
    process.env.DATA_DIR = dataDir;
    process.env.LMC_MASTER_KEY = MASTER_KEY;
    process.env.LMC_MULTI_ACCOUNT_ENABLED = '1';
    resetPersonalBotStoreCacheForTest();
    resetDingtalkConfigCacheForTest();
});
afterEach(() => {
    installPersonalBotManager(null);
    rmSync(dataDir, { recursive: true, force: true });
    process.env.LMC_MASTER_KEY = savedEnv.key;
    process.env.DATA_DIR = savedEnv.dir;
    process.env.LMC_MULTI_ACCOUNT_ENABLED = savedEnv.multi;
});

const storeFile = () => join(dataDir, 'lmc-dingtalk-personal-bots.json');
const configure = (accountId: string, over: Record<string, unknown> = {}) =>
    personalBotStore.update(accountId, { enabled: true, appKey: APP_KEY, appSecret: SECRET, ...over }, accountId, 1_000);

describe('personal robot store', () => {
    it('starts empty, fail-closed, with the documented defaults', () => {
        expect(personalBotStore.view('acct-a', true)).toEqual({
            accountId: 'acct-a', enabled: false, active: false, appKey: null, corpId: null,
            appSecret: { configured: false, updatedAt: null }, cardTemplateId: null, controlCardTemplateId: null, cardContentKey: 'content',
            defaultEngine: null, defaultModel: null, defaultEffort: null, maxConcurrent: 2, sessionTtlHours: 24,
            allowGroup: false, allowedGroupIds: [], allowedGroupNames: {}, updatedAt: null,
        });
        expect(personalBotStore.runtime('acct-a', true)).toMatchObject({ botActive: false, credentials: null });
        expect(() => personalBotStore.update('acct-a', { enabled: true }, 'acct-a')).toThrow(PersonalBotConfigError);
        expect(() => personalBotStore.update('acct-a', { enabled: true, appKey: APP_KEY }, 'acct-a')).toThrow(PersonalBotConfigError);
        expect(() => personalBotStore.view('../etc', true)).toThrowError(expect.objectContaining({ status: 400 }));
    });

    it('seals the app secret per account, writes 0600 atomically and never returns the plaintext', () => {
        const { changes } = configure('acct-a', { corpId: CORP, cardTemplateId: 'tpl-0001', maxConcurrent: 5, sessionTtlHours: 168 });
        expect(changes).toMatchObject({ enabled: true, appKey: APP_KEY, appSecret: 'replaced', maxConcurrent: 5 });
        expect(JSON.stringify(changes)).not.toContain(SECRET);
        expect(statSync(storeFile()).mode & 0o777).toBe(0o600);
        const raw = readFileSync(storeFile(), 'utf8');
        expect(raw).not.toContain(SECRET);
        const sealed: string = JSON.parse(raw).bots['acct-a'].appSecretSealed;
        expect(openDingtalkSecret(sealed, personalBotSecretAad('acct-a'))).toBe(SECRET);
        // Bound to the owner: neither another account's AAD nor the company robot's opens it.
        expect(openDingtalkSecret(sealed, personalBotSecretAad('acct-b'))).toBeNull();
        expect(openDingtalkSecret(sealed)).toBeNull();
        expect(openDingtalkSecret(sealDingtalkSecret(SECRET), personalBotSecretAad('acct-a'))).toBeNull();

        const view = personalBotStore.view('acct-a', true);
        expect(view).toMatchObject({ enabled: true, active: true, appKey: APP_KEY, corpId: CORP, appSecret: { configured: true, updatedAt: 1_000 }, maxConcurrent: 5, sessionTtlHours: 168 });
        expect(JSON.stringify(view)).not.toContain(SECRET);
        expect(personalBotStore.view('acct-a', false).active).toBe(false);
        expect(personalBotStore.runtime('acct-a', true)).toMatchObject({ botActive: true, credentials: { appKey: APP_KEY, appSecret: SECRET, corpId: CORP }, botMaxConcurrent: 5 });
        expect(personalBotStore.runtime('acct-a', false).botActive).toBe(false);
        expect(personalBotStore.sessionTtlMs('acct-a')).toBe(168 * 3_600_000);
    });

    it('keeps a sealed secret copied to another account closed, and survives a restart or a corrupt file', () => {
        configure('acct-a');
        const file = JSON.parse(readFileSync(storeFile(), 'utf8'));
        file.bots['acct-b'] = { ...file.bots['acct-a'] };
        writeFileSync(storeFile(), JSON.stringify(file), { mode: 0o600 });
        resetPersonalBotStoreCacheForTest();
        expect(personalBotStore.runtime('acct-a', true).botActive).toBe(true);
        expect(personalBotStore.runtime('acct-b', true)).toMatchObject({ botActive: false, credentials: null });
        expect(personalBotStore.listEnabledAccountIds()).toEqual(['acct-a', 'acct-b']);

        // Another master key opens nothing.
        process.env.LMC_MASTER_KEY = 'ff'.repeat(32);
        expect(personalBotStore.runtime('acct-a', true)).toMatchObject({ botActive: false, credentials: null });
        process.env.LMC_MASTER_KEY = MASTER_KEY;

        writeFileSync(storeFile(), '{not json', { mode: 0o600 });
        resetPersonalBotStoreCacheForTest();
        expect(personalBotStore.listEnabledAccountIds()).toEqual([]);
        expect(personalBotStore.view('acct-a', true).enabled).toBe(false);
    });

    it('stores an optional control card template, validated, and loads files written before it existed (v2.10.55)', () => {
        // The route parses with the patch schema: trimmed, and the same rule as the AI Card template.
        expect(PersonalBotConfigPatchSchema.parse({ controlCardTemplateId: ' tpl-ctrl-1.schema ' }).controlCardTemplateId).toBe('tpl-ctrl-1.schema');
        expect(PersonalBotConfigPatchSchema.parse({ controlCardTemplateId: null }).controlCardTemplateId).toBeNull();
        for (const bad of ['bad template', 'abc', 'x'.repeat(129)]) {
            expect(PersonalBotConfigPatchSchema.safeParse({ controlCardTemplateId: bad }).success).toBe(false);
        }
        configure('acct-a', { controlCardTemplateId: 'tpl-ctrl-1.schema' });
        expect(personalBotStore.view('acct-a', true).controlCardTemplateId).toBe('tpl-ctrl-1.schema');
        expect(personalBotStore.runtime('acct-a', true).botControlCardTemplateId).toBe('tpl-ctrl-1.schema');
        personalBotStore.update('acct-a', { controlCardTemplateId: null }, 'acct-a');
        expect(personalBotStore.view('acct-a', true).controlCardTemplateId).toBeNull();
        // A file from before the field: it loads, and the field reads as null.
        const file = JSON.parse(readFileSync(storeFile(), 'utf8'));
        delete file.bots['acct-a'].controlCardTemplateId;
        writeFileSync(storeFile(), JSON.stringify(file), { mode: 0o600 });
        resetPersonalBotStoreCacheForTest();
        expect(personalBotStore.view('acct-a', true)).toMatchObject({ active: true, controlCardTemplateId: null });
        expect(personalBotStore.runtime('acct-a', true)).toMatchObject({ botActive: true, botControlCardTemplateId: null });
    });

    it('clears the secret, keeps unrelated fields and removes an account', () => {
        configure('acct-a', { allowGroup: true, allowedGroupIds: ['cidGROUP0001', 'cidGROUP0001', 'cidGROUP0002'] });
        expect(personalBotStore.view('acct-a', true).allowedGroupIds).toEqual(['cidGROUP0001', 'cidGROUP0002']);
        expect(() => personalBotStore.update('acct-a', { clearAppSecret: true }, 'acct-a')).toThrow(PersonalBotConfigError);
        expect(personalBotStore.update('acct-a', { enabled: false, clearAppSecret: true }, 'acct-a').changes).toEqual({ enabled: false, appSecret: 'cleared' });
        expect(personalBotStore.view('acct-a', true)).toMatchObject({ enabled: false, active: false, appKey: APP_KEY, appSecret: { configured: false, updatedAt: null }, allowGroup: true });
        expect(personalBotStore.update('acct-a', { enabled: false }, 'acct-a').changes).toEqual({});
        expect(personalBotStore.remove('acct-a')).toBe(true);
        expect(personalBotStore.remove('acct-a')).toBe(false);
    });
});

// ---------------------------------------------------------------------------------------------
// Bridge: company permission gate and personal mode
// ---------------------------------------------------------------------------------------------

const message = (over: Record<string, unknown> = {}) => ({
    msgtype: 'text',
    text: { content: 'hello' },
    senderStaffId: 'staff-owner',
    senderCorpId: CORP,
    chatbotCorpId: CORP,
    senderNick: 'Owner',
    senderId: '$:LWCP_v1:$owner',
    chatbotUserId: '$:LWCP_v1:$robot',
    conversationType: '1',
    conversationId: 'cidDM0001',
    sessionWebhook: WEBHOOK,
    robotCode: 'dingROBOT01',
    ...over,
});
const groupMessage = (over: Record<string, unknown> = {}) => message({ conversationType: '2', conversationId: 'cidGROUP0001', conversationTitle: 'Product Team', ...over });

function bridgeWorld(opts: { personal?: boolean; runtime?: Partial<DingtalkRuntime>; role?: AccountRole } = {}) {
    let clock = 50_000_000;
    const runtime: DingtalkRuntime = {
        active: true, enabled: true, allowPasswordLogin: true,
        credentials: { appKey: APP_KEY, appSecret: SECRET, corpId: opts.personal ? '' : CORP },
        syncIntervalMinutes: 30, autoProvisionPending: false, autoApproveByDepartment: false,
        botEnabled: true, botActive: true, botAllowGroup: false, botAllowedGroups: [], botAllowedGroupNames: {},
        botCardTemplateId: null, botControlCardTemplateId: null, botCardContentKey: 'content',
        botDefaultEngine: 'agy', botDefaultModel: null, botDefaultEffort: null,
        botMaxConcurrent: 2, botUserCooldownSec: 0, botGroupRateLimitPerMin: 6,
        ...opts.runtime,
    };
    const owner: BotOwner = {
        accountId: 'acct-owner', role: opts.role ?? 'member', enabled: true, approvalPending: false, unionId: 'union-owner',
        offboardedAt: null, lastCheckedAt: new Date(clock - 60_000), corpId: CORP, userId: 'staff-owner',
    };
    // Starts from an explicit admin revocation, so each test states the permission it relies on.
    const state = { owner: owner as BotOwner | null, access: { companyBot: false, personalBot: false } as { companyBot?: boolean; personalBot?: boolean }, accessLookups: 0 };
    const created: Array<Parameters<DingtalkBotBackend['createSession']>[0]> = [];
    const posted: Array<Parameters<DingtalkBotBackend['postUserMessage']>[0]> = [];
    const observers = new Map<string, Set<(event: SessionObserverEvent) => void>>();
    const backend: DingtalkBotBackend = {
        findSender: async (corpId, userId) => (state.owner && corpId === state.owner.corpId && userId === state.owner.userId ? state.owner : null),
        findOwner: async (accountId) => (state.owner && accountId === state.owner.accountId ? state.owner : null),
        memberStatus: async (userId) => ({ kind: 'active', userId, unionId: 'union-owner' }),
        touchChecked: async () => {},
        suspendForOffboarding: async () => {},
        resolveAccess: async (accountId, role) => {
            state.accessLookups += 1;
            return { allowedEngines: ['agy', 'claude', 'codex'], policy: resolveEffectiveMemberPolicy(accountId, role, { dingtalkBotAccess: { ...state.access } }) };
        },
        isSessionUsable: async () => true,
        createSession: async (input) => { created.push(input); return { sessionId: `sess-${created.length}` }; },
        postUserMessage: async (input) => { posted.push(input); return { seq: posted.length * 10 }; },
        openSessionReader: async () => ({ decrypt: (ciphertext) => JSON.parse(ciphertext), close: () => {} }),
        subscribe: (sessionId, listener) => {
            const set = observers.get(sessionId) ?? new Set();
            observers.set(sessionId, set);
            set.add(listener);
            return () => { set.delete(listener); };
        },
        getAppToken: async () => 'TEST-app-access-token',
    };
    const notices: string[] = [];
    const fetchImpl: FetchLike = async (_url, init) => {
        const body = init?.body ? JSON.parse(init.body) as { markdown?: { text?: string } } : null;
        if (body?.markdown?.text) notices.push(body.markdown.text);
        return { status: 200, ok: true, json: async () => ({ errcode: 0 }) };
    };
    const onGroupAllowlistRequest = vi.fn(async () => {});
    const bridge = createDingtalkBotBridge({
        onGroupAllowlistRequest,
        runtime: () => runtime,
        backend,
        fetch: fetchImpl,
        origin: ORIGIN,
        sessions: createBotSessionStore(join(dataDir, `sessions-${Math.random().toString(16).slice(2)}.json`)),
        now: () => clock,
        // Real timers: a turn nobody answers ends by the short timeout below.
        turnTimeoutMs: 15,
        flushGraceMs: 5,
        ...(opts.personal ? { personal: { ownerAccountId: 'acct-owner' }, sessionKeyPrefix: 'personal:test:', sessionTtlMs: () => 3_600_000 } : {}),
    });
    return { bridge, onGroupAllowlistRequest, runtime, state, created, posted, notices, advance: (ms: number) => { clock += ms; } };
}

describe('company shared robot: dingtalkBotAccess.companyBot gate', () => {
    it('serves members and co-admins by default: nothing stored about the company robot means allowed', async () => {
        for (const role of ['member', 'co_admin'] as const) {
            const w = bridgeWorld({ role });
            delete w.state.access.companyBot;
            await w.bridge.handleMessage(message());
            expect(w.created, role).toHaveLength(1);
            expect(w.posted, role).toHaveLength(1);
            expect(w.notices, role).not.toContain(BOT_COMPANY_ACCESS_DENIED_TEXT);
        }
    });

    it('refuses a member an admin revoked: one notice per five minutes, no session, no message', async () => {
        const w = bridgeWorld();
        await w.bridge.handleMessage(message());
        await w.bridge.handleMessage(message({ text: { content: 'again' } }));
        await w.bridge.handleMessage(message({ text: { content: '/new' } }));
        expect(w.notices).toEqual([BOT_COMPANY_ACCESS_DENIED_TEXT]);
        expect(w.created).toHaveLength(0);
        expect(w.posted).toHaveLength(0);
        expect(w.bridge.activeTurns()).toBe(0);
        w.advance(5 * 60_000 + 1);
        await w.bridge.handleMessage(message());
        expect(w.notices).toEqual([BOT_COMPANY_ACCESS_DENIED_TEXT, BOT_COMPANY_ACCESS_DENIED_TEXT]);
        expect(w.created).toHaveLength(0);
    });

    it('serves a member holding the permission, and an admin whatever is stored', async () => {
        const granted = bridgeWorld();
        granted.state.access.companyBot = true;
        await granted.bridge.handleMessage(message());
        expect(granted.created).toHaveLength(1);
        expect(granted.posted).toHaveLength(1);
        expect(granted.notices).not.toContain(BOT_COMPANY_ACCESS_DENIED_TEXT);

        // The personal permission alone does not open the company robot.
        const personalOnly = bridgeWorld();
        personalOnly.state.access.personalBot = true;
        await personalOnly.bridge.handleMessage(message());
        expect(personalOnly.created).toHaveLength(0);
        expect(personalOnly.notices).toEqual([BOT_COMPANY_ACCESS_DENIED_TEXT]);

        const admin = bridgeWorld({ role: 'admin' });
        await admin.bridge.handleMessage(message());
        expect(admin.created).toHaveLength(1);
        const coAdmin = bridgeWorld({ role: 'co_admin' });
        await coAdmin.bridge.handleMessage(message());
        expect(coAdmin.created).toHaveLength(0);
    });
});

describe('personal independent robot: ownership and isolation', () => {
    it('answers only the owner\'s own bound DingTalk user in single chat', async () => {
        const w = bridgeWorld({ personal: true });
        w.state.access.personalBot = true;
        // Another employee, the same staff id in another organisation, and an owner without a binding: all refused.
        await w.bridge.handleMessage(message({ senderStaffId: 'staff-stranger' }));
        await w.bridge.handleMessage(message({ senderStaffId: 'staff-stranger', text: { content: 'please' } }));
        await w.bridge.handleMessage(message({ senderCorpId: 'dingOTHERCORP9' }));
        expect(w.notices).toEqual([BOT_PERSONAL_NOT_OWNER_TEXT, BOT_PERSONAL_NOT_OWNER_TEXT]);
        expect(w.created).toHaveLength(0);
        expect(w.posted).toHaveLength(0);
        expect(w.state.accessLookups).toBe(0);
        const owner = w.state.owner;
        w.state.owner = null;
        w.advance(5 * 60_000 + 1);
        await w.bridge.handleMessage(message());
        expect(w.created).toHaveLength(0);
        w.state.owner = owner;

        await w.bridge.handleMessage(message());
        expect(w.created).toHaveLength(1);
        expect(w.created[0]).toMatchObject({ accountId: 'acct-owner', role: 'member', botContext: { mode: 'dm', conversationId: 'cidDM0001' } });
        expect(w.posted[0]).toMatchObject({ accountId: 'acct-owner', sessionId: 'sess-1' });
    });

    it('enforces the configured organisation when one is set', async () => {
        const w = bridgeWorld({ personal: true, runtime: { credentials: { appKey: APP_KEY, appSecret: SECRET, corpId: 'dingOTHERCORP9' } } });
        w.state.access.personalBot = true;
        await w.bridge.handleMessage(message()); // the owner's organisation differs from the configured one
        expect(w.created).toHaveLength(0);
        expect(w.notices).toEqual([]);
    });

    it('checks the owner\'s permission and account state on every message', async () => {
        const w = bridgeWorld({ personal: true });
        await w.bridge.handleMessage(message());
        expect(w.notices).toEqual([BOT_PERSONAL_ACCESS_DENIED_TEXT]);
        expect(w.created).toHaveLength(0);
        // The company permission does not open a personal robot.
        w.state.access.companyBot = true;
        w.advance(5 * 60_000 + 1);
        await w.bridge.handleMessage(message());
        expect(w.created).toHaveLength(0);

        w.state.access.personalBot = true;
        await w.bridge.handleMessage(message());
        expect(w.created).toHaveLength(1);
        for (const patch of [{ enabled: false }, { approvalPending: true }, { offboardedAt: new Date() }] as Array<Partial<BotOwner>>) {
            w.state.owner = { ...w.state.owner!, enabled: true, approvalPending: false, offboardedAt: null, ...patch };
            await w.bridge.handleMessage(message({ text: { content: 'still there?' } }));
        }
        expect(w.created).toHaveLength(1);
        expect(w.posted).toHaveLength(1);
        // Revoked mid-way: the very next message is refused.
        w.state.owner = { ...w.state.owner!, enabled: true, approvalPending: false, offboardedAt: null };
        w.state.access.personalBot = false;
        await w.bridge.handleMessage(message({ text: { content: 'after revoke' } }));
        expect(w.posted).toHaveLength(1);

        const admin = bridgeWorld({ personal: true, role: 'admin' });
        await admin.bridge.handleMessage(message());
        expect(admin.created).toHaveLength(1);
    });

    it('requires the personal owner organisation before requesting group approval', async () => {
        const w = bridgeWorld({ personal: true });
        const owner = w.state.owner;
        await w.bridge.handleMessage(groupMessage({ senderCorpId: 'other', chatbotCorpId: 'other' }));
        await w.bridge.handleMessage(groupMessage({ chatbotCorpId: 'other' }));
        w.state.owner = null;
        await w.bridge.handleMessage(groupMessage());
        expect(w.onGroupAllowlistRequest).not.toHaveBeenCalled();
        expect(w.bridge.status().recentBlockedGroups).toHaveLength(0);
        w.state.owner = owner;
        await w.bridge.handleMessage(groupMessage());
        expect(w.onGroupAllowlistRequest).toHaveBeenCalledTimes(1);
        expect(w.onGroupAllowlistRequest).toHaveBeenCalledWith(expect.objectContaining({ ownerAccountId: 'acct-owner' }));
    });

    it('serves a group only when an admin allowed groups and allowlisted it, always as a group-sandboxed session', async () => {
        const w = bridgeWorld({ personal: true });
        w.state.access.personalBot = true;
        await w.bridge.handleMessage(groupMessage());
        expect(w.created).toHaveLength(0);
        expect(w.notices).toEqual([BOT_PERSONAL_GROUP_BLOCKED_TEXT]);
        expect(w.bridge.status().recentBlockedGroups).toEqual([expect.objectContaining({ conversationId: 'cidGROUP0001', title: 'Product Team', hitCount: 1 })]);
        expect(w.state.accessLookups).toBe(0);

        // The switch alone, or the allowlist alone, is not enough.
        w.runtime.botAllowGroup = true;
        await w.bridge.handleMessage(groupMessage());
        w.runtime.botAllowGroup = false;
        w.runtime.botAllowedGroups = ['cidGROUP0001'];
        await w.bridge.handleMessage(groupMessage());
        expect(w.created).toHaveLength(0);
        expect(w.bridge.status().recentBlockedGroups[0].hitCount).toBe(3);

        w.runtime.botAllowGroup = true;
        // Inside an allowed group the robot still answers its owner only.
        await w.bridge.handleMessage(groupMessage({ senderStaffId: 'staff-colleague' }));
        expect(w.created).toHaveLength(0);
        expect(w.notices).toContain(BOT_PERSONAL_NOT_OWNER_TEXT);
        await w.bridge.handleMessage(groupMessage());
        expect(w.created).toHaveLength(1);
        expect(w.created[0]).toMatchObject({ accountId: 'acct-owner', botContext: { mode: 'group', conversationId: 'cidGROUP0001' } });
        expect(w.posted[0].record.meta.sentFrom).toBe('dingtalk-group');
        // Another group stays closed.
        await w.bridge.handleMessage(groupMessage({ conversationId: 'cidGROUP0002' }));
        expect(w.created).toHaveLength(1);
    });

    it('keeps one session per chat, apart from other robots; after the idle limit a group starts afresh and single chat returns to its landing session', async () => {
        const w = bridgeWorld({ personal: true, runtime: { botAllowGroup: true, botAllowedGroups: ['cidGROUP0001'] } });
        w.state.access.personalBot = true;
        await w.bridge.handleMessage(message());
        await w.bridge.handleMessage(message({ text: { content: 'second' } }));
        expect(w.created).toHaveLength(1);
        expect(w.posted).toHaveLength(2);
        // No effort configured for this robot: medium, like the company one.
        expect(w.created[0].routing.effort).toBe('medium');
        await w.bridge.handleMessage(groupMessage());
        expect(w.created).toHaveLength(2); // the group chat has its own session
        w.advance(3_600_000 + 1);
        expect(w.created[0].title).toBe('个人机器人 · 钉钉单聊 · 默认承接');
        await w.bridge.handleMessage(message({ text: { content: 'next day' } }));
        expect(w.created).toHaveLength(2);
        expect(w.posted.at(-1)!.sessionId).toBe('sess-1');
        await w.bridge.handleMessage(groupMessage());
        expect(w.created).toHaveLength(3);
        expect(w.created[2].title).toBe('个人机器人 · 钉钉群聊 · Product Team');
    });
});

// ---------------------------------------------------------------------------------------------
// Manager
// ---------------------------------------------------------------------------------------------

function managerWorld() {
    const permitted = new Set<string>();
    const streams: Array<{ accountId: string | null; clientId: string; clientSecret: string; started: number; stopped: number; reconnected: number }> = [];
    const tokens: string[] = [];
    const backend = { getAppToken: async () => 'company-token' } as unknown as DingtalkBotBackend;
    const manager = createPersonalBotManager({
        backend,
        isPermitted: async (accountId) => {
            if (accountId === 'acct-boom') throw new Error('database unavailable');
            return permitted.has(accountId);
        },
        appTokenFor: async (credentials) => { tokens.push(credentials.appKey); return 'personal-token'; },
        fetch: (async () => ({ status: 200, ok: true, json: async () => ({}) })) as FetchLike,
        origin: ORIGIN,
        sessions: createBotSessionStore(join(dataDir, 'manager-sessions.json')),
        createStream: ((options: { credentials: { clientId: string; clientSecret: string } }) => {
            const record = { accountId: null, clientId: options.credentials.clientId, clientSecret: options.credentials.clientSecret, started: 0, stopped: 0, reconnected: 0 };
            streams.push(record);
            let state: 'stopped' | 'connected' = 'stopped';
            return {
                start: () => { record.started += 1; state = 'connected'; },
                stop: () => { record.stopped += 1; state = 'stopped'; },
                reconnect: () => { record.reconnected += 1; },
                isRunning: () => state === 'connected',
                status: () => ({ state, connectedAt: state === 'connected' ? 1 : null, lastHeartbeatAt: null, lastMessageAt: null, lastError: null }),
            } as unknown as DingtalkStreamClient;
        }) as never,
    });
    return { manager, permitted, streams, tokens };
}

describe('personal robot manager', () => {
    it('runs a robot only while it is enabled, configured and its owner is permitted', async () => {
        const w = managerWorld();
        configure('acct-a');
        await w.manager.reconcileAccount('acct-a');
        expect(w.streams).toHaveLength(0);
        expect(await w.manager.status('acct-a')).toMatchObject({ enabled: true, active: false, state: 'stopped' });

        w.permitted.add('acct-a');
        await w.manager.reconcileAccount('acct-a');
        expect(w.streams).toEqual([expect.objectContaining({ clientId: APP_KEY, clientSecret: SECRET, started: 1, stopped: 0 })]);
        expect(w.manager.runningAccountIds()).toEqual(['acct-a']);
        const status = await w.manager.status('acct-a');
        expect(status).toMatchObject({ enabled: true, active: true, state: 'connected', maxConcurrent: 2, recentBlockedGroups: [] });
        expect(JSON.stringify([status, await w.manager.view('acct-a')])).not.toContain(SECRET);

        // Same settings again: nothing restarts. New credentials: the connection is replaced.
        await w.manager.reconcileAccount('acct-a');
        expect(w.streams).toHaveLength(1);
        personalBotStore.update('acct-a', { appSecret: `${SECRET}-rotated` }, 'acct-a');
        await w.manager.reconcileAccount('acct-a');
        expect(w.streams).toHaveLength(2);
        expect(w.streams[0].stopped).toBe(1);
        expect(await w.manager.reconnect('acct-a')).toBe(true);
        expect(w.streams[1].reconnected).toBe(1);

        personalBotStore.update('acct-a', { enabled: false }, 'acct-a');
        await w.manager.reconcileAccount('acct-a');
        expect(w.streams[1].stopped).toBe(1);
        expect(w.manager.runningAccountIds()).toEqual([]);
        expect(await w.manager.reconnect('acct-a')).toBe(false);
    });

    it('stops at once when the permission is revoked and stays off when the permission cannot be read', async () => {
        const w = managerWorld();
        installPersonalBotManager(w.manager);
        configure('acct-a');
        configure('acct-boom');
        w.permitted.add('acct-a');
        await personalBotManager.reconcileAccount('acct-a');
        await personalBotManager.reconcileAccount('acct-boom');
        expect(w.manager.runningAccountIds()).toEqual(['acct-a']);

        personalBotManager.stopAccount('acct-a');
        expect(w.streams[0].stopped).toBe(1);
        expect(w.manager.runningAccountIds()).toEqual([]);
        expect(await w.manager.status('acct-a')).toMatchObject({ state: 'stopped', activeTurns: 0 });
        // Stored settings stay for a later re-grant.
        expect(personalBotStore.view('acct-a', true).appSecret.configured).toBe(true);

        // Uninstalling another manager leaves this one in place; uninstalling this one makes the handle a no-op.
        uninstallPersonalBotManager(managerWorld().manager);
        await personalBotManager.reconcileAccount('acct-a');
        expect(w.manager.runningAccountIds()).toEqual(['acct-a']);
        uninstallPersonalBotManager(w.manager);
        personalBotManager.stopAccount('acct-a');
        expect(w.manager.runningAccountIds()).toEqual(['acct-a']);
        w.manager.stopAll();
    });

    it('starts every enabled, permitted robot on boot and stops them all on shutdown', async () => {
        const w = managerWorld();
        configure('acct-a');
        configure('acct-b', { appKey: 'dingPERSONALKEY02' });
        configure('acct-c');
        personalBotStore.update('acct-c', { enabled: false }, 'acct-c');
        configure('acct-denied');
        for (const id of ['acct-a', 'acct-b', 'acct-c']) w.permitted.add(id);
        await w.manager.startAll();
        expect(w.manager.runningAccountIds()).toEqual(['acct-a', 'acct-b']);
        expect(w.streams.map((s) => s.clientId).sort()).toEqual([APP_KEY, 'dingPERSONALKEY02']);
        w.manager.stopAll();
        expect(w.manager.runningAccountIds()).toEqual([]);
        expect(w.streams.every((s) => s.stopped === 1)).toBe(true);
    });
});

// ---------------------------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------------------------

async function httpWorld() {
    const resolveByTargetKey = vi.fn(async (_key: string, _status: string, _actor: string) => {});
    const roles = new Map<string, { role: AccountRole; enabled: boolean }>([
        ['acct-admin', { role: 'admin', enabled: true }],
        ['acct-coadmin', { role: 'co_admin', enabled: true }],
        ['acct-member', { role: 'member', enabled: true }],
        ['acct-plain', { role: 'member', enabled: true }],
    ]);
    memberPolicyStore.set('acct-member', { dingtalkBotAccess: { personalBot: true } }, 'acct-admin');
    const access = async (accountId: string) => {
        const account = roles.get(accountId);
        if (!account) return null;
        return {
            ...account,
            approvalPending: account.role !== 'admin' && memberPolicyStore.isApprovalPending(accountId),
            personalBot: resolveDingtalkBotAccess(account.role, memberPolicyStore.getDingtalkBotAccess(accountId)).personalBot,
        };
    };
    const m = managerWorld();
    const manager = createPersonalBotManager({
        backend: {} as DingtalkBotBackend,
        isPermitted: async (accountId) => { const a = await access(accountId); return Boolean(a?.enabled && !a.approvalPending && a.personalBot); },
        appTokenFor: async () => 'personal-token',
        fetch: (async () => ({ status: 200, ok: true, json: async () => ({}) })) as FetchLike,
        origin: ORIGIN,
        sessions: createBotSessionStore(join(dataDir, 'http-sessions.json')),
        createStream: (() => {
            let state: 'stopped' | 'connected' = 'stopped';
            return {
                start: () => { state = 'connected'; }, stop: () => { state = 'stopped'; }, reconnect: () => {}, isRunning: () => state === 'connected',
                status: () => ({ state, connectedAt: null, lastHeartbeatAt: null, lastMessageAt: null, lastError: null }),
            } as unknown as DingtalkStreamClient;
        }) as never,
    });
    void m;
    const audits: Array<{ actorId: string; targetId: string; action: string; after?: Record<string, unknown> }> = [];
    const service = {
        active: () => false, // personal robots do not need the company sign-in
        assertAdmin: async (accountId: string) => {
            if (roles.get(accountId)?.role !== 'admin') throw Object.assign(new (await import('../policy')).AccessError(403, 'admin_required', '需要管理员权限'), {});
        },
        reconcileScheduler: () => {},
    } as unknown as DingtalkService;
    const app: FastifyInstance = Fastify();
    registerDingtalkRoutes(app, {
        resolveByTargetKey,
        origin: ORIGIN,
        verifyToken: async (token) => (token.startsWith('web:') && roles.has(token.slice(4)) ? { userId: token.slice(4), kind: 'web' } : token.startsWith('device:') ? { userId: token.slice(7), kind: 'device' } : null),
        service,
        multiAccountEnabled: () => process.env.LMC_MULTI_ACCOUNT_ENABLED === '1',
        config: { view: dingtalkConfigView, update: updateDingtalkConfig },
        audit: async (entry) => { audits.push(entry); },
        sessionCookie: (token) => `lmc_session=${token}`,
        personalBots: {
            access,
            view: (accountId) => manager.view(accountId),
            update: (accountId, patch, actorId) => personalBotStore.update(accountId, patch, actorId),
            reconcile: (accountId) => manager.reconcileAccount(accountId),
            status: (accountId) => manager.status(accountId),
            reconnect: (accountId) => manager.reconnect(accountId),
        },
        listDepartments: async () => [{ deptId: '100', name: 'Engineering', parentId: '1', path: 'Engineering', topDeptId: '100', topDeptName: 'Engineering', memberCount: 3 }],
        accountRole: async (accountId) => (roles.get(accountId)?.enabled ? roles.get(accountId)!.role : null),
    });
    await app.ready();
    const call = async (method: 'GET' | 'PUT' | 'POST', url: string, who: string | null, body?: unknown, kind = 'web') => {
        const res = await app.inject({
            method,
            url,
            headers: { origin: ORIGIN, ...(who ? { authorization: `Bearer ${kind}:${who}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
            ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
        });
        return { status: res.statusCode, json: res.json() as Record<string, any>, text: res.body };
    };
    return { app, call, audits, manager, roles, resolveByTargetKey };
}

describe('personal robot routes', () => {
    const CONFIG = '/v1/lmc/dingtalk/personal-bot/config';

    it('resolves only the newly allowlisted scope on Web PUT, including admin self-service and switch-only activation', async () => {
        const h = await httpWorld();
        const company = '/v1/lmc/dingtalk/config';
        const personal = '/v1/lmc/dingtalk/personal-bots/acct-member/groups';
        const id = 'cidGROUP0001';
        const patch = { allowedGroupIds: [id] };
        const companyPatch = { botAllowGroup: true, botAllowedGroups: [id] };
        for (const who of ['acct-member', 'acct-coadmin']) {
            expect((await h.call('PUT', company, who, companyPatch)).status).toBe(403);
            expect((await h.call('PUT', personal, who, patch)).status).toBe(403);
            expect((await h.call('PUT', CONFIG, who, patch)).status).toBe(403);
        }
        expect(h.resolveByTargetKey).not.toHaveBeenCalled();
        expect((await h.call('PUT', company, 'acct-admin', companyPatch)).status).toBe(200);
        expect((await h.call('PUT', company, 'acct-admin', companyPatch)).status).toBe(200);
        expect((await h.call('PUT', personal, 'acct-admin', patch)).status).toBe(200);
        expect((await h.call('PUT', personal, 'acct-admin', { allowGroup: true })).status).toBe(200);
        expect((await h.call('PUT', CONFIG, 'acct-admin', patch)).status).toBe(200);
        expect((await h.call('PUT', CONFIG, 'acct-admin', { allowedGroupIds: [] })).status).toBe(200);
        expect(h.resolveByTargetKey.mock.calls.map(([key, , actor]) => [key, actor])).toEqual([
            ['dingtalk_group:company:cidGROUP0001', 'acct-admin'],
            ['dingtalk_group:personal:acct-member:cidGROUP0001', 'acct-admin'],
            ['dingtalk_group:personal:acct-member:cidGROUP0001', 'acct-admin'],
            ['dingtalk_group:personal:acct-admin:cidGROUP0001', 'acct-admin'],
        ]);
        await h.app.close();
    });

    it('opens self-service only to admins and members holding the permission', async () => {
        const h = await httpWorld();
        expect((await h.call('GET', CONFIG, null)).status).toBe(401);
        expect((await h.call('GET', CONFIG, 'acct-member', undefined, 'device')).json.code).toBe('web_required');
        for (const who of ['acct-plain', 'acct-coadmin']) {
            for (const [method, url, body] of [['GET', CONFIG], ['PUT', CONFIG, { enabled: false }], ['GET', '/v1/lmc/dingtalk/personal-bot/status'], ['POST', '/v1/lmc/dingtalk/personal-bot/reconnect', {}]] as const) {
                const res = await h.call(method, url, who, body);
                expect([res.status, res.json.code], `${who} ${method} ${url}`).toEqual([403, 'personal_bot_not_allowed']);
            }
        }
        expect((await h.call('GET', CONFIG, 'acct-member')).json.config).toMatchObject({ accountId: 'acct-member', enabled: false, active: false });
        expect((await h.call('GET', CONFIG, 'acct-admin')).status).toBe(200);
        // A member waiting for approval is refused even with the permission stored.
        memberPolicyStore.setApprovalPending('acct-member', true, 'system');
        expect((await h.call('GET', CONFIG, 'acct-member')).json.code).toBe('personal_bot_not_allowed');
        memberPolicyStore.setApprovalPending('acct-member', false, 'system');
        process.env.LMC_MULTI_ACCOUNT_ENABLED = '0';
        expect((await h.call('GET', CONFIG, 'acct-member')).status).toBe(404);
        await h.app.close();
    });

    it('lets a member configure and start their robot but never touch group reach', async () => {
        const h = await httpWorld();
        for (const body of [{ allowGroup: true }, { allowedGroupIds: ['cidGROUP0001'] }, { allowedGroupNames: { cidGROUP0001: 'Group A' } }, { enabled: false, allowGroup: false }, { allowedGroupIds: [] }]) {
            const res = await h.call('PUT', CONFIG, 'acct-member', body);
            expect([res.status, res.json.code], JSON.stringify(body)).toEqual([403, 'admin_required']);
        }
        expect(personalBotStore.view('acct-member', true).allowGroup).toBe(false);
        expect(h.audits).toHaveLength(0);

        expect((await h.call('PUT', CONFIG, 'acct-member', { enabled: true })).json.code).toBe('incomplete_config');
        expect((await h.call('PUT', CONFIG, 'acct-member', { appKey: 'x' })).json.code).toBe('invalid_input');
        expect((await h.call('PUT', CONFIG, 'acct-member', { accountId: 'acct-admin', enabled: false })).json.code).toBe('invalid_input');
        expect((await h.call('PUT', CONFIG, 'acct-member', { maxConcurrent: 6 })).json.code).toBe('invalid_input');
        expect((await h.call('PUT', CONFIG, 'acct-member', { appKey: APP_KEY, appSecret: 'x'.repeat(40_000) })).status).toBe(413);

        const saved = await h.call('PUT', CONFIG, 'acct-member', { enabled: true, appKey: APP_KEY, appSecret: SECRET, defaultEngine: 'claude', sessionTtlHours: 48 });
        expect(saved.status).toBe(200);
        expect(saved.json.config).toMatchObject({ accountId: 'acct-member', enabled: true, active: true, appKey: APP_KEY, appSecret: { configured: true }, defaultEngine: 'claude', sessionTtlHours: 48, allowGroup: false, allowedGroupIds: [] });
        expect(saved.text).not.toContain(SECRET);
        expect(h.manager.runningAccountIds()).toEqual(['acct-member']);
        expect(h.audits).toEqual([{ actorId: 'acct-member', targetId: 'acct-member', action: 'dingtalk.personal_bot.config.update', after: expect.objectContaining({ enabled: true, appSecret: 'replaced' }) }]);
        expect(JSON.stringify(h.audits)).not.toContain(SECRET);

        const status = await h.call('GET', '/v1/lmc/dingtalk/personal-bot/status', 'acct-member');
        expect(status.json.status).toMatchObject({ enabled: true, active: true, state: 'connected' });
        expect((await h.call('POST', '/v1/lmc/dingtalk/personal-bot/reconnect', 'acct-member', {})).json.status.state).toBe('connected');

        await h.call('PUT', CONFIG, 'acct-member', { enabled: false });
        expect(h.manager.runningAccountIds()).toEqual([]);
        const off = await h.call('POST', '/v1/lmc/dingtalk/personal-bot/reconnect', 'acct-member', {});
        expect([off.status, off.json.code]).toEqual([409, 'bot_not_enabled']);
        h.manager.stopAll();
        await h.app.close();
    });

    it('gives admins group control over any member\'s robot, and nobody else', async () => {
        const h = await httpWorld();
        await h.call('PUT', CONFIG, 'acct-member', { enabled: true, appKey: APP_KEY, appSecret: SECRET });
        const groups = '/v1/lmc/dingtalk/personal-bots/acct-member/groups';
        for (const who of ['acct-member', 'acct-coadmin', 'acct-plain']) {
            expect((await h.call('PUT', groups, who, { allowGroup: true })).json.code, who).toBe('admin_required');
            expect((await h.call('GET', '/v1/lmc/dingtalk/personal-bots/acct-member', who)).status, who).toBe(403);
            expect((await h.call('POST', '/v1/lmc/dingtalk/personal-bots/acct-member/reconnect', who, {})).status, who).toBe(403);
        }
        expect((await h.call('PUT', '/v1/lmc/dingtalk/personal-bots/acct-ghost/groups', 'acct-admin', { allowGroup: true })).status).toBe(404);
        expect((await h.call('PUT', groups, 'acct-admin', { allowGroup: true, appSecret: 'TEST-other-secret-000000' })).json.code).toBe('invalid_input');
        expect((await h.call('PUT', groups, 'acct-admin', { allowedGroupIds: Array.from({ length: 51 }, (_, i) => `cidGROUP${1000 + i}`) })).json.code).toBe('invalid_input');

        const saved = await h.call('PUT', groups, 'acct-admin', { allowGroup: true, allowedGroupIds: ['cidGROUP0001'], allowedGroupNames: { cidGROUP0001: '核心项目群', cidIGNORED: '忽略' } });
        expect(saved.json.config).toMatchObject({ accountId: 'acct-member', allowGroup: true, allowedGroupIds: ['cidGROUP0001'], allowedGroupNames: { cidGROUP0001: '核心项目群' }, active: true });
        expect(h.audits.at(-1)).toEqual({ actorId: 'acct-admin', targetId: 'acct-member', action: 'dingtalk.personal_bot.groups.update', after: { allowGroup: true, allowedGroupIds: 1, allowedGroupNames: 1 } });
        // Passive live capture updates allowed group titles and ignores unallowlisted IDs.
        expect(personalBotStore.rememberAllowedGroupName('acct-member', 'cidGROUP9999', '未加白')).toBe(false);
        expect(personalBotStore.rememberAllowedGroupName('acct-member', 'cidGROUP0001', '核心项目新群名')).toBe(true);
        expect(personalBotStore.view('acct-member', true).allowedGroupNames).toEqual({ cidGROUP0001: '核心项目新群名' });

        // Astral emoji + 80 ASCII chars must stay <= 64 UTF-16 code units and survive reload without dropping the bot entry.
        expect(personalBotStore.rememberAllowedGroupName('acct-member', 'cidGROUP0001', '🚀' + 'a'.repeat(80))).toBe(true);
        resetPersonalBotStoreCacheForTest();
        const reloadedPersonal = personalBotStore.view('acct-member', true);
        expect(reloadedPersonal.active).toBe(true);
        expect(reloadedPersonal.allowedGroupNames.cidGROUP0001?.length).toBeLessThanOrEqual(64);
        expect(reloadedPersonal.allowedGroupNames.cidGROUP0001?.startsWith('🚀')).toBe(true);
        // The member sees the admin's decision but still cannot change it.
        expect((await h.call('GET', CONFIG, 'acct-member')).json.config.allowedGroupIds).toEqual(['cidGROUP0001']);
        expect((await h.call('PUT', CONFIG, 'acct-member', { allowGroup: false })).json.code).toBe('admin_required');
        // An admin may set the group fields on their own robot through the self-service route.
        expect((await h.call('PUT', CONFIG, 'acct-admin', { allowGroup: true })).status).toBe(200);

        const detail = await h.call('GET', '/v1/lmc/dingtalk/personal-bots/acct-member', 'acct-admin');
        expect(detail.json).toMatchObject({ config: { accountId: 'acct-member', allowGroup: true }, status: { state: 'connected', active: true } });
        expect(detail.text).not.toContain(SECRET);
        expect((await h.call('POST', '/v1/lmc/dingtalk/personal-bots/acct-member/reconnect', 'acct-admin', {})).json.status.state).toBe('connected');
        expect((await h.call('POST', '/v1/lmc/dingtalk/personal-bots/acct-plain/reconnect', 'acct-admin', {})).json.code).toBe('bot_not_enabled');

        // Revoking the permission stops the robot; the routes then refuse the member.
        installPersonalBotManager(h.manager);
        memberPolicyStore.set('acct-member', { dingtalkBotAccess: { personalBot: false } }, 'acct-admin');
        personalBotManager.stopAccount('acct-member');
        expect(h.manager.runningAccountIds()).toEqual([]);
        expect((await h.call('GET', CONFIG, 'acct-member')).json.code).toBe('personal_bot_not_allowed');
        expect((await h.call('GET', '/v1/lmc/dingtalk/personal-bots/acct-member', 'acct-admin')).json).toMatchObject({ config: { enabled: true, active: false }, status: { state: 'stopped', active: false } });
        await h.app.close();
    });

    it('lists departments for admins and co-admins only', async () => {
        const h = await httpWorld();
        const url = '/v1/lmc/dingtalk/departments';
        expect((await h.call('GET', url, 'acct-member')).json.code).toBe('admin_required');
        expect((await h.call('GET', url, null)).status).toBe(401);
        for (const who of ['acct-admin', 'acct-coadmin']) {
            expect((await h.call('GET', url, who)).json).toEqual({ departments: [{ deptId: '100', name: 'Engineering', parentId: '1', path: 'Engineering', topDeptId: '100', topDeptName: 'Engineering', memberCount: 3 }] });
        }
        await h.app.close();
    });
});
