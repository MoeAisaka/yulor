import { createHash } from 'node:crypto';
import type { MarketplaceRuntimeBundle, RuntimeMcpServerSpec } from './types';
import { z } from 'zod';

const businessReads = new Set([
    'run_sql', 'read_schema', 'search_schema', 'read_knowledge_base', 'analyze_result', 'generate_chart',
    'generate_viz_page', 'export_excel', 'query', 'query_data', 'query_dataset', 'query_report', 'query_metrics',
    'get_document', 'read_document', 'search_documents', 'get_doc', 'read_doc', 'get_sheet', 'list_sheets',
    'get_records', 'list_records', 'search_records', 'list_fields', 'get_record', 'get_range', 'read_range',
    'getDocument', 'getDocumentContent', 'listRecords', 'getRecord', 'listFields', 'searchRecords',
]);
const rpc = z.object({
    jsonrpc: z.literal('2.0'), id: z.union([z.string().max(128), z.number()]).optional(),
    method: z.enum(['initialize', 'notifications/initialized', 'tools/list', 'tools/call', 'ping']),
    params: z.record(z.string(), z.unknown()).optional(),
}).strict();
const call = z.object({ name: z.string().max(128), arguments: z.record(z.string(), z.unknown()).optional(),
    _meta: z.record(z.string(), z.unknown()).optional() }).strict();

export function groupBusinessRead(body: unknown): boolean {
    const parsed = rpc.safeParse(body);
    if (!parsed.success) return false;
    if (parsed.data.method !== 'tools/call') return true;
    const tool = call.safeParse(parsed.data.params);
    if (!tool.success || !businessReads.has(tool.data.name)) return false;
    const args = tool.data.arguments ?? {};
    if (tool.data.name === 'run_sql' && typeof args.sql !== 'string') return false;
    // Query tools can take arbitrary aliases. Other tools often accept ordinary
    // prose, so only SQL-bearing fields inherit the SQL checks there.
    const databaseTool = /^(?:run_sql$|query|execute)/i.test(tool.data.name);
    const acceptsQuery = ['export_excel', 'analyze_result'].includes(tool.data.name);
    const writeSql = /;|\/\*|--|\b(?:insert|update|delete|merge|alter|create|replace|drop|truncate|grant|revoke|into|call|load_file|outfile|execute|copy|set|lock|attach|detach|pragma|exec)\b/i;
    let remaining = 1024;
    const safe = (value: unknown, depth: number, scanSql = databaseTool): boolean => {
        if (depth > 12 || --remaining < 0) return false;
        if (typeof value === 'string') return value.length <= 65536 && (!scanSql || !writeSql.test(value));
        if (!value || typeof value !== 'object') return true;
        const fields = Object.keys(value);
        if (fields.length > remaining) return false;
        return fields.every(key => {
            const nested = (value as Record<string, unknown>)[key];
            const field = key.replace(/[-_]/g, '').toLowerCase();
            if (/^(?:accountid|userid|role|impersonate|credentials?|headers?|authorization|command|action|method|url|endpoint|accesstoken|apikey|password|secret)$/.test(field)) return false;
            const sqlField = ['sql', 'statement', 'sqlquery', 'rawsql', 'sqltext', 'sqlstatement', 'querysql'].includes(field);
            if (sqlField
                && (typeof nested !== 'string' || !/^\s*(?:select|with)\b/i.test(nested))) return false;
            const queryField = acceptsQuery && ['q', 'query', 'queries'].includes(field);
            return safe(nested, depth + 1, scanSql || sqlField || field === 'statements' || field === 'sqlstatements' || queryField);
        });
    };
    return safe(args, 0) && safe(tool.data._meta, 0);
}

function combine(base: string, extra: unknown) {
    return createHash('sha256').update(JSON.stringify([base, extra])).digest('hex').slice(0, 16);
}

/** Never merge personal environment, SSH, platform grants, workflows or private pinned contexts. */
export function extendRunBundle(base: MarketplaceRuntimeBundle, member?: MarketplaceRuntimeBundle,
    business?: RuntimeMcpServerSpec[], sourceSessionId?: string | null): MarketplaceRuntimeBundle {
    if (base.quickAskOnly || base.confidentialOnly || (!base.specialistServiceOnly && !base.groupSafeOnly)) return base;
    const caller = !business && !base.groupSafeOnly && base.specialistServiceOnly ? member : undefined;
    if (!caller && !business) return base;
    const servers = business ?? caller!.mcpServers.filter(s =>
        (s.transport === 'http' || s.transport === 'sse' || s.transport === 'sql')
        && !s.allowedPrivateIps?.length && !['lmc', 'happy', 'nowledge-mem', 'yulor-desktop'].includes(s.serverName.toLowerCase()));
    const skills = caller?.skills.filter(s => s.origin !== 'context_offload') ?? [];
    const names = new Set(servers.map(s => s.serverName));
    const slugs = new Set(skills.map(s => s.slug));
    const ids = new Set([...servers, ...skills].map(s => s.itemId));
    if (caller?.builtinRequiredMcps.includes('nowledge-mem')) ids.add('nowledge-mem');
    const mcpServers = [...servers, ...base.mcpServers.filter(s => !names.has(s.serverName) && !ids.has(s.itemId))];
    const allSkills = [...skills, ...base.skills.filter(s => !slugs.has(s.slug) && !ids.has(s.itemId))];
    const activeMcps = [...servers.map(s => ({ id: s.itemId, name: s.name, serverName: s.serverName,
        locked: s.locked, managedByAdmin: !!s.adminManaged })), ...base.summary.activeMcps.filter(s => !names.has(s.serverName) && !ids.has(s.id))];
    const activeSkills = allSkills.map(s => ({ id: s.itemId, name: s.name, slug: s.slug, locked: s.locked }));
    return {
        ...base, mcpServers, skills: allSkills,
        ...(base.specialistServiceOnly ? { specialistInheritedItemIds: [...ids] } : {}),
        ...(caller ? { specialistMemberRun: true as const, ...(sourceSessionId ? { specialistSourceSessionId: sourceSessionId } : {}) } : {}),
        mcpRevision: combine(base.mcpRevision, [caller?.mcpRevision, [...ids]]),
        hotRevision: combine(base.hotRevision, [caller?.hotRevision, activeSkills]),
        summary: { ...base.summary, activeMcps, activeSkills, mcpCount: activeMcps.length, skillCount: activeSkills.length },
    };
}
