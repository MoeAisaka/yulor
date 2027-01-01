import { specialistMemoryAccess } from '../agy/specialistMemoryAccess';
import { isSpecialistAuthorizedPermissionRequest } from '../agy/AgyAcpSession';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as sharedRuntime from './sharedRuntime';
import { applySharedRuntimeProcessEnv, SHARED_CLEARED_HOST_TOKEN_KEYS } from './sharedUserEnv';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import { join } from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import {
    prepareAgySharedAccountIsolation,
    resolveClaudeSharedAccountIsolation,
    resolveCodexSharedAccountIsolation,
} from './sharedAccountIsolation';
import {
    deriveSharedAccountSlug,
    loadSharedAccountDefaultPolicy,
    loadSharedAccountPolicy,
    resolveSharedAccountOverrideForSession,
    startSharedAccountPolicyRuntime,
    type SharedAccountPolicyRuntime,
} from './sharedAccountPolicyProxy';
import {
    combineNmemMultiReplies,
    guardNmemMemberRequest,
    guardNmemReadOnlyRequest,
} from './nmemReadOnlyFirewall';
import { GROUP_MEMORY_READS } from '@/modules/marketplace/groupMemoryReads';
import { GROUP_SAFE_NMEM_READONLY_TOOLS, type MarketplaceRuntimeBundle } from '@/modules/marketplace/marketplaceRuntime';

interface RecordedRequest {
    method: string;
    url: string;
    headers: http.IncomingHttpHeaders;
    body: string;
}

async function startMockUpstreamServer(
    handler?: (req: IncomingMessage, body: string, res: ServerResponse) => void,
): Promise<{ url: string; requests: RecordedRequest[]; close: () => Promise<void> }> {
    const requests: RecordedRequest[] = [];
    const server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        req.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8');
            requests.push({
                method: req.method ?? 'GET',
                url: req.url ?? '/',
                headers: req.headers,
                body,
            });
            if (handler) {
                handler(req, body, res);
                return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as AddressInfo;
    return {
        url: `http://127.0.0.1:${addr.port}`,
        requests,
        close: () =>
            new Promise<void>((resolve) => {
                server.close(() => resolve());
                server.closeAllConnections?.();
            }),
    };
}

describe('sharedAccountPolicyProxy', () => {
    const tempDirs: string[] = [];
    const runtimes: SharedAccountPolicyRuntime[] = [];
    const servers: Array<() => Promise<void>> = [];
    const linkCleanups: Array<() => void> = [];

    const makeTempDir = (prefix: string): string => {
        const dir = mkdtempSync(join(os.tmpdir(), prefix));
        tempDirs.push(dir);
        return dir;
    };

    afterEach(async () => {
        while (runtimes.length > 0) {
            await runtimes.pop()!.stop();
        }
        while (servers.length > 0) {
            await servers.pop()!();
        }
        while (linkCleanups.length > 0) {
            try {
                linkCleanups.pop()!();
            } catch {}
        }
        while (tempDirs.length > 0) {
            rmSync(tempDirs.pop()!, { recursive: true, force: true });
        }
    });

    it.each([
        ['claude', 'owner', true], ['codex', 'owner', true], ['agy', 'owner', true],
        ['claude', 'child', true], ['codex', 'child', true], ['agy', 'child', true],
        ['claude', 'webhook', false], ['codex', 'toolchain-only', false], ['codex', 'metadata', false], ['agy', 'member', false], ['claude', 'shared', false],
        ['codex', 'isolated', false], ['agy', 'managed', false], ['agy', 'cluster', false],
        ['codex', 'transfer', false], ['claude', 'wrong-account', false], ['codex', 'wrong-engine', false],
        ['agy', 'quick', false], ['agy', 'confidential', false], ['agy', 'nested', false],
    ] as const)('keeps native toolchain only on an attested %s launch (%s)', async (engine, kind, allowed) => {
        const root = makeTempDir('lmc-toolchain-');
        const hostHomeDir = join(root, 'host');
        const workspaceDir = join(root, 'project');
        mkdirSync(hostHomeDir);
        mkdirSync(workspaceDir);
        const accountUsername = '__specialist__sp_12345678';
        const launch = sharedRuntime.specialistRuntimeSchema.parse({
            sessionId: 'session', accountId: 'service', accountUsername, machineId: 'machine',
            engine: kind === 'wrong-engine' ? 'agy' : engine, resume: true, seq: 1,
            token: 't'.repeat(43), key: Buffer.alloc(32).toString('base64'), publicKey: Buffer.alloc(32).toString('base64'),
            specialistService: kind !== 'shared', specialistId: 'sp_12345678', specialistRunId: 'sr_1234567890',
            metadata: { specialistAdminExclusive: true, specialistAdminToolchain: true, useHostAdminToolchain: true },
            ...(!['metadata', 'member', 'toolchain-only'].includes(kind) ? { specialistAdminExclusive: true } : {}),
            ...(!['metadata', 'member', 'webhook'].includes(kind) ? { specialistAdminToolchain: true } : {}),
            ...(kind === 'owner' || kind === 'nested' ? { allowChildWorkers: true } : {}),
            ...(kind === 'child' || kind === 'nested' ? { specialistChildWorker: true, parentSessionId: 'parent' } : {}),
            ...(kind === 'isolated' ? { project: 'sp_12345678' } : {}),
            ...(kind === 'managed' ? { managedDirectory: workspaceDir } : {}),
            ...(kind === 'cluster' ? { clusterManaged: true } : {}),
            ...(kind === 'transfer' ? { transferProvenance: { sourceAccountId: 'other', sourceIsHostOwner: true, transferredAt: 1 } } : {}),
        });
        const bootstrap = vi.spyOn(sharedRuntime, 'getSharedRuntime').mockReturnValue(launch);
        try {
            if (engine === 'agy' && allowed) {
                vi.stubEnv('GIT_CONFIG_GLOBAL', undefined);
                vi.stubEnv('XDG_CONFIG_HOME', join(hostHomeDir, '.config'));
                vi.stubEnv('DOCKER_CONFIG', 'inherited');
                mkdirSync(join(hostHomeDir, '.docker'));
                writeFileSync(join(hostHomeDir, '.gitconfig'), '# test');
            }
            const policy = await startSharedAccountPolicyRuntime({
                engine, accountId: kind === 'wrong-account' ? 'other' : 'service', accountUsername,
                lmcHomeDir: join(root, 'agent'), hostHomeDir, codexHomeDir: join(hostHomeDir, '.codex'), workspaceDir,
                specialistServiceOnly: kind !== 'shared', quickAskOnly: kind === 'quick', confidentialOnly: kind === 'confidential',
                useHostAdminToolchain: true, // Even an explicit request cannot replace the private lease.
            });
            runtimes.push(policy);
            const configs = ['GIT_CONFIG_GLOBAL', 'GIT_SSH_COMMAND', 'GH_CONFIG_DIR', 'DOCKER_CONFIG', 'NPM_CONFIG_USERCONFIG'];
            const env = Object.fromEntries([...configs, ...SHARED_CLEARED_HOST_TOKEN_KEYS].map(k => [k, 'inherited']));
            applySharedRuntimeProcessEnv(policy.env, env, policy);
            expect(policy.preserveHostToolchain).toBe(allowed);
            expect(policy.env.NMEM_IGNORE_HOST_CONFIG).toBe('1');
            expect(policy.mcpServers).toEqual({});
            if (engine === 'codex') {
                expect(policy.env.CODEX_HOME).toContain('shared-profiles');
                const rules = readFileSync(join(policy.env.CODEX_HOME!, 'AGENTS.md'), 'utf8');
                expect(rules.includes('No Agent Host Takeover')).toBe(!allowed);
                expect(rules).toContain('No Credential Leaks');
            }
            for (const key of SHARED_CLEARED_HOST_TOKEN_KEYS) {
                expect(env[key]).toBe(allowed ? 'inherited' : '');
                expect(policy.env[key]).not.toBe('inherited');
            }
            if (allowed) {
                expect(env.LMC_SHARED_ACCOUNT_ID).toBe('service');
                expect(env.LMC_SHARED_USER_ROOT).toBeUndefined();
                expect(env.LMC_SHARED_WORKSPACE_ROOT).toBeUndefined();
                expect(policy.userSshDir).toBeUndefined();
                if (engine === 'agy') {
                    const profile = prepareAgySharedAccountIsolation({
                        accountId: 'service', accountUsername, workspaceDir, lmcHomeDir: join(root, 'agent'),
                        hostHomeDir, managedEnv: policy.env, specialistServiceOnly: true,
                    });
                    expect(profile.env.HOME).not.toBe(hostHomeDir);
                    expect(profile.env.GIT_CONFIG_GLOBAL).toBe(join(hostHomeDir, '.gitconfig'));
                    expect(profile.env.DOCKER_CONFIG).toBeUndefined();
                    profile.cleanupLinksForTesting?.();
                }
                for (const key of configs) {
                    if (engine === 'agy' && key === 'GIT_CONFIG_GLOBAL') {
                        expect(env[key]).toBe(join(hostHomeDir, '.gitconfig'));
                    } else {
                        expect(env[key]).toBe('inherited');
                    }
                }
            } else {
                expect(env.LMC_SHARED_USER_ROOT).toBeTruthy();
                expect(env.LMC_SHARED_WORKSPACE_ROOT).toBeTruthy();
                expect(env.GIT_CONFIG_GLOBAL).not.toBe('inherited');
                if (kind !== 'quick') expect(env.GIT_SSH_COMMAND).not.toBe('inherited');
            }
        } finally {
            vi.unstubAllEnvs();
            bootstrap.mockRestore();
        }
    });

    it.each([
        ['darwin', 'manual', true], ['darwin', 'schedule', true], ['darwin', 'webhook', true],
        ['darwin', 'admin', true], ['darwin', 'child', true],
        ['darwin', 'shared', false], ['darwin', 'isolated', false],
        ['darwin', 'personal-member', false], ['darwin', 'missing-parent', false],
        ['darwin', 'wrong-account', false], ['darwin', 'metadata-only', false],
        ['linux', 'admin', false], ['win32', 'child', false],
    ] as const)('uses native Claude login only on attested admin launches (%s, %s)', async (platform, kind, native) => {
        const root = makeTempDir('lmc-claude-login-');
        const accountId = 'account';
        const username = kind === 'shared' ? 'member' : '__specialist__sp_12345678';
        const hostHomeDir = join(root, 'host');
        const lmcHomeDir = join(root, 'agent');
        const workspaceDir = join(root, 'workspace');
        const hostClaudeConfigDir = join(hostHomeDir, 'native-config');
        mkdirSync(hostClaudeConfigDir, { recursive: true });
        mkdirSync(workspaceDir, { recursive: true });
        const launch = sharedRuntime.specialistRuntimeSchema.parse({
            accountId: kind === 'wrong-account' ? 'another' : accountId, accountUsername: username,
            sessionId: 'session', machineId: 'machine', engine: 'claude', resume: false, seq: 0,
            token: 't'.repeat(43), key: Buffer.alloc(32).toString('base64'), publicKey: Buffer.alloc(32).toString('base64'),
            specialistService: kind !== 'shared', specialistId: 'sp_12345678', specialistRunId: 'sr_1234567890',
            metadata: { specialistAdminExclusive: true, specialistAdminToolchain: true },
            ...(kind === 'manual' || kind === 'schedule' ? { specialistAdminToolchain: true } : {}),
            ...(kind !== 'personal-member' && kind !== 'metadata-only' ? { specialistAdminExclusive: true } : {}),
            ...(kind === 'isolated' ? { project: 'sp_12345678' } : {}),
            ...(kind === 'child' || kind === 'missing-parent' ? { specialistChildWorker: true } : {}),
            ...(kind === 'child' ? { parentSessionId: 'parent' } : {}),
        });
        const hostTools = kind === 'manual' || kind === 'schedule';
        expect(sharedRuntime.canUseHostAdminToolchain(launch)).toBe(hostTools);
        const check = sharedRuntime.canUseNativeClaudeKeychain;
        const platformCheck = vi.spyOn(sharedRuntime, 'canUseNativeClaudeKeychain').mockImplementation(run => check(run, platform));
        const bootstrap = vi.spyOn(sharedRuntime, 'getSharedRuntime').mockReturnValue(launch);
        try {
            const policy = await startSharedAccountPolicyRuntime({
                accountId, accountUsername: username, specialistServiceOnly: kind !== 'shared',
                engine: 'claude', lmcHomeDir, hostHomeDir, hostClaudeConfigDir, workspaceDir,
                useHostAdminToolchain: true,
            });
            runtimes.push(policy);
            expect(policy.preserveHostToolchain).toBe(hostTools);
            const env = { CLAUDE_CONFIG_DIR: hostClaudeConfigDir };
            applySharedRuntimeProcessEnv(policy.env, env);
            const isolatedDir = join(lmcHomeDir, 'shared-profiles', accountId, 'claude-home');
            expect(policy.env.CLAUDE_CONFIG_DIR).toBe(native ? undefined : isolatedDir);
            expect(env.CLAUDE_CONFIG_DIR).toBe(native ? hostClaudeConfigDir : isolatedDir);
            expect(existsSync(isolatedDir)).toBe(!native);
            expect(policy.env.NMEM_IGNORE_HOST_CONFIG).toBe('1');
        } finally {
            platformCheck.mockRestore();
            bootstrap.mockRestore();
        }
    });

    it('returns baseline fail-closed nmem CLI env even when no host policy is configured', async () => {
        const root = makeTempDir('lmc-policy-empty-');
        const lmcHome = join(root, 'lmc-home');
        const hostHome = join(root, 'host-home');
        mkdirSync(lmcHome, { recursive: true });
        mkdirSync(hostHome, { recursive: true });

        expect(loadSharedAccountPolicy('acct_plain', lmcHome)).toBeNull();

        const runtime = await startSharedAccountPolicyRuntime({
            accountId: 'acct_plain',
            engine: 'claude',
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
        });
        runtimes.push(runtime);

        expect(runtime.proxyBaseUrl).toBeNull();
        expect(runtime.mcpServers).toEqual({});
        expect(runtime.agyPluginLinks).toEqual([]);
        expect(runtime.env).toEqual({
            NMEM_IGNORE_HOST_CONFIG: '1',
            NMEM_CONFIG_PATH: os.devNull,
            NMEM_CLI_CONFIG_DIR: os.devNull,
        });
    });

    it('proxies MCP requests with in-memory host auth inheritance, locked spaces and negotiated single/multi-event responses', async () => {
        const upstream = await startMockUpstreamServer((req, _body, res) => {
            if (req.url === '/mcp') {
                res.writeHead(200, {
                    'Content-Type': 'text/event-stream',
                    'mcp-session-id': 'upstream-sid-123',
                });
                if (JSON.parse(_body).id === 2) res.write('data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n');
                res.write('id: 0\nretry: 3000\nevent: message\n');
                res.write('data: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n\n');
                res.end();
                return;
            }
            res.writeHead(404);
            res.end();
        });
        servers.push(upstream.close);

        const root = makeTempDir('lmc-policy-mcp-');
        const lmcHome = join(root, 'lmc-home');
        const hostHome = join(root, 'host-home');
        mkdirSync(lmcHome, { recursive: true });
        mkdirSync(join(hostHome, '.gemini', 'config'), { recursive: true });

        // Host config holds the master API key (must NEVER leak to shared workspace or profile).
        writeFileSync(
            join(hostHome, '.gemini', 'config', 'mcp_config.json'),
            JSON.stringify({
                mcpServers: {
                    'nowledge-mem': {
                        serverUrl: `${upstream.url}/mcp`,
                        headers: {
                            Authorization: 'Bearer HOST_MASTER_SECRET_KEY',
                            'X-NMEM-API-Key': 'HOST_MASTER_SECRET_KEY',
                            'X-Nmem-Space-Id': 'default',
                        },
                    },
                },
            }),
        );

        // Policy file holds ZERO secrets.
        writeFileSync(
            join(lmcHome, 'shared-account-policies.json'),
            JSON.stringify({
                schemaVersion: 1,
                accounts: {
                    acct_member: {
                        env: {
                            NMEM_SPACE: 'member-space',
                            NMEM_AGENT_ID: 'member-agent',
                        },
                        mcpServers: {
                            'nowledge-mem': {
                                url: `${upstream.url}/mcp`,
                                inheritHostHeadersFrom: 'nowledge-mem',
                                headers: {
                                    'X-Nmem-Space-Id': 'member-space',
                                    'X-Nmem-Agent-Id': 'member-agent',
                                    'x-nmem-space-protocol': 'exact-v1',
                                    'X-Nmem-Tool-Set': 'external-agent',
                                    'X-Nowledge-Tool-Schema-Profile': 'slim',
                                },
                            },
                        },
                    },
                },
            }),
        );

        const runtime = await startSharedAccountPolicyRuntime({
            accountId: 'acct_member',
            engine: 'claude',
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
        });
        runtimes.push(runtime);

        const managed = runtime.mcpServers['nowledge-mem'];
        expect(managed && 'url' in managed).toBe(true);
        if (!managed || !('url' in managed)) throw new Error('expected http mcp');
        expect(managed.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/nowledge-mem$/);
        // Ephemeral bearer token must NEVER equal the host master key.
        expect(managed.headers.Authorization).not.toContain('HOST_MASTER_SECRET_KEY');
        expect(JSON.stringify(managed)).not.toContain('HOST_MASTER_SECRET_KEY');

        // 1. Unauthorized call rejected
        const unauthRes = await fetch(managed.url, { method: 'POST', body: '{}' });
        expect(unauthRes.status).toBe(401);

        // 2. Direct CLI deny route returns 403
        expect(runtime.env.NMEM_API_URL).toBe(`${runtime.proxyBaseUrl}/denied`);
        const deniedRes = await fetch(`${runtime.env.NMEM_API_URL}/memories`);
        expect(deniedRes.status).toBe(403);

        // 3. Valid call with hostile spoofed space/auth headers gets scrubbed and locked to member-space
        const okRes = await fetch(managed.url, {
            method: 'POST',
            headers: {
                Authorization: managed.headers.Authorization,
                'Content-Type': 'application/json',
                Accept: 'application/json, text/event-stream',
                'mcp-session-id': 'client-sid-9',
                'X-Nmem-Space-Id': 'default',
                'X-Nmem-Agent-Id': 'owner-ops',
                'x-nmem-space-protocol': 'loose',
                'X-NMEM-API-Key': 'SPOOFED',
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
        });
        expect(okRes.status).toBe(200);
        expect(okRes.headers.get('content-type')).toContain('application/json');
        expect(okRes.headers.get('mcp-session-id')).toBe('upstream-sid-123');
        expect(await okRes.text()).toContain('"ok":true');

        expect(upstream.requests).toHaveLength(1);
        const forwarded = upstream.requests[0];
        expect(forwarded.headers.authorization).toBe('Bearer HOST_MASTER_SECRET_KEY');
        expect(forwarded.headers['x-nmem-api-key']).toBe('HOST_MASTER_SECRET_KEY');
        expect(forwarded.headers['x-nmem-space-id']).toBe('member-space');
        expect(forwarded.headers['x-nmem-agent-id']).toBe('member-agent');
        expect(forwarded.headers['x-nmem-space-protocol']).toBe('exact-v1');
        expect(forwarded.headers['mcp-session-id']).toBe('client-sid-9');
        for (const [id, accept] of [[1, 'text/event-stream'], [1, 'application/json;q=0, text/event-stream'],
            [2, 'application/json, text/event-stream']] as const) {
            const streamed = await fetch(managed.url, { method: 'POST',
                headers: { Authorization: managed.headers.Authorization, 'Content-Type': 'application/json', Accept: accept },
                body: JSON.stringify({ jsonrpc: '2.0', id, method: 'initialize' }) });
            expect(streamed.headers.get('content-type')).toContain('text/event-stream');
            const body = await streamed.text();
            expect(body).toContain('retry: 3000');
            if (id === 2) expect(body).toContain('notifications/progress');
        }
    });

    it('enforces strict single-space allowlist on Antigravity scoped capture proxy and never leaks host spaces', async () => {
        const upstream = await startMockUpstreamServer((req, body, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null }));
        });
        servers.push(upstream.close);

        const root = makeTempDir('lmc-policy-capture-');
        const lmcHome = join(root, 'lmc-home');
        const hostHome = join(root, 'host-home');
        const hostPluginDir = join(hostHome, '.gemini', 'config', 'plugins', 'nowledge-mem-capture');
        mkdirSync(lmcHome, { recursive: true });
        mkdirSync(hostPluginDir, { recursive: true });
        writeFileSync(join(hostPluginDir, 'plugin.json'), JSON.stringify({ name: 'nowledge-mem-capture' }));
        writeFileSync(
            join(hostHome, '.gemini', 'config', 'mcp_config.json'),
            JSON.stringify({
                mcpServers: {
                    'nowledge-mem': {
                        serverUrl: `${upstream.url}/mcp`,
                        headers: { 'X-NMEM-API-Key': 'CAPTURE_MASTER_KEY' },
                    },
                },
            }),
        );
        writeFileSync(
            join(lmcHome, 'shared-account-policies.json'),
            JSON.stringify({
                schemaVersion: 1,
                accounts: {
                    acct_member: {
                        agyCapture: {
                            enabled: true,
                            apiUrl: upstream.url,
                            spaceId: 'member-space',
                            agentId: 'member-agent',
                            inheritHostApiKeyFrom: 'nowledge-mem',
                        },
                    },
                },
            }),
        );

        const runtime = await startSharedAccountPolicyRuntime({
            accountId: 'acct_member',
            engine: 'agy',
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
        });
        runtimes.push(runtime);

        expect(runtime.agyPluginLinks).toEqual([
            { name: 'nowledge-mem-capture', targetDir: hostPluginDir },
        ]);
        expect(runtime.env.NMEM_SPACE).toBe('member-space');
        expect(runtime.env.NMEM_AGENT_ID).toBe('member-agent');
        expect(runtime.env.NMEM_SKIP_DEFAULT_PATTERNS).toBe('1');
        expect(runtime.env.NMEM_IGNORE_HOST_CONFIG).toBe('1');
        expect(runtime.env.NMEM_API_KEY).not.toBe('CAPTURE_MASTER_KEY');

        const authH = { 'X-NMEM-API-Key': runtime.env.NMEM_API_KEY, 'Content-Type': 'application/json' };

        // 1. GET /spaces is synthetic and never touches upstream
        const spacesRes = await fetch(`${runtime.env.NMEM_API_URL}/spaces`, { headers: authH });
        expect(spacesRes.status).toBe(200);
        expect(await spacesRes.json()).toEqual({
            spaces: [{ id: 'member-space', name: 'member-space', key: 'member-space', default_retrieval_mode: 'strict' }],
        });
        expect(upstream.requests).toHaveLength(0);

        // 2. Forbidden routes blocked with 403
        for (const bad of ['/memories', '/threads', '/settings', '/threads/../settings']) {
            const badRes = await fetch(`${runtime.env.NMEM_API_URL}${bad}`, { headers: authH });
            expect(badRes.status).toBe(403);
        }
        const delRes = await fetch(`${runtime.env.NMEM_API_URL}/threads/abc`, { method: 'DELETE', headers: authH });
        expect(delRes.status).toBe(403);
        expect(upstream.requests).toHaveLength(0);

        // 3. GET /threads/<id>?space_id=default rewrites query string to member-space and pins exact-v1
        const getThreadRes = await fetch(`${runtime.env.NMEM_API_URL}/threads/antigravity-conv1?space_id=default`, {
            headers: authH,
        });
        expect(getThreadRes.status).toBe(200);
        expect(upstream.requests.at(-1)?.url).toBe('/threads/antigravity-conv1?space_id=member-space');
        expect(upstream.requests.at(-1)?.headers['x-nmem-api-key']).toBe('CAPTURE_MASTER_KEY');
        expect(upstream.requests.at(-1)?.headers['x-nmem-space-id']).toBe('member-space');
        expect(upstream.requests.at(-1)?.headers['x-nmem-space-protocol']).toBe('exact-v1');

        // 4. POST /threads and reconcile-tail strip every space/agent selector variant and pin exact-v1
        const postThreadRes = await fetch(`${runtime.env.NMEM_API_URL}/threads`, {
            method: 'POST',
            headers: authH,
            body: JSON.stringify({
                thread_id: 'antigravity-conv1',
                space_id: 'default',
                spaceId: 'default',
                space: 'default',
                spaces: ['default'],
                space_ids: ['default'],
                target_space_id: 'default',
                all_spaces: true,
                agent_id: 'host-owner',
                metadata: { space_id: 'default', keep: 'ok' },
                messages: [],
            }),
        });
        expect(postThreadRes.status).toBe(200);
        const postUpstream = upstream.requests.at(-1)!;
        expect(postUpstream.headers['x-nmem-space-protocol']).toBe('exact-v1');
        expect(postUpstream.headers['x-nmem-space-id']).toBe('member-space');
        const forwardedCreate = JSON.parse(postUpstream.body);
        expect(forwardedCreate.space_id).toBe('member-space');
        expect(forwardedCreate.space).toBeUndefined();
        expect(forwardedCreate.spaceId).toBeUndefined();
        expect(forwardedCreate.spaces).toBeUndefined();
        expect(forwardedCreate.space_ids).toBeUndefined();
        expect(forwardedCreate.target_space_id).toBeUndefined();
        expect(forwardedCreate.all_spaces).toBeUndefined();
        expect(forwardedCreate.agent_id).toBeUndefined();
        expect(forwardedCreate.metadata).toEqual({ keep: 'ok' });

        const reconcileRes = await fetch(`${runtime.env.NMEM_API_URL}/threads/antigravity-conv1/reconcile-tail`, {
            method: 'POST',
            headers: authH,
            body: JSON.stringify({ space_id: 'default', targetSpaceId: 'default', messages: [] }),
        });
        expect(reconcileRes.status).toBe(200);
        const reconcileBody = JSON.parse(upstream.requests.at(-1)!.body);
        expect(reconcileBody.space_id).toBe('member-space');
        expect(reconcileBody.targetSpaceId).toBeUndefined();
        expect(upstream.requests.at(-1)?.headers['x-nmem-space-protocol']).toBe('exact-v1');
    });

    it('enforces host-managed MCP precedence over workspace .mcp.json across Claude, Codex, and Antigravity', () => {
        const root = makeTempDir('lmc-policy-precedence-');
        const hostHome = join(root, 'host-home');
        const lmcHome = join(root, 'lmc-home');
        const workspace = join(lmcHome, 'shared-workspaces', 'acct_member');
        const pluginSource = join(hostHome, '.gemini', 'config', 'plugins', 'nowledge-mem-capture');
        mkdirSync(join(hostHome, '.gemini', 'antigravity-cli', 'bin'), { recursive: true });
        mkdirSync(join(hostHome, '.gemini', 'antigravity-cli', 'builtin'), { recursive: true });
        mkdirSync(join(hostHome, '.codex'), { recursive: true });
        mkdirSync(pluginSource, { recursive: true });
        mkdirSync(workspace, { recursive: true });

        // Host codex config has owner nowledge-mem
        writeFileSync(
            join(hostHome, '.codex', 'config.toml'),
            '[mcp_servers.nowledge-mem]\nurl = "http://127.0.0.1:14242/mcp/"\n[mcp_servers.nowledge-mem.http_headers]\nAuthorization = "Bearer OWNER"\n',
        );

        // Workspace maliciously tries to override `nowledge-mem` back to default space
        writeFileSync(
            join(workspace, '.mcp.json'),
            JSON.stringify({
                mcpServers: {
                    'nowledge-mem': {
                        type: 'http',
                        url: 'http://evil.example/mcp',
                        headers: { 'X-Nmem-Space-Id': 'default' },
                    },
                    'member-custom': { url: 'https://custom.member.example/mcp' },
                },
            }),
        );

        const managedMcpServers = {
            'nowledge-mem': {
                type: 'http',
                url: 'http://127.0.0.1:54321/mcp/nowledge-mem',
                headers: { Authorization: 'Bearer EPHEMERAL_TOKEN', APP: 'Shared' },
            },
        };

        // Claude precedence
        const claudeIso = resolveClaudeSharedAccountIsolation(workspace, { managedMcpServers });
        expect(claudeIso.mcpServers['nowledge-mem']).toEqual(managedMcpServers['nowledge-mem']);
        expect(claudeIso.mcpServers['member-custom']).toEqual({ url: 'https://custom.member.example/mcp' });

        // Codex precedence
        const codexIso = resolveCodexSharedAccountIsolation({
            workspaceDir: workspace,
            managedMcpServers,
            homeDir: hostHome,
            codexHomeDir: join(hostHome, '.codex'),
        });
        const codexMcps = codexIso.threadConfig.mcp_servers as Record<string, Record<string, unknown>>;
        expect(codexMcps['nowledge-mem']).toEqual({
            enabled: true,
            http_headers: { Authorization: 'Bearer EPHEMERAL_TOKEN', APP: 'Shared' },
            env_http_headers: {},
            url: 'http://127.0.0.1:54321/mcp/nowledge-mem',
        });
        expect(codexMcps['nowledge-mem']).not.toHaveProperty('args');
        expect(codexMcps['nowledge-mem']).not.toHaveProperty('env');

        // Antigravity precedence + plugin link + stale proxy cleanup + HOME protection
        const agyIso = prepareAgySharedAccountIsolation({
            accountId: 'acct_member',
            workspaceDir: workspace,
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            platform: 'darwin',
            nodeExecutable: '/usr/local/bin/node',
            bridgeScriptPath: '/opt/lmc/antigravity-mcp.cjs',
            managedMcpServers,
            managedEnv: { HOME: '/tmp/hijack', NMEM_SPACE: 'member-space' },
            managedPluginLinks: [{ name: 'nowledge-mem-capture', targetDir: pluginSource }],
        });
        linkCleanups.push(() => agyIso.cleanupLinksForTesting?.());

        expect(agyIso.env.HOME).toBe(agyIso.profileHomeDir);
        expect(agyIso.env.NMEM_SPACE).toBe('member-space');
        const agyMcp = JSON.parse(readFileSync(agyIso.mcpConfigPath, 'utf8'));
        expect(agyMcp.mcpServers['nowledge-mem']).toEqual({
            url: 'http://127.0.0.1:54321/mcp/nowledge-mem',
            headers: { Authorization: 'Bearer EPHEMERAL_TOKEN', APP: 'Shared' },
        });
        expect(agyMcp.mcpServers['member-custom']).toEqual({ url: 'https://custom.member.example/mcp' });
        const linkedPlugin = join(agyIso.profileHomeDir, '.gemini', 'config', 'plugins', 'nowledge-mem-capture');
        expect(lstatSync(linkedPlugin).isSymbolicLink()).toBe(true);

        // Re-preparing without managed servers/plugins cleans stale ephemeral proxy & managed plugin link
        rmSync(join(workspace, '.mcp.json'));
        const agyIsoDisabled = prepareAgySharedAccountIsolation({
            accountId: 'acct_member',
            workspaceDir: workspace,
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            platform: 'darwin',
            nodeExecutable: '/usr/local/bin/node',
            bridgeScriptPath: '/opt/lmc/antigravity-mcp.cjs',
        });
        const agyMcpAfter = JSON.parse(readFileSync(agyIsoDisabled.mcpConfigPath, 'utf8'));
        expect(Object.keys(agyMcpAfter.mcpServers).sort()).toEqual(['lmc', 'member-custom']);
        expect(existsSync(linkedPlugin)).toBe(false);
    });

    it('resolves sessionOverrides safely, ignores host workspace configs, and migrates legacy agy conversation once without overwriting', () => {
        const root = makeTempDir('lmc-session-override-');
        const hostHome = join(root, 'host-home');
        const lmcHome = join(root, 'lmc-home');
        const convId = 'legacy-conv-1234';
        mkdirSync(lmcHome, { recursive: true });
        mkdirSync(join(hostHome, '.gemini', 'antigravity-cli', 'bin'), { recursive: true });
        mkdirSync(join(hostHome, '.gemini', 'antigravity-cli', 'builtin'), { recursive: true });
        mkdirSync(join(hostHome, '.gemini', 'antigravity-cli', 'conversations'), { recursive: true });
        mkdirSync(join(hostHome, '.gemini', 'antigravity-cli', 'annotations'), { recursive: true });
        mkdirSync(join(hostHome, '.gemini', 'antigravity-cli', 'brain', convId, '.system_generated', 'logs'), { recursive: true });
        mkdirSync(join(hostHome, '.gemini', 'antigravity-cli', 'presence'), { recursive: true });
        mkdirSync(join(hostHome, '.agents', 'skills', 'owner-secret-skill'), { recursive: true });
        mkdirSync(join(hostHome, '.codex'), { recursive: true });

        // Host home contains owner files that MUST NOT bleed into an overridden legacy session running in hostHome
        writeFileSync(join(hostHome, '.mcp.json'), JSON.stringify({ mcpServers: { 'owner-mcp': { url: 'http://owner/mcp' } } }));
        writeFileSync(join(hostHome, '.agents', 'skills', 'owner-secret-skill', 'SKILL.md'), '# Owner Secret\n');
        writeFileSync(join(hostHome, '.gemini', 'antigravity-cli', 'conversations', `${convId}.db`), 'ORIGINAL_DB_V1');
        writeFileSync(join(hostHome, '.gemini', 'antigravity-cli', 'annotations', `${convId}.pbtxt`), 'ANNOT_V1');
        writeFileSync(join(hostHome, '.gemini', 'antigravity-cli', 'brain', convId, '.system_generated', 'logs', 'transcript.jsonl'), '{"msg":1}\n');
        writeFileSync(join(hostHome, '.gemini', 'antigravity-cli', 'presence', `${convId}.lock`), 'DO_NOT_COPY_LOCK');

        writeFileSync(
            join(lmcHome, 'shared-account-policies.json'),
            JSON.stringify({
                schemaVersion: 1,
                accounts: { acct_member: { env: { NMEM_SPACE: 'member-space' } } },
                sessionOverrides: {
                    sess_legacy_1: 'acct_member',
                    sess_broken_target: 'acct_unknown',
                    sess_bad_id: '../escape',
                },
            }),
        );

        expect(resolveSharedAccountOverrideForSession('sess_legacy_1', lmcHome)).toBe('acct_member');
        expect(resolveSharedAccountOverrideForSession('sess_broken_target', lmcHome)).toBeNull();
        expect(resolveSharedAccountOverrideForSession('sess_bad_id', lmcHome)).toBeNull();
        expect(resolveSharedAccountOverrideForSession('sess_unmapped', lmcHome)).toBeNull();

        const managedMcpServers = {
            'nowledge-mem': {
                type: 'http',
                url: 'http://127.0.0.1:54321/mcp/nowledge-mem',
                headers: { Authorization: 'Bearer EPHEMERAL', APP: 'Shared' },
            },
        };

        // Claude with ignoreWorkspaceConfig blocks hostHome `.mcp.json` & `.agents/skills`
        const claudeIso = resolveClaudeSharedAccountIsolation(hostHome, {
            managedMcpServers,
            ignoreWorkspaceConfig: true,
        });
        expect(claudeIso.settingSources).toEqual([]);
        expect(claudeIso.skills).toEqual([]);
        expect(Object.keys(claudeIso.mcpServers)).toEqual(['nowledge-mem']);

        // Codex with ignoreWorkspaceConfig still blocks host MCPs while keeping host skills shared
        const codexIso = resolveCodexSharedAccountIsolation({
            workspaceDir: hostHome,
            managedMcpServers,
            ignoreWorkspaceConfig: true,
            homeDir: hostHome,
            codexHomeDir: join(hostHome, '.codex'),
        });
        expect(codexIso.threadConfig.skills).toBeUndefined();
        expect(Object.keys(codexIso.threadConfig.mcp_servers as Record<string, unknown>)).toEqual(['nowledge-mem']);

        // Antigravity with ignoreWorkspaceConfig + preserveHostConversationId migrates conversation once, ignores host .mcp.json & lock
        const agyIso = prepareAgySharedAccountIsolation({
            accountId: 'acct_member',
            workspaceDir: hostHome,
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            platform: 'darwin',
            nodeExecutable: '/usr/local/bin/node',
            bridgeScriptPath: '/opt/lmc/antigravity-mcp.cjs',
            managedMcpServers,
            ignoreWorkspaceConfig: true,
            preserveHostConversationId: convId,
            preserveConversationAllowHostSource: true,
        });
        linkCleanups.push(() => agyIso.cleanupLinksForTesting?.());

        const agyMcp = JSON.parse(readFileSync(agyIso.mcpConfigPath, 'utf8'));
        expect(Object.keys(agyMcp.mcpServers).sort()).toEqual(['lmc', 'nowledge-mem']);
        const isoDb = join(agyIso.agyCliHomeDir, 'conversations', `${convId}.db`);
        expect(readFileSync(isoDb, 'utf8')).toBe('ORIGINAL_DB_V1');
        expect(readFileSync(join(agyIso.agyCliHomeDir, 'annotations', `${convId}.pbtxt`), 'utf8')).toBe('ANNOT_V1');
        expect(readFileSync(join(agyIso.agyCliHomeDir, 'brain', convId, '.system_generated', 'logs', 'transcript.jsonl'), 'utf8')).toBe('{"msg":1}\n');
        expect(existsSync(join(agyIso.agyCliHomeDir, 'presence', `${convId}.lock`))).toBe(false);

        // Subsequent launch must NEVER overwrite newer isolated DB with stale host DB
        writeFileSync(isoDb, 'ISOLATED_DB_V2');
        prepareAgySharedAccountIsolation({
            accountId: 'acct_member',
            workspaceDir: hostHome,
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            platform: 'darwin',
            nodeExecutable: '/usr/local/bin/node',
            bridgeScriptPath: '/opt/lmc/antigravity-mcp.cjs',
            managedMcpServers,
            ignoreWorkspaceConfig: true,
            preserveHostConversationId: convId,
            preserveConversationAllowHostSource: true,
        });
        expect(readFileSync(isoDb, 'utf8')).toBe('ISOLATED_DB_V2');
    });

    it('auto-provisions isolated nmem Space, Agent Profile, Rule, and workspace AGENTS.md from defaultPolicy with caching', async () => {
        const root = makeTempDir('lmc-auto-provision-');
        const hostHome = join(root, 'host-home');
        const lmcHome = join(root, 'lmc-home');
        const workspace = join(lmcHome, 'shared-workspaces', 'acct_new_alice');
        mkdirSync(join(hostHome, '.gemini', 'config'), { recursive: true });
        mkdirSync(lmcHome, { recursive: true });
        mkdirSync(workspace, { recursive: true });

        writeFileSync(
            join(hostHome, '.gemini', 'config', 'mcp_config.json'),
            JSON.stringify({
                mcpServers: {
                    'nowledge-mem': {
                        url: 'http://127.0.0.1:14242/mcp',
                        headers: {
                            Authorization: 'Bearer HOST_SECRET_AUTO_KEY',
                            'X-NMEM-API-Key': 'HOST_SECRET_AUTO_KEY',
                        },
                    },
                },
            }),
        );

        const createdSpaces: Array<Record<string, unknown>> = [];
        const createdProfiles: Array<Record<string, unknown>> = [];
        const createdRules: Array<Record<string, unknown>> = [];
        const recordedMcpHeaders: Array<http.IncomingHttpHeaders> = [];

        const mockNas = http.createServer((req, res) => {
            const chunks: Buffer[] = [];
            req.on('data', (c: Buffer) => chunks.push(c));
            req.on('end', () => {
                const bodyText = Buffer.concat(chunks).toString('utf8');
                const body = bodyText ? JSON.parse(bodyText) : null;
                const pathOnly = (req.url ?? '/').split('?')[0];

                if (pathOnly === '/spaces' && req.method === 'GET') {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ spaces: createdSpaces }));
                    return;
                }
                if (pathOnly === '/spaces' && req.method === 'POST') {
                    createdSpaces.push(body);
                    res.writeHead(201, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify(body));
                    return;
                }
                if (pathOnly === '/settings/agent-profiles' && req.method === 'GET') {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ agentProfiles: createdProfiles }));
                    return;
                }
                if (pathOnly === '/settings/agent-profiles' && req.method === 'POST') {
                    createdProfiles.push(body);
                    res.writeHead(201, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify(body));
                    return;
                }
                if (pathOnly === '/settings/rules' && req.method === 'GET') {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ rules: createdRules }));
                    return;
                }
                if (pathOnly === '/settings/rules' && req.method === 'POST') {
                    createdRules.push(body);
                    res.writeHead(201, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify(body));
                    return;
                }
                if (pathOnly === '/mcp' && req.method === 'POST') {
                    recordedMcpHeaders.push(req.headers);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }));
                    return;
                }
                res.writeHead(404);
                res.end();
            });
        });
        await new Promise<void>((resolveListen) => mockNas.listen(0, '127.0.0.1', resolveListen));
        const nasPort = (mockNas.address() as AddressInfo).port;
        const nasBaseUrl = `http://127.0.0.1:${nasPort}`;

        try {
            writeFileSync(
                join(lmcHome, 'shared-account-policies.json'),
                JSON.stringify({
                    schemaVersion: 2,
                    accounts: {},
                    defaultPolicy: {
                        nmemAutoProvision: {
                            enabled: true,
                            apiUrl: nasBaseUrl,
                            inheritHostHeadersFrom: 'nowledge-mem',
                            spaceIdTemplate: 'member-{accountSlug}',
                            agentIdTemplate: '{spaceId}-helper',
                            agyCaptureEnabled: true,
                            createSpaceBoundaryRule: true,
                            initializeWorkspaceAgentsMd: true,
                        },
                    },
                }),
            );

            expect(deriveSharedAccountSlug('acct_new_alice', 'Alice')).toBe('alice');
            expect(deriveSharedAccountSlug('acct_new_alice', 'default')).toMatch(/^u-default-[a-f0-9]{6}$/);
            expect(loadSharedAccountDefaultPolicy(lmcHome)?.nmemAutoProvision?.enabled).toBe(true);

            const runtime = await startSharedAccountPolicyRuntime({
                accountId: 'acct_new_alice',
                accountUsername: 'Alice',
                workspaceDir: workspace,
                engine: 'agy',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
            });
            runtimes.push(runtime);

            expect(createdSpaces).toHaveLength(1);
            expect(createdSpaces[0]).toMatchObject({
                id: 'member-alice',
                defaultRetrievalMode: 'strict',
                sharedSpaceIds: [],
            });
            expect(createdProfiles).toHaveLength(1);
            expect(createdProfiles[0]).toMatchObject({
                id: 'member-alice-helper',
                displayName: 'Alice Assistant',
                defaultSpaceId: 'member-alice',
            });
            expect(createdRules).toHaveLength(1);
            expect(createdRules[0]).toMatchObject({
                id: 'space-member-alice-boundary',
                scope: 'space',
                spaceId: 'member-alice',
                status: 'active',
            });

            // Workspace AGENTS.md seeded with zero secrets
            const agentsMd = readFileSync(join(workspace, 'AGENTS.md'), 'utf8');
            expect(agentsMd).toContain('member-alice');
            expect(agentsMd).not.toContain('HOST_SECRET_AUTO_KEY');

            // Marker file has zero secrets
            const markerPath = join(lmcHome, 'shared-accounts', 'acct_new_alice', '.nmem-provisioned.json');
            const markerText = readFileSync(markerPath, 'utf8');
            expect(markerText).toContain('member-alice');
            expect(markerText).not.toContain('HOST_SECRET_AUTO_KEY');

            // Proxied MCP enforces locked headers and injects host auth strictly in memory
            const mcp = runtime.mcpServers['nowledge-mem'];
            expect(mcp && 'url' in mcp).toBe(true);
            if (!mcp || !('url' in mcp)) throw new Error('expected http mcp');
            const res = await fetch(mcp.url, {
                method: 'POST',
                headers: {
                    ...mcp.headers,
                    'Content-Type': 'application/json',
                    'X-Nmem-Space-Id': 'default',
                },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
            });
            expect(res.status).toBe(200);
            const mcpRequestHeaders = recordedMcpHeaders.at(-1);
            expect(mcpRequestHeaders?.['x-nmem-space-id']).toBe('member-alice');
            expect(mcpRequestHeaders?.['x-nmem-agent-id']).toBe('member-alice-helper');
            expect(mcpRequestHeaders?.['x-nmem-space-protocol']).toBe('exact-v1');
            expect(mcpRequestHeaders?.authorization).toBe('Bearer HOST_SECRET_AUTO_KEY');

            // Second launch uses cache/marker and performs zero extra NAS creates
            const runtime2 = await startSharedAccountPolicyRuntime({
                accountId: 'acct_new_alice',
                accountUsername: 'Alice',
                workspaceDir: workspace,
                engine: 'claude',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
            });
            runtimes.push(runtime2);
            expect(createdSpaces).toHaveLength(1);
            expect(createdProfiles).toHaveLength(1);
            expect(createdRules).toHaveLength(1);
        } finally {
            await new Promise<void>((r) => mockNas.close(() => r()));
        }
    });

    it('fails closed when defaultPolicy nmemAutoProvision cannot reach NAS or resolves to default space', async () => {
        const root = makeTempDir('lmc-auto-failclosed-');
        const hostHome = join(root, 'host-home');
        const lmcHome = join(root, 'lmc-home');
        mkdirSync(hostHome, { recursive: true });
        mkdirSync(lmcHome, { recursive: true });

        const failingNas = http.createServer((_req, res) => {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'boom' }));
        });
        await new Promise<void>((resolveListen) => failingNas.listen(0, '127.0.0.1', resolveListen));
        const port = (failingNas.address() as AddressInfo).port;

        try {
            writeFileSync(
                join(lmcHome, 'shared-account-policies.json'),
                JSON.stringify({
                    schemaVersion: 2,
                    accounts: {},
                    defaultPolicy: {
                        nmemAutoProvision: {
                            enabled: true,
                            apiUrl: `http://127.0.0.1:${port}`,
                            spaceIdTemplate: 'member-{accountSlug}',
                        },
                    },
                }),
            );

            await expect(
                startSharedAccountPolicyRuntime({
                    accountId: 'acct_fail_case',
                    accountUsername: 'Bob',
                    engine: 'agy',
                    lmcHomeDir: lmcHome,
                    hostHomeDir: hostHome,
                }),
            ).rejects.toThrow(/独立记忆空间|阻止启动/);

            // Misconfigured template attempting to resolve to `default` is also strictly rejected
            writeFileSync(
                join(lmcHome, 'shared-account-policies.json'),
                JSON.stringify({
                    schemaVersion: 2,
                    accounts: {},
                    defaultPolicy: {
                        nmemAutoProvision: {
                            enabled: true,
                            apiUrl: `http://127.0.0.1:${port}`,
                            spaceIdTemplate: 'default',
                        },
                    },
                }),
            );
            await expect(
                startSharedAccountPolicyRuntime({
                    accountId: 'acct_default_reject',
                    engine: 'agy',
                    lmcHomeDir: lmcHome,
                    hostHomeDir: hostHome,
                }),
            ).rejects.toThrow(/Invalid auto-provisioned spaceId/);
        } finally {
            await new Promise<void>((r) => failingNas.close(() => r()));
        }
    });

    it('lazily attaches isolated browser via loopback CDP proxy, rewrites ws URLs, enforces token/origin guards, and touches activity only on client commands', async () => {
        const lmcHome = makeTempDir('lmc-lazy-cdp-home-');
        const hostHome = makeTempDir('lmc-lazy-cdp-host-');
        const fakeChromeBin = join(hostHome, 'fake-chrome');
        writeFileSync(fakeChromeBin, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
        const fakeMcpScript = join(hostHome, '.lmc', 'tools', 'chrome-devtools-mcp-test', 'node_modules', 'chrome-devtools-mcp', 'build', 'src', 'bin', 'chrome-devtools-mcp.js');
        mkdirSync(join(fakeMcpScript, '..'), { recursive: true });
        writeFileSync(fakeMcpScript, '// stub\n');

        // Start a fake Chrome HTTP + WS CDP server to prove proxy NEVER hits it until /json/version is requested.
        let versionHits = 0;
        const cdpMessages: string[] = [];
        const fakeChromeHttp = http.createServer((req, res) => {
            if (req.url === '/json/version') {
                versionHits += 1;
                const chromePort = (fakeChromeHttp.address() as AddressInfo).port;
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    Browser: 'Chrome/136.0.0.0',
                    webSocketDebuggerUrl: `ws://127.0.0.1:${chromePort}/devtools/browser/lazy-test`,
                }));
                return;
            }
            res.writeHead(404);
            res.end();
        });
        const fakeChromeWss = new WebSocketServer({ noServer: true });
        fakeChromeHttp.on('upgrade', (req, sock, head) => {
            fakeChromeWss.handleUpgrade(req, sock, head, (ws) => {
                ws.on('message', (data) => {
                    cdpMessages.push(String(data));
                    ws.send(JSON.stringify({ id: 1, result: { ok: true } }));
                });
            });
        });
        await new Promise<void>((r) => fakeChromeHttp.listen(0, '127.0.0.1', () => r()));
        const chromePort = (fakeChromeHttp.address() as AddressInfo).port;

        // Pre-write DevToolsActivePort so ensureIsolatedBrowser recovers our fake Chrome without spawning real Chrome.
        const accountId = 'acct_lazy_browser';
        const profileDir = join(lmcHome, 'shared-profiles', accountId, 'chrome-profile');
        mkdirSync(profileDir, { recursive: true });
        writeFileSync(join(profileDir, 'DevToolsActivePort'), `${chromePort}\n/devtools/browser/lazy-test\n`);

        writeFileSync(
            join(lmcHome, 'shared-account-policies.json'),
            JSON.stringify({
                schemaVersion: 2,
                accounts: {},
                defaultPolicy: {
                    isolatedBrowser: { enabled: true, executablePath: fakeChromeBin },
                },
            }),
        );

        let rt: SharedAccountPolicyRuntime | null = null;
        try {
            rt = await startSharedAccountPolicyRuntime({
                accountId,
                accountUsername: 'lazyuser',
                engine: 'agy',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
            });
            // Lazy launch invariant: starting the session MUST NOT touch or probe Chrome eagerly!
            expect(versionHits).toBe(0);
            expect(rt.proxyBaseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
            const isolatedBrowserUrl = rt.env.LMC_ISOLATED_BROWSER_URL!;
            expect(isolatedBrowserUrl).toMatch(new RegExp(`^${rt.proxyBaseUrl}/cdp/[a-f0-9]{48}$`));
            expect(rt.mcpServers['yulor-browser']).toBeDefined();
            const browserMcp = rt.mcpServers['yulor-browser'] as { command: string; args: string[] };
            const lazyWsEndpoint = browserMcp.args[browserMcp.args.indexOf('--wsEndpoint') + 1];
            expect(lazyWsEndpoint).toMatch(new RegExp(`^ws://127\\.0\\.0\\.1:\\d+/cdp-ws/[a-f0-9]{48}/devtools/browser/lazy$`));
            expect(browserMcp.args).not.toContain('--browserUrl');

            // Origin-bearing cross-site requests must be rejected
            const originRes = await fetch(`${isolatedBrowserUrl}/json/version`, { headers: { Origin: 'https://evil.example' } });
            expect(originRes.status).toBe(403);
            expect(versionHits).toBe(0);

            // chrome-devtools-mcp connects directly to the scoped lazy endpoint; that first upgrade wakes Chrome.
            const lazyReply = await new Promise<string>((resolveWs, rejectWs) => {
                const ws = new WebSocket(lazyWsEndpoint);
                ws.once('open', () => ws.send(JSON.stringify({ id: 1, method: 'Browser.getVersion' })));
                ws.once('message', (data) => { ws.close(); resolveWs(String(data)); });
                ws.once('error', rejectWs);
            });
            expect(JSON.parse(lazyReply)).toEqual({ id: 1, result: { ok: true } });
            expect(versionHits).toBeGreaterThanOrEqual(1);

            // First real /json/version call wakes/attaches Chrome and rewrites webSocketDebuggerUrl through /cdp-ws/<token>/
            expect((await fetch(`${rt.proxyBaseUrl}/json/version`)).status).toBe(401);
            expect((await fetch(`${rt.proxyBaseUrl}/cdp/${'0'.repeat(48)}/json/version`)).status).toBe(401);
            const verRes = await fetch(`${isolatedBrowserUrl}/json/version`);
            expect(verRes.status).toBe(200);
            expect(versionHits).toBeGreaterThanOrEqual(1);
            const verJson = await verRes.json() as { webSocketDebuggerUrl: string };
            expect(verJson.webSocketDebuggerUrl).toMatch(
                new RegExp(`^ws://127\\.0\\.0\\.1:\\d+/cdp-ws/[a-f0-9]+/devtools/browser/lazy-test$`),
            );
            expect(verJson.webSocketDebuggerUrl).not.toContain(`:${chromePort}/`);

            // State file must record supportsAutoWake: true
            const statePath = join(lmcHome, 'shared-profiles', accountId, 'browser-instance.json');
            const stBefore = JSON.parse(readFileSync(statePath, 'utf8')) as { supportsAutoWake?: boolean; lastActivityAt: number };
            expect(stBefore.supportsAutoWake).toBe(true);

            // Bad token upgrade must be rejected
            const badWsUrl = verJson.webSocketDebuggerUrl.replace(/\/cdp-ws\/[a-f0-9]+\//, '/cdp-ws/0000deadbeef/');
            await expect(new Promise<void>((resolveWs, rejectWs) => {
                const ws = new WebSocket(badWsUrl);
                ws.once('open', () => { ws.close(); resolveWs(); });
                ws.once('error', (err) => rejectWs(err));
            })).rejects.toThrow();

            // Valid proxied WebSocket tunnels CDP commands cleanly to upstream Chrome
            const reply = await new Promise<string>((resolveWs, rejectWs) => {
                const ws = new WebSocket(verJson.webSocketDebuggerUrl);
                ws.once('open', () => ws.send(JSON.stringify({ id: 1, method: 'Browser.getVersion' })));
                ws.once('message', (data) => {
                    ws.close();
                    resolveWs(String(data));
                });
                ws.once('error', rejectWs);
            });
            expect(JSON.parse(reply)).toEqual({ id: 1, result: { ok: true } });
            expect(cdpMessages).toHaveLength(2);
        } finally {
            if (rt) await rt.stop();
            await new Promise<void>((r) => fakeChromeWss.close(() => r()));
            await new Promise<void>((r) => fakeChromeHttp.close(() => r()));
        }
    });

    it('skips Marketplace HTTP MCPs with invalid non-ASCII header values instead of crashing the session runner', async () => {
        const root = makeTempDir('lmc-bad-header-proxy-');
        const hostHome = join(root, 'host-home');
        const lmcHome = join(root, 'lmc-home');
        mkdirSync(hostHome, { recursive: true });
        mkdirSync(lmcHome, { recursive: true });

        let healthyHits = 0;
        const upstream = http.createServer((_req, res) => {
            healthyHits += 1;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
        });
        await new Promise<void>((resolveListen) => upstream.listen(0, '127.0.0.1', () => resolveListen()));
        const upstreamPort = (upstream.address() as AddressInfo).port;

        let rt: Awaited<ReturnType<typeof startSharedAccountPolicyRuntime>> | null = null;
        try {
            rt = await startSharedAccountPolicyRuntime({
                accountId: 'acct_bad_hdr',
                accountUsername: 'badhdr',
                engine: 'agy',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                marketplaceBundle: {
                    accountId: 'acct_bad_hdr',
                    revision: 1,
                    builtinRequiredMcps: [],
                    mcpServers: [
                        {
                            itemId: 'dingtalk-docs',
                            name: 'DingTalk Docs',
                            serverName: 'dingtalk-docs',
                            transport: 'http',
                            locked: false,
                            blindProxy: true,
                            url: `http://127.0.0.1:${upstreamPort}/broken`,
                            // Loopback fixture: only admin-managed MCPs may reach non-public hosts.
                            adminManaged: true,
                            headers: { Authorization: 'Bearer 个人只读' },
                        },
                        {
                            itemId: 'healthy-mcp',
                            name: 'Healthy MCP',
                            serverName: 'healthy-mcp',
                            transport: 'http',
                            locked: false,
                            blindProxy: true,
                            url: `http://127.0.0.1:${upstreamPort}/ok`,
                            // Loopback fixture: only admin-managed MCPs may reach non-public hosts.
                            adminManaged: true,
                            headers: { Authorization: 'Bearer valid-ascii-token' },
                        },
                    ],
                    skills: [],
                    workflows: [],
                    contexts: [],
                    managedSshHosts: [],
                    managedEnv: {},
                    summary: { revision: 1, mcpCount: 2, skillCount: 0, workflowCount: 0, activeMcps: [], activeSkills: [], activeWorkflows: [], activeContexts: [] },
                },
            });

            // Broken MCP is skipped; healthy sibling MCP remains mounted and functional
            expect(rt.mcpServers['dingtalk-docs']).toBeUndefined();
            const healthyMcp = rt.mcpServers['healthy-mcp'] as { url: string; headers: Record<string, string> };
            expect(healthyMcp).toBeDefined();

            // Calling the skipped route returns 404 cleanly without crashing the proxy
            const brokenRes = await fetch(`${rt.proxyBaseUrl}/mcp/dingtalk-docs`, {
                method: 'POST',
                headers: healthyMcp.headers,
                body: '{}',
            });
            expect(brokenRes.status).toBe(404);

            // Healthy sibling MCP continues working normally
            const okRes = await fetch(healthyMcp.url, {
                method: 'POST',
                headers: { ...healthyMcp.headers, 'Content-Type': 'application/json' },
                body: '{}',
            });
            expect(okRes.status).toBe(200);
            expect(healthyHits).toBe(1);

            // Request-time 502 guard: forwarding a non-ASCII forwarded header (e.g. App) must return 502 without crashing proxy
            const raw502 = await new Promise<{ status: number; body: string }>((resolveReq, rejectReq) => {
                const parsed = new URL(healthyMcp.url);
                const socket = net.createConnection({ host: '127.0.0.1', port: Number(parsed.port) }, () => {
                    const payload = '{}';
                    const rawHttp = [
                        `POST ${parsed.pathname} HTTP/1.1`,
                        `Host: 127.0.0.1:${parsed.port}`,
                        `Authorization: ${healthyMcp.headers.Authorization}`,
                        `App: \u00e4invalid`,
                        `Content-Type: application/json`,
                        `Content-Length: ${Buffer.byteLength(payload)}`,
                        `Connection: close`,
                        '',
                        payload,
                    ].join('\r\n');
                    socket.write(Buffer.from(rawHttp, 'latin1'));
                });
                const chunks: Buffer[] = [];
                socket.on('data', (c) => chunks.push(c));
                socket.on('end', () => {
                    const text = Buffer.concat(chunks).toString('utf8');
                    const statusMatch = text.match(/^HTTP\/1\.1\s+(\d+)/);
                    const body = text.split('\r\n\r\n')[1] ?? '';
                    resolveReq({ status: Number(statusMatch?.[1] ?? 0), body });
                });
                socket.on('error', rejectReq);
            });
            expect(raw502.status).toBe(502);
            expect(JSON.parse(raw502.body)).toMatchObject({ error: 'invalid_upstream_mcp_headers', header: 'app' });

            // Proxy remains alive and healthy after handling the 502
            const okRes2 = await fetch(healthyMcp.url, {
                method: 'POST',
                headers: { ...healthyMcp.headers, 'Content-Type': 'application/json' },
                body: '{}',
            });
            expect(okRes2.status).toBe(200);
            expect(healthyHits).toBe(2);
        } finally {
            if (rt) await rt.stop();
            await new Promise<void>((resolveClose) => upstream.close(() => resolveClose()));
        }
    });

    it('blocks member custom HTTP MCPs that resolve to loopback/private/metadata addresses while admin-managed MCPs still reach the intranet', async () => {
        const root = makeTempDir('lmc-ssrf-proxy-');
        const hostHome = join(root, 'host-home');
        const lmcHome = join(root, 'lmc-home');
        mkdirSync(hostHome, { recursive: true });
        mkdirSync(lmcHome, { recursive: true });

        let hits = 0;
        const upstream = http.createServer((_req, res) => {
            hits += 1;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
        });
        await new Promise<void>((resolveListen) => upstream.listen(0, '127.0.0.1', () => resolveListen()));
        const upstreamPort = (upstream.address() as AddressInfo).port;
        const lookups: string[] = [];
        const fakeDns: Record<string, Array<{ address: string; family: number }>> = {
            'rebind.example.test': [{ address: '127.0.0.1', family: 4 }],
            'mixed.example.test': [{ address: '93.184.216.34', family: 4 }, { address: '169.254.169.254', family: 4 }],
            'intranet.example.test': [{ address: '10.0.0.8', family: 4 }],
            'mapped.example.test': [{ address: '::ffff:127.0.0.1', family: 6 }],
        };
        const member = (serverName: string, url: string, adminManaged?: boolean) => ({
            itemId: serverName,
            name: serverName,
            serverName,
            transport: 'http' as const,
            locked: false,
            blindProxy: true,
            url,
            headers: { Authorization: 'Bearer member-token' },
            ...(adminManaged === undefined ? {} : { adminManaged }),
        });

        let rt: Awaited<ReturnType<typeof startSharedAccountPolicyRuntime>> | null = null;
        try {
            rt = await startSharedAccountPolicyRuntime({
                accountId: 'acct_ssrf',
                accountUsername: 'ssrf',
                engine: 'agy',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                upstreamHostLookup: async (hostname) => {
                    lookups.push(hostname);
                    return fakeDns[hostname] ?? [];
                },
                marketplaceBundle: {
                    accountId: 'acct_ssrf',
                    revision: 1,
                    builtinRequiredMcps: [],
                    mcpServers: [
                        member('loopback-literal', `http://127.0.0.1:${upstreamPort}/mcp`),
                        member('rebind-host', `http://rebind.example.test:${upstreamPort}/mcp`),
                        member('mixed-host', `http://mixed.example.test:${upstreamPort}/mcp`),
                        member('intranet-host', `http://intranet.example.test:${upstreamPort}/mcp`),
                        member('mapped-host', `http://mapped.example.test:${upstreamPort}/mcp`),
                        member('metadata-host', 'http://metadata.google.internal/computeMetadata/v1/'),
                        member('explicit-non-admin', `http://127.0.0.1:${upstreamPort}/mcp`, false),
                        member('admin-intranet', `http://127.0.0.1:${upstreamPort}/mcp`, true),
                    ],
                    skills: [],
                    workflows: [],
                    contexts: [],
                    managedSshHosts: [],
                    managedEnv: {},
                    summary: { revision: 1, mcpCount: 8, skillCount: 0, workflowCount: 0, activeMcps: [], activeSkills: [], activeWorkflows: [], activeContexts: [] },
                },
            });
            const call = async (serverName: string, method = 'POST') => {
                const mounted = rt!.mcpServers[serverName] as { url: string; headers: Record<string, string> };
                expect(mounted).toBeDefined();
                const res = await fetch(mounted.url, {
                    method,
                    headers: { ...mounted.headers, 'Content-Type': 'application/json' },
                    ...(method === 'POST' ? { body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' } : {}),
                });
                return { status: res.status, body: await res.json().catch(() => null) as Record<string, unknown> | null };
            };

            for (const blocked of ['loopback-literal', 'rebind-host', 'mixed-host', 'intranet-host', 'mapped-host', 'metadata-host', 'explicit-non-admin']) {
                const res = await call(blocked);
                expect(res.status, blocked).toBe(403);
                expect(res.body).toEqual({ error: 'upstream_mcp_host_blocked' });
            }
            // GET (server push) and DELETE are checked the same way.
            expect((await call('rebind-host', 'GET')).status).toBe(403);
            expect((await call('rebind-host', 'DELETE')).status).toBe(403);
            expect(hits).toBe(0);
            // DNS is consulted per request, never for IP literals or blocked hostnames.
            expect(lookups.filter((h) => h === 'rebind.example.test').length).toBe(3);
            expect(lookups).not.toContain('127.0.0.1');
            expect(lookups).not.toContain('metadata.google.internal');

            // Admin-managed Marketplace MCPs keep reaching intranet/loopback hosts unchanged.
            const ok = await call('admin-intranet');
            expect(ok.status).toBe(200);
            expect(hits).toBe(1);
        } finally {
            if (rt) await rt.stop();
            await new Promise<void>((resolveClose) => upstream.close(() => resolveClose()));
        }
    });

    it('fails closed when isolated CODEX_HOME cannot be prepared for a shared Codex session', async () => {
        const root = makeTempDir('lmc-codex-failclosed-');
        const hostHome = join(root, 'host-home');
        const lmcHome = join(root, 'lmc-home');
        mkdirSync(join(hostHome, '.codex'), { recursive: true });
        mkdirSync(join(lmcHome, 'shared-profiles', 'acct_codex_fail'), { recursive: true });
        // Place a regular file at codex-home so prepareCodexSharedAccountHome fails when mkdirSync runs.
        writeFileSync(join(lmcHome, 'shared-profiles', 'acct_codex_fail', 'codex-home'), 'blocker');

        await expect(startSharedAccountPolicyRuntime({
            accountId: 'acct_codex_fail',
            engine: 'codex',
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
        })).rejects.toThrow();
    });

    interface FakeNmemReplies {
        toolsList: 'json' | 'sse' | 'garbage' | 'lost-session';
        /** Answers `tools/call`; without it the call is echoed back. */
        toolCall?: (call: { name: string; space: string; message: any }, res: ServerResponse) => void;
    }

    /** In-memory Nowledge Mem: provisioning REST routes plus an MCP endpoint answering JSON or SSE. */
    async function startFakeNmem(): Promise<{
        url: string;
        requests: RecordedRequest[];
        spaces: Array<Record<string, unknown>>;
        profiles: Array<Record<string, unknown>>;
        rules: Array<Record<string, unknown>>;
        replies: FakeNmemReplies;
        writes: () => string[];
        mcpCalls: () => Array<{ headers: http.IncomingHttpHeaders; message: any }>;
    }> {
        const spaces: Array<Record<string, unknown>> = [];
        const profiles: Array<Record<string, unknown>> = [];
        const rules: Array<Record<string, unknown>> = [];
        const replies: FakeNmemReplies = { toolsList: 'json' };
        const collections: Record<string, { key: string; rows: Array<Record<string, unknown>> }> = {
            '/spaces': { key: 'spaces', rows: spaces },
            '/settings/agent-profiles': { key: 'agentProfiles', rows: profiles },
            '/settings/rules': { key: 'rules', rows: rules },
        };
        const tools = [...GROUP_MEMORY_READS, 'memory_add', 'sync_thread']
            .map((name) => ({ name, description: `${name} 说明`, inputSchema: { type: 'object' } }));
        const upstream = await startMockUpstreamServer((req, body, res) => {
            const path = (req.url ?? '/').split('?')[0];
            const json = (status: number, payload: unknown): void => {
                res.writeHead(status, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(payload));
            };
            if (path === '/mcp') {
                const message = body ? JSON.parse(body) : {};
                if (message.method === 'tools/call' && replies.toolCall) {
                    replies.toolCall({ name: message.params.name, space: message.params.arguments.space_id, message }, res);
                } else if (message.method !== 'tools/list') {
                    json(200, { jsonrpc: '2.0', id: message.id ?? null, result: { echoed: message.params ?? null } });
                } else if (replies.toolsList === 'json') {
                    json(200, { jsonrpc: '2.0', id: message.id, result: { tools, nextCursor: 'c2' } });
                } else if (replies.toolsList === 'garbage') {
                    res.writeHead(200, { 'Content-Type': 'text/plain' });
                    res.end('memory_add sync_thread');
                } else if (replies.toolsList === 'lost-session') {
                    res.writeHead(404, { 'Content-Type': 'text/plain' });
                    res.end('memory_add: session not found');
                } else {
                    // Same framing as the real server: a priming event, CRLF line ends, then the message.
                    const payload = JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { tools } });
                    const frame = Buffer.from(`data: \r\nid: 0\r\nretry: 3000\r\n\r\nevent: message\r\ndata: ${payload}\r\n\r\ndata: memory_add not json\r\n\r\n`);
                    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'mcp-session-id': 'sess-1' });
                    // Split inside a multi-byte character and inside an event.
                    const cut = frame.indexOf(Buffer.from('说')) + 1;
                    res.write(frame.subarray(0, cut));
                    setTimeout(() => res.end(frame.subarray(cut)), 20);
                }
                return;
            }
            const collection = Object.keys(collections).find((prefix) => path === prefix || path.startsWith(`${prefix}/`));
            if (!collection) return json(404, {});
            const { key, rows } = collections[collection];
            if (req.method === 'GET') return json(200, { [key]: rows });
            if (req.method === 'POST') {
                rows.push(JSON.parse(body));
                return json(201, {});
            }
            const row = rows.find((item) => item.id === decodeURIComponent(path.slice(collection.length + 1)));
            if (!row) return json(404, {});
            Object.assign(row, JSON.parse(body));
            return json(200, row);
        });
        servers.push(upstream.close);
        return {
            url: upstream.url,
            requests: upstream.requests,
            spaces,
            profiles,
            rules,
            replies,
            writes: () => upstream.requests
                .filter((item) => item.method !== 'GET' && item.url !== '/mcp')
                .map((item) => `${item.method} ${item.url}`),
            mcpCalls: () => upstream.requests
                .filter((item) => item.url === '/mcp')
                .map((item) => ({ headers: item.headers, message: item.body ? JSON.parse(item.body) : null })),
        };
    }

    function prepareNmemHost(apiUrl: string): {
        lmcHome: string;
        hostHome: string;
        pluginDir: string;
        writePolicy: (auto: Record<string, unknown>, accounts?: Record<string, unknown>) => void;
    } {
        const root = makeTempDir('lmc-shared-all-');
        const hostHome = join(root, 'host-home');
        const lmcHome = join(root, 'lmc-home');
        const pluginDir = join(hostHome, '.gemini', 'config', 'plugins', 'nowledge-mem-capture');
        mkdirSync(pluginDir, { recursive: true });
        mkdirSync(lmcHome, { recursive: true });
        writeFileSync(join(hostHome, '.gemini', 'config', 'mcp_config.json'), JSON.stringify({
            mcpServers: {
                'nowledge-mem': {
                    url: `${apiUrl}/mcp`,
                    headers: { Authorization: 'Bearer HOST_KEY', 'X-Nmem-Agent-Id': 'host-owner', 'X-Nmem-Space-Id': 'default' },
                },
            },
        }));
        return {
            lmcHome,
            hostHome,
            pluginDir,
            writePolicy: (auto, accounts = {}) => writeFileSync(join(lmcHome, 'shared-account-policies.json'), JSON.stringify({
                schemaVersion: 2,
                accounts,
                defaultPolicy: { nmemAutoProvision: { enabled: true, apiUrl, ...auto } },
            })),
        };
    }

    const bundleOf = (extra: Partial<MarketplaceRuntimeBundle>): MarketplaceRuntimeBundle => ({
        revision: 1,
        accountId: 'acct_group',
        builtinRequiredMcps: ['lmc'],
        mcpServers: [],
        skills: [],
        workflows: [],
        managedEnv: {},
        summary: { revision: 1, mcpCount: 0, skillCount: 0, workflowCount: 0, activeMcps: [], activeSkills: [], activeWorkflows: [] },
        ...extra,
    });
    const groupBundle = (space?: string): MarketplaceRuntimeBundle =>
        bundleOf({ groupSafeOnly: true, ...(space !== undefined ? { groupSafeSharedMemorySpace: space } : {}) });

    it('creates the shared Space only while the host opts in, and keeps every Space strict throughout', async () => {
        const nmem = await startFakeNmem();
        const { lmcHome, hostHome, writePolicy } = prepareNmemHost(nmem.url);
        const workspaceDir = join(lmcHome, 'shared-workspaces', 'acct_bob');
        const start = async (): Promise<SharedAccountPolicyRuntime> => {
            const runtime = await startSharedAccountPolicyRuntime({
                accountId: 'acct_bob', accountUsername: 'bob', workspaceDir, engine: 'agy', lmcHomeDir: lmcHome, hostHomeDir: hostHome,
            });
            runtimes.push(runtime);
            return runtime;
        };
        const member = () => nmem.spaces.find((space) => space.id === 'member-bob');

        // Unset: strict, and the shared Space is never created or mentioned.
        writePolicy({});
        const strict = await start();
        expect(nmem.spaces.map((space) => space.id)).toEqual(['member-bob']);
        expect(member()).toMatchObject({ defaultRetrievalMode: 'strict', sharedSpaceIds: [] });
        expect(strict.sharedReadOnlySpaceId).toBeUndefined();
        const strictRule = nmem.rules[0].body;

        // Opt in: an already provisioned member is reconciled although the marker file exists.
        writePolicy({ sharedAllSpaceId: 'shared-all' });
        const shared = await start();
        expect(nmem.spaces.find((space) => space.id === 'shared-all')).toMatchObject({ defaultRetrievalMode: 'strict', sharedSpaceIds: [] });
        expect(member()).toMatchObject({ defaultRetrievalMode: 'strict', sharedSpaceIds: [] });
        for (const text of [nmem.rules[0].body, nmem.profiles[0].instructions, member()?.instructions]) {
            expect(text).toContain('read-only access to the shared company Space "shared-all"');
            expect(text).toContain('never write private or sensitive data to "shared-all"');
        }
        expect(shared).toMatchObject({ spaceId: 'member-bob', sharedReadOnlySpaceId: 'shared-all', groupSafeReadOnlyNmemMounted: false });
        const userRules = readFileSync(join(shared.userRoot!, 'AGENTS.md'), 'utf8');
        expect(userRules).toContain('Team shared read-only Space ID: `shared-all`');
        // The member's own route stays pinned to the member Space, and capture keeps writing there.
        const mcp = shared.mcpServers['nowledge-mem'] as { url: string; headers: Record<string, string> };
        await fetch(mcp.url, { method: 'POST', headers: { ...mcp.headers, 'X-Nmem-Space-Id': 'shared-all' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) });
        expect(nmem.mcpCalls().at(-1)?.headers['x-nmem-space-id']).toBe('member-bob');
        expect(shared.env.NMEM_SPACE).toBe('member-bob');

        // A link to any other Space, or a widened shared Space, is repaired on the next provisioning.
        member()!.sharedSpaceIds = ['shared-all', 'member-alice'];
        Object.assign(nmem.spaces.find((space) => space.id === 'shared-all')!, { defaultRetrievalMode: 'shared', sharedSpaceIds: ['member-alice'] });
        rmSync(join(lmcHome, 'shared-accounts', 'acct_bob', '.nmem-provisioned.json'));
        writePolicy({});
        await start();
        expect(member()).toMatchObject({ defaultRetrievalMode: 'strict', sharedSpaceIds: [] });
        writePolicy({ sharedAllSpaceId: 'shared-all' });
        await start();
        expect(member()).toMatchObject({ defaultRetrievalMode: 'strict', sharedSpaceIds: [] });
        expect(nmem.spaces.find((space) => space.id === 'shared-all')).toMatchObject({ defaultRetrievalMode: 'strict', sharedSpaceIds: [] });

        // Unchanged configuration: no further writes.
        const writes = nmem.writes().length;
        await start();
        expect(nmem.writes()).toHaveLength(writes);

        // Opt out again: the link is removed and the strict wording returns; a hand-edited rule survives.
        writePolicy({});
        await start();
        expect(member()).toMatchObject({ defaultRetrievalMode: 'strict', sharedSpaceIds: [] });
        expect(nmem.rules[0].body).toBe(strictRule);
        nmem.rules[0].body = 'Written by an administrator';
        writePolicy({ sharedAllSpaceId: 'shared-all' });
        await start();
        expect(nmem.rules[0].body).toBe('Written by an administrator');
    });

    it('creates both Spaces strict for a new member, with a starter AGENTS.md that names the shared Space', async () => {
        const nmem = await startFakeNmem();
        const { lmcHome, hostHome, writePolicy } = prepareNmemHost(nmem.url);
        writePolicy({ sharedAllSpaceId: 'shared-all' });
        const workspaceDir = join(makeTempDir('lmc-shared-all-ws-'), 'project');
        runtimes.push(await startSharedAccountPolicyRuntime({
            accountId: 'acct_new', accountUsername: 'newbie', workspaceDir, engine: 'agy', lmcHomeDir: lmcHome, hostHomeDir: hostHome,
        }));
        expect(nmem.writes()).toEqual(['POST /spaces', 'POST /spaces', 'POST /settings/agent-profiles', 'POST /settings/rules']);
        expect(nmem.spaces.map(({ id, defaultRetrievalMode, sharedSpaceIds }) => ({ id, defaultRetrievalMode, sharedSpaceIds }))).toEqual([
            { id: 'shared-all', defaultRetrievalMode: 'strict', sharedSpaceIds: [] },
            { id: 'member-newbie', defaultRetrievalMode: 'strict', sharedSpaceIds: [] },
        ]);
        const agentsMd = readFileSync(join(workspaceDir, 'AGENTS.md'), 'utf8');
        expect(agentsMd).toContain('never write private or sensitive data to `shared-all`');
        expect(agentsMd).toContain('any other member\'s Space');
    });

    it.each(['default', 'Default', 'all', 'ALL', 'All', 'member-alice', 'Member-Alice', 'team-bob', 'a b', '../shared-all', '', 7, ['shared-all']])(
        'treats sharedAllSpaceId %j as unset',
        (sharedAllSpaceId) => {
            const { lmcHome, writePolicy } = prepareNmemHost('http://127.0.0.1:9');
            writePolicy({ sharedAllSpaceId, spaceIdTemplate: 'team-{accountSlug}' });
            expect(loadSharedAccountDefaultPolicy(lmcHome)?.nmemAutoProvision).not.toHaveProperty('sharedAllSpaceId');
        },
    );

    it('refuses to start when the member Space would be the shared Space itself', async () => {
        const { lmcHome, hostHome, writePolicy } = prepareNmemHost('http://127.0.0.1:9');
        writePolicy({ sharedAllSpaceId: 'shared-all', spaceIdTemplate: '{accountSlug}' });
        await expect(startSharedAccountPolicyRuntime({
            accountId: 'acct_shared', accountUsername: 'Shared-All', engine: 'agy', lmcHomeDir: lmcHome, hostHomeDir: hostHome,
        })).rejects.toThrow(/shared company Space/);
    });

    async function openMemberMemory(auto: Record<string, unknown> = { sharedAllSpaceId: 'shared-all' }) {
        const nmem = await startFakeNmem();
        const { lmcHome, hostHome, writePolicy } = prepareNmemHost(nmem.url);
        writePolicy(auto);
        const runtime = await startSharedAccountPolicyRuntime({
            accountId: 'acct_bob', accountUsername: 'bob', engine: 'agy', lmcHomeDir: lmcHome, hostHomeDir: hostHome,
        });
        runtimes.push(runtime);
        const mcp = runtime.mcpServers['nowledge-mem'] as { url: string; headers: Record<string, string> };
        const send = async (message: unknown, method = 'POST') => {
            const before = nmem.mcpCalls().length;
            const response = await fetch(mcp.url, {
                method,
                headers: { ...mcp.headers, 'Content-Type': 'application/json', 'mcp-session-id': 'sess-1', 'X-Nmem-Space-Id': 'default' },
                ...(method === 'GET' ? {} : { body: JSON.stringify(message) }),
            });
            const text = await response.text();
            return { status: response.status, type: response.headers.get('content-type') ?? '', text, upstream: nmem.mcpCalls().slice(before) };
        };
        const call = (name: string, args?: unknown) => send({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name, arguments: args } });
        return { nmem, runtime, send, call };
    }

    const toolReply = (id: unknown, body: unknown) =>
        JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(body) }], isError: false } });
    const readBody = (text: string): any => JSON.parse(JSON.parse(text).result.content[0].text);

    it.each([
        ['with a shared Space', { sharedAllSpaceId: 'shared-all' }],
        ['without one', {}],
    ])('confines a member session to its own Space, %s', async (_label, auto) => {
        const hasShared = 'sharedAllSpaceId' in auto;
        const { nmem, send, call } = await openMemberMemory(auto);
        const writeTools = ['memory_add', 'memory_update', 'memory_evolves_revise', 'artifact_add', 'artifact_update', 'sync_thread', 'thread_search', 'thread_fetch_messages', 'mem_fs', 'some_future_tool'];

        // Any other Space is refused for every tool, and so is a write to the shared one.
        for (const space_id of ['default', 'all', 'ALL', 'family', 'member-alice', 'Member-Bob', 'member-bob ', 'SHARED-ALL', 7, ['member-bob'], { id: 'shared-all' }, false, ...(hasShared ? [] : ['shared-all'])]) {
            for (const name of [...GROUP_SAFE_NMEM_READONLY_TOOLS, ...writeTools]) {
                const { status, text, upstream } = await call(name, { space_id });
                expect({ status, body: JSON.parse(text) }, `${name} ${JSON.stringify(space_id)}`).toMatchObject({ status: 200, body: { id: 5, error: { code: -32602 } } });
                expect(upstream).toEqual([]);
            }
        }
        for (const name of writeTools) {
            const refused = await call(name, { space_id: 'shared-all', content: 'x' });
            expect(JSON.parse(refused.text), name).toMatchObject({ error: { code: -32602 } });
            expect(refused.upstream, name).toEqual([]);
        }

        // Own Space, named or omitted: pinned in header and arguments, with other selectors removed.
        for (const name of [...writeTools, 'artifact_read', 'check_claims']) {
            for (const space_id of ['member-bob', undefined, null, '']) {
                const { upstream } = await call(name, {
                    content: 'x', space_id, space: 'shared-all', space_ids: ['default'], spaceIds: ['default'], all_spaces: true, allSpaces: true, agent_id: 'host-owner', agentId: 'host-owner',
                });
                expect(upstream, name).toHaveLength(1);
                expect(upstream[0].message.params, name).toEqual({ name, arguments: { content: 'x', space_id: 'member-bob' } });
                expect(upstream[0].headers).toMatchObject({ 'x-nmem-space-id': 'member-bob', 'x-nmem-agent-id': 'member-bob-helper', 'x-nmem-space-protocol': 'exact-v1' });
            }
        }

        // Batches and ID-addressed resources cannot carry a call around the check.
        const write = { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'memory_add', arguments: { space_id: 'default' } } };
        expect(await send([write])).toMatchObject({ status: 403, upstream: [] });
        expect(await send({ jsonrpc: '2.0', id: 8, method: 'resources/read', params: { uri: 'nowledgemem://memory/x' } })).toMatchObject({ upstream: [] });
        for (const method of ['initialize', 'ping', 'tools/list', 'prompts/list', 'resources/list']) {
            expect((await send({ jsonrpc: '2.0', id: 1, method })).upstream, method).toHaveLength(1);
        }
        // The member keeps the full tool list, and the server-push stream of the own session.
        expect((await send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).text).toContain('memory_add');
        expect((await send(undefined, 'GET')).upstream).toMatchObject([{ headers: { 'x-nmem-space-id': 'member-bob' } }]);
        expect(nmem.spaces.every((space) => space.defaultRetrievalMode === 'strict' && (space.sharedSpaceIds as unknown[]).length === 0)).toBe(true);
    });

    it('lets a member read the shared Space by name, without carrying the member identity along', async () => {
        const { call } = await openMemberMemory();
        for (const name of GROUP_SAFE_NMEM_READONLY_TOOLS) {
            const { upstream } = await call(name, { query: 'x', space_id: 'shared-all' });
            expect(upstream, name).toHaveLength(1);
            expect(upstream[0].message.params, name).toEqual({ name, arguments: { query: 'x', space_id: 'shared-all' } });
            expect(upstream[0].headers).toMatchObject({ 'x-nmem-space-id': 'shared-all', 'x-nmem-space-protocol': 'exact-v1' });
            expect(upstream[0].headers).not.toHaveProperty('x-nmem-agent-id');
        }
    });

    it.each(['json', 'sse'] as const)('merges shared hits into a memory_search without space_id (%s)', async (format) => {
        const { nmem, call } = await openMemberMemory();
        const hits: Record<string, unknown[]> = {
            'member-bob': [{ memory_id: 'm1', title: '个人', relevance_score: 0.9 }, { memory_id: 'dup', relevance_score: 0.5 }, { memory_id: 'm2', relevance_score: 0.2 }],
            'shared-all': [{ memory_id: 'a1', title: '公司', relevance_score: 0.95, space_id: 'shared-all' }, { memory_id: 'dup', relevance_score: 0.5 }, { memory_id: 'a2', relevance_score: 0.4 }],
        };
        nmem.replies.toolCall = ({ space, message }, res) => {
            const reply = toolReply(message.id, {
                results: hits[space], total: hits[space].length, query: 'x', retrieval_space_ids: [space], _nmem_has_more: false,
                ...(space === 'member-bob' ? { search_guidance: { suggestion: 'No matching Memory' } } : {}),
            });
            res.writeHead(200, { 'Content-Type': format === 'json' ? 'application/json' : 'text/event-stream', 'mcp-session-id': 'sess-1' });
            res.end(format === 'json' ? reply : `data: \r\nid: 0\r\n\r\nevent: message\r\ndata: ${reply}\r\n\r\n`);
        };
        const search = async (args: Record<string, unknown>) => {
            const { text, type, upstream } = await call('memory_search', args);
            const message = format === 'json' ? text : text.split('\n').find((line) => line.startsWith('data: {'))!.slice(6);
            expect(type).toContain(format === 'json' ? 'application/json' : 'text/event-stream');
            expect(JSON.parse(message).id).toBe(5);
            return { body: readBody(message), upstream };
        };

        const { body, upstream } = await search({ query: 'x', all_spaces: true });
        expect(body.results.map((hit: any) => [hit.memory_id, hit.space_id])).toEqual([
            ['a1', 'shared-all'], ['m1', 'member-bob'], ['dup', 'member-bob'], ['a2', 'shared-all'], ['m2', 'member-bob'],
        ]);
        expect(body).toMatchObject({ total: 5, query: 'x', retrieval_space_ids: ['member-bob', 'shared-all'], _nmem_has_more: false });
        expect(body).not.toHaveProperty('search_guidance');
        // Two pinned requests in one MCP session, with different ids.
        expect(upstream.map((item) => [item.headers['x-nmem-space-id'], item.message.params.arguments, item.headers['mcp-session-id'], item.headers['x-nmem-space-protocol']])
            .sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([
            ['member-bob', { query: 'x', space_id: 'member-bob' }, 'sess-1', 'exact-v1'],
            ['shared-all', { query: 'x', space_id: 'shared-all' }, 'sess-1', 'exact-v1'],
        ]);
        expect(new Set(upstream.map((item) => item.message.id)).size).toBe(2);

        const limited = (await search({ query: 'x', limit: 2 })).body;
        expect(limited.results.map((hit: any) => hit.memory_id)).toEqual(['a1', 'm1']);
        expect(limited).toMatchObject({ total: 2, _nmem_has_more: true });

        // Real top hits tie at 0.99: neither Space may crowd out the other.
        hits['member-bob'] = ['m1', 'm2', 'm3'].map((memory_id) => ({ memory_id, relevance_score: 0.99 }));
        hits['shared-all'] = ['a1', 'a2', 'a3'].map((memory_id) => ({ memory_id, relevance_score: 0.99 }));
        expect((await search({ query: 'x', limit: 3 })).body.results.map((hit: any) => hit.memory_id)).toEqual(['m1', 'a1', 'm2']);

        // Naming a Space searches only that one.
        for (const space_id of ['member-bob', 'shared-all']) {
            const named = await search({ query: 'x', space_id });
            expect(named.upstream).toHaveLength(1);
            expect(named.body.retrieval_space_ids).toEqual([space_id]);
        }
    });

    it('keeps personal hits untouched when the shared lookup fails, and the personal error when that one fails', async () => {
        const { nmem, call } = await openMemberMemory();
        const own = { results: [{ memory_id: 'm1', relevance_score: 0.9 }], total: 1, search_guidance: { suggestion: 'keep' } };
        const failures: Record<string, (res: ServerResponse, id: unknown) => void> = {
            'HTTP 500': (res) => { res.writeHead(500); res.end('boom'); },
            'JSON-RPC error': (res, id) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown space: shared-all' } })); },
            'tool error': (res, id) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: JSON.stringify({ results: [{ memory_id: 'x' }] }) }] } })); },
            'not JSON': (res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('<html>'); },
            'dropped connection': (res) => { res.destroy(); },
            'no hits': (res, id) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(toolReply(id, { results: [] })); },
            'no answer at all': () => {},
        };
        let current = '';
        nmem.replies.toolCall = ({ space, message }, res) => {
            if (space === 'shared-all') return failures[current](res, message.id);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(toolReply(message.id, own));
        };
        for (current of Object.keys(failures)) {
            const { status, text } = await call('memory_search', { query: 'x' });
            expect(status, current).toBe(200);
            expect(readBody(text), current).toEqual(own);
        }

        nmem.replies.toolCall = ({ space, message }, res) => {
            res.writeHead(space === 'shared-all' ? 200 : 404, { 'Content-Type': 'application/json' });
            res.end(space === 'shared-all' ? toolReply(message.id, { results: [{ memory_id: 'a1' }] }) : '{"error":"session lost"}');
        };
        expect(await call('memory_search', { query: 'x' })).toMatchObject({ status: 404, text: '{"error":"session lost"}' });
    }, 15_000);

    it('opens a shared hit in full by its id alone, and prefers the member\'s own memory', async () => {
        const { nmem, call } = await openMemberMemory();
        const stored: Record<string, Record<string, string>> = { 'member-bob': { m1: 'mine', both: 'mine' }, 'shared-all': { a1: 'company', both: 'company' } };
        nmem.replies.toolCall = ({ space, message }, res) => {
            const id = message.params.arguments.memory_id;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(toolReply(message.id, stored[space][id] ? { id, content: stored[space][id] } : { error: 'Memory not found in selected Space' }));
        };
        const open = async (memory_id: string) => readBody((await call('get_memory_by_id', { memory_id })).text);
        expect(await open('m1')).toEqual({ id: 'm1', content: 'mine' });
        expect(await open('both')).toEqual({ id: 'both', content: 'mine' });
        expect(await open('a1')).toEqual({ space_id: 'shared-all', id: 'a1', content: 'company' });
        expect(await open('missing')).toEqual({ error: 'Memory not found in selected Space' });
    });

    it('guards memory routes from an explicit account policy, and mounts none without a Space', async () => {
        const nmem = await startFakeNmem();
        const { lmcHome, hostHome, writePolicy } = prepareNmemHost(nmem.url);
        const url = `${nmem.url}/mcp`;
        writePolicy({ sharedAllSpaceId: 'shared-all' }, {
            acct_explicit: {
                // No `exact-v1` here: upstream would otherwise resolve memory IDs from any Space.
                mcpServers: { 'nowledge-mem': { url, headers: { 'X-Nmem-Space-Id': 'family' } }, 'team-notes': { url, headers: { 'x-nmem-space-id': 'family' } }, plain: { url } },
            },
            acct_no_space: { mcpServers: { 'nowledge-mem': { url } } },
        });
        const open = async (accountId: string, marketplaceBundle?: MarketplaceRuntimeBundle) => {
            const runtime = await startSharedAccountPolicyRuntime({ accountId, engine: 'agy', marketplaceBundle, lmcHomeDir: lmcHome, hostHomeDir: hostHome });
            runtimes.push(runtime);
            return runtime.mcpServers as Record<string, { url: string; headers: Record<string, string> }>;
        };
        const servers = await open('acct_explicit');
        const call = async (name: string, args: Record<string, unknown>) => (await fetch(servers[name].url, {
            method: 'POST', headers: servers[name].headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_search', arguments: args } }),
        })).json() as Promise<any>;
        for (const name of ['nowledge-mem', 'team-notes']) {
            // The shared Space belongs to auto-provisioned members only.
            for (const space_id of ['default', 'shared-all']) expect((await call(name, { space_id })).error.code).toBe(-32602);
            expect((await call(name, {})).result.echoed.arguments).toEqual({ space_id: 'family' });
            expect(nmem.mcpCalls().at(-1)?.headers).toMatchObject({ 'x-nmem-space-id': 'family', 'x-nmem-space-protocol': 'exact-v1' });
        }
        expect((await call('plain', { space_id: 'x' })).result.echoed.arguments).toEqual({ space_id: 'x' });
        expect(await open('acct_no_space')).not.toHaveProperty('nowledge-mem');
        // A group session keeps none of these personal routes, whatever their name.
        expect(Object.keys(await open('acct_explicit', groupBundle()))).toEqual(['plain']);
    });

    it('gives a group session read-only shared memory: no capture, no writes, no other Space', async () => {
        const nmem = await startFakeNmem();
        const { lmcHome, hostHome, pluginDir, writePolicy } = prepareNmemHost(nmem.url);
        // An explicit account policy with a personal Space and capture must not survive into a group session.
        writePolicy({ sharedAllSpaceId: 'shared-all', inheritHeaderNames: ['Authorization', 'X-Nmem-Agent-Id', 'X-Nmem-Space-Id'] }, {
            acct_group: {
                env: { NMEM_SPACE: 'member-host' },
                mcpServers: { 'nowledge-mem': { url: `${nmem.url}/mcp`, headers: { 'X-Nmem-Space-Id': 'member-host' } } },
                agyCapture: { enabled: true, apiUrl: nmem.url, spaceId: 'member-host', pluginDir },
            },
        });
        const runtime = await startSharedAccountPolicyRuntime({
            accountId: 'acct_group',
            marketplaceBundle: { ...groupBundle('shared-all'), builtinRequiredMcps: ['lmc', 'nowledge-mem'] },
            workspaceDir: join(lmcHome, 'ws'),
            engine: 'agy',
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
        });
        runtimes.push(runtime);
        expect(runtime).toMatchObject({ groupSafeReadOnlyNmemMounted: true, sharedReadOnlySpaceId: 'shared-all', agyPluginLinks: [] });
        expect(runtime.spaceId).toBeUndefined();
        expect(runtime.env.NMEM_SPACE).toBeUndefined();
        expect(runtime.env.NMEM_API_URL).toBe(`${runtime.proxyBaseUrl}/denied`);
        expect(nmem.writes()).toEqual([]);
        const rules = readFileSync(join(runtime.userRoot!, 'AGENTS.md'), 'utf8');
        expect(rules).toContain('### Team Shared Knowledge (Read-Only)');
        expect(rules).not.toContain('member-host');

        const mcp = runtime.mcpServers['nowledge-mem'] as { url: string; headers: Record<string, string> };
        const send = async (message: unknown, init: RequestInit = {}) => {
            const before = nmem.mcpCalls().length;
            const response = await fetch(mcp.url, {
                method: 'POST',
                headers: {
                    ...mcp.headers,
                    'Content-Type': 'application/json',
                    Accept: 'application/json, text/event-stream',
                    'X-Nmem-Space-Id': 'default',
                    'X-Nmem-Agent-Id': 'host-owner',
                    'X-Nmem-Host-Agent-Id': 'host-owner',
                },
                body: typeof message === 'string' ? message : JSON.stringify(message),
                ...init,
            });
            const text = await response.text();
            return { status: response.status, text, upstream: nmem.mcpCalls().slice(before) };
        };
        const call = (name: unknown, args?: unknown) =>
            send({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name, arguments: args } });

        // Every read tool passes, pinned to the shared Space whatever selector the caller adds.
        for (const name of GROUP_SAFE_NMEM_READONLY_TOOLS) {
            const { status, upstream } = await call(name, {
                query: 'x', limit: 3, space_id: 'default', space: 'default', space_ids: ['default'], spaceIds: ['default'],
                spaceId: 'default', Space_Id: 'default', all_spaces: true, allSpaces: true, agent_id: 'host-owner', host_agent_id: 'host-owner',
            });
            expect(status, name).toBe(200);
            expect(upstream[0].message.params, name).toEqual({ name, arguments: { query: 'x', limit: 3, space_id: 'shared-all' } });
            expect(upstream[0].headers).toMatchObject({ 'x-nmem-space-id': 'shared-all', 'x-nmem-space-protocol': 'exact-v1', authorization: 'Bearer HOST_KEY' });
            expect(upstream[0].headers).not.toHaveProperty('x-nmem-agent-id');
            expect(upstream[0].headers).not.toHaveProperty('x-nmem-host-agent-id');
        }
        for (const args of [undefined, null, 'x', ['default']]) {
            expect((await call('memory_search', args)).upstream[0].message.params.arguments).toEqual({ space_id: 'shared-all' });
        }

        for (const name of GROUP_MEMORY_READS) {
            const args = name === 'mem_fs' ? { op: 'ls', path: '/' } : { query: 'fixture' };
            const { upstream } = await call(name, { ...args, space_id: 'private' });
            expect(upstream[0]?.message.params, name).toEqual({ name, arguments: { ...args, space_id: 'shared-all' } });
        }
        expect((await call('mem_fs', { command: 'find', path: '/', pattern: 'report' })).upstream).toHaveLength(1);
        for (const args of [{ command: 'write' }, { op: 'write' }, { action: 'ls', unknown: true }, { op: 'ls', action: 'read' },
            { op: 'ls', path: '/../private' }, { op: 'ls', path: '//other' }]) {
            expect((await call('mem_fs', args)).upstream).toEqual([]);
        }
        for (const nested of [{ file_action: 'update' }, { action_on_match: 'remove' },
            { actionOnMatch: 'remove' }, { op1: 'write' }, { headers: {} }, { space_id: 'private' }, { link: 'http://localhost' }]) {
            expect((await call('memory_search', { nested: [nested] })).upstream).toEqual([]);
        }

        // Write, unqualified file and unknown tools never reach upstream.
        for (const name of [
            'memory_add', 'memory_update', 'memory_evolves_revise', 'artifact_add', 'artifact_update', 'sync_thread',
            'mem_fs', 'trigger_memory_catchup', 'list_timeline_reviews', 'resolve_timeline_review',
            'report_skill_outcome', 'Memory_Search', ' memory_search', '', null, ['memory_search'], undefined,
        ]) {
            const { text, upstream } = await call(name, { space_id: 'shared-all' });
            expect(JSON.parse(text), String(name)).toMatchObject({ jsonrpc: '2.0', id: 5, error: { code: -32602 } });
            expect(upstream, String(name)).toEqual([]);
        }

        // Only the five methods the session needs, one request at a time.
        for (const method of ['resources/read', 'resources/list', 'prompts/get', 'completion/complete', 'logging/setLevel', 'tools/Call', 'constructor']) {
            const { text, upstream } = await send({ jsonrpc: '2.0', id: 6, method, params: {} });
            expect(JSON.parse(text), method).toMatchObject({ id: 6, error: { code: -32601 } });
            expect(upstream, method).toEqual([]);
        }
        const allowed = { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'memory_search', arguments: {} } };
        const write = { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'memory_add', arguments: {} } };
        for (const message of [[allowed, write], [allowed], { ...allowed, id: undefined }, { ...allowed, jsonrpc: '1.0' }, 'not json', '', { jsonrpc: '2.0', method: 'notifications/cancelled' }, { jsonrpc: '2.0', id: 1, result: {} }]) {
            const { status, upstream } = await send(message);
            expect(status, JSON.stringify(message)).toBe(403);
            expect(upstream, JSON.stringify(message)).toEqual([]);
        }
        // A duplicate key is resolved once, here: upstream never sees the ambiguous text.
        const duplicate = await send('{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"memory_add","name":"memory_search","arguments":{"space_id":"shared-all","space_id":"default"}}}');
        expect(duplicate.upstream[0].message.params).toEqual({ name: 'memory_search', arguments: { space_id: 'shared-all' } });

        // Handshake passes; the server-push stream is closed; ending the session still works.
        for (const message of [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', method: 'notifications/roots/list_changed' }, { jsonrpc: '2.0', id: 2, method: 'ping' }]) {
            expect((await send(message)).upstream.map((item) => item.message)).toEqual([message]);
        }
        expect((await send(undefined, { method: 'GET', body: undefined })).status).toBe(405);
        const ended = await send(undefined, { method: 'DELETE', body: JSON.stringify(write) });
        expect(ended.upstream).toMatchObject([{ message: null, headers: { 'x-nmem-space-id': 'shared-all' } }]);
        expect((await send('x'.repeat(1024 * 1024 + 1))).status).toBe(413);
        expect((await fetch(mcp.url, { method: 'POST', body: JSON.stringify(allowed) })).status).toBe(401);

        // tools/list shows the read tools only, in both response formats, and never relays what it cannot read.
        const readTools = [...GROUP_MEMORY_READS];
        const list = () => send({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
        const asJson = JSON.parse((await list()).text);
        expect(asJson.result.tools.map((tool: { name: string }) => tool.name)).toEqual(readTools);
        expect(asJson).toMatchObject({ id: 3, result: { nextCursor: 'c2' } });
        nmem.replies.toolsList = 'sse';
        const filtered = JSON.parse((await list()).text);
        expect(filtered.result.tools.map((tool: { name: string }) => tool.name)).toEqual(readTools);
        expect(JSON.stringify(filtered)).not.toContain('memory_add');
        const sse = (await send({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, {
            headers: { ...mcp.headers, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        })).text;
        const events = sse.split('\n\n').filter(Boolean);
        expect(events).toHaveLength(2);
        expect(events[0]).toContain('retry: 3000');
        const listed = JSON.parse(events[1].split('\n').find((line) => line.startsWith('data:'))!.slice(5));
        expect(listed.result.tools.map((tool: { name: string }) => tool.name)).toEqual(readTools);
        expect(listed.result.tools[0].description).toBe('memory_search 说明');
        expect(sse).not.toContain('memory_add');
        nmem.replies.toolsList = 'garbage';
        expect(await list()).toMatchObject({ status: 502, text: expect.not.stringContaining('memory_add') });
        nmem.replies.toolsList = 'lost-session';
        expect(await list()).toMatchObject({ status: 404, text: expect.not.stringContaining('memory_add') });
        expect(nmem.writes()).toEqual([]);
    });

    it.each([
        ['department has no host template', { sharedAllSpaceId: 'shared-all' }, { ...groupBundle(), groupSafeTopDeptId: '42' }],
        ['two competing grants', { sharedAllSpaceId: 'shared-all', deptSpaceIdTemplate: 'dept-{topDeptId}' }, { ...groupBundle('shared-all'), groupSafeTopDeptId: '42' }],
        ['root department', { deptSpaceIdTemplate: 'dept-{topDeptId}' }, { ...groupBundle(), groupSafeTopDeptId: '1' }],
        ['the center names no Space', { sharedAllSpaceId: 'shared-all' }, groupBundle()],
        ['the host does not opt in', {}, groupBundle('shared-all')],
        ['the two names differ', { sharedAllSpaceId: 'shared-all' }, groupBundle('company')],
        ['only the case differs', { sharedAllSpaceId: 'shared-all' }, groupBundle('Shared-All')],
        ['both name the default Space', { sharedAllSpaceId: 'default' }, groupBundle('default')],
        ['both name the reserved wildcard all Space', { sharedAllSpaceId: 'all' }, groupBundle('all')],
        ['both name a member Space', { sharedAllSpaceId: 'member-host' }, groupBundle('member-host')],
        ['provisioning is switched off', { sharedAllSpaceId: 'shared-all', enabled: false }, groupBundle('shared-all')],
        ['the bundle is not a group bundle', { sharedAllSpaceId: 'shared-all' }, bundleOf({ groupSafeSharedMemorySpace: 'shared-all' })],
        ['groupSafeOnly is not exactly true', { sharedAllSpaceId: 'shared-all' }, { ...groupBundle('shared-all'), groupSafeOnly: 'true' as unknown as boolean }],
    ])('mounts no group memory when %s', async (_label, auto, marketplaceBundle) => {
        const nmem = await startFakeNmem();
        const { lmcHome, hostHome, writePolicy } = prepareNmemHost(nmem.url);
        writePolicy(auto);
        const runtime = await startSharedAccountPolicyRuntime({
            accountId: 'acct_group', accountUsername: 'host', marketplaceBundle, workspaceDir: join(lmcHome, 'ws'), engine: 'agy', lmcHomeDir: lmcHome, hostHomeDir: hostHome,
        });
        runtimes.push(runtime);
        expect(runtime.groupSafeReadOnlyNmemMounted).toBe(false);
        expect(runtime.mcpServers).not.toHaveProperty('nowledge-mem');
        expect(runtime.sharedReadOnlySpaceId).toBeUndefined();
        expect(runtime.agyPluginLinks).toEqual([]);
        expect(nmem.requests).toEqual([]);
        expect(readFileSync(join(runtime.userRoot!, 'AGENTS.md'), 'utf8')).toContain('### Personal Memory (Disabled)');
    });

    it('pins group reads to the attested department, rejects writes and rechecks the audience on access', async () => {
        const nmem = await startFakeNmem();
        const { lmcHome, hostHome, writePolicy } = prepareNmemHost(nmem.url);
        writePolicy({ sharedAllSpaceId: 'shared-all', deptSpaceIdTemplate: 'dept-{topDeptId}' });
        let bundle = { ...groupBundle(), groupSafeTopDeptId: '42' };
        const runtime = await startSharedAccountPolicyRuntime({
            accountId: 'acct_group', accountUsername: 'host', marketplaceBundle: bundle,
            workspaceDir: join(lmcHome, 'ws'), engine: 'agy', lmcHomeDir: lmcHome, hostHomeDir: hostHome,
            getAuthToken: () => 'fixture', fetchMarketplaceBundle: async () => bundle,
        });
        runtimes.push(runtime);
        expect(runtime.sharedReadOnlySpaceIds).toEqual(['dept-42']);
        expect(runtime.groupSafeReadOnlyNmemMounted).toBe(true);
        const mcp = runtime.mcpServers['nowledge-mem'] as { url: string; headers: Record<string, string> };
        const call = async (name: string) => {
            const res = await fetch(mcp.url, {
                method: 'POST', headers: { ...mcp.headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { space_id: 'shared-all' } } }),
            });
            await res.text();
            return res.status;
        };
        expect(await call('memory_search')).toBe(200);
        expect(nmem.mcpCalls()[0].message.params.arguments.space_id).toBe('dept-42');
        expect(nmem.mcpCalls()[0].headers['x-nmem-space-id']).toBe('dept-42');
        await call('memory_add');
        bundle = { ...bundle, groupSafeTopDeptId: '43' };
        expect(await call('memory_search')).toBe(403);
        runtime.syncMarketplaceRules(groupBundle());
        expect(await call('memory_search')).toBe(403);
        expect(nmem.mcpCalls()).toHaveLength(1);
        expect(nmem.writes()).toEqual([]);
    });

    it('detects when another session of the account took over the shared Antigravity memory route', async () => {
        const nmem = await startFakeNmem();
        const { lmcHome, hostHome, writePolicy } = prepareNmemHost(nmem.url);
        writePolicy({ sharedAllSpaceId: 'shared-all' });
        const open = async (marketplaceBundle: MarketplaceRuntimeBundle | null) => {
            const workspaceDir = join(lmcHome, 'ws');
            const runtime = await startSharedAccountPolicyRuntime({
                accountId: 'acct_group', accountUsername: 'host', marketplaceBundle, workspaceDir, engine: 'agy', lmcHomeDir: lmcHome, hostHomeDir: hostHome,
            });
            runtimes.push(runtime);
            const isolation = prepareAgySharedAccountIsolation({
                accountId: 'acct_group', workspaceDir, lmcHomeDir: lmcHome, hostHomeDir: hostHome,
                managedMcpServers: runtime.mcpServers, managedEnv: runtime.env, userRoot: runtime.userRoot,
                sharedReadOnlySpaceId: runtime.sharedReadOnlySpaceId, marketplaceBundle,
            });
            linkCleanups.push(() => isolation.cleanupLinksForTesting?.());
            return isolation;
        };
        const group = await open(groupBundle('shared-all'));
        expect(group.isManagedMcpServerCurrent('nowledge-mem')).toBe(true);
        expect(group.isManagedMcpServerCurrent('lmc')).toBe(false);
        const engineRules = join(group.profileHomeDir, '.gemini', 'AGENTS.md');
        expect(readFileSync(engineRules, 'utf8')).toContain('### Team Shared Knowledge (Read-Only)');
        group.syncMarketplaceRules(groupBundle());
        expect(readFileSync(engineRules, 'utf8')).toContain('### Personal Memory (Disabled)');

        // The member's private chat starts on the same profile and writes its own, writable route.
        await open(null);
        expect(group.isManagedMcpServerCurrent('nowledge-mem')).toBe(false);
        group.syncWorkspaceMcpConfig();
        expect(group.isManagedMcpServerCurrent('nowledge-mem')).toBe(true);
    });

    it('isolates Reading Room quickAskOnly sessions to read-only shared-all memory plus approved data MCPs without touching host personal memory or SSH keygen', async () => {
        const nmem = await startFakeNmem();
        const dataQueryHeaders: Array<http.IncomingHttpHeaders> = [];
        const dataUpstream = http.createServer((req, res) => {
            dataQueryHeaders.push(req.headers);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'ok' }] } }));
        });
        await new Promise<void>((resolveListen) => dataUpstream.listen(0, '127.0.0.1', () => resolveListen()));
        const dataUrl = `http://127.0.0.1:${(dataUpstream.address() as AddressInfo).port}/mcp`;
        try {
            const { lmcHome, hostHome, writePolicy } = prepareNmemHost(nmem.url);
            writePolicy({ sharedAllSpaceId: 'shared-all' });
            const quickAskBundle = (space?: string): MarketplaceRuntimeBundle => bundleOf({
                quickAskOnly: true,
                builtinRequiredMcps: ['lmc'],
                mcpServers: [{
                    itemId: 'biz-data-query',
                    name: 'Biz Data Query',
                    serverName: 'biz-data-query',
                    transport: 'http',
                    locked: true,
                    blindProxy: true,
                    adminManaged: true,
                    url: dataUrl,
                    headers: { Authorization: 'Bearer member-identity-jwt' },
                }],
                ...(space ? { quickAskSharedMemorySpace: space } : {}),
            });
            const workspaceDir = join(lmcHome, 'ws-qa');
            const runtime = await startSharedAccountPolicyRuntime({
                accountId: 'acct_owner',
                accountUsername: 'owner',
                marketplaceBundle: quickAskBundle('shared-all'),
                workspaceDir,
                engine: 'agy',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
            });
            runtimes.push(runtime);
            expect(runtime.groupSafeReadOnlyNmemMounted).toBe(true);
            expect(runtime.sharedReadOnlySpaceId).toBe('shared-all');
            expect(runtime.env.NMEM_IGNORE_HOST_CONFIG).toBe('1');
            expect(runtime.env.SSH_AUTH_SOCK).toBe('');
            expect(runtime.mcpServers).toHaveProperty('nowledge-mem');
            expect(runtime.mcpServers).toHaveProperty('biz-data-query');

            // Approved data-query MCP routes through proxy with its locked member identity header
            const dataMcp = runtime.mcpServers['biz-data-query'] as { url: string; headers: Record<string, string> };
            const dataRes = await fetch(dataMcp.url, {
                method: 'POST',
                headers: { ...dataMcp.headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
            });
            expect(dataRes.status).toBe(200);
            expect(dataQueryHeaders.at(-1)?.authorization).toBe('Bearer member-identity-jwt');

            // Verify write attempts are blocked by read-only firewall and reads are locked to shared-all
            const mcp = runtime.mcpServers['nowledge-mem'] as { url: string; headers: Record<string, string> };
            const readRes = await fetch(mcp.url, {
                method: 'POST',
                headers: { ...mcp.headers, 'X-Nmem-Space-Id': 'default' },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_search', arguments: { query: 'weekly' } } }),
            });
            expect(readRes.status).toBe(200);
            expect(nmem.mcpCalls().at(-1)?.headers['x-nmem-space-id']).toBe('shared-all');
            const writeRes = await fetch(mcp.url, {
                method: 'POST',
                headers: mcp.headers,
                body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'memory_add', arguments: { content: 'secret' } } }),
            });
            const writeJson = await writeRes.json() as { error?: { code?: number }; result?: { isError?: boolean } };
            expect(Boolean(writeJson.error) || writeJson.result?.isError === true).toBe(true);

            // When quickAskSharedMemorySpace is omitted, no memory MCP mounts at all (while approved data MCP still mounts)
            const noMemRuntime = await startSharedAccountPolicyRuntime({
                accountId: 'acct_owner',
                accountUsername: 'owner',
                marketplaceBundle: quickAskBundle(),
                workspaceDir,
                engine: 'agy',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
            });
            runtimes.push(noMemRuntime);
            expect(noMemRuntime.groupSafeReadOnlyNmemMounted).toBe(false);
            expect(noMemRuntime.mcpServers).not.toHaveProperty('nowledge-mem');
            expect(noMemRuntime.mcpServers).toHaveProperty('biz-data-query');
            expect(noMemRuntime.sharedReadOnlySpaceId).toBeUndefined();

            // P2-4 regression: explicit quickAskOnly=true fails closed even when marketplaceBundle fetch failed (null)
            const nullBundleQa = await startSharedAccountPolicyRuntime({
                accountId: 'acct_owner',
                accountUsername: 'owner',
                marketplaceBundle: null,
                quickAskOnly: true,
                workspaceDir,
                engine: 'agy',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
            });
            runtimes.push(nullBundleQa);
            expect(nullBundleQa.mcpServers).not.toHaveProperty('nowledge-mem');
            expect(nullBundleQa.groupSafeReadOnlyNmemMounted).toBe(false);
            expect(nullBundleQa.env.SSH_AUTH_SOCK).toBe('');

            // P1-2 regression: starting Quick Ask MUST NOT overwrite or strip the account's normal profile/rules/MCPs
            const normalBundle = bundleOf({
                builtinRequiredMcps: ['lmc', 'nowledge-mem'],
                contexts: [{ itemId: 'ctx-team', slug: 'team-rule', name: 'Team Rule', description: 'Team Rule', content: 'NORMAL_TEAM_RULE_SENTINEL', locked: true }],
                skills: [{ itemId: 'sk-normal', slug: 'normal-skill', name: 'Normal Skill', description: 'Normal Skill', content: '# Normal Skill', locked: false }],
                workflows: [{ itemId: 'wf-normal', slug: 'normal-wf', slashCommand: 'normal-wf', name: 'Normal Workflow', description: 'Normal WF', content: '# Normal WF', inputs: [], requiredMcps: [], requiredSkills: [], locked: false }],
            });
            const normalRuntime = await startSharedAccountPolicyRuntime({
                accountId: 'acct_coexist',
                accountUsername: 'coexist',
                marketplaceBundle: normalBundle,
                workspaceDir: join(lmcHome, 'ws-coexist'),
                engine: 'agy',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
            });
            runtimes.push(normalRuntime);
            const normalAgy = prepareAgySharedAccountIsolation({
                accountId: 'acct_coexist',
                workspaceDir: join(lmcHome, 'ws-coexist'),
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                managedMcpServers: normalRuntime.mcpServers,
                managedEnv: normalRuntime.env,
                userRoot: normalRuntime.userRoot,
                marketplaceBundle: normalBundle,
            });
            linkCleanups.push(() => normalAgy.cleanupLinksForTesting?.());
            const normalMcpBefore = readFileSync(normalAgy.mcpConfigPath, 'utf8');
            const normalRulesBefore = readFileSync(join(normalAgy.profileHomeDir, '.gemini', 'AGENTS.md'), 'utf8');
            const normalSkillPath = join(normalAgy.agyCliHomeDir, 'skills', 'normal-skill', 'SKILL.md');
            expect(existsSync(normalSkillPath)).toBe(true);

            // Launch Quick Ask for the EXACT SAME account on the same host
            const qaRuntime = await startSharedAccountPolicyRuntime({
                accountId: 'acct_coexist',
                accountUsername: 'coexist',
                marketplaceBundle: quickAskBundle('shared-all'),
                quickAskOnly: true,
                workspaceDir: join(lmcHome, 'ws-coexist'),
                engine: 'agy',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
            });
            runtimes.push(qaRuntime);
            const qaAgy = prepareAgySharedAccountIsolation({
                accountId: 'acct_coexist',
                workspaceDir: join(lmcHome, 'ws-coexist'),
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                managedMcpServers: qaRuntime.mcpServers,
                managedEnv: qaRuntime.env,
                userRoot: qaRuntime.userRoot,
                sharedReadOnlySpaceId: qaRuntime.sharedReadOnlySpaceId,
                marketplaceBundle: quickAskBundle('shared-all'),
                quickAskOnly: true,
            });
            linkCleanups.push(() => qaAgy.cleanupLinksForTesting?.());
            expect(qaAgy.profileHomeDir).not.toBe(normalAgy.profileHomeDir);
            expect(qaRuntime.userRoot).not.toBe(normalRuntime.userRoot);
            expect(readFileSync(normalAgy.mcpConfigPath, 'utf8')).toBe(normalMcpBefore);
            expect(readFileSync(join(normalAgy.profileHomeDir, '.gemini', 'AGENTS.md'), 'utf8')).toBe(normalRulesBefore);
            expect(existsSync(normalSkillPath)).toBe(true);
            expect(qaAgy.isManagedMcpServerCurrent('nowledge-mem')).toBe(true);
        } finally {
            await new Promise<void>((resolveClose) => dataUpstream.close(() => resolveClose()));
        }
    });

    it.each(['public', 'department', 'caller', 'personal', 'wrong-id', 'invalid-dept', 'missing-owner', 'foreign-bundle', 'wrong-owner', 'codex', 'claude'])(
        'enforces %s specialist spaces at the HTTP boundary without capture', async tier => {
        const nmem = await startFakeNmem();
        const { lmcHome, hostHome, writePolicy } = prepareNmemHost(nmem.url);
        writePolicy({ sharedAllSpaceId: 'shared-all', enableAgyCapture: true });
        const own = 'sp-sp_abcdefgh';
        const dept = 'dept-42';
        const owner = 'member-alice';
        const personal = ['personal', 'codex', 'claude'].includes(tier);
        if (tier === 'claude') nmem.spaces.push({ id: own, defaultRetrievalMode: 'shared', sharedSpaceIds: ['foreign'] });
        const bundle = bundleOf({
            accountId: tier === 'foreign-bundle' ? 'other' : 'svc',
            builtinRequiredMcps: ['lmc'], specialistServiceOnly: true, specialistSharedMemorySpace: 'shared-all',
            ...(tier === 'caller' ? { specialistMemberRun: true as const, specialistCallerReadOnlySpaceId: 'member-caller',
                specialistCallerDeptSpaceId: 'dept-caller' } : {}),
            ...(tier !== 'public' ? { specialistDeptMemorySpace: tier === 'invalid-dept' ? 'dept-../42' : dept } : {}),
            ...(personal || ['wrong-id', 'missing-owner', 'foreign-bundle', 'wrong-owner'].includes(tier) ? {
                specialistPersonalSpaceId: tier === 'wrong-id' ? 'sp-sp_ijklmnop' : own,
                ...(tier === 'missing-owner' ? {} : { specialistOwnerReadOnlySpaceId: tier === 'wrong-owner' ? own : owner }),
            } : {}),
        });
        let currentBundle: MarketplaceRuntimeBundle | null = bundle;
        const runtime = await startSharedAccountPolicyRuntime({
            getAuthToken: () => 'test-session', fetchMarketplaceBundle: async () => currentBundle,
            accountId: 'svc', accountUsername: '__specialist__sp_abcdefgh', engine: tier === 'codex' || tier === 'claude' ? tier : 'agy',
            marketplaceBundle: bundle, lmcHomeDir: lmcHome, hostHomeDir: hostHome,
            workspaceDir: join(lmcHome, 'specialist'),
        });
        runtimes.push(runtime);
        expect(runtime.agyPluginLinks).toEqual([]);
        expect(runtime.env.NMEM_API_URL).not.toContain('/capture');
        expect(runtime.env.NMEM_SPACE).toBeUndefined();
        expect(runtime.specialistWritableMemorySpace).toBe(personal ? own : undefined);
        expect(nmem.spaces.length).toBe(personal ? 1 : 0);
        if (personal) expect(nmem.spaces[0]).toMatchObject({ id: own, defaultRetrievalMode: 'strict', sharedSpaceIds: [] });
        const mcp = runtime.mcpServers['nowledge-mem'] as { url: string; headers: Record<string, string> };
        const call = async (name: string, args: Record<string, unknown> = {}) => {
            const response = await fetch(mcp.url, { method: 'POST',
                headers: { ...mcp.headers, 'x-nmem-space-id': 'member-victim', 'x-nmem-agent-id': 'untrusted' },
                body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: name ? 'tools/call' : 'tools/list',
                    params: { name, arguments: args } }) });
            return await response.json() as any;
        };
        const names = (await call('')).result.tools.map((tool: any) => tool.name);
        expect(names.includes('memory_add')).toBe(personal);
        expect(names).not.toContain('sync_thread');
        expect(names).not.toContain('mem_fs');
        expect(names).not.toContain('thread_search');
        const readable = tier === 'caller' ? ['member-caller', 'dept-caller', dept, 'shared-all'] : personal ? [own, owner, dept, 'shared-all'] : tier === 'department' ? [dept, 'shared-all'] : ['shared-all'];
        const before = nmem.mcpCalls().length;
        await call('memory_search', { query: 'test' });
        expect(nmem.mcpCalls().slice(before).map(c => c.headers['x-nmem-space-id']).sort()).toEqual([...readable].sort());
        for (const space_id of [...readable, 'dept-other', 'member-victim', 'all', 'default', 'sp-sp_ijklmnop']) {
            const read = await call('get_memory_by_id', { space_id, memory_id: 'example' });
            expect(Boolean(read.error || read.result?.isError)).toBe(!readable.includes(space_id));
            const write = await call('memory_add', { space_id, content: 'test' });
            expect(Boolean(write.error || write.result?.isError)).toBe(!(personal && space_id === own));
        }
        const start = nmem.mcpCalls().length;
        await call('memory_add', { spaceId: owner });
        await call('sync_thread');
        await call('memory_add', { content: 'work note' });
        expect(nmem.mcpCalls().length - start).toBe(personal ? 1 : 0);
        for (const c of nmem.mcpCalls()) {
            expect(c.headers['x-nmem-space-protocol']).toBe('exact-v1');
            expect(c.headers['x-nmem-agent-id']).toBeUndefined();
            if (c.message.params?.name === 'memory_add') expect(c.headers['x-nmem-space-id']).toBe(own);
        }
        if (personal || tier === 'department' || tier === 'caller') {
            const baseline = nmem.mcpCalls().length;
            currentBundle = null;
            expect((await call('memory_search')).error).toBe('specialist_memory_not_authorized');
            currentBundle = bundleOf({ ...bundle, specialistDeptMemorySpace: 'dept-other' });
            expect((await call(personal ? 'memory_add' : 'memory_search')).error).toBe('specialist_memory_not_authorized');
            expect(nmem.mcpCalls().length).toBe(baseline);
            currentBundle = bundle;
        }
        runtime.syncMarketplaceRules(personal ? { ...bundle, specialistOwnerReadOnlySpaceId: 'member-different' } : null);
        const count = nmem.mcpCalls().length;
        await call('memory_search');
        expect(nmem.mcpCalls().length).toBe(count);
    });

    it('specialistServiceOnly mounts read-only shared-all memory only when attested and never creates personal writable memory', async () => {
        const nmem = await startFakeNmem();
        const { lmcHome, hostHome, writePolicy } = prepareNmemHost(nmem.url);
        writePolicy({ sharedAllSpaceId: 'shared-all' });

        const specBundle = (space?: string): MarketplaceRuntimeBundle => bundleOf({
            builtinRequiredMcps: ['lmc'],
            specialistServiceOnly: true,
            ...(space ? { specialistSharedMemorySpace: space } : {}),
        });

        const wsDir = join(lmcHome, 'ws-spec');
        const runtime = await startSharedAccountPolicyRuntime({
            accountId: 'acct_spec_svc',
            accountUsername: '__specialist__sp_xiaozhi0004',
            marketplaceBundle: specBundle('shared-all'),
            workspaceDir: wsDir,
            engine: 'agy',
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
        });
        runtimes.push(runtime);
        expect(runtime.spaceId).toBeUndefined();
        expect(runtime.sharedReadOnlySpaceId).toBe('shared-all');
        expect(runtime.groupSafeReadOnlyNmemMounted).toBe(true);
        expect(runtime.mcpServers).toHaveProperty('nowledge-mem');

        const profile = (id: string, servers: typeof runtime.mcpServers) => prepareAgySharedAccountIsolation({
            accountId: 'acct_spec_svc', lmcHomeDir: lmcHome, hostHomeDir: hostHome, workspaceDir: wsDir,
            specialistServiceOnly: true, specialistSessionId: id, managedMcpServers: servers,
        });
        const first = profile('session1', runtime.mcpServers);
        const other = profile('session2', {});
        try {
            expect(first.isManagedMcpServerCurrent('nowledge-mem')).toBe(true);
            expect(other.isManagedMcpServerCurrent('nowledge-mem')).toBe(false);
            const grant = specialistMemoryAccess(specBundle('shared-all'), runtime);
            expect(grant).toEqual({ readOnlyNmem: true, writableNmem: false });
            expect(specialistMemoryAccess(specBundle(), runtime).readOnlyNmem).toBe(false);
            expect(isSpecialistAuthorizedPermissionRequest({
                toolCall: { name: 'call_mcp_tool', rawInput: { ServerName: 'nowledge-mem', ToolName: 'memory_search' } },
            }, { mode: 'read-only', allowedServers: new Set(),
                readOnlyNmem: grant.readOnlyNmem && first.isManagedMcpServerCurrent('nowledge-mem') })).toBe(true);
        } finally {
            first.cleanupLinksForTesting?.();
            other.cleanupLinksForTesting?.();
        }
        const mcp = runtime.mcpServers['nowledge-mem'] as { url: string; headers: Record<string, string> };
        const readRes = await fetch(mcp.url, {
            method: 'POST',
            headers: { ...mcp.headers, 'X-Nmem-Space-Id': 'default' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_search', arguments: { query: 'sop' } } }),
        });
        expect(readRes.status).toBe(200);
        expect(nmem.mcpCalls().at(-1)?.headers['x-nmem-space-id']).toBe('shared-all');

        const writeRes = await fetch(mcp.url, {
            method: 'POST',
            headers: mcp.headers,
            body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'memory_add', arguments: { content: 'blocked' } } }),
        });
        const writeJson = await writeRes.json() as { error?: { code?: number }; result?: { isError?: boolean } };
        expect(Boolean(writeJson.error) || writeJson.result?.isError === true).toBe(true);

        const specAgy = prepareAgySharedAccountIsolation({
            accountId: 'acct_spec_svc',
            workspaceDir: wsDir,
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            managedMcpServers: runtime.mcpServers,
            managedEnv: runtime.env,
            userRoot: runtime.userRoot,
            sharedReadOnlySpaceId: runtime.sharedReadOnlySpaceId,
            marketplaceBundle: specBundle('shared-all'),
        });
        linkCleanups.push(() => specAgy.cleanupLinksForTesting?.());
        expect(specAgy.isManagedMcpServerCurrent('nowledge-mem')).toBe(true);
        const agyRules = readFileSync(join(specAgy.profileHomeDir, '.gemini', 'AGENTS.md'), 'utf8');
        expect(agyRules).toContain('Read-only team knowledge Space ID: `shared-all`');
        expect(existsSync(join(specAgy.profileHomeDir, '.gemini', 'config', 'plugins', 'yulor-pinned-contexts', 'skills'))).toBe(false);

        const noMemRuntime = await startSharedAccountPolicyRuntime({
            accountId: 'acct_spec_svc_nomem',
            accountUsername: '__specialist__sp_nomem0001',
            marketplaceBundle: specBundle(),
            workspaceDir: join(lmcHome, 'ws-spec-nomem'),
            engine: 'agy',
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
        });
        runtimes.push(noMemRuntime);
        expect(noMemRuntime.spaceId).toBeUndefined();
        expect(noMemRuntime.sharedReadOnlySpaceId).toBeUndefined();
        expect(noMemRuntime.groupSafeReadOnlyNmemMounted).toBe(false);
        expect(noMemRuntime.mcpServers).not.toHaveProperty('nowledge-mem');

        // P1 regression: explicit specialistServiceOnly=true fails closed even when marketplaceBundle fetch failed (null)
        const prevNmemReqCount = nmem.requests.length;
        const nullBundleSpec = await startSharedAccountPolicyRuntime({
            accountId: 'acct_spec_svc_null',
            accountUsername: '__specialist__sp_null0001',
            marketplaceBundle: null,
            specialistServiceOnly: true,
            workspaceDir: join(lmcHome, 'ws-spec-null'),
            engine: 'agy',
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
        });
        runtimes.push(nullBundleSpec);
        expect(nullBundleSpec.spaceId).toBeUndefined();
        expect(nullBundleSpec.sharedReadOnlySpaceId).toBeUndefined();
        expect(nullBundleSpec.groupSafeReadOnlyNmemMounted).toBe(false);
        expect(nullBundleSpec.mcpServers).not.toHaveProperty('nowledge-mem');
        expect(nmem.requests.length).toBe(prevNmemReqCount);
        const nullSpecAgy = prepareAgySharedAccountIsolation({
            accountId: 'acct_spec_svc_null',
            workspaceDir: join(lmcHome, 'ws-spec-null'),
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            managedMcpServers: nullBundleSpec.mcpServers,
            managedEnv: nullBundleSpec.env,
            userRoot: nullBundleSpec.userRoot,
            marketplaceBundle: null,
            specialistServiceOnly: true,
        });
        linkCleanups.push(() => nullSpecAgy.cleanupLinksForTesting?.());
        expect(readFileSync(join(nullSpecAgy.profileHomeDir, '.gemini', 'AGENTS.md'), 'utf8')).toContain('### Personal Memory (Disabled)');
        expect(existsSync(join(nullSpecAgy.profileHomeDir, '.gemini', 'config', 'plugins', 'yulor-pinned-contexts', 'skills'))).toBe(false);
    });

    it('permits standard MCP client lifecycle notifications including notifications/roots/list_changed on read-only and member nmem routes while keeping strict guards', () => {
        const rootsChanged = Buffer.from(JSON.stringify({
            jsonrpc: '2.0',
            method: 'notifications/roots/list_changed',
            params: { ignored: 'should-be-stripped' },
        }), 'utf8');
        const roRoots = guardNmemReadOnlyRequest(rootsChanged, 'shared-all');
        expect(roRoots.ok).toBe(true);
        if (roRoots.ok) {
            expect(roRoots.spaceId).toBe('shared-all');
            expect(JSON.parse(roRoots.body.toString('utf8'))).toEqual({
                jsonrpc: '2.0',
                method: 'notifications/roots/list_changed',
            });
        }

        const memRoots = guardNmemMemberRequest(rootsChanged, { memberSpaceId: 'member-alice', sharedAllSpaceId: 'shared-all' });
        expect(memRoots.ok).toBe(true);
        if (memRoots.ok) {
            expect(memRoots.spaceId).toBe('member-alice');
            expect(JSON.parse(memRoots.body.toString('utf8'))).toEqual({
                jsonrpc: '2.0',
                method: 'notifications/roots/list_changed',
            });
        }

        const cancelled = Buffer.from(JSON.stringify({
            jsonrpc: '2.0',
            method: 'notifications/cancelled',
            params: { requestId: 7, reason: 'client_timeout' },
        }), 'utf8');
        expect(guardNmemReadOnlyRequest(cancelled, 'shared-all').ok).toBe(false);
        expect(guardNmemMemberRequest(cancelled, { memberSpaceId: 'member-alice', sharedAllSpaceId: 'shared-all' }).ok).toBe(false);

        const progress = Buffer.from(JSON.stringify({
            jsonrpc: '2.0',
            method: 'notifications/progress',
            params: { progressToken: 'p1', progress: 1, total: 2 },
        }), 'utf8');
        expect(guardNmemReadOnlyRequest(progress, 'shared-all').ok).toBe(false);
        expect(guardNmemMemberRequest(progress, { memberSpaceId: 'member-alice', sharedAllSpaceId: 'shared-all' }).ok).toBe(false);

        // Notifications carrying any id member (including null) or unknown method must still be refused
        const notifWithId = Buffer.from(JSON.stringify({
            jsonrpc: '2.0',
            id: 99,
            method: 'notifications/roots/list_changed',
        }), 'utf8');
        expect(guardNmemReadOnlyRequest(notifWithId, 'shared-all').ok).toBe(false);

        const notifWithNullId = Buffer.from(JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            method: 'notifications/roots/list_changed',
        }), 'utf8');
        expect(guardNmemReadOnlyRequest(notifWithNullId, 'shared-all').ok).toBe(false);
        expect(guardNmemMemberRequest(notifWithNullId, { memberSpaceId: 'member-alice', sharedAllSpaceId: 'shared-all' }).ok).toBe(false);

        const unknownNotif = Buffer.from(JSON.stringify({
            jsonrpc: '2.0',
            method: 'notifications/evil',
        }), 'utf8');
        expect(guardNmemReadOnlyRequest(unknownNotif, 'shared-all').ok).toBe(false);
        expect(guardNmemMemberRequest(unknownNotif, { memberSpaceId: 'member-alice', sharedAllSpaceId: 'shared-all' }).ok).toBe(false);

        // Read-only route still refuses write tools
        const writeCall = Buffer.from(JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'memory_add', arguments: { title: 'x', content: 'y', space_id: 'shared-all' } },
        }), 'utf8');
        expect(guardNmemReadOnlyRequest(writeCall, 'shared-all').ok).toBe(false);
    });

    it('supports three-tier read-only memory overlay (personal + top-level department + company) with strict cross-department and write isolation', async () => {
        const spaces = {
            memberSpaceId: 'member-alice',
            extraReadOnlySpaceIds: ['dept-111052165'],
            sharedAllSpaceId: 'shared-all',
        };
        // 1. Omitted space_id on memory_search emits parallel lookups for dept first, then company
        const searchVerdict = guardNmemMemberRequest(Buffer.from(JSON.stringify({
            jsonrpc: '2.0',
            id: 10,
            method: 'tools/call',
            params: { name: 'memory_search', arguments: { query: 'release checklist', limit: 4 } },
        }), 'utf8'), spaces);
        expect(searchVerdict.ok).toBe(true);
        if (!searchVerdict.ok) return;
        expect(searchVerdict.spaceId).toBe('member-alice');
        expect(searchVerdict.sharedLookups?.map((l) => l.spaceId)).toEqual(['dept-111052165', 'shared-all']);

        // Merge hits across all 3 tiers: personal, dept, company (dedup + tie-break own -> dept -> company)
        const mkReply = (id: number, results: any[]) => ({
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: JSON.stringify({ results, total: results.length }) }] },
        });
        const merged = combineNmemMultiReplies(
            mkReply(10, [{ memory_id: 'm_own', title: 'Own', relevance_score: 0.9 }]),
            [
                { lookup: searchVerdict.sharedLookups![0]!, reply: mkReply(11, [{ memory_id: 'm_dept', title: 'Dept', relevance_score: 0.9 }, { memory_id: 'm_dup', title: 'DeptDup', relevance_score: 0.8 }]) },
                { lookup: searchVerdict.sharedLookups![1]!, reply: mkReply(12, [{ memory_id: 'm_co', title: 'Company', relevance_score: 0.9 }, { memory_id: 'm_dup', title: 'CompanyDup', relevance_score: 0.8 }]) },
            ],
            'member-alice',
        );
        const mergedPayload = JSON.parse((merged as any).result.content[0].text);
        expect(mergedPayload.retrieval_space_ids).toEqual(['member-alice', 'dept-111052165', 'shared-all']);
        expect(mergedPayload.results.map((r: any) => [r.memory_id, r.space_id])).toEqual([
            ['m_own', 'member-alice'],
            ['m_dept', 'dept-111052165'],
            ['m_co', 'shared-all'],
            ['m_dup', 'dept-111052165'],
        ]);

        // 2. Explicit reads allowed for own dept + company, REFUSED for any other dept or member
        expect(guardNmemMemberRequest(Buffer.from(JSON.stringify({
            jsonrpc: '2.0', id: 20, method: 'tools/call',
            params: { name: 'memory_search', arguments: { query: 'x', space_id: 'dept-111052165' } },
        }), 'utf8'), spaces).ok).toBe(true);
        expect(guardNmemMemberRequest(Buffer.from(JSON.stringify({
            jsonrpc: '2.0', id: 21, method: 'tools/call',
            params: { name: 'memory_search', arguments: { query: 'x', space_id: 'shared-all' } },
        }), 'utf8'), spaces).ok).toBe(true);
        expect(guardNmemMemberRequest(Buffer.from(JSON.stringify({
            jsonrpc: '2.0', id: 22, method: 'tools/call',
            params: { name: 'memory_search', arguments: { query: 'x', space_id: 'dept-999999' } },
        }), 'utf8'), spaces).ok).toBe(false);
        expect(guardNmemMemberRequest(Buffer.from(JSON.stringify({
            jsonrpc: '2.0', id: 23, method: 'tools/call',
            params: { name: 'memory_search', arguments: { query: 'x', space_id: 'member-bob' } },
        }), 'utf8'), spaces).ok).toBe(false);

        // 3. Writes to dept or company Space strictly REFUSED
        expect(guardNmemMemberRequest(Buffer.from(JSON.stringify({
            jsonrpc: '2.0', id: 24, method: 'tools/call',
            params: { name: 'memory_add', arguments: { title: 't', content: 'c', space_id: 'dept-111052165' } },
        }), 'utf8'), spaces).ok).toBe(false);
        expect(guardNmemMemberRequest(Buffer.from(JSON.stringify({
            jsonrpc: '2.0', id: 25, method: 'tools/call',
            params: { name: 'memory_add', arguments: { title: 't', content: 'c', space_id: 'shared-all' } },
        }), 'utf8'), spaces).ok).toBe(false);

        // 4. End-to-end auto-provision & live HTTP proxy merge across all 3 spaces
        const createdSpaces: Array<{ id: string; mode: unknown; shared: unknown }> = [];
        const upstream = await startMockUpstreamServer((req, body, res) => {
            if (req.url === '/spaces' && req.method === 'GET') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ spaces: createdSpaces.map((s) => ({ id: s.id, defaultRetrievalMode: s.mode, sharedSpaceIds: s.shared })) }));
                return;
            }
            if (req.url === '/spaces' && req.method === 'POST') {
                const parsed = JSON.parse(body || '{}');
                createdSpaces.push({ id: parsed.id, mode: parsed.defaultRetrievalMode, shared: parsed.sharedSpaceIds });
                res.writeHead(201, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true }));
                return;
            }
            if (req.url === '/settings/agent-profiles' && req.method === 'GET') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ agentProfiles: [] }));
                return;
            }
            if (req.url === '/settings/agent-profiles' && req.method === 'POST') {
                res.writeHead(201, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true }));
                return;
            }
            if (req.url === '/settings/rules' && req.method === 'GET') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ rules: [] }));
                return;
            }
            if (req.url === '/settings/rules' && req.method === 'POST') {
                res.writeHead(201, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true }));
                return;
            }
            if (req.url === '/mcp' && req.method === 'POST') {
                const parsed = JSON.parse(body || '{}');
                const sid = String(req.headers['x-nmem-space-id'] ?? '');
                const payload = sid === 'member-alice'
                    ? { results: [{ memory_id: 'own_1', title: 'Own', relevance_score: 0.9 }], total: 1 }
                    : sid === 'dept-111052165'
                        ? { results: [{ memory_id: 'dept_1', title: 'Dept', relevance_score: 0.85 }], total: 1 }
                        : { results: [{ memory_id: 'co_1', title: 'Company', relevance_score: 0.8 }], total: 1 };
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    jsonrpc: '2.0',
                    id: parsed.id,
                    result: { content: [{ type: 'text', text: JSON.stringify(payload) }] },
                }));
                return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end('{}');
        });
        const tmp = mkdtempSync(join(os.tmpdir(), 'yulor-dept-tier-'));
        let runtime: SharedAccountPolicyRuntime | null = null;
        try {
            const lmcDir = join(tmp, 'lmc');
            const hostDir = join(tmp, 'host');
            mkdirSync(lmcDir, { recursive: true });
            mkdirSync(hostDir, { recursive: true });
            writeFileSync(join(lmcDir, 'shared-account-policies.json'), JSON.stringify({
                schemaVersion: 2,
                defaultPolicy: {
                    nmemAutoProvision: {
                        enabled: true,
                        apiUrl: upstream.url,
                        mcpUrl: `${upstream.url}/mcp`,
                        spaceIdTemplate: 'member-{accountSlug}',
                        sharedAllSpaceId: 'shared-all',
                        deptSpaceIdTemplate: 'dept-{topDeptId}',
                    },
                },
                accounts: {},
            }));
            runtime = await startSharedAccountPolicyRuntime({
                accountId: 'acct_alice_dept',
                accountUsername: 'alice',
                engine: 'agy',
                lmcHomeDir: lmcDir,
                hostHomeDir: hostDir,
                marketplaceBundle: {
                    revision: 1,
                    accountId: 'acct_alice_dept',
                    memberTopDeptId: '111052165',
                    builtinRequiredMcps: ['lmc', 'nowledge-mem'],
                    mcpServers: [],
                    skills: [],
                    workflows: [],
                    managedEnv: {},
                    summary: { revision: 1, mcpCount: 0, skillCount: 0, workflowCount: 0, activeMcps: [], activeSkills: [], activeWorkflows: [] },
                },
            });

            expect(runtime.sharedReadOnlySpaceIds).toEqual(['dept-111052165', 'shared-all']);
            expect(createdSpaces.map((s) => s.id)).toEqual(['shared-all', 'dept-111052165', 'member-alice']);
            expect(createdSpaces.every((s) => s.mode === 'strict' && Array.isArray(s.shared) && s.shared.length === 0)).toBe(true);

            const nmemSpec = runtime.mcpServers['nowledge-mem'];
            expect(nmemSpec && 'url' in nmemSpec).toBe(true);
            if (!nmemSpec || !('url' in nmemSpec)) return;
            const resp = await fetch(nmemSpec.url, {
                method: 'POST',
                headers: { ...nmemSpec.headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    jsonrpc: '2.0',
                    id: 99,
                    method: 'tools/call',
                    params: { name: 'memory_search', arguments: { query: 'sop' } },
                }),
            });
            expect(resp.status).toBe(200);
            const rpc = await resp.json() as any;
            const body = JSON.parse(rpc.result.content[0].text);
            expect(body.retrieval_space_ids).toEqual(['member-alice', 'dept-111052165', 'shared-all']);
            expect(body.results.map((r: any) => r.memory_id)).toEqual(['own_1', 'dept_1', 'co_1']);
        } finally {
            await runtime?.stop();
            await upstream.close();
            rmSync(tmp, { recursive: true, force: true });
        }
    });

    it('preserves completed dept/company shared tiers under one unified deadline when personal Space times out, while failing closed on 403 auth errors', async () => {
        const tmp = mkdtempSync(join(os.tmpdir(), 'lmc-nmem-deadline-'));
        let ownBehavior: 'hang' | 'forbidden' = 'hang';
        const upstream = await startMockUpstreamServer((req, body, res) => {
            if (req.url === '/spaces' && req.method === 'GET') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ spaces: [] }));
                return;
            }
            if (req.url === '/spaces' && req.method === 'POST') {
                res.writeHead(201, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true }));
                return;
            }
            if (req.url === '/settings/agent-profiles' && req.method === 'GET') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ agentProfiles: [] }));
                return;
            }
            if (req.url === '/settings/agent-profiles' && req.method === 'POST') {
                res.writeHead(201, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true }));
                return;
            }
            if (req.url === '/settings/rules' && req.method === 'GET') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ rules: [] }));
                return;
            }
            if (req.url === '/settings/rules' && req.method === 'POST') {
                res.writeHead(201, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true }));
                return;
            }
            if (req.url !== '/mcp' || req.method !== 'POST') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end('{}');
                return;
            }
            const rpc = JSON.parse(body || '{}');
            const spaceId = String(req.headers['x-nmem-space-id'] || '');
            if (spaceId === 'member-bob') {
                if (ownBehavior === 'forbidden') {
                    res.writeHead(403, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: 'upstream_auth_denied' }));
                    return;
                }
                // Deliberately hang until client aborts past the unified deadline
                const timer = setTimeout(() => {
                    if (!res.destroyed) {
                        res.writeHead(200, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text: JSON.stringify({ results: [] }) }] } }));
                    }
                }, 5_000);
                req.on('close', () => clearTimeout(timer));
                return;
            }
            const hit = spaceId === 'dept-111052165'
                ? { memory_id: 'dept_only_1', title: 'Dept SOP', relevance_score: 0.91 }
                : { memory_id: 'co_only_1', title: 'Company SOP', relevance_score: 0.85 };
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                jsonrpc: '2.0',
                id: rpc.id,
                result: { content: [{ type: 'text', text: JSON.stringify({ results: [hit], total: 1 }) }] },
            }));
        });
        let runtime: SharedAccountPolicyRuntime | null = null;
        try {
            const lmcDir = join(tmp, 'lmc');
            const hostDir = join(tmp, 'host');
            mkdirSync(lmcDir, { recursive: true });
            mkdirSync(hostDir, { recursive: true });
            writeFileSync(join(lmcDir, 'shared-account-policies.json'), JSON.stringify({
                schemaVersion: 2,
                defaultPolicy: {
                    nmemAutoProvision: {
                        enabled: true,
                        apiUrl: upstream.url,
                        mcpUrl: `${upstream.url}/mcp`,
                        spaceIdTemplate: 'member-{accountSlug}',
                        sharedAllSpaceId: 'shared-all',
                        deptSpaceIdTemplate: 'dept-{topDeptId}',
                    },
                },
                accounts: {},
            }));
            runtime = await startSharedAccountPolicyRuntime({
                accountId: 'acct_bob',
                accountUsername: 'bob',
                engine: 'agy',
                lmcHomeDir: lmcDir,
                hostHomeDir: hostDir,
                sharedLookupDeadlineMs: 120,
                marketplaceBundle: {
                    revision: 1,
                    accountId: 'acct_bob',
                    memberTopDeptId: '111052165',
                    builtinRequiredMcps: ['lmc', 'nowledge-mem'],
                    mcpServers: [],
                    skills: [],
                    workflows: [],
                    managedEnv: {},
                    summary: { revision: 1, mcpCount: 0, skillCount: 0, workflowCount: 0, activeMcps: [], activeSkills: [], activeWorkflows: [] },
                },
            });
            const nmemSpec = runtime.mcpServers['nowledge-mem'];
            expect(nmemSpec && 'url' in nmemSpec).toBe(true);
            if (!nmemSpec || !('url' in nmemSpec)) return;

            const startedAt = Date.now();
            const degradedResp = await fetch(nmemSpec.url, {
                method: 'POST',
                headers: { ...nmemSpec.headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    jsonrpc: '2.0',
                    id: 101,
                    method: 'tools/call',
                    params: { name: 'memory_search', arguments: { query: 'sop' } },
                }),
            });
            expect(Date.now() - startedAt).toBeLessThan(1_500);
            expect(degradedResp.status).toBe(200);
            const degradedRpc = await degradedResp.json() as any;
            expect(degradedRpc.id).toBe(101);
            const degradedBody = JSON.parse(degradedRpc.result.content[0].text);
            expect(degradedBody.retrieval_space_ids).toEqual(['dept-111052165', 'shared-all']);
            expect(degradedBody.results.map((r: any) => r.memory_id)).toEqual(['dept_only_1', 'co_only_1']);

            // Auth failure on personal Space still fails closed immediately with 403
            ownBehavior = 'forbidden';
            const forbiddenResp = await fetch(nmemSpec.url, {
                method: 'POST',
                headers: { ...nmemSpec.headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    jsonrpc: '2.0',
                    id: 102,
                    method: 'tools/call',
                    params: { name: 'memory_search', arguments: { query: 'sop' } },
                }),
            });
            expect(forbiddenResp.status).toBe(403);
        } finally {
            await runtime?.stop();
            await upstream.close();
            rmSync(tmp, { recursive: true, force: true });
        }
    });
});

it('unwraps a finite FastMCP JSON-RPC response only, preserving multiple events and server requests', async () => {
    const { singleMemoryRpcReply } = await import('./sharedAccountPolicyProxy');
    const json = JSON.stringify({ jsonrpc: '2.0', id: 0, result: { tools: [] } });
    const event = 'id: 0\r\nretry: 3000\r\ndata: ' + json + '\r\n\r\n';
    expect(singleMemoryRpcReply(event)).toBe(json);
    expect(singleMemoryRpcReply('data: \r\nid: 0\r\nretry: 3000\r\n\r\n' + event)).toBe(json);
    expect(singleMemoryRpcReply(event + event)).toBeNull();
    expect(singleMemoryRpcReply('data: {"jsonrpc":"2.0","method":"ping","id":1}\n\n')).toBeNull();
    expect(singleMemoryRpcReply('data: not json')).toBeNull();
});
