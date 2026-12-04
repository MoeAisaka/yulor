import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { BUILTIN_MARKETPLACE_BY_ID, BUILTIN_MARKETPLACE_CATALOG } from './catalog';
import { openMarketplaceSecret, sealMarketplaceSecret } from './crypto';
import {
    MarketplaceError,
    SAFE_ACCOUNT_ID_RE,
    SAFE_FIELD_KEY_RE,
    SAFE_ITEM_ID_RE,
    SAFE_SLUG_RE,
    type BuiltinCatalogItem,
    type CustomItemInput,
    type CustomItemPatch,
    type FieldConfigurationStatus,
    type LocalCapabilitySource,
    type LocalInventoryReport,
    type MarketplaceKind,
    type MarketplaceRuntimeBundle,
    type MarketplaceViewResponse,
    type McpSpec,
    type ResolvedMarketplaceItemView,
    type RuntimeContextSpec,
    type RuntimeMcpServerSpec,
    type RuntimeSkillSpec,
    type RuntimeWorkflowSpec,
    type StoredAccountMarketplaceState,
    type StoredLocalInventory,
    type StoredMarketplaceFile,
    type StoredPersonalCustomItem,
    type StoredSubscription,
    type SubscriptionPatch,
} from './types';

function storePath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-marketplace.json');
}

function emptyAccountState(): StoredAccountMarketplaceState {
    return {
        subscriptions: {},
        customItems: {},
        localInventories: {},
    };
}

function emptyFile(): StoredMarketplaceFile {
    return {
        schemaVersion: 1,
        revision: 1,
        accounts: {},
    };
}

function readState(): StoredMarketplaceFile {
    const filePath = storePath();
    if (!existsSync(filePath)) return emptyFile();
    try {
        const raw = JSON.parse(readFileSync(filePath, 'utf8'));
        if (!raw || typeof raw !== 'object') return emptyFile();
        const accounts: Record<string, StoredAccountMarketplaceState> = {};
        if (raw.accounts && typeof raw.accounts === 'object' && !Array.isArray(raw.accounts)) {
            for (const [acctId, acctRaw] of Object.entries(raw.accounts as Record<string, any>)) {
                if (!SAFE_ACCOUNT_ID_RE.test(acctId) || !acctRaw || typeof acctRaw !== 'object') continue;
                accounts[acctId] = {
                    subscriptions: acctRaw.subscriptions && typeof acctRaw.subscriptions === 'object' ? acctRaw.subscriptions : {},
                    customItems: acctRaw.customItems && typeof acctRaw.customItems === 'object' ? acctRaw.customItems : {},
                    localInventories: acctRaw.localInventories && typeof acctRaw.localInventories === 'object' ? acctRaw.localInventories : {},
                };
            }
        }
        return {
            schemaVersion: 1,
            revision: typeof raw.revision === 'number' && Number.isFinite(raw.revision) ? raw.revision : 1,
            accounts,
        };
    } catch {
        return emptyFile();
    }
}

function writeState(state: StoredMarketplaceFile): void {
    const filePath = storePath();
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, filePath);
    } finally {
        if (existsSync(tmp)) {
            try {
                unlinkSync(tmp);
            } catch {
                // Best-effort temp cleanup.
            }
        }
    }
}

function ensureAccount(state: StoredMarketplaceFile, accountId: string): StoredAccountMarketplaceState {
    if (!SAFE_ACCOUNT_ID_RE.test(accountId)) {
        throw new MarketplaceError(400, 'invalid_account_id', '账号标识无效');
    }
    if (!state.accounts[accountId]) {
        state.accounts[accountId] = emptyAccountState();
    }
    return state.accounts[accountId];
}

function aadFor(accountId: string, scope: string, key: string): string {
    return `${accountId}:${scope}:${key}`;
}

function slugifyId(prefix: string, name: string): string {
    const base = name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32);
    const suffix = randomUUID().slice(0, 8);
    const candidate = `${prefix}-${base || 'item'}-${suffix}`;
    return candidate.slice(0, 64);
}

function validateItemPayload(input: {
    kind: MarketplaceKind;
    mcp?: McpSpec;
    skill?: CustomItemInput['skill'];
    workflow?: CustomItemInput['workflow'];
    context?: CustomItemInput['context'];
}): void {
    if (input.kind === 'mcp') {
        if (!input.mcp) throw new MarketplaceError(400, 'invalid_input', 'MCP 项目必须提供 mcp 配置');
        if (input.mcp.serverName === 'lmc') {
            throw new MarketplaceError(400, 'reserved_server_name', '不能覆盖系统保留 MCP 名称 lmc');
        }
        if (input.mcp.transport === 'builtin') {
            throw new MarketplaceError(400, 'invalid_transport', '自定义 MCP 不支持 builtin 传输模式');
        }
        if (input.mcp.transport === 'http' || input.mcp.transport === 'sse') {
            const hasUrlField = input.mcp.fields.some((f) => f.target === 'url');
            if (!input.mcp.url?.trim() && !hasUrlField) {
                throw new MarketplaceError(400, 'invalid_input', '远程 HTTP/SSE MCP 必须填写服务地址或定义 URL 配置项');
            }
            if (input.mcp.url?.trim()) {
                try {
                    const parsed = new URL(input.mcp.url.trim());
                    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                        throw new Error('protocol');
                    }
                } catch {
                    throw new MarketplaceError(400, 'invalid_url', '远程 MCP 地址必须是合法的 http:// 或 https:// URL');
                }
            }
        }
        if (input.mcp.transport === 'stdio' && !input.mcp.command?.trim()) {
            throw new MarketplaceError(400, 'invalid_input', '本地 Stdio MCP 必须填写启动命令 (command)');
        }
    } else if (input.kind === 'skill') {
        if (!input.skill?.content.trim()) {
            throw new MarketplaceError(400, 'invalid_input', 'Skill 必须提供有效的 SKILL.md 指令内容');
        }
    } else if (input.kind === 'workflow') {
        if (!input.workflow?.content.trim()) {
            throw new MarketplaceError(400, 'invalid_input', 'Workflow 必须提供有效的步骤模板内容');
        }
    } else if (input.kind === 'context') {
        if (!input.context?.content.trim()) {
            throw new MarketplaceError(400, 'invalid_input', '固定上下文必须提供有效的规范或上下文内容');
        }
    }
}

function sanitizeMcpSpecForView(spec: McpSpec): McpSpec {
    // Strip any inline header/env secret values from client views; non-secret defaults & field specs remain.
    const cleanHeaders = spec.headers
        ? Object.fromEntries(Object.keys(spec.headers).map((k) => [k, '']))
        : undefined;
    const cleanEnv = spec.env
        ? Object.fromEntries(Object.keys(spec.env).map((k) => [k, '']))
        : undefined;
    const urlIsSecret = spec.fields.some((f) => f.target === 'url' && f.secret);
    return {
        ...spec,
        url: urlIsSecret ? undefined : spec.url,
        ...(cleanHeaders ? { headers: cleanHeaders } : {}),
        ...(cleanEnv ? { env: cleanEnv } : {}),
    };
}

interface UnifiedCatalogEntry {
    id: string;
    kind: MarketplaceKind;
    scope: 'builtin' | 'personal';
    name: string;
    nameEn: string;
    description: string;
    descriptionEn: string;
    category: BuiltinCatalogItem['category'];
    icon: string;
    docsUrl?: string;
    defaultEnabled: boolean;
    coreLocked: boolean;
    mcp?: McpSpec;
    skill?: BuiltinCatalogItem['skill'];
    workflow?: BuiltinCatalogItem['workflow'];
    context?: BuiltinCatalogItem['context'];
    sealedSecretFields?: Record<string, string>;
    personalEnabled?: boolean;
    updatedAt: number | null;
}

function collectCatalogEntriesForAccount(
    state: StoredMarketplaceFile,
    accountId: string,
): UnifiedCatalogEntry[] {
    const acct = state.accounts[accountId];
    const entries: UnifiedCatalogEntry[] = [];

    for (const builtin of BUILTIN_MARKETPLACE_CATALOG) {
        entries.push({
            id: builtin.id,
            kind: builtin.kind,
            scope: 'builtin',
            name: builtin.name,
            nameEn: builtin.nameEn,
            description: builtin.description,
            descriptionEn: builtin.descriptionEn,
            category: builtin.category,
            icon: builtin.icon,
            docsUrl: builtin.docsUrl,
            defaultEnabled: builtin.defaultEnabled,
            coreLocked: Boolean(builtin.coreLocked),
            mcp: builtin.mcp,
            skill: builtin.skill,
            workflow: builtin.workflow,
            context: builtin.context,
            updatedAt: null,
        });
    }

    if (acct) {
        for (const personal of Object.values(acct.customItems)) {
            entries.push({
                id: personal.id,
                kind: personal.kind,
                scope: 'personal',
                name: personal.name,
                nameEn: personal.nameEn || personal.name,
                description: personal.description,
                descriptionEn: personal.descriptionEn || personal.description,
                category: personal.category,
                icon: personal.icon || (personal.kind === 'mcp' ? 'extension-puzzle-outline' : personal.kind === 'skill' ? 'school-outline' : personal.kind === 'context' ? 'document-text-outline' : 'git-network-outline'),
                docsUrl: personal.docsUrl,
                defaultEnabled: personal.enabled,
                coreLocked: false,
                mcp: personal.mcp,
                skill: personal.skill,
                workflow: personal.workflow,
                context: personal.context,
                sealedSecretFields: personal.sealedSecretFields,
                personalEnabled: personal.enabled,
                updatedAt: personal.updatedAt,
            });
        }
    }

    return entries;
}

function resolveFieldsStatus(
    entry: UnifiedCatalogEntry,
    sub: StoredSubscription | undefined,
): {
    fields: FieldConfigurationStatus[];
    missingRequiredFields: string[];
    configured: boolean;
} {
    const specs = entry.mcp?.fields ?? [];
    const fields: FieldConfigurationStatus[] = [];
    const missingRequiredFields: string[] = [];

    for (const spec of specs) {
        const hasPersonalSecret = Boolean(sub?.sealedSecrets?.[spec.key] || entry.sealedSecretFields?.[spec.key]);
        const hasPersonalConfig = typeof sub?.config?.[spec.key] === 'string' && sub.config[spec.key].trim().length > 0;
        const hasDefault = typeof spec.defaultValue === 'string' && spec.defaultValue.trim().length > 0;

        let source: FieldConfigurationStatus['source'] = 'none';
        let configured = false;
        let value: string | undefined;

        if (spec.secret) {
            if (hasPersonalSecret) {
                source = 'personal';
                configured = true;
            }
            // NEVER populate `value` when `spec.secret` is true!
        } else {
            if (hasPersonalConfig) {
                source = 'personal';
                configured = true;
                value = sub!.config[spec.key];
            } else if (hasDefault) {
                source = 'default';
                configured = true;
                value = spec.defaultValue;
            }
        }

        if (spec.required && !configured) {
            missingRequiredFields.push(spec.key);
        }
        fields.push({ key: spec.key, configured, source, ...(value !== undefined ? { value } : {}) });
    }

    return {
        fields,
        missingRequiredFields,
        configured: missingRequiredFields.length === 0,
    };
}

const MAX_RUNTIME_CONTEXTS_TOTAL_CHARS = 64 * 1024;
const CJK_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/g;

/**
 * Estimates BPE token footprint for a Markdown pinned-context snippet (handles mixed CJK & Latin text).
 */
export function estimateContextTokens(content: string | null | undefined): number {
    const trimmed = (content ?? '').trim();
    if (!trimmed) return 0;
    const cjkMatches = trimmed.match(CJK_CHAR_RE);
    const cjkCount = cjkMatches ? cjkMatches.length : 0;
    const otherCount = Math.max(0, trimmed.length - cjkCount);
    return Math.max(1, Math.ceil(cjkCount * 1.35 + otherCount / 3.8));
}

function buildResolvedItemView(
    entry: UnifiedCatalogEntry,
    sub: StoredSubscription | undefined,
): ResolvedMarketplaceItemView {
    const locked = entry.coreLocked;
    const lockReason: ResolvedMarketplaceItemView['lockReason'] = entry.coreLocked ? 'core' : null;

    let enabled: boolean;
    if (entry.coreLocked) {
        enabled = true;
    } else if (entry.scope === 'personal') {
        enabled = entry.personalEnabled !== false;
    } else if (sub !== undefined) {
        enabled = sub.enabled;
    } else {
        enabled = entry.defaultEnabled;
    }

    const fieldState = resolveFieldsStatus(entry, sub);

    return {
        id: entry.id,
        kind: entry.kind,
        scope: entry.scope,
        name: entry.name,
        nameEn: entry.nameEn,
        description: entry.description,
        descriptionEn: entry.descriptionEn,
        category: entry.category,
        icon: entry.icon,
        docsUrl: entry.docsUrl,
        coreLocked: entry.coreLocked,
        enabled,
        locked,
        lockReason,
        configured: fieldState.configured,
        missingRequiredFields: fieldState.missingRequiredFields,
        fields: fieldState.fields,
        mcp: entry.mcp ? sanitizeMcpSpecForView(entry.mcp) : undefined,
        skill: entry.skill,
        workflow: entry.workflow,
        context: entry.context,
        ...(entry.kind === 'context' && entry.context ? { estimatedTokens: estimateContextTokens(entry.context.content) } : {}),
        updatedAt: sub?.updatedAt ?? entry.updatedAt,
    };
}

function resolveRuntimeMcpServer(
    accountId: string,
    entry: UnifiedCatalogEntry,
    sub: StoredSubscription | undefined,
): RuntimeMcpServerSpec | null {
    const spec = entry.mcp;
    if (!spec || spec.transport === 'builtin') return null;

    let blindProxy = false;
    const isLocked = entry.coreLocked;

    const fieldValues: Record<string, string> = {};
    for (const field of spec.fields) {
        let rawVal: string | undefined;
        if (field.secret) {
            if (sub?.sealedSecrets?.[field.key]) {
                try {
                    rawVal = openMarketplaceSecret(
                        sub.sealedSecrets[field.key],
                        aadFor(accountId, `sub-item:${entry.id}`, field.key),
                    );
                } catch {
                    rawVal = undefined;
                }
            } else if (entry.sealedSecretFields?.[field.key]) {
                try {
                    rawVal = openMarketplaceSecret(
                        entry.sealedSecretFields[field.key],
                        aadFor(accountId, `custom-item:${entry.id}`, field.key),
                    );
                } catch {
                    rawVal = undefined;
                }
            }
        } else {
            if (typeof sub?.config?.[field.key] === 'string' && sub.config[field.key].trim().length > 0) {
                rawVal = sub.config[field.key].trim();
            } else if (typeof field.defaultValue === 'string' && field.defaultValue.trim().length > 0) {
                rawVal = field.defaultValue.trim();
            }
        }

        if (rawVal === undefined || rawVal.length === 0) {
            if (field.required) return null; // Missing required configuration — skip injecting broken MCP.
            continue;
        }
        if (field.secret) {
            blindProxy = true;
        }
        fieldValues[field.key] = rawVal;
    }

    if (spec.transport === 'http' || spec.transport === 'sse') {
        let resolvedUrl = spec.url ?? '';
        const headers: Record<string, string> = {};
        if (spec.headers) {
            for (const [hk, hv] of Object.entries(spec.headers)) {
                if (hv) headers[hk] = hv;
            }
        }
        // Apply sealed custom headers if present (key format: header:<HeaderName>)
        if (entry.sealedSecretFields) {
            for (const [sk, sealed] of Object.entries(entry.sealedSecretFields)) {
                if (!sk.startsWith('header:')) continue;
                const headerName = sk.slice('header:'.length);
                if (!headerName) continue;
                try {
                    headers[headerName] = openMarketplaceSecret(sealed, aadFor(accountId, `custom-item:${entry.id}`, sk));
                    blindProxy = true;
                } catch {
                    // ignore
                }
            }
        }
        for (const field of spec.fields) {
            const val = fieldValues[field.key];
            if (!val) continue;
            if (field.target === 'url') {
                resolvedUrl = val;
            } else if (field.target === 'header' && field.targetName) {
                const prefixed = field.valuePrefix && !val.startsWith(field.valuePrefix)
                    ? `${field.valuePrefix}${val}`
                    : val;
                headers[field.targetName] = prefixed;
            }
        }
        resolvedUrl = resolvedUrl.trim();
        try {
            const parsed = new URL(resolvedUrl);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
        } catch {
            return null;
        }

        return {
            itemId: entry.id,
            name: entry.name,
            serverName: spec.serverName,
            transport: spec.transport,
            locked: isLocked,
            blindProxy: blindProxy || Object.keys(headers).length > 0,
            url: resolvedUrl,
            ...(Object.keys(headers).length > 0 ? { headers } : {}),
        };
    }

    // Stdio transport
    let command = spec.command?.trim() ?? '';
    const args = [...(spec.args ?? [])];
    const env: Record<string, string> = {};
    if (spec.env) {
        for (const [ek, ev] of Object.entries(spec.env)) {
            if (ev) env[ek] = ev;
        }
    }
    if (entry.sealedSecretFields) {
        for (const [sk, sealed] of Object.entries(entry.sealedSecretFields)) {
            if (!sk.startsWith('env:')) continue;
            const envName = sk.slice('env:'.length);
            if (!envName) continue;
            try {
                env[envName] = openMarketplaceSecret(sealed, aadFor(accountId, `custom-item:${entry.id}`, sk));
            } catch {
                // ignore
            }
        }
    }
    for (const field of spec.fields) {
        const val = fieldValues[field.key];
        if (!val) continue;
        if (field.target === 'command') {
            command = val;
        } else if (field.target === 'env') {
            const envKey = field.targetName || field.key;
            const prefixed = field.valuePrefix && !val.startsWith(field.valuePrefix)
                ? `${field.valuePrefix}${val}`
                : val;
            env[envKey] = prefixed;
        }
    }
    const resolvedArgs = args.map((arg) =>
        arg.replace(/\{\{([A-Za-z][A-Za-z0-9_-]*)\}\}/g, (_m, fk: string) => fieldValues[fk] ?? ''),
    );
    if (!command) return null;
    return {
        itemId: entry.id,
        name: entry.name,
        serverName: spec.serverName,
        transport: 'stdio',
        locked: isLocked,
        blindProxy: false,
        command,
        args: resolvedArgs,
        ...(Object.keys(env).length > 0 ? { env } : {}),
        ...(spec.cwd ? { cwd: spec.cwd } : {}),
    };
}

const SKILL_LOCAL_ALIASES: Record<string, readonly string[]> = {
    'memory-continuity': ['memory-continuity', 'nowledge-memory'],
    'verification-discipline': ['verification-discipline', 'verification-before-completion'],
    'ui-ux-design': ['ui-ux-design', 'ui-ux-pro-max'],
    'code-review': ['code-review', 'requesting-code-review'],
};

function sanitizeLocalIdSegment(raw: string): string {
    const cleaned = raw.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
    return cleaned || 'item';
}

interface AggregatedLocalMcp {
    serverName: string;
    transport: 'http' | 'sse' | 'stdio' | 'unknown';
    sources: Set<LocalCapabilitySource>;
    machines: Set<string>;
    updatedAt: number;
}

interface AggregatedLocalSkill {
    slug: string;
    name?: string;
    description?: string;
    sources: Set<LocalCapabilitySource>;
    machines: Set<string>;
    updatedAt: number;
}

interface AggregatedLocalWorkflow {
    slug: string;
    slashCommand: string;
    name?: string;
    description?: string;
    sources: Set<LocalCapabilitySource>;
    machines: Set<string>;
    updatedAt: number;
}

function aggregateAccountLocalInventories(inventories: Record<string, StoredLocalInventory> | undefined) {
    const mcps = new Map<string, AggregatedLocalMcp>();
    const skills = new Map<string, AggregatedLocalSkill>();
    const workflows = new Map<string, AggregatedLocalWorkflow>();
    if (!inventories) return { mcps, skills, workflows };

    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    for (const inv of Object.values(inventories)) {
        if (!inv || typeof inv !== 'object') continue;
        if (typeof inv.updatedAt === 'number' && inv.updatedAt < cutoff) continue;
        const machineLabel = inv.machineName?.trim() || inv.machineId;

        for (const m of inv.mcps ?? []) {
            const norm = m.serverName.trim().toLowerCase();
            if (!norm) continue;
            const prev = mcps.get(norm);
            if (!prev) {
                mcps.set(norm, {
                    serverName: m.serverName.trim(),
                    transport: m.transport ?? 'unknown',
                    sources: new Set(m.sources ?? []),
                    machines: new Set([machineLabel]),
                    updatedAt: inv.updatedAt,
                });
            } else {
                if (prev.transport === 'unknown' && m.transport && m.transport !== 'unknown') prev.transport = m.transport;
                for (const s of m.sources ?? []) prev.sources.add(s);
                prev.machines.add(machineLabel);
                prev.updatedAt = Math.max(prev.updatedAt, inv.updatedAt);
            }
        }

        for (const sk of inv.skills ?? []) {
            const norm = sk.slug.trim().toLowerCase();
            if (!norm) continue;
            const prev = skills.get(norm);
            if (!prev) {
                skills.set(norm, {
                    slug: sk.slug.trim(),
                    name: sk.name?.trim() || undefined,
                    description: sk.description?.trim() || undefined,
                    sources: new Set(sk.sources ?? []),
                    machines: new Set([machineLabel]),
                    updatedAt: inv.updatedAt,
                });
            } else {
                if (!prev.name && sk.name?.trim()) prev.name = sk.name.trim();
                if (!prev.description && sk.description?.trim()) prev.description = sk.description.trim();
                for (const s of sk.sources ?? []) prev.sources.add(s);
                prev.machines.add(machineLabel);
                prev.updatedAt = Math.max(prev.updatedAt, inv.updatedAt);
            }
        }

        for (const wf of inv.workflows ?? []) {
            const norm = (wf.slashCommand || wf.slug).trim().toLowerCase();
            if (!norm) continue;
            const prev = workflows.get(norm);
            if (!prev) {
                workflows.set(norm, {
                    slug: wf.slug.trim(),
                    slashCommand: wf.slashCommand.trim(),
                    name: wf.name?.trim() || undefined,
                    description: wf.description?.trim() || undefined,
                    sources: new Set(wf.sources ?? []),
                    machines: new Set([machineLabel]),
                    updatedAt: inv.updatedAt,
                });
            } else {
                if (!prev.name && wf.name?.trim()) prev.name = wf.name.trim();
                if (!prev.description && wf.description?.trim()) prev.description = wf.description.trim();
                for (const s of wf.sources ?? []) prev.sources.add(s);
                prev.machines.add(machineLabel);
                prev.updatedAt = Math.max(prev.updatedAt, inv.updatedAt);
            }
        }
    }

    return { mcps, skills, workflows };
}

export const marketplaceStore = {
    reportLocalInventory(accountId: string, report: LocalInventoryReport) {
        const state = readState();
        const acct = ensureAccount(state, accountId);
        if (!acct.localInventories) acct.localInventories = {};

        const now = Date.now();
        const machineName = report.machineName?.trim() || report.machineId;
        // Strip bulk markdown content when storing personal per-machine display inventory.
        acct.localInventories[report.machineId] = {
            machineId: report.machineId,
            machineName,
            updatedAt: now,
            mcps: report.mcps.map(({ serverName, transport, sources }) => ({ serverName, transport, sources })),
            skills: report.skills.map(({ content: _c, ...rest }) => rest),
            workflows: report.workflows.map(({ content: _c, ...rest }) => rest),
        };

        // Bound to at most 16 machines per account (prune oldest).
        const keys = Object.keys(acct.localInventories);
        if (keys.length > 16) {
            keys
                .sort((a, b) => (acct.localInventories![a]?.updatedAt ?? 0) - (acct.localInventories![b]?.updatedAt ?? 0))
                .slice(0, keys.length - 16)
                .forEach((k) => { delete acct.localInventories![k]; });
        }

        writeState(state);
        return {
            revision: state.revision,
            machineId: report.machineId,
            counts: {
                mcps: report.mcps.length,
                skills: report.skills.length,
                workflows: report.workflows.length,
            },
        };
    },

    getView(accountId: string): MarketplaceViewResponse {
        const state = readState();
        const acct = state.accounts[accountId];
        const entries = collectCatalogEntriesForAccount(state, accountId);
        const localAgg = aggregateAccountLocalInventories(acct?.localInventories);
        const matchedLocalMcps = new Set<string>();
        const matchedLocalSkills = new Set<string>();
        const matchedLocalWfs = new Set<string>();

        const items: ResolvedMarketplaceItemView[] = entries.map((entry) => {
            const sub = acct?.subscriptions[entry.id];
            const view = buildResolvedItemView(entry, sub);

            if (entry.kind === 'mcp' && entry.mcp?.serverName) {
                const key = entry.mcp.serverName.toLowerCase();
                const nameKey = entry.name.toLowerCase();
                const hit = localAgg.mcps.get(key) ?? localAgg.mcps.get(nameKey);
                if (hit) {
                    matchedLocalMcps.add(key);
                    matchedLocalMcps.add(nameKey);
                    view.installedLocally = true;
                    view.localSources = [...hit.sources];
                    view.localMachines = [...hit.machines];
                    if (sub?.enabled !== false) {
                        view.enabled = true;
                        view.configured = true;
                        view.missingRequiredFields = [];
                    }
                    view.updatedAt = Math.max(view.updatedAt ?? 0, hit.updatedAt);
                }
            } else if (entry.kind === 'skill' && entry.skill?.slug) {
                const baseSlug = entry.skill.slug.toLowerCase();
                const candidates = SKILL_LOCAL_ALIASES[baseSlug] ?? [baseSlug];
                const mergedSources = new Set<LocalCapabilitySource>();
                const mergedMachines = new Set<string>();
                let hitAt = 0;
                for (const cand of candidates) {
                    const hit = localAgg.skills.get(cand);
                    if (hit) {
                        matchedLocalSkills.add(cand);
                        for (const s of hit.sources) mergedSources.add(s);
                        for (const m of hit.machines) mergedMachines.add(m);
                        hitAt = Math.max(hitAt, hit.updatedAt);
                    }
                }
                if (mergedMachines.size > 0) {
                    view.installedLocally = true;
                    view.localSources = [...mergedSources];
                    view.localMachines = [...mergedMachines];
                    if (sub?.enabled !== false) {
                        view.enabled = true;
                    }
                    view.updatedAt = Math.max(view.updatedAt ?? 0, hitAt);
                }
            } else if (entry.kind === 'workflow' && entry.workflow) {
                const key = (entry.workflow.slashCommand || entry.workflow.slug).toLowerCase();
                const hit = localAgg.workflows.get(key);
                if (hit) {
                    matchedLocalWfs.add(key);
                    view.installedLocally = true;
                    view.localSources = [...hit.sources];
                    view.localMachines = [...hit.machines];
                    if (sub?.enabled !== false) {
                        view.enabled = true;
                    }
                    view.updatedAt = Math.max(view.updatedAt ?? 0, hit.updatedAt);
                }
            }

            return view;
        });

        // Append locally discovered capabilities on this account's own devices.
        const usedIds = new Set(items.map((i) => i.id));
        const uniqueLocalId = (prefix: string, slug: string): string => {
            let cand = `${prefix}-${sanitizeLocalIdSegment(slug)}`;
            let n = 2;
            while (usedIds.has(cand)) {
                cand = `${prefix}-${sanitizeLocalIdSegment(slug)}-${n++}`;
            }
            usedIds.add(cand);
            return cand;
        };

        for (const [key, m] of [...localAgg.mcps.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
            if (matchedLocalMcps.has(key)) continue;
            const transport = m.transport === 'http' || m.transport === 'sse' || m.transport === 'stdio' ? m.transport : 'stdio';
            items.push({
                id: uniqueLocalId('local-mcp', m.serverName),
                kind: 'mcp',
                scope: 'local',
                name: m.serverName,
                nameEn: m.serverName,
                description: transport === 'http' || transport === 'sse'
                    ? '本机已配置的远程 HTTP/SSE MCP 服务'
                    : '本机已配置的本地 Stdio MCP 服务',
                descriptionEn: transport === 'http' || transport === 'sse'
                    ? 'Configured locally on your machine as a Remote HTTP/SSE MCP server.'
                    : 'Configured locally on your machine as a local Stdio MCP server.',
                category: 'custom',
                icon: transport === 'http' || transport === 'sse' ? 'cloud-done-outline' : 'terminal-outline',
                coreLocked: false,
                enabled: true,
                locked: false,
                lockReason: null,
                installedLocally: true,
                localSources: [...m.sources],
                localMachines: [...m.machines],
                configured: true,
                missingRequiredFields: [],
                fields: [],
                mcp: {
                    serverName: m.serverName,
                    transport,
                    fields: [],
                },
                updatedAt: m.updatedAt,
            });
        }

        for (const [key, sk] of [...localAgg.skills.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
            if (matchedLocalSkills.has(key)) continue;
            items.push({
                id: uniqueLocalId('local-skill', sk.slug),
                kind: 'skill',
                scope: 'local',
                name: sk.name || sk.slug,
                nameEn: sk.name || sk.slug,
                description: sk.description || '本机已安装的 Skill 能力',
                descriptionEn: sk.description || 'Skill installed locally on your machine.',
                category: 'custom',
                icon: 'book-outline',
                coreLocked: false,
                enabled: true,
                locked: false,
                lockReason: null,
                installedLocally: true,
                localSources: [...sk.sources],
                localMachines: [...sk.machines],
                configured: true,
                missingRequiredFields: [],
                fields: [],
                skill: {
                    slug: sk.slug,
                    content: sk.description || sk.slug,
                },
                updatedAt: sk.updatedAt,
            });
        }

        for (const [key, wf] of [...localAgg.workflows.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
            if (matchedLocalWfs.has(key)) continue;
            items.push({
                id: uniqueLocalId('local-wf', wf.slashCommand || wf.slug),
                kind: 'workflow',
                scope: 'local',
                name: wf.name || `/${wf.slashCommand}`,
                nameEn: wf.name || `/${wf.slashCommand}`,
                description: wf.description || '本机已配置的工作流模板',
                descriptionEn: wf.description || 'Workflow installed locally on your machine.',
                category: 'custom',
                icon: 'git-branch-outline',
                coreLocked: false,
                enabled: true,
                locked: false,
                lockReason: null,
                installedLocally: true,
                localSources: [...wf.sources],
                localMachines: [...wf.machines],
                configured: true,
                missingRequiredFields: [],
                fields: [],
                workflow: {
                    slug: wf.slug,
                    slashCommand: wf.slashCommand,
                    content: wf.description || `/${wf.slashCommand}`,
                    inputs: [],
                    requiredMcps: [],
                    requiredSkills: [],
                },
                updatedAt: wf.updatedAt,
            });
        }

        const rank = (item: ResolvedMarketplaceItemView): number => {
            if (item.coreLocked) return 0;
            if (item.enabled && item.scope !== 'local') return 1;
            if (item.enabled && item.scope === 'local') return 2;
            return 3;
        };
        items.sort((a, b) => rank(a) - rank(b));

        const mcpItems = items.filter((i) => i.kind === 'mcp');
        const skillItems = items.filter((i) => i.kind === 'skill');
        const workflowItems = items.filter((i) => i.kind === 'workflow');
        const contextItems = items.filter((i) => i.kind === 'context');

        return {
            revision: state.revision,
            items,
            summary: {
                mcpActive: mcpItems.filter((i) => i.enabled && i.configured).length,
                mcpTotal: mcpItems.length,
                skillActive: skillItems.filter((i) => i.enabled).length,
                skillTotal: skillItems.length,
                workflowActive: workflowItems.filter((i) => i.enabled).length,
                workflowTotal: workflowItems.length,
                contextActive: contextItems.filter((i) => i.enabled).length,
                contextTotal: contextItems.length,
                contextEstimatedTokens: contextItems
                    .filter((i) => i.enabled)
                    .reduce((sum, i) => sum + (i.estimatedTokens ?? 0), 0),
            },
        };
    },

    updateSubscription(accountId: string, itemId: string, patch: SubscriptionPatch): ResolvedMarketplaceItemView {
        if (!SAFE_ITEM_ID_RE.test(itemId)) {
            throw new MarketplaceError(400, 'invalid_item_id', '项目标识无效');
        }
        const state = readState();
        const acct = ensureAccount(state, accountId);
        const entries = collectCatalogEntriesForAccount(state, accountId);
        const entry = entries.find((e) => e.id === itemId);
        if (!entry) throw new MarketplaceError(404, 'not_found', '能力市场中不存在该项目');

        if (patch.enabled === false && entry.coreLocked) {
            throw new MarketplaceError(403, 'core_locked', '系统核心能力 (lmc) 不可停用');
        }

        if (entry.scope === 'personal') {
            const custom = acct.customItems[itemId];
            if (!custom) throw new MarketplaceError(404, 'not_found', '个人自定义项目不存在');
            if (typeof patch.enabled === 'boolean') custom.enabled = patch.enabled;
            custom.updatedAt = Date.now();
        }

        const prev = acct.subscriptions[itemId] ?? {
            enabled: entry.coreLocked || entry.defaultEnabled,
            config: {},
            sealedSecrets: {},
            updatedAt: Date.now(),
        };
        const nextConfig = { ...prev.config };
        const nextSealedSecrets = { ...prev.sealedSecrets };
        const fieldByKey = new Map((entry.mcp?.fields ?? []).map((f) => [f.key, f]));

        if (patch.config) {
            for (const [k, v] of Object.entries(patch.config)) {
                if (!SAFE_FIELD_KEY_RE.test(k)) continue;
                const spec = fieldByKey.get(k);
                if (spec?.secret) {
                    throw new MarketplaceError(400, 'secret_field_mismatch', `密钥字段 ${k} 请通过 secrets 字段提交`);
                }
                const trimmed = v.trim();
                if (!trimmed) delete nextConfig[k];
                else nextConfig[k] = trimmed;
            }
        }

        if (patch.secrets) {
            for (const [k, v] of Object.entries(patch.secrets)) {
                if (!SAFE_FIELD_KEY_RE.test(k)) continue;
                const trimmed = v.trim();
                if (!trimmed) {
                    delete nextSealedSecrets[k];
                } else {
                    nextSealedSecrets[k] = sealMarketplaceSecret(trimmed, aadFor(accountId, `sub-item:${itemId}`, k));
                }
            }
        }

        const nextEnabled = entry.coreLocked
            ? true
            : typeof patch.enabled === 'boolean'
                ? patch.enabled
                : prev.enabled;

        acct.subscriptions[itemId] = {
            enabled: nextEnabled,
            config: nextConfig,
            sealedSecrets: nextSealedSecrets,
            updatedAt: Date.now(),
        };
        state.revision += 1;
        writeState(state);

        return buildResolvedItemView(entry, acct.subscriptions[itemId]);
    },

    createPersonalItem(accountId: string, input: CustomItemInput): ResolvedMarketplaceItemView {
        validateItemPayload(input);
        const state = readState();
        const acct = ensureAccount(state, accountId);
        if (Object.keys(acct.customItems).length >= 100) {
            throw new MarketplaceError(400, 'limit_exceeded', '最多创建 100 个自定义能力项');
        }
        const id = input.id ?? slugifyId(`my-${input.kind}`, input.name);
        if (!SAFE_ITEM_ID_RE.test(id)) throw new MarketplaceError(400, 'invalid_item_id', '项目标识格式无效');
        if (BUILTIN_MARKETPLACE_BY_ID.has(id) || acct.customItems[id]) {
            throw new MarketplaceError(409, 'already_exists', '同名能力项已存在');
        }

        const sealedSecretFields: Record<string, string> = {};
        const cleanMcp = input.mcp ? { ...input.mcp } : undefined;
        if (cleanMcp?.headers) {
            const keptHeaders: Record<string, string> = {};
            for (const [hk, hv] of Object.entries(cleanMcp.headers)) {
                if (hv.trim()) {
                    sealedSecretFields[`header:${hk}`] = sealMarketplaceSecret(
                        hv.trim(),
                        aadFor(accountId, `custom-item:${id}`, `header:${hk}`),
                    );
                    keptHeaders[hk] = '';
                }
            }
            cleanMcp.headers = keptHeaders;
        }
        if (cleanMcp?.env) {
            const keptEnv: Record<string, string> = {};
            for (const [ek, ev] of Object.entries(cleanMcp.env)) {
                if (ev.trim()) {
                    sealedSecretFields[`env:${ek}`] = sealMarketplaceSecret(
                        ev.trim(),
                        aadFor(accountId, `custom-item:${id}`, `env:${ek}`),
                    );
                    keptEnv[ek] = '';
                }
            }
            cleanMcp.env = keptEnv;
        }
        if (input.secretValues) {
            for (const [k, v] of Object.entries(input.secretValues)) {
                if (v.trim()) {
                    sealedSecretFields[k] = sealMarketplaceSecret(v.trim(), aadFor(accountId, `custom-item:${id}`, k));
                }
            }
        }

        const now = Date.now();
        const stored: StoredPersonalCustomItem = {
            id,
            kind: input.kind,
            name: input.name,
            ...(input.nameEn ? { nameEn: input.nameEn } : {}),
            description: input.description,
            ...(input.descriptionEn ? { descriptionEn: input.descriptionEn } : {}),
            category: input.category,
            ...(input.icon ? { icon: input.icon } : {}),
            ...(input.docsUrl ? { docsUrl: input.docsUrl } : {}),
            enabled: input.enabled !== false,
            ...(cleanMcp ? { mcp: cleanMcp } : {}),
            ...(input.skill ? { skill: input.skill } : {}),
            ...(input.workflow ? { workflow: input.workflow } : {}),
            ...(input.context ? { context: input.context } : {}),
            ...(Object.keys(sealedSecretFields).length > 0 ? { sealedSecretFields } : {}),
            createdAt: now,
            updatedAt: now,
        };
        acct.customItems[id] = stored;
        state.revision += 1;
        writeState(state);

        const entries = collectCatalogEntriesForAccount(state, accountId);
        const createdEntry = entries.find((e) => e.id === id)!;
        return buildResolvedItemView(createdEntry, acct.subscriptions[id]);
    },

    updatePersonalItem(accountId: string, itemId: string, patch: CustomItemPatch): ResolvedMarketplaceItemView {
        const state = readState();
        const acct = ensureAccount(state, accountId);
        const existing = acct.customItems[itemId];
        if (!existing) throw new MarketplaceError(404, 'not_found', '个人自定义项目不存在');

        const nextMcp = patch.mcp ? { ...patch.mcp } : existing.mcp;
        const nextSkill = patch.skill ?? existing.skill;
        const nextWorkflow = patch.workflow ?? existing.workflow;
        const nextContext = patch.context ?? existing.context;
        validateItemPayload({ kind: existing.kind, mcp: nextMcp, skill: nextSkill, workflow: nextWorkflow, context: nextContext });

        const sealedSecretFields: Record<string, string> = { ...(existing.sealedSecretFields ?? {}) };
        if (patch.mcp?.headers && nextMcp) {
            const keptHeaders: Record<string, string> = {};
            for (const [hk, hv] of Object.entries(patch.mcp.headers)) {
                if (hv.trim()) {
                    sealedSecretFields[`header:${hk}`] = sealMarketplaceSecret(
                        hv.trim(),
                        aadFor(accountId, `custom-item:${itemId}`, `header:${hk}`),
                    );
                }
                keptHeaders[hk] = '';
            }
            nextMcp.headers = keptHeaders;
        }
        if (patch.mcp?.env && nextMcp) {
            const keptEnv: Record<string, string> = {};
            for (const [ek, ev] of Object.entries(patch.mcp.env)) {
                if (ev.trim()) {
                    sealedSecretFields[`env:${ek}`] = sealMarketplaceSecret(
                        ev.trim(),
                        aadFor(accountId, `custom-item:${itemId}`, `env:${ek}`),
                    );
                }
                keptEnv[ek] = '';
            }
            nextMcp.env = keptEnv;
        }
        if (patch.secretValues) {
            for (const [k, v] of Object.entries(patch.secretValues)) {
                if (!v.trim()) delete sealedSecretFields[k];
                else sealedSecretFields[k] = sealMarketplaceSecret(v.trim(), aadFor(accountId, `custom-item:${itemId}`, k));
            }
        }

        acct.customItems[itemId] = {
            ...existing,
            ...(patch.name !== undefined ? { name: patch.name } : {}),
            ...(patch.nameEn !== undefined ? { nameEn: patch.nameEn } : {}),
            ...(patch.description !== undefined ? { description: patch.description } : {}),
            ...(patch.descriptionEn !== undefined ? { descriptionEn: patch.descriptionEn } : {}),
            ...(patch.category !== undefined ? { category: patch.category } : {}),
            ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
            ...(patch.docsUrl !== undefined ? { docsUrl: patch.docsUrl } : {}),
            ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
            ...(nextMcp ? { mcp: nextMcp } : {}),
            ...(nextSkill ? { skill: nextSkill } : {}),
            ...(nextWorkflow ? { workflow: nextWorkflow } : {}),
            ...(nextContext ? { context: nextContext } : {}),
            ...(Object.keys(sealedSecretFields).length > 0 ? { sealedSecretFields } : { sealedSecretFields: undefined }),
            updatedAt: Date.now(),
        };
        state.revision += 1;
        writeState(state);

        const entries = collectCatalogEntriesForAccount(state, accountId);
        const updatedEntry = entries.find((e) => e.id === itemId)!;
        return buildResolvedItemView(updatedEntry, acct.subscriptions[itemId]);
    },

    deletePersonalItem(accountId: string, itemId: string): void {
        const state = readState();
        const acct = ensureAccount(state, accountId);
        if (!acct.customItems[itemId]) throw new MarketplaceError(404, 'not_found', '个人自定义项目不存在');
        delete acct.customItems[itemId];
        delete acct.subscriptions[itemId];
        state.revision += 1;
        writeState(state);
    },

    // ── Workflow Rendering (Safe for Web & Agent) ────────────────────────────

    renderWorkflow(
        accountId: string,
        itemIdOrSlug: string,
        inputs: Record<string, string> = {},
    ): {
        itemId: string;
        name: string;
        slug: string;
        slashCommand: string;
        prompt: string;
        requiredMcps: string[];
        requiredSkills: string[];
    } {
        const state = readState();
        const acct = state.accounts[accountId];
        const entries = collectCatalogEntriesForAccount(state, accountId)
            .filter((e) => e.kind === 'workflow');
        const normalized = itemIdOrSlug.replace(/^\/+/, '').trim();
        const entry = entries.find(
            (e) => e.id === normalized || e.workflow?.slug === normalized || e.workflow?.slashCommand === normalized,
        );
        if (!entry || !entry.workflow) {
            throw new MarketplaceError(404, 'workflow_not_found', `未找到工作流：${itemIdOrSlug}`);
        }
        const resolved = buildResolvedItemView(entry, acct?.subscriptions[entry.id]);
        if (!resolved.enabled) {
            throw new MarketplaceError(403, 'workflow_disabled', '该工作流尚未启用，请先在能力市场中开启');
        }
        const values: Record<string, string> = {};
        for (const spec of entry.workflow.inputs) {
            const raw = typeof inputs[spec.key] === 'string' ? inputs[spec.key].trim() : '';
            const chosen = raw || spec.defaultValue || '';
            if (spec.required && !chosen) {
                throw new MarketplaceError(400, 'missing_workflow_input', `请填写工作流必填参数：${spec.label}`);
            }
            values[spec.key] = chosen;
        }
        const prompt = entry.workflow.content.replace(/\{\{\s*([A-Za-z][A-Za-z0-9_-]*)\s*\}\}/g, (_m, key: string) => {
            if (Object.hasOwn(values, key)) return values[key];
            if (typeof inputs[key] === 'string') return inputs[key].trim();
            return '';
        });
        return {
            itemId: entry.id,
            name: entry.name,
            slug: entry.workflow.slug,
            slashCommand: entry.workflow.slashCommand,
            prompt,
            requiredMcps: entry.workflow.requiredMcps,
            requiredSkills: entry.workflow.requiredSkills,
        };
    },

    // ── Agent Runtime Resolution (Device Tokens ONLY) ────────────────────────

    resolveRuntimeBundle(accountId: string): MarketplaceRuntimeBundle {
        const state = readState();
        const acct = state.accounts[accountId];
        const entries = collectCatalogEntriesForAccount(state, accountId);
        const localAgg = aggregateAccountLocalInventories(acct?.localInventories);

        const builtinRequiredMcps: string[] = [];
        const mcpServers: RuntimeMcpServerSpec[] = [];
        const skills: RuntimeSkillSpec[] = [];
        const workflows: RuntimeWorkflowSpec[] = [];
        const contexts: RuntimeContextSpec[] = [];
        const activeMcpsSummary: MarketplaceRuntimeBundle['summary']['activeMcps'] = [];
        const activeSkillsSummary: MarketplaceRuntimeBundle['summary']['activeSkills'] = [];
        const activeWorkflowsSummary: MarketplaceRuntimeBundle['summary']['activeWorkflows'] = [];
        const activeContextsSummary: MarketplaceRuntimeBundle['summary']['activeContexts'] = [];
        const catalogDigest: MarketplaceRuntimeBundle['catalogDigest'] = [];

        const seenServerNames = new Set<string>();
        const seenSkillSlugs = new Set<string>();
        const seenWorkflowSlugs = new Set<string>();
        const seenContextSlugs = new Set<string>();
        let totalContextChars = 0;

        const isInstalledLocally = (entry: UnifiedCatalogEntry): boolean => {
            if (entry.kind === 'mcp' && entry.mcp?.serverName) {
                return localAgg.mcps.has(entry.mcp.serverName.toLowerCase()) || localAgg.mcps.has(entry.name.toLowerCase());
            }
            if (entry.kind === 'skill' && entry.skill?.slug) {
                const base = entry.skill.slug.toLowerCase();
                const candidates = SKILL_LOCAL_ALIASES[base] ?? [base];
                return candidates.some((c) => localAgg.skills.has(c));
            }
            if (entry.kind === 'workflow' && entry.workflow) {
                const key = (entry.workflow.slashCommand || entry.workflow.slug).toLowerCase();
                return localAgg.workflows.has(key);
            }
            return false;
        };

        for (const entry of entries) {
            const sub = acct?.subscriptions[entry.id];
            const view = buildResolvedItemView(entry, sub);
            const locallyActive = isInstalledLocally(entry) && sub?.enabled !== false;
            const digestEnabled = view.enabled || locallyActive;
            const compactDesc = (entry.description || entry.descriptionEn || entry.name)
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 120);
            catalogDigest.push({
                id: entry.id,
                kind: entry.kind,
                name: entry.name,
                ...(entry.nameEn ? { nameEn: entry.nameEn } : {}),
                description: compactDesc,
                category: entry.category,
                enabled: digestEnabled,
                requiresConfig: entry.kind === 'mcp' && !locallyActive && view.missingRequiredFields.length > 0 && !view.configured,
                ...(entry.mcp?.serverName ? { serverName: entry.mcp.serverName } : {}),
                ...(entry.skill?.slug ? { skillSlug: entry.skill.slug } : {}),
                ...(entry.workflow?.slashCommand ? { slashCommand: entry.workflow.slashCommand } : {}),
                ...(entry.context?.slug ? { contextSlug: entry.context.slug, estimatedTokens: estimateContextTokens(entry.context.content) } : {}),
            });

            const effectiveEnabled = view.enabled || (locallyActive && entry.mcp?.transport === 'builtin');
            if (!effectiveEnabled) continue;

            if (entry.kind === 'mcp' && entry.mcp) {
                if (entry.mcp.transport === 'builtin') {
                    builtinRequiredMcps.push(entry.mcp.serverName);
                    activeMcpsSummary.push({
                        id: entry.id,
                        name: entry.name,
                        serverName: entry.mcp.serverName,
                        locked: view.locked,
                    });
                    seenServerNames.add(entry.mcp.serverName);
                    continue;
                }
                if (seenServerNames.has(entry.mcp.serverName)) continue;
                const resolvedMcp = resolveRuntimeMcpServer(accountId, entry, sub);
                if (resolvedMcp) {
                    mcpServers.push(resolvedMcp);
                    seenServerNames.add(resolvedMcp.serverName);
                    activeMcpsSummary.push({
                        id: entry.id,
                        name: entry.name,
                        serverName: resolvedMcp.serverName,
                        locked: view.locked,
                    });
                }
            } else if (entry.kind === 'skill' && entry.skill) {
                if (!SAFE_SLUG_RE.test(entry.skill.slug) || seenSkillSlugs.has(entry.skill.slug)) continue;
                seenSkillSlugs.add(entry.skill.slug);
                skills.push({
                    itemId: entry.id,
                    name: entry.name,
                    slug: entry.skill.slug,
                    description: entry.description,
                    content: entry.skill.content,
                    locked: view.locked,
                });
                activeSkillsSummary.push({
                    id: entry.id,
                    name: entry.name,
                    slug: entry.skill.slug,
                    locked: view.locked,
                });
            } else if (entry.kind === 'workflow' && entry.workflow) {
                if (!SAFE_SLUG_RE.test(entry.workflow.slug) || seenWorkflowSlugs.has(entry.workflow.slug)) continue;
                seenWorkflowSlugs.add(entry.workflow.slug);
                workflows.push({
                    itemId: entry.id,
                    name: entry.name,
                    slug: entry.workflow.slug,
                    slashCommand: entry.workflow.slashCommand,
                    description: entry.description,
                    content: entry.workflow.content,
                    inputs: entry.workflow.inputs,
                    requiredMcps: entry.workflow.requiredMcps,
                    requiredSkills: entry.workflow.requiredSkills,
                    locked: view.locked,
                });
                activeWorkflowsSummary.push({
                    id: entry.id,
                    name: entry.name,
                    slug: entry.workflow.slug,
                    slashCommand: entry.workflow.slashCommand,
                    locked: view.locked,
                });
            } else if (entry.kind === 'context' && entry.context) {
                if (!SAFE_SLUG_RE.test(entry.context.slug) || seenContextSlugs.has(entry.context.slug)) continue;
                const remaining = MAX_RUNTIME_CONTEXTS_TOTAL_CHARS - totalContextChars;
                if (remaining <= 128) continue;
                seenContextSlugs.add(entry.context.slug);
                const rawContent = entry.context.content.trim();
                const boundedContent = rawContent.length > remaining
                    ? `${rawContent.slice(0, remaining - 20).trimEnd()}\n…(truncated)`
                    : rawContent;
                totalContextChars += boundedContent.length;
                const estTokens = estimateContextTokens(boundedContent);
                contexts.push({
                    itemId: entry.id,
                    name: entry.name,
                    slug: entry.context.slug,
                    description: entry.description,
                    content: boundedContent,
                    estimatedTokens: estTokens,
                    locked: view.locked,
                });
                activeContextsSummary.push({
                    id: entry.id,
                    name: entry.name,
                    slug: entry.context.slug,
                    estimatedTokens: estTokens,
                    locked: view.locked,
                });
            }
        }

        const kindRank: Record<MarketplaceKind, number> = { mcp: 0, workflow: 1, context: 2, skill: 3 };
        catalogDigest.sort((a, b) => (kindRank[a.kind] - kindRank[b.kind]) || a.name.localeCompare(b.name));
        const boundedCatalogDigest = catalogDigest.slice(0, 100);

        return {
            revision: state.revision,
            accountId,
            builtinRequiredMcps,
            mcpServers,
            skills,
            workflows,
            contexts,
            catalogDigest: boundedCatalogDigest,
            summary: {
                revision: state.revision,
                mcpCount: activeMcpsSummary.length,
                skillCount: activeSkillsSummary.length,
                workflowCount: activeWorkflowsSummary.length,
                contextCount: activeContextsSummary.length,
                contextEstimatedTokens: activeContextsSummary.reduce((sum, c) => sum + c.estimatedTokens, 0),
                activeMcps: activeMcpsSummary,
                activeSkills: activeSkillsSummary,
                activeWorkflows: activeWorkflowsSummary,
                activeContexts: activeContextsSummary,
            },
        };
    },
};
