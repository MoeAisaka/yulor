import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { createHash } from 'node:crypto';
import type { MarketplaceRuntimeBundle, RuntimeMcpServerSpec } from './types';
import { z } from 'zod';
import { hasGroupReadCatalog, isGroupReadTool } from './groupReadTools';
import { isProbeAddressAllowed } from './probe';

const fsVerb = z.enum(['ls', 'list', 'stat', 'cat', 'read', 'grep', 'search', 'tree', 'find', 'recall', 'capabilities', 'caps']);
const readActions = new Set<string>([...fsVerb.options, 'get', 'query', 'status', 'info', 'preview', 'describe']);
const credentialField = /^(?:accountid|userid|staffid|unionid|operatorid|actorid|spaces?|spaceids?|spacerefs?|spacekey|sharedspaceids|allspaces|agentid|agentprofileid|hostagentid|role|impersonate|credentials?|headers?|authorization|endpoint|token|accesstoken|refreshtoken|apikey|password|secret|cookie|sessionid|constructor|prototype|proto)$/;
const normalizeField = (key: string) => key.replace(/[-_.\s]/g, '').toLowerCase();

function operationKey(key: string, field: string): boolean {
    // Both file_action and action_on_match (including camelCase variants).
    const words = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2');
    return /(?:^|[_.\s-])(?:action|op|operation|mode|method|cmd|command|verb|intent)[_.\s-]/i.test(words)
        || /(?:action|op|operation|mode|method|cmd|command|verb|intent)(?:type|name|key|id|code|value|s|\d+)?$/.test(field);
}
const urlLike = /^(?:[a-z][a-z0-9+.-]*:|[\\/]{2})/i;
// Also inspect links embedded in prose, markdown or JSON-encoded strings.
const embeddedLink = /(?:^|[\s"'(<>=\[{,])((?:[a-z][a-z0-9+.-]*:[\\/]{2}|[\\/]{2}|(?:file|gopher|javascript|data|ftp|http|https):)[^\s"'<>)]*)/gi;
const sqlStart = /^\s*(?:select|with)\b/i;
// Keep the dangerous operations in sync with sqlReadonly/sqlGuard. The
// group relay additionally rejects comments and delimiters, even in literals.
const unsafeSql = /[;#\0]|\/\*|--|:=|\bfor\s+(?:key\s+)?share\b/i;
const sqlDenyWords = new Set([
    'insert', 'update', 'delete', 'merge', 'alter', 'create', 'replace', 'drop', 'truncate', 'grant', 'revoke',
    'into', 'call', 'load', 'load_file', 'outfile', 'dumpfile', 'execute', 'copy', 'set', 'lock', 'attach',
    'detach', 'pragma', 'exec', 'unload', 'export', 'import', 'install', 'prepare', 'do', 'vacuum', 'nextval',
    'setval', 'sleep', 'benchmark', 'sys_exec', 'sys_eval', 'get_lock', 'release_lock', 'xp_cmdshell',
    'upsert', 'rename', 'unlock', 'reset', 'handler', 'deallocate', 'flush', 'kill', 'shutdown', 'purge',
    'repair', 'optimize', 'analyze', 'reindex', 'cluster', 'comment', 'security', 'listen', 'notify',
    'unlisten', 'discard', 'checkpoint', 'begin', 'commit', 'rollback', 'savepoint', 'start', 'xa', 'uninstall',
    'lo_import', 'lo_export', 'lo_get', 'lo_put', 'set_config', 'pg_notify', 'pg_ls_dir', 'pg_stat_file',
    'pg_read_file', 'pg_read_binary_file', 'pg_write_file', 'pg_terminate_backend', 'pg_cancel_backend',
    'pg_reload_conf', 'pg_rotate_logfile', 'pg_sleep', 'pg_sleep_for', 'pg_sleep_until',
    'query_to_xml', 'query_to_xml_and_xmlschema', 'query_to_xmlschema', 'table_to_xml',
    'database_to_xml', 'schema_to_xml', 'cursor_to_xml',
]);

function unsafeStatement(value: string): boolean {
    return unsafeSql.test(value) || (value.toLowerCase().match(/\w+/g) ?? []).some(word =>
        sqlDenyWords.has(word) || /^(?:dblink|pg_(?:try_)?advisory_)/.test(word));
}

function declaresSql(field: string): boolean {
    return field.includes('sql') || field.includes('statement');
}

function publicAddress(address: string): boolean {
    if (!isIP(address) || !isProbeAddressAllowed(address, false)) return false;
    // Reject transition mechanisms, documentation networks and platform endpoints too.
    if (isIP(address) === 6) {
        const [first, second] = address.split(':').map(part => parseInt(part || '0', 16));
        return first >= 0x2000 && first < 0x4000 && first !== 0x2002 && first !== 0x3fff
            && !(first === 0x2001 && (second < 0x200 || second === 0xdb8));
    }
    return !/^(?:192\.0\.2|192\.88\.99|198\.51\.100|203\.0\.113)\./.test(address) && address !== '168.63.129.16';
}

function externalUrl(value: string, hosts: Set<string>): boolean {
    if (value.length > 8192 || /[\s\\\x00-\x1f\x7f]/.test(value)) return false;
    const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
    if (!authority || /[@%]/.test(authority)) return false;
    try {
        const url = new URL(value);
        const raw = authority.toLowerCase();
        // URL canonicalizes integers, hex, octal, shortened IPv4 and empty userinfo.
        // Compare the original authority before trusting its normalized address.
        if (url.username || url.password || url.port || (raw !== url.hostname
            && raw !== url.hostname + (url.protocol === 'https:' ? ':443' : ':80'))) return false;
        for (const [key, param] of url.searchParams) {
            const field = normalizeField(key);
            if (credentialField.test(field) || (operationKey(key, field) && !readActions.has(param))
                || (declaresSql(field) && (!sqlStart.test(param) || unsafeStatement(param)))
                || urlLike.test(param.trim())) return false;
        }
        const host = url.hostname.replace(/^\[|\]$|\.$/g, '');
        if (isIP(host)) return publicAddress(host);
        if (host.length > 253 || !host.includes('.') || host.split('.').some(part => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
            || /(?:^|\.)(?:localhost|localdomain|internal|local|metadata\.goog|home\.arpa|lan|intranet)$/.test(host)
            || /(?:^|\.)metadata(?:\.|$)/.test(host)) return false;
        hosts.add(host);
        return hosts.size <= 8;
    } catch { return false; }
}

const positive = z.number().int().positive();
const database = z.string().min(1).max(128).optional();
const sqlInput = z.string().min(1).max(65536);
const sqlOptions = { database, limit: positive.optional(), timeout_ms: positive.optional() };
const query = z.object({ ...sqlOptions, sql: sqlInput.optional(), query: sqlInput.optional() }).strict()
    .refine(input => (input.sql === undefined) !== (input.query === undefined));
const runSql = z.object({
    ...sqlOptions, sql: sqlInput, question: z.string().optional(), preview_rows: positive.optional(),
    artifact_format: z.enum(['jsonl', 'json', 'csv']).optional(), project: z.string().optional(),
}).strict();
// Xiaoliu and DataWorks share wire names but have different argument contracts.
const region = z.enum(['cn', 'overseas']).optional();
const route = z.enum(['auto', 'mechanical', 'engine']).optional();
const wait_seconds = z.number().int().min(0).max(90).optional();
const resultOptions = { wait_seconds, include_upstream_answer: z.boolean().optional() };
const queryText = z.string().trim().min(1).max(65536);
const xiaoliuSql = z.object({
    sql: sqlInput, schema: database, region, database, max_rows: positive.max(10000).optional(),
    route, purpose: queryText.optional(), ...resultOptions,
}).strict();
const xiaoliuInputs = new Map<string, z.ZodTypeAny>([
    ['inspect_schema', z.object({
        schema: database, table: database, region, keyword: queryText.optional(), limit: positive.max(1000).optional(),
        target: queryText.optional(), database, route, include_sample_values: z.boolean().optional(), wait_seconds,
    }).strict()],
    ['run_readonly_sql', xiaoliuSql],
    ['ask_data', z.object({ question: queryText, context: queryText.optional(), raw_only: z.boolean().optional(), wait_seconds }).strict()],
]);
const memFs = z.object({
    op: fsVerb.optional(), action: fsVerb.optional(), operation: fsVerb.optional(), command: fsVerb.optional(),
    path: z.string().max(4096).refine(path => path.startsWith('/') && !/[\\%\0]/.test(path)
        && !path.split('/').includes('..')).optional(),
    pattern: z.string().optional(), query: z.string().optional(), limit: positive.optional(),
    line: positive.optional(), lines: positive.optional(), offset: z.number().int().nonnegative().optional(),
}).strict().refine(args => [args.action, args.op, args.operation, args.command].filter(Boolean).length === 1);
const sensitiveInputs = new Map<string, z.ZodTypeAny>([
    ['mem_fs', memFs], ['run_sql', runSql], ['dataworks_run_sql', runSql],
    ['sql_query', query], ['sql_explain', query], ['query_sql', query], ['3d66_query_data', query],
    ['run_readonly_sql', query], ['execute_readonly_sql', query], ['estimate_sql_cost', query],
    ['sql_list_tables', z.object({ database, schema: database, pattern: z.string().optional(), limit: positive.optional() }).strict()],
    ['sql_describe_table', z.object({ database, schema: database, table: z.string().min(1) }).strict()],
    ['sql_get_audit_trail', z.object({ database, include_errors: z.boolean().optional(),
        include_explain: z.boolean().optional(), limit: positive.optional() }).strict()],
    ['search_verified_sql', z.object({ database, query: z.string().optional(), keyword: z.string().optional(),
        limit: positive.optional(), project: z.string().optional() }).strict()],
]);
const acceptsSqlQuery = new Set(['export_excel', 'analyze_result', 'generate_chart', 'generate_viz_page']);
// 3d66 result renderers consume inline rows or an artifact URL. Do not let
// unrecognized parameters select an output location or an execution hook.
const resultFields = new Set([
    'rows', 'columns', 'data_url', 'description', 'title', 'question', 'sql', 'query', 'queries', 'q', 'filter',
    'chart_type', 'x_field', 'y_field', 'series_field', 'charts', 'page_title', 'file_name', 'sheet_name',
]);

const metadata = z.record(z.string(), z.unknown());
const emptyCapability = z.object({}).strict();
const protocolVersion = z.string().min(1).max(64);
const clientInfo = z.object({ name: z.string().min(1), version: z.string() });
// The existing bounded walk below validates every nested flag on the original input.
const capability = z.union([z.boolean(), metadata]).optional();
const initialize = z.object({
    protocolVersion,
    capabilities: z.object({
        roots: capability, sampling: capability, experimental: capability, extensions: capability,
        tasks: capability, logging: capability, completions: capability,
        resources: capability, prompts: capability, tools: capability,
        elicitation: z.union([z.boolean(), z.object({ form: capability, url: emptyCapability.optional() }).strict()]).optional(),
    }).strict(),
    clientInfo: clientInfo.passthrough(),
    extensions: metadata.optional(), _meta: metadata.optional(),
}).strict();
const serverDiscover = z.object({
    _meta: z.object({
        'io.modelcontextprotocol/clientCapabilities': z.object({
            elicitation: z.object({ form: emptyCapability.optional(), url: emptyCapability.optional() }).strict().optional(),
            roots: z.object({ listChanged: z.boolean().optional() }).strict().optional(),
        }).strict(),
        'io.modelcontextprotocol/clientInfo': clientInfo.strict(),
        'io.modelcontextprotocol/protocolVersion': protocolVersion,
    }).strict(),
}).strict();
const requestId = z.union([z.string().max(128), z.number()]);
const rootsChanged = z.object({ _meta: metadata.optional() }).strict();
const cancelled = rootsChanged.extend({ requestId, reason: z.string().max(4096).optional() });
const discovery = z.object({ cursor: z.string().optional(), _meta: metadata.optional() }).strict();
const rpc = z.object({
    jsonrpc: z.literal('2.0'), id: requestId.optional(),
    method: z.enum(['initialize', 'notifications/initialized', 'tools/list', 'tools/call', 'ping',
        'notifications/roots/list_changed', 'notifications/cancelled', 'server/discover',
        'resources/list', 'resources/templates/list', 'prompts/list']),
    params: z.record(z.string(), z.unknown()).optional(),
}).strict();
const call = z.object({ name: z.string().max(128), arguments: z.record(z.string(), z.unknown()).optional(),
    _meta: z.record(z.string(), z.unknown()).optional() }).strict();

export function groupBusinessRead(serverName: string, body: unknown, hosts = new Set<string>()): boolean {
    if (!hasGroupReadCatalog(serverName)) return false;
    const parsed = rpc.safeParse(body);
    if (!parsed.success) return false;
    // Only the exact, empty capability marker is exempt from URL validation.
    // Inspect raw fields below as well, including fields discarded by schema parsing.
    const { method, id } = parsed.data;
    const params = (body as { params?: Record<string, unknown> }).params;
    const xiaoliu = serverName === 'xiaoliu-data-query';
    let capabilities: object | undefined;
    let urlMarker: object | undefined;
    if (method === 'initialize') {
        if (!initialize.safeParse(params).success) return false;
        const init = params as z.infer<typeof initialize>;
        capabilities = init.capabilities;
        const elicitation = init.capabilities.elicitation;
        if (typeof elicitation === 'object') urlMarker = elicitation.url;
    } else if (method === 'server/discover') {
        if (id === undefined || !serverDiscover.safeParse(params).success) return false;
        const meta = (params as z.infer<typeof serverDiscover>)._meta;
        const client = meta['io.modelcontextprotocol/clientCapabilities'];
        capabilities = client;
        urlMarker = client.elicitation?.url;
    } else if (method === 'notifications/roots/list_changed') {
        if (id !== undefined || !rootsChanged.safeParse(params ?? {}).success) return false;
    } else if (method === 'notifications/cancelled') {
        if (id !== undefined || !cancelled.safeParse(params).success) return false;
    } else if (method !== 'tools/call' && !discovery.safeParse(params ?? {}).success) return false;
    let sqlQueries = false;
    if (method === 'tools/call') {
        const tool = call.safeParse(parsed.data.params);
        if (!tool.success || !isGroupReadTool(serverName, tool.data.name)) return false;
        const schema = (xiaoliu ? xiaoliuInputs : sensitiveInputs).get(tool.data.name);
        const args = tool.data.arguments ?? {};
        if (xiaoliu && !schema) return false;
        if (schema && !schema.safeParse(args).success) return false;
        const renderer = acceptsSqlQuery.has(tool.data.name);
        if (renderer) {
            if (Object.keys(args).some(key => !resultFields.has(key))) return false;
            if (args.file_name !== undefined && (typeof args.file_name !== 'string'
                || tool.data.name !== 'export_excel' || !/^[^\\/\x00-\x1f]+\.xlsx$/i.test(args.file_name))) return false;
        }
        sqlQueries = schema === query || schema === runSql || schema === xiaoliuSql || renderer;
    }

    let remaining = 1024;
    let urlBudget = 32;
    const checkUrl = (url: string) => serverName !== 'nowledge-mem' && --urlBudget >= 0 && externalUrl(url, hosts);
    const safe = (value: unknown, depth: number, key = '', inCapabilities = false): boolean => {
        if (depth > 12 || --remaining < 0 || key.length > 1024) return false;
        const field = normalizeField(key);
        if (inCapabilities && typeof value !== 'boolean' && (!value || typeof value !== 'object' || Array.isArray(value))) return false;
        if (xiaoliu && (field === 'unmask' || field === 'unmaskpa')) return false;
        if (credentialField.test(field)) return false;
        if (operationKey(key, field)) return typeof value === 'string' && readActions.has(value);
        if (field.endsWith('urls') && (!Array.isArray(value) || value.length > 8)) return false;
        if (field.endsWith('url') && typeof value !== 'string') return urlMarker !== undefined && value === urlMarker;
        const sqlField = declaresSql(field)
            || (sqlQueries && ['q', 'query', 'queries'].includes(field));
        if (sqlField && typeof value !== 'string' && !(Array.isArray(value) && /(?:statements|queries|sqls)$/.test(field))) return false;
        if (typeof value === 'string') {
            if (value.length > 65536) return false;
            if (sqlField && !sqlStart.test(value)) return false;
            if ((sqlField || sqlStart.test(value)) && unsafeStatement(value)) return false;
            const prefix = value.replace(/[\t\r\n]/g, '').replace(/^[\x00-\x20]+/, '').trimStart();
            if (field.endsWith('url') || urlLike.test(prefix)) return checkUrl(value);
            for (const match of value.matchAll(embeddedLink)) {
                if (!checkUrl(match[1])) return false;
            }
            return true;
        }
        if (Array.isArray(value)) {
            const child = field.endsWith('urls') ? 'url' : sqlField ? 'sql' : '';
            return value.length <= remaining && value.every(v => safe(v, depth + 1, child));
        }
        if (!value || typeof value !== 'object') return true;
        const fields = Object.keys(value);
        return fields.length <= remaining && fields.every(key =>
            safe((value as Record<string, unknown>)[key], depth + 1, key, inCapabilities || value === capabilities));
    };
    // Inspect the actual forwarded object, including metadata on non-call RPCs.
    return safe(id, 0) && safe(params, 0);
}

// Validate every answer before relay. The external MCP remains responsible
// for enforcing its own connection and redirect policy when fetching a link.
export async function allowsGroupBusinessRead(serverName: string, body: unknown,
    resolve: (host: string) => Promise<{ address: string }[]> = host => lookup(host, { all: true })): Promise<boolean> {
    const hosts = new Set<string>();
    if (!groupBusinessRead(serverName, body, hosts)) return false;
    if (!hosts.size) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            Promise.all([...hosts].map(async host => {
                const records = await resolve(host);
                return records.length > 0 && records.every(r => publicAddress(r.address));
            })).then(results => results.every(Boolean)),
            new Promise<boolean>(done => { timer = setTimeout(() => done(false), 2000); }),
        ]);
    } catch { return false; }
    finally { clearTimeout(timer); }
}

function combine(base: string, extra: unknown) {
    return createHash('sha256').update(JSON.stringify([base, extra])).digest('hex').slice(0, 16);
}

/** Never merge personal environment, SSH, platform grants, workflows or private pinned contexts. */
export function extendRunBundle(base: MarketplaceRuntimeBundle, member?: MarketplaceRuntimeBundle,
    business?: RuntimeMcpServerSpec[], sourceSessionId?: string | null,
    reservedBusiness?: readonly RuntimeMcpServerSpec[]): MarketplaceRuntimeBundle {
    if (base.quickAskOnly || base.confidentialOnly || (!base.specialistServiceOnly && !base.groupSafeOnly)) return base;
    const caller = !business && !base.groupSafeOnly && base.specialistServiceOnly ? member : undefined;
    if (!caller && !business) return base;
    const servers = business ?? caller!.mcpServers.filter(s =>
        (s.transport === 'http' || s.transport === 'sse' || s.transport === 'sql')
        && !s.allowedPrivateIps?.length && !['lmc', 'happy', 'nowledge-mem', 'yulor-desktop'].includes(s.serverName.toLowerCase()));
    const skills = caller?.skills.filter(s => s.origin !== 'context_offload') ?? [];
    const reservedNames = new Set([...servers, ...(reservedBusiness ?? [])].map(s => s.serverName));
    const slugs = new Set(skills.map(s => s.slug));
    const ids = new Set([...servers, ...skills].map(s => s.itemId));
    if (caller?.builtinRequiredMcps.includes('nowledge-mem')) ids.add('nowledge-mem');
    const reservedIds = new Set([...ids, ...(reservedBusiness ?? []).map(s => s.itemId)]);
    const replaceWithBusiness = Boolean(business && base.groupSafeOnly);
    const keepBaseServer = (s: RuntimeMcpServerSpec) => !reservedNames.has(s.serverName)
        && !reservedIds.has(s.itemId) && !(business && s.serverRelay);
    const keptBaseServers = replaceWithBusiness ? [] : base.mcpServers.filter(keepBaseServer);
    const droppedBaseIds = new Set(replaceWithBusiness ? []
        : base.mcpServers.filter(s => !keepBaseServer(s)).map(s => s.itemId));
    const mcpServers = replaceWithBusiness ? business! : [...servers, ...keptBaseServers];
    const allSkills = [...skills, ...base.skills.filter(s => !slugs.has(s.slug) && !ids.has(s.itemId))];
    const activeMcps = [...servers.map(s => ({ id: s.itemId, name: s.name, serverName: s.serverName,
        locked: s.locked, managedByAdmin: !!s.adminManaged })), ...base.summary.activeMcps.filter(s =>
        replaceWithBusiness ? s.id === 'lmc'
            : !reservedNames.has(s.serverName) && !reservedIds.has(s.id) && !droppedBaseIds.has(s.id))];
    const activeSkills = allSkills.map(s => ({ id: s.itemId, name: s.name, slug: s.slug, locked: s.locked }));
    const catalogDigest = replaceWithBusiness
        ? base.catalogDigest.filter(item => item.kind !== 'mcp' || item.id === 'lmc')
        : droppedBaseIds.size > 0
            ? base.catalogDigest.filter(item => item.kind !== 'mcp' || !droppedBaseIds.has(item.id))
            : base.catalogDigest;
    return {
        ...base, mcpServers, skills: allSkills, catalogDigest,
        ...(replaceWithBusiness ? {
            builtinRequiredMcps: base.builtinRequiredMcps.filter(id => id === 'lmc'),
        } : {}),
        ...(base.specialistServiceOnly ? { specialistInheritedItemIds: [...ids] } : {}),
        ...(caller ? { specialistMemberRun: true as const, ...(sourceSessionId ? { specialistSourceSessionId: sourceSessionId } : {}) } : {}),
        mcpRevision: combine(base.mcpRevision, business
            ? [business.map(s => [s.itemId, s.serverName]), [...droppedBaseIds].sort()]
            : [caller?.mcpRevision, [...ids]]),
        hotRevision: combine(base.hotRevision, [caller?.hotRevision, activeSkills]),
        summary: { ...base.summary, activeMcps, activeSkills, mcpCount: activeMcps.length, skillCount: activeSkills.length },
    };
}
