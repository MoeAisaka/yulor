import { createHash } from 'node:crypto';
import {
    buildMarketplaceIdentityAudience,
    readMcpIdentitySecret,
    signMarketplaceIdentityTokenWithExpiry,
    type MarketplaceRuntimeIdentity,
} from '../marketplace/identityToken';
import {
    isSafeResourceHubUrl,
    type ResolvedResourceHubConfig,
} from './config';
import { PinnedHttpError, pinnedHttpRequest, type PinnedHttpRequestOptions, type PinnedHttpResponse } from './tlsPin';

export interface ResourceHubRemoteRecord {
    id: string;
    name: string;
    project: string;
    type: string;
    owner?: string;
    description?: string;
    url?: string;
    download?: string;
    hosted?: boolean;
    updated?: string;
    editRevision?: string;
    accountRequired?: string;
    lanOnly?: string;
    topicId?: string;
    topicName?: string;
    readScope?: string;
    downloadScope?: string;
    canEdit?: boolean;
}

export interface ResourceHubTopicOption {
    id: string;
    name: string;
}

export interface ResourceHubSchemaCapabilities {
    checkedAt: number;
    toolNames: Set<string>;
    supportsTopics: boolean;
    supportsVisibility: boolean;
    supportedCreateFields: Set<string>;
    supportedUpdateChangeFields: Set<string>;
}

export class ResourceHubClientError extends Error {
    constructor(
        public readonly status: number,
        public readonly code: string,
        message: string,
        public readonly detail?: Record<string, unknown>,
    ) {
        super(message);
        this.name = 'ResourceHubClientError';
    }
}

export type PinnedRequestImpl = (url: string | URL, opts: PinnedHttpRequestOptions) => Promise<PinnedHttpResponse>;

const SCHEMA_CACHE_TTL_MS = 60_000;
const SCHEMA_FAILURE_BACKOFF_MS = 15_000;
const DEFAULT_TOOL_CALL_TIMEOUT_MS = 35_000;
const MCP_PROTOCOL_VERSION = '2025-03-26';

function parseJsonRpcResponseBody(contentType: string, bodyBuf: Buffer): Record<string, unknown> {
    const raw = bodyBuf.toString('utf8').trim();
    if (!raw) {
        throw new ResourceHubClientError(502, 'upstream_empty_response', '资源中心返回空响应');
    }
    if (contentType.toLowerCase().includes('text/event-stream') || raw.startsWith('event:') || raw.startsWith('data:')) {
        let lastJson: Record<string, unknown> | null = null;
        for (const line of raw.split(/\r?\n/)) {
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === '[DONE]') continue;
            try {
                const parsed = JSON.parse(payload);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    lastJson = parsed as Record<string, unknown>;
                }
            } catch {
                // ignore non-json SSE lines
            }
        }
        if (lastJson) return lastJson;
        throw new ResourceHubClientError(502, 'upstream_invalid_sse', '资源中心返回了无法解析的事件流');
    }
    try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
        }
    } catch {
        // fall through
    }
    throw new ResourceHubClientError(502, 'upstream_invalid_json', '资源中心返回了非预期格式');
}

function extractMcpToolPayload(rpc: Record<string, unknown>): Record<string, unknown> {
    if (rpc.error && typeof rpc.error === 'object') {
        const errObj = rpc.error as { code?: unknown; message?: unknown };
        const msg = typeof errObj.message === 'string' && errObj.message.trim()
            ? errObj.message.trim()
            : '资源中心接口调用失败';
        throw new ResourceHubClientError(502, 'upstream_rpc_error', msg);
    }
    const result = rpc.result as Record<string, unknown> | undefined;
    if (!result || typeof result !== 'object') {
        throw new ResourceHubClientError(502, 'upstream_missing_result', '资源中心未返回有效结果');
    }
    const contentArr = Array.isArray(result.content) ? result.content as Array<{ type?: string; text?: string }> : [];
    const firstText = contentArr.find((c) => c?.type === 'text' && typeof c.text === 'string')?.text ?? '';
    if (result.isError === true) {
        const msg = firstText.trim() || '资源中心拒绝了该操作';
        // Check authorization and not-found before revision conflict so permission text containing "更新" stays 403.
        if (/权限|只能修改自己|无权|forbidden/i.test(msg)) {
            throw new ResourceHubClientError(403, 'upstream_forbidden', msg);
        }
        if (/不存在|未找到|not found/i.test(msg)) {
            throw new ResourceHubClientError(404, 'upstream_not_found', msg);
        }
        if (/重复|已存在|duplicate/i.test(msg)) {
            throw new ResourceHubClientError(409, 'upstream_duplicate', msg);
        }
        if (/资源有更新|该条目已被修改|版本.*冲突|editRevision|\brevision\b/i.test(msg)) {
            throw new ResourceHubClientError(409, 'upstream_revision_conflict', msg);
        }
        throw new ResourceHubClientError(400, 'upstream_tool_error', msg);
    }
    if (result.structuredContent && typeof result.structuredContent === 'object' && !Array.isArray(result.structuredContent)) {
        return result.structuredContent as Record<string, unknown>;
    }
    if (firstText.trim()) {
        try {
            const parsed = JSON.parse(firstText);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed as Record<string, unknown>;
            }
        } catch {
            // fall through
        }
    }
    return {};
}

function collectObjectProperties(schema: unknown): Set<string> {
    const out = new Set<string>();
    if (!schema || typeof schema !== 'object') return out;
    const props = (schema as { properties?: unknown }).properties;
    if (props && typeof props === 'object' && !Array.isArray(props)) {
        for (const k of Object.keys(props)) out.add(k);
    }
    return out;
}

export function createResourceHubClient(opts: {
    config: ResolvedResourceHubConfig;
    requestImpl?: PinnedRequestImpl;
    readSecret?: (serverName: string) => string;
    now?: () => number;
}) {
    const requestImpl = opts.requestImpl ?? pinnedHttpRequest;
    const readSecret = opts.readSecret ?? readMcpIdentitySecret;
    const now = opts.now ?? (() => Date.now());
    const cfg = opts.config;

    let cachedSchema: (ResourceHubSchemaCapabilities & { expiresAt: number }) | null = null;

    function signIdentity(identity: MarketplaceRuntimeIdentity, audienceSuffix = '', ttlOverride?: number): string {
        const secret = readSecret(cfg.serverName);
        if (!secret) {
            throw new ResourceHubClientError(
                503,
                'resource_hub_secret_missing',
                '资源中心身份签章密钥尚未配置，请联系管理员完成服务端对接',
            );
        }
        const audience = buildMarketplaceIdentityAudience(cfg.mcpOrigin, cfg.serverName) + audienceSuffix;
        const signed = signMarketplaceIdentityTokenWithExpiry(identity, secret, {
            audience,
            ttlSeconds: ttlOverride ?? cfg.identityTokenTtlSeconds,
            requireDirectoryBinding: cfg.requireDirectoryBinding,
            nowSeconds: Math.floor(now() / 1000),
        });
        if (!signed) {
            if (identity.dingtalkOffboarded) {
                throw new ResourceHubClientError(403, 'account_offboarded', '当前企业通讯录状态已失效，无法访问资源中心');
            }
            if (cfg.requireDirectoryBinding && (!identity.corpId || !identity.unionId || !identity.dingtalkUserId)) {
                throw new ResourceHubClientError(403, 'directory_binding_required', '请先绑定企业钉钉身份后再访问资源中心');
            }
            throw new ResourceHubClientError(503, 'identity_sign_failed', '无法签发资源中心身份凭证');
        }
        return signed.token;
    }

    async function postRpc(
        identity: MarketplaceRuntimeIdentity,
        method: string,
        params: Record<string, unknown>,
        timeoutMs = DEFAULT_TOOL_CALL_TIMEOUT_MS,
    ): Promise<Record<string, unknown>> {
        const identityToken = signIdentity(identity);
        const payload = JSON.stringify({
            jsonrpc: '2.0',
            id: `rh_${now()}_${Math.random().toString(36).slice(2, 8)}`,
            method,
            params,
        });
        let resp: PinnedHttpResponse;
        try {
            resp = await requestImpl(cfg.mcpUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Accept: 'application/json, text/event-stream',
                    'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
                    'X-Yulor-Identity': identityToken,
                },
                body: payload,
                tlsPinSha256: cfg.tlsPinSha256,
                timeoutMs,
            });
        } catch (err) {
            if (err instanceof PinnedHttpError) {
                if (err.code === 'tls_pin_mismatch') {
                    throw new ResourceHubClientError(502, 'tls_pin_mismatch', '资源中心内网证书指纹校验未通过，请联系运维核对证书');
                }
                if (err.code === 'timeout') {
                    throw new ResourceHubClientError(504, 'upstream_timeout', '连接资源中心超时，请稍后重试');
                }
                throw new ResourceHubClientError(502, 'upstream_unreachable', '资源中心服务暂不可达，请稍后重试');
            }
            throw new ResourceHubClientError(502, 'upstream_unreachable', '连接资源中心失败');
        }
        if (resp.status === 401) {
            throw new ResourceHubClientError(
                502,
                'upstream_identity_not_accepted',
                '资源中心尚未启用或拒绝了 Yulor 联合身份认证，请确认资源中心侧已完成身份互通对接',
            );
        }
        if (resp.status === 403) {
            throw new ResourceHubClientError(403, 'upstream_forbidden', '当前账号无权执行该资源中心操作');
        }
        if (resp.status >= 400) {
            const snippet = resp.body.toString('utf8').slice(0, 240);
            if (resp.status === 409) {
                const isDup = /重复|已存在|duplicate/i.test(snippet);
                throw new ResourceHubClientError(
                    409,
                    isDup ? 'upstream_duplicate' : 'upstream_revision_conflict',
                    snippet || '资源中心返回版本冲突，请核对最新线上版本',
                );
            }
            throw new ResourceHubClientError(
                502,
                'upstream_http_error',
                snippet || `资源中心返回异常状态 HTTP ${resp.status}`,
            );
        }
        const ct = Array.isArray(resp.headers['content-type'])
            ? resp.headers['content-type'][0] ?? ''
            : resp.headers['content-type'] ?? '';
        return parseJsonRpcResponseBody(ct, resp.body);
    }

    async function callTool(
        identity: MarketplaceRuntimeIdentity,
        toolName: string,
        args: Record<string, unknown>,
        timeoutMs = DEFAULT_TOOL_CALL_TIMEOUT_MS,
    ): Promise<Record<string, unknown>> {
        const rpc = await postRpc(identity, 'tools/call', { name: toolName, arguments: args }, timeoutMs);
        return extractMcpToolPayload(rpc);
    }

    async function inspectSchemaCapabilities(identity: MarketplaceRuntimeIdentity): Promise<ResourceHubSchemaCapabilities> {
        if (cachedSchema && now() < cachedSchema.expiresAt) {
            return cachedSchema;
        }
        try {
            const rpc = await postRpc(identity, 'tools/list', {}, 8_000);
            const result = rpc.result as { tools?: Array<{ name?: string; inputSchema?: Record<string, unknown> }> } | undefined;
            const tools = Array.isArray(result?.tools) ? result!.tools : [];
            const toolNames = new Set<string>();
            const supportedCreateFields = new Set<string>();
            const supportedUpdateChangeFields = new Set<string>();
            for (const tool of tools) {
                if (!tool?.name) continue;
                toolNames.add(tool.name);
                if (tool.name === 'create_hosted_html' || tool.name === 'create_link') {
                    for (const k of collectObjectProperties(tool.inputSchema)) {
                        supportedCreateFields.add(k);
                    }
                }
                if (tool.name === 'update_resource' || tool.name === 'replace_hosted_html') {
                    const props = (tool.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties;
                    for (const k of collectObjectProperties(props?.changes)) {
                        supportedUpdateChangeFields.add(k);
                    }
                }
            }
            // Only advertise topic/visibility support when the exact mapped wire fields are actually supported upstream.
            const supportsTopics = supportedCreateFields.has('topicId')
                && (cfg.supportsTopicsHint ?? (toolNames.has('list_topics') || cfg.staticTopics.length > 0 || true));
            const supportsVisibility = (supportedCreateFields.has('readScope') || supportedCreateFields.has('downloadScope'))
                && (cfg.supportsVisibilityHint ?? true);
            const ts = now();
            cachedSchema = {
                checkedAt: ts,
                expiresAt: ts + SCHEMA_CACHE_TTL_MS,
                toolNames,
                supportsTopics,
                supportsVisibility,
                supportedCreateFields,
                supportedUpdateChangeFields,
            };
            return cachedSchema;
        } catch {
            // Cache failed introspection briefly so repeated requests don't hammer an unreachable upstream;
            // keep optional fields empty so requested visibility/topic restrictions fail closed rather than silently dropping.
            const ts = now();
            cachedSchema = {
                checkedAt: ts,
                expiresAt: ts + SCHEMA_FAILURE_BACKOFF_MS,
                toolNames: new Set(['search_resources', 'get_resource', 'create_link', 'create_hosted_html', 'update_resource', 'replace_hosted_html']),
                supportsTopics: false,
                supportsVisibility: false,
                supportedCreateFields: new Set(['name', 'project', 'type', 'owner', 'description', 'url', 'accountRequired', 'lanOnly', 'filename', 'htmlBase64']),
                supportedUpdateChangeFields: new Set(['name', 'project', 'type', 'owner', 'description', 'url', 'download', 'accountRequired', 'lanOnly']),
            };
            return cachedSchema;
        }
    }

    /**
     * Fails closed if the caller explicitly requested a topic or read/download visibility restriction
     * that the live upstream Resource Hub schema does not accept — preventing silent visibility downgrades.
     */
    function applyStrictOptionalFields(
        allowed: Set<string>,
        optional: Record<string, unknown>,
        opts?: { allowEmptyClear?: boolean },
    ): Record<string, unknown> {
        const out: Record<string, unknown> = {};
        const unsupported: string[] = [];
        for (const [k, v] of Object.entries(optional)) {
            if (v === undefined) continue;
            if (v === '' && !opts?.allowEmptyClear) continue;
            if (allowed.has(k)) {
                out[k] = v;
            } else {
                unsupported.push(k);
            }
        }
        if (unsupported.length > 0) {
            throw new ResourceHubClientError(
                400,
                'unsupported_upstream_field',
                `当前资源中心服务端尚未支持字段 ${unsupported.join(', ')}，为避免权限或专题设置失效已中止写入`,
                { unsupportedFields: unsupported },
            );
        }
        return out;
    }

    return {
        inspectSchemaCapabilities,

        async listTopics(identity: MarketplaceRuntimeIdentity): Promise<{ supported: boolean; topics: ResourceHubTopicOption[] }> {
            const caps = await inspectSchemaCapabilities(identity);
            if (caps.toolNames.has('list_topics')) {
                try {
                    const data = await callTool(identity, 'list_topics', {}, 8_000);
                    const raw = Array.isArray(data.topics) ? data.topics : [];
                    const topics: ResourceHubTopicOption[] = [];
                    for (const item of raw) {
                        if (item && typeof item === 'object') {
                            const id = String((item as { id?: unknown }).id ?? '').trim();
                            const name = String((item as { name?: unknown }).name ?? '').trim();
                            if (id && name) topics.push({ id, name });
                        }
                    }
                    return { supported: true, topics };
                } catch {
                    // Fall through to static topics
                }
            }
            return {
                supported: caps.supportsTopics,
                topics: cfg.staticTopics.map((t) => ({ ...t })),
            };
        },

        async searchResources(
            identity: MarketplaceRuntimeIdentity,
            query: { query?: string; project?: string; type?: string; limit?: number },
        ): Promise<{ total: number; resources: ResourceHubRemoteRecord[] }> {
            const args: Record<string, unknown> = {};
            if (query.query !== undefined && query.query.trim() !== '') args.query = query.query.trim().slice(0, 180);
            if (query.project) args.project = query.project;
            if (query.type) args.type = query.type;
            if (query.limit) args.limit = Math.max(1, Math.min(50, Math.floor(query.limit)));
            const data = await callTool(identity, 'search_resources', args, 12_000);
            const resources = Array.isArray(data.resources) ? (data.resources as ResourceHubRemoteRecord[]) : [];
            const total = typeof data.total === 'number' ? data.total : resources.length;
            return { total, resources };
        },

        async getResource(
            identity: MarketplaceRuntimeIdentity,
            id: string,
        ): Promise<{ resource: ResourceHubRemoteRecord; filename?: string; sha256?: string; size?: number }> {
            const data = await callTool(identity, 'get_resource', { id }, 12_000);
            const resource = data.resource as ResourceHubRemoteRecord | undefined;
            if (!resource?.id) {
                throw new ResourceHubClientError(404, 'upstream_not_found', '资源不存在或无访问权限');
            }
            return {
                resource,
                ...(typeof data.filename === 'string' ? { filename: data.filename } : {}),
                ...(typeof data.sha256 === 'string' ? { sha256: data.sha256 } : {}),
                ...(typeof data.size === 'number' ? { size: data.size } : {}),
            };
        },

        async createLink(
            identity: MarketplaceRuntimeIdentity,
            input: {
                name: string;
                project: string;
                type: string;
                url: string;
                description?: string;
                owner?: string;
                accountRequired?: '' | '是' | '否';
                lanOnly?: '' | '是' | '否';
                topicId?: string;
                readScope?: string;
                downloadScope?: string;
            },
        ): Promise<{ resource: ResourceHubRemoteRecord }> {
            const caps = await inspectSchemaCapabilities(identity);
            const args: Record<string, unknown> = {
                name: input.name,
                project: input.project,
                type: input.type,
                url: input.url,
                ...(input.description !== undefined ? { description: input.description } : {}),
                ...(input.owner ? { owner: input.owner } : {}),
                ...(input.accountRequired !== undefined ? { accountRequired: input.accountRequired } : {}),
                ...(input.lanOnly !== undefined ? { lanOnly: input.lanOnly } : {}),
                ...applyStrictOptionalFields(caps.supportedCreateFields, {
                    topicId: input.topicId,
                    readScope: input.readScope,
                    downloadScope: input.downloadScope,
                }),
            };
            const data = await callTool(identity, 'create_link', args);
            const resource = data.resource as ResourceHubRemoteRecord | undefined;
            if (!resource?.id) {
                throw new ResourceHubClientError(502, 'upstream_invalid_result', '资源中心未返回新建条目信息');
            }
            return { resource };
        },

        async createHostedHtml(
            identity: MarketplaceRuntimeIdentity,
            input: {
                name: string;
                project: string;
                type: string;
                filename: string;
                htmlBytes: Buffer;
                description?: string;
                owner?: string;
                accountRequired?: '' | '是' | '否';
                lanOnly?: '' | '是' | '否';
                topicId?: string;
                readScope?: string;
                downloadScope?: string;
            },
        ): Promise<{ resource: ResourceHubRemoteRecord; created: boolean; sha256: string; size: number }> {
            const caps = await inspectSchemaCapabilities(identity);
            const expectedSha256 = createHash('sha256').update(input.htmlBytes).digest('hex');
            const args: Record<string, unknown> = {
                name: input.name,
                project: input.project,
                type: input.type,
                filename: input.filename,
                htmlBase64: input.htmlBytes.toString('base64'),
                ...(input.description !== undefined ? { description: input.description } : {}),
                ...(input.owner ? { owner: input.owner } : {}),
                ...(input.accountRequired !== undefined ? { accountRequired: input.accountRequired } : {}),
                ...(input.lanOnly !== undefined ? { lanOnly: input.lanOnly } : {}),
                ...applyStrictOptionalFields(caps.supportedCreateFields, {
                    topicId: input.topicId,
                    readScope: input.readScope,
                    downloadScope: input.downloadScope,
                }),
            };
            const data = await callTool(identity, 'create_hosted_html', args, 45_000);
            const resource = data.resource as ResourceHubRemoteRecord | undefined;
            if (!resource?.id) {
                throw new ResourceHubClientError(502, 'upstream_invalid_result', '资源中心未返回托管条目信息');
            }
            const returnedSha = typeof data.sha256 === 'string' ? data.sha256 : expectedSha256;
            if (returnedSha !== expectedSha256) {
                throw new ResourceHubClientError(409, 'upstream_sha_mismatch', '托管文件校验摘要不一致，请重新核对线上版本');
            }
            return {
                resource,
                created: data.created !== false,
                sha256: returnedSha,
                size: typeof data.size === 'number' ? data.size : input.htmlBytes.length,
            };
        },

        async updateResource(
            identity: MarketplaceRuntimeIdentity,
            input: {
                id: string;
                revision: string;
                changes: {
                    name?: string;
                    project?: string;
                    type?: string;
                    owner?: string;
                    description?: string;
                    url?: string;
                    accountRequired?: '' | '是' | '否';
                    lanOnly?: '' | '是' | '否';
                    topicId?: string;
                    readScope?: string;
                    downloadScope?: string;
                };
            },
        ): Promise<{ resource: ResourceHubRemoteRecord }> {
            const caps = await inspectSchemaCapabilities(identity);
            const cleanChanges: Record<string, unknown> = {
                ...(input.changes.name !== undefined ? { name: input.changes.name } : {}),
                ...(input.changes.project !== undefined ? { project: input.changes.project } : {}),
                ...(input.changes.type !== undefined ? { type: input.changes.type } : {}),
                ...(input.changes.owner !== undefined ? { owner: input.changes.owner } : {}),
                ...(input.changes.description !== undefined ? { description: input.changes.description } : {}),
                ...(input.changes.url !== undefined ? { url: input.changes.url } : {}),
                ...(input.changes.accountRequired !== undefined ? { accountRequired: input.changes.accountRequired } : {}),
                ...(input.changes.lanOnly !== undefined ? { lanOnly: input.changes.lanOnly } : {}),
                ...applyStrictOptionalFields(caps.supportedUpdateChangeFields, {
                    topicId: input.changes.topicId,
                    readScope: input.changes.readScope,
                    downloadScope: input.changes.downloadScope,
                }, { allowEmptyClear: true }),
            };
            const data = await callTool(identity, 'update_resource', {
                id: input.id,
                revision: input.revision,
                changes: cleanChanges,
            });
            const resource = data.resource as ResourceHubRemoteRecord | undefined;
            if (!resource?.id) {
                throw new ResourceHubClientError(502, 'upstream_invalid_result', '资源中心未返回更新后的条目信息');
            }
            return { resource };
        },

        async replaceHostedHtml(
            identity: MarketplaceRuntimeIdentity,
            input: {
                id: string;
                revision: string;
                filename: string;
                htmlBytes: Buffer;
                changes?: {
                    name?: string;
                    project?: string;
                    type?: string;
                    owner?: string;
                    description?: string;
                    accountRequired?: '' | '是' | '否';
                    lanOnly?: '' | '是' | '否';
                    topicId?: string;
                    readScope?: string;
                    downloadScope?: string;
                };
            },
        ): Promise<{ resource: ResourceHubRemoteRecord; revision: string; sha256: string; size: number }> {
            const caps = await inspectSchemaCapabilities(identity);
            const expectedSha256 = createHash('sha256').update(input.htmlBytes).digest('hex');
            const cleanChanges = input.changes
                ? {
                    ...(input.changes.name !== undefined ? { name: input.changes.name } : {}),
                    ...(input.changes.project !== undefined ? { project: input.changes.project } : {}),
                    ...(input.changes.type !== undefined ? { type: input.changes.type } : {}),
                    ...(input.changes.owner !== undefined ? { owner: input.changes.owner } : {}),
                    ...(input.changes.description !== undefined ? { description: input.changes.description } : {}),
                    ...(input.changes.accountRequired !== undefined ? { accountRequired: input.changes.accountRequired } : {}),
                    ...(input.changes.lanOnly !== undefined ? { lanOnly: input.changes.lanOnly } : {}),
                    ...applyStrictOptionalFields(caps.supportedUpdateChangeFields, {
                        topicId: input.changes.topicId,
                        readScope: input.changes.readScope,
                        downloadScope: input.changes.downloadScope,
                    }, { allowEmptyClear: true }),
                }
                : undefined;
            const args: Record<string, unknown> = {
                id: input.id,
                revision: input.revision,
                filename: input.filename,
                htmlBase64: input.htmlBytes.toString('base64'),
                ...(cleanChanges && Object.keys(cleanChanges).length > 0 ? { changes: cleanChanges } : {}),
            };
            const data = await callTool(identity, 'replace_hosted_html', args, 45_000);
            const resource = data.resource as ResourceHubRemoteRecord | undefined;
            if (!resource?.id) {
                throw new ResourceHubClientError(502, 'upstream_invalid_result', '资源中心未返回替换后的条目信息');
            }
            const returnedSha = typeof data.sha256 === 'string' ? data.sha256 : expectedSha256;
            if (returnedSha !== expectedSha256) {
                throw new ResourceHubClientError(409, 'upstream_sha_mismatch', '原位替换后的文件校验摘要不一致');
            }
            const nextRevision = (typeof data.revision === 'string' && data.revision)
                || resource.editRevision
                || '';
            return {
                resource: {
                    ...resource,
                    ...(nextRevision ? { editRevision: nextRevision } : {}),
                },
                revision: nextRevision,
                sha256: returnedSha,
                size: typeof data.size === 'number' ? data.size : input.htmlBytes.length,
            };
        },

        /**
         * Exchanges a short-lived server-to-server signed identity assertion for a single-use
         * opaque browser SSO ticket so no signed token ever appears in browser URLs or history.
         */
        async exchangeSsoLaunchUrl(
            identity: MarketplaceRuntimeIdentity,
            targetUrl: string,
        ): Promise<{ url: string; ssoApplied: boolean }> {
            if (!isSafeResourceHubUrl(targetUrl, cfg)) {
                throw new ResourceHubClientError(400, 'invalid_resource_url', '目标链接不属于已配置的资源中心域名');
            }
            const parsedTarget = new URL(targetUrl);
            const rawNext = `${parsedTarget.pathname}${parsedTarget.search}${parsedTarget.hash}` || '/';
            // Reject protocol-relative paths (`//evil.com`) and backslashes (`/\evil.com`) to prevent upstream open redirects.
            if (!rawNext.startsWith('/') || rawNext.startsWith('//') || rawNext.includes('\\') || /[\r\n\x00]/.test(rawNext)) {
                throw new ResourceHubClientError(400, 'invalid_resource_url', '目标资源路径格式无效');
            }
            const nextPath = rawNext;
            const fallbackUrl = `${cfg.webOrigin}${nextPath}`;

            if (!cfg.ssoExchangePath) {
                return { url: fallbackUrl, ssoApplied: false };
            }
            try {
                const ssoToken = signIdentity(identity, ':sso', 60);
                const exchangeUrl = new URL(cfg.ssoExchangePath, cfg.mcpOrigin);
                const resp = await requestImpl(exchangeUrl, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Accept: 'application/json',
                        'X-Yulor-Identity': ssoToken,
                    },
                    body: JSON.stringify({ next: nextPath }),
                    tlsPinSha256: cfg.tlsPinSha256,
                    timeoutMs: 6_000,
                    maxResponseBytes: 64 * 1024,
                });
                if (resp.status >= 200 && resp.status < 300) {
                    const json = JSON.parse(resp.body.toString('utf8')) as { ticket?: unknown; launchUrl?: unknown };
                    if (typeof json.launchUrl === 'string' && isSafeResourceHubUrl(json.launchUrl, cfg)) {
                        return { url: json.launchUrl, ssoApplied: true };
                    }
                    if (typeof json.ticket === 'string' && /^[A-Za-z0-9_-]{16,160}$/.test(json.ticket) && cfg.ssoLaunchPath) {
                        const launch = new URL(cfg.ssoLaunchPath, cfg.webOrigin);
                        launch.searchParams.set('ticket', json.ticket);
                        launch.searchParams.set('next', nextPath);
                        return { url: launch.href, ssoApplied: true };
                    }
                }
            } catch {
                // Graceful fallback when Resource Hub SSO exchange endpoint is not yet live
            }
            return { url: fallbackUrl, ssoApplied: false };
        },

        resetSchemaCacheForTests(): void {
            cachedSchema = null;
        },
    };
}
