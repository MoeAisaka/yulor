/**
 * Editing and version history of marketplace items, without any UI: what an edit sends, and how
 * two versions differ.
 */
import { countContentStats } from '@/components/diff/engine/stats';
import type {
    MarketplaceEditableScope,
    MarketplaceFieldSpec,
    MarketplaceItemPatch,
    MarketplaceItemView,
    MarketplaceMcpSpec,
    MarketplaceVersionSnapshot,
} from '@/sync/apiMarketplace';
import { extractWorkflowPlaceholders, formatArgsText, tokenizeArgsLine } from '@/utils/lmc/customCapabilityParser';
import { buildOAuthConfig, createOAuthDraft, type OAuthDraft } from './marketplaceOAuth';
import { buildContextMeta, createContextDraft, type ContextDraft } from './contextInjection';
import { cleanMcpFields } from './mcpFields';
import { createQuickAskDraft, quickAskSpec, type McpQuickAskDraft } from './mcpQuickAsk';
import { cleanTlsPin, relaySpec } from './mcpServerRelay';

/** Only these keep a history, and only on servers that number versions. */
export function hasVersionHistory(item: MarketplaceItemView): item is MarketplaceItemView & { scope: 'personal' | 'community' | 'team'; version: number } {
    return typeof item.version === 'number' && (item.scope === 'personal' || item.scope === 'community' || item.scope === 'team');
}

/**
 * The item an edit starts from. A shared copy leaves out credentials' names and other private
 * parts, so its author edits the personal item behind it.
 */
export function resolveEditSource(item: MarketplaceItemView, items: readonly MarketplaceItemView[]): MarketplaceItemView {
    return items.find((other) => other.id === item.editableItemId && other.scope === item.editableScope) ?? item;
}

export function editTarget(item: MarketplaceItemView): { id: string; scope: MarketplaceEditableScope } | null {
    if (!item.canEdit) return null;
    const scope = item.editableScope ?? (item.scope === 'team' ? 'team' : item.scope === 'personal' ? 'personal' : null);
    const id = item.editableItemId ?? (item.scope === 'community' ? null : item.id);
    return scope && id ? { id, scope } : null;
}

/** Whether subscribers get this item through a shared copy. */
export const isSharedWithTeam = (item: MarketplaceItemView): boolean =>
    item.scope === 'community' || Boolean(item.personal?.communityShare && item.personal.communityShare.status !== 'taken_down');

/** Whether changing what a shared item does sends it back to review. Managers only wait for MCPs. */
export const editNeedsReview = (item: MarketplaceItemView, isManager: boolean): boolean =>
    isSharedWithTeam(item) && (!isManager || item.kind === 'mcp');

export interface EditDraft extends ContextDraft, McpQuickAskDraft {
    name: string;
    nameEn: string;
    description: string;
    descriptionEn: string;
    transport: 'http' | 'sse' | 'stdio';
    url: string;
    command: string;
    argsText: string;
    /** New values for stored headers or variables; blank keeps the stored one. */
    secrets: Record<string, string>;
    removedHeaders: string[];
    /** Further headers or variables, one per line. */
    addedText: string;
    oauth: OAuthDraft;
    serverRelay: boolean;
    tlsPin: string;
    /** What each subscriber fills in for themselves. */
    fields: MarketplaceFieldSpec[];
    content: string;
}

const hasOwnEnglish = (english: string | undefined, main: string) => Boolean(english) && english !== main;
export const hasEnglishName = (item: MarketplaceItemView) => hasOwnEnglish(item.nameEn, item.name);
export const hasEnglishDescription = (item: MarketplaceItemView) => hasOwnEnglish(item.descriptionEn, item.description);

const contentOf = (item: Pick<MarketplaceVersionSnapshot, 'skill' | 'workflow' | 'context'>): string =>
    item.skill?.content ?? item.workflow?.content ?? item.context?.content ?? '';

export function createEditDraft(item: MarketplaceItemView): EditDraft {
    const transport = item.mcp?.transport;
    return {
        name: item.name,
        nameEn: hasEnglishName(item) ? item.nameEn : '',
        description: item.description,
        descriptionEn: hasEnglishDescription(item) ? item.descriptionEn : '',
        transport: transport === 'sse' || transport === 'stdio' ? transport : 'http',
        url: item.mcp?.url ?? '',
        command: item.mcp?.command ?? '',
        argsText: formatArgsText(item.mcp?.args ?? []),
        secrets: {},
        removedHeaders: [],
        addedText: '',
        oauth: createOAuthDraft(item.mcp?.oauth),
        serverRelay: item.mcp?.serverRelay === true,
        tlsPin: item.mcp?.tlsPinSha256 ?? '',
        ...createQuickAskDraft(item.mcp),
        fields: (item.mcp?.fields ?? []).map((field) => ({ ...field })),
        content: contentOf(item),
        ...createContextDraft(item.context),
    };
}

/** The server keeps an address made of a secret to itself. */
export const isUrlHidden = (item: MarketplaceItemView): boolean =>
    !item.mcp?.url && Boolean(item.mcp?.fields.some((field) => field.target === 'url'));

export function parseKeyValueLines(raw: string, separator: ':' | '='): Record<string, string> {
    const fallback = separator === ':' ? '=' : ':';
    const out: Record<string, string> = {};
    for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const at = trimmed.indexOf(trimmed.includes(separator) ? separator : fallback);
        const key = at > 0 ? trimmed.slice(0, at).trim() : '';
        const value = trimmed.slice(at + 1).trim();
        if (key && value) out[key] = value;
    }
    return out;
}

/**
 * Stored names with a blank value keep their credential; the server drops a header whose name is
 * missing, so every name that stays has to be sent.
 */
function mergeSecretRecord(stored: Record<string, string> | undefined, draft: EditDraft, separator: ':' | '='): Record<string, string> | undefined {
    const isHeader = separator === ':';
    const added = parseKeyValueLines(draft.addedText, separator);
    const same = (a: string, b: string) => (isHeader ? a.toLowerCase() === b.toLowerCase() : a === b);
    const next: Record<string, string> = {};
    for (const [key, storedVal] of Object.entries(stored ?? {})) {
        if (isHeader && draft.removedHeaders.includes(key)) continue;
        next[key] = draft.secrets[key]?.trim() || storedVal || '';
    }
    for (const [key, value] of Object.entries(added)) next[Object.keys(next).find((known) => same(known, key)) ?? key] = value;
    return stored || Object.keys(next).length > 0 ? next : undefined;
}

function buildMcp(stored: MarketplaceMcpSpec, draft: EditDraft): MarketplaceMcpSpec {
    const { url, headers, command, args, env, cwd, oauth, fields, serverRelay, tlsPinSha256, quickAskAllowed, quickAskWaitLabel, ...rest } = stored;
    const storedQuickAsk = { ...(quickAskAllowed !== undefined ? { quickAskAllowed } : {}), ...(quickAskWaitLabel !== undefined ? { quickAskWaitLabel } : {}) };
    // Untouched fields stay exactly as stored.
    const nextFields = stable(draft.fields) === stable(fields ?? []) ? fields : cleanMcpFields(draft.fields);
    const base = { ...rest, transport: draft.transport, ...(nextFields ? { fields: nextFields } : {}) } as Omit<MarketplaceMcpSpec, 'url' | 'headers' | 'command' | 'args' | 'env' | 'cwd' | 'oauth'>;
    if (draft.transport === 'stdio') {
        const unchangedArgs = draft.argsText.trim() === formatArgsText(args ?? []).trim();
        const nextArgs = unchangedArgs ? args : tokenizeArgsLine(draft.argsText.trim());
        const nextEnv = mergeSecretRecord(env, draft, '=');
        // A local command has no web sign-in.
        // The form offers Quick Ask for remote servers only.
        return { ...base, ...(stored.transport === 'stdio' ? storedQuickAsk : {}), command: draft.command.trim(), ...(nextArgs ? { args: nextArgs } : {}), ...(nextEnv ? { env: nextEnv } : {}), ...(cwd ? { cwd } : {}) };
    }
    const nextHeaders = mergeSecretRecord(headers, draft, ':');
    // Untouched settings stay exactly as stored, including an explicit default.
    const nextOAuth = stable(draft.oauth) === stable(createOAuthDraft(oauth)) ? oauth : buildOAuthConfig(draft.oauth);
    // Untouched, a stored "off" or blank stays a stored "off" or blank.
    const effectiveServerRelay = draft.transport === 'http' && draft.serverRelay;
    const sameRelay = effectiveServerRelay === (serverRelay === true) && cleanTlsPin(draft.tlsPin) === cleanTlsPin(tlsPinSha256 ?? '');
    const relay = sameRelay
        ? { ...(serverRelay !== undefined ? { serverRelay } : {}), ...(tlsPinSha256 !== undefined ? { tlsPinSha256 } : {}) }
        : relaySpec(effectiveServerRelay, draft.tlsPin, draft.transport);
    const quickAsk = stable(quickAskSpec(draft)) === stable(quickAskSpec(createQuickAskDraft(stored))) ? storedQuickAsk : quickAskSpec(draft);
    return { ...base, ...relay, ...quickAsk, ...(nextOAuth ? { oauth: nextOAuth } : {}), ...(draft.url.trim() ? { url: draft.url.trim() } : {}), ...(nextHeaders ? { headers: nextHeaders } : {}) };
}

/** Same JSON whatever the order of the keys. */
function stable(value: unknown): string {
    return JSON.stringify(value, (_, inner) => (inner && typeof inner === 'object' && !Array.isArray(inner)
        ? Object.fromEntries(Object.entries(inner).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)))
        : inner));
}

/**
 * Only what changed. The kind and the identifiers (server name, slug, slash command) stay as they
 * are, and whatever the form does not show is carried over. Empty when there is nothing to publish.
 */
export function buildEditPatch(item: MarketplaceItemView, draft: EditDraft): MarketplaceItemPatch {
    const patch: MarketplaceItemPatch = {};
    const name = draft.name.trim();
    if (name !== item.name) {
        patch.name = name;
        // An English name that only repeated the old one would otherwise stay behind.
        if (!hasEnglishName(item) && item.nameEn) patch.nameEn = name;
    }
    if (hasEnglishName(item) && draft.nameEn.trim() !== item.nameEn) patch.nameEn = draft.nameEn.trim() || name;
    const description = draft.description.trim();
    if (description !== item.description) {
        patch.description = description;
        if (!hasEnglishDescription(item) && item.descriptionEn) patch.descriptionEn = description;
    }
    if (hasEnglishDescription(item) && draft.descriptionEn.trim() !== item.descriptionEn) patch.descriptionEn = draft.descriptionEn.trim();

    if (item.mcp) {
        const mcp = buildMcp(item.mcp, draft);
        if (stable(mcp) !== stable(item.mcp)) patch.mcp = mcp;
        return patch;
    }
    const content = draft.content.trim();
    const textChanged = content !== contentOf(item).trim();
    if (item.context) {
        const { injectionMode, triggerHint, coreRule, ...stored } = item.context;
        const meta = buildContextMeta(draft);
        if (textChanged || stable(meta) !== stable(buildContextMeta(createContextDraft(item.context)))) {
            patch.context = { ...stored, content, ...meta };
        }
        return patch;
    }
    if (!textChanged) return patch;
    if (item.skill) patch.skill = { ...item.skill, content };
    if (item.workflow) {
        const stored = item.workflow;
        const mentionedBefore = new Set(extractWorkflowPlaceholders(stored.content).inputs.map((input) => input.key));
        const mentioned = extractWorkflowPlaceholders(content).inputs;
        const now = new Set(mentioned.map((input) => input.key));
        // Inputs keep their own labels; one that was never in the text was declared on purpose.
        const kept = stored.inputs.filter((input) => now.has(input.key) || !mentionedBefore.has(input.key));
        const keptKeys = new Set(kept.map((input) => input.key));
        patch.workflow = { ...stored, content, inputs: [...kept, ...mentioned.filter((input) => !keptKeys.has(input.key))] };
    }
    return patch;
}

type Named = [zh: string, en: string];

/** What restoring `older` would change, as short names; empty when nothing would. */
export function describeVersionChanges(older: MarketplaceVersionSnapshot, current: MarketplaceVersionSnapshot, zh: boolean): string[] {
    const out: string[] = [];
    const add = ([zhName, enName]: Named, a: unknown, b: unknown) => { if (stable(a ?? null) !== stable(b ?? null)) out.push(zh ? zhName : enName); };
    const english = (snapshot: MarketplaceVersionSnapshot) => [snapshot.nameEn ?? snapshot.name, snapshot.descriptionEn ?? snapshot.description];
    add(['名称', 'name'], older.name, current.name);
    add(['简介', 'description'], older.description, current.description);
    if (older.name === current.name && older.description === current.description) add(['英文文案', 'English text'], english(older), english(current));
    add(['分类', 'category'], older.category, current.category);
    add(['图标', 'icon'], older.icon, current.icon);
    add(['文档链接', 'docs link'], older.docsUrl, current.docsUrl);
    const [from, to] = [contentOf(current), contentOf(older)];
    if (from !== to) {
        // Saved text has no final line break; without one, adding a line would count the last line as changed.
        const { additions, deletions } = countContentStats(`${from.trimEnd()}\n`, `${to.trimEnd()}\n`);
        out.push(zh ? `正文 +${additions} −${deletions} 行` : `text +${additions} −${deletions} lines`);
    }
    add(['运行参数', 'inputs'], older.workflow?.inputs ?? [], current.workflow?.inputs ?? []);
    add(['依赖能力', 'required capabilities'], [older.workflow?.requiredMcps ?? [], older.workflow?.requiredSkills ?? []], [current.workflow?.requiredMcps ?? [], current.workflow?.requiredSkills ?? []]);
    add(['标签', 'tags'], older.skill?.tags ?? older.context?.tags ?? [], current.skill?.tags ?? current.context?.tags ?? []);
    const [oldContext, newContext] = [createContextDraft(older.context), createContextDraft(current.context)];
    add(['注入方式', 'injection mode'], oldContext.injectionMode, newContext.injectionMode);
    add(['触发场景', 'trigger'], oldContext.triggerHint, newContext.triggerHint);
    add(['一句话底线', 'core rule'], oldContext.coreRule, newContext.coreRule);
    const [a, b] = [older.mcp, current.mcp];
    if (a || b) {
        add(['传输方式', 'transport'], a?.transport, b?.transport);
        add(['地址', 'address'], a?.url, b?.url);
        add(['命令', 'command'], a?.command, b?.command);
        add(['参数', 'arguments'], a?.args ?? [], b?.args ?? []);
        add(['请求头', 'headers'], Object.keys(a?.headers ?? {}).sort(), Object.keys(b?.headers ?? {}).sort());
        add(['环境变量', 'variables'], Object.keys(a?.env ?? {}).sort(), Object.keys(b?.env ?? {}).sort());
        add(['配置项', 'settings'], a?.fields ?? [], b?.fields ?? []);
        add(['OAuth', 'OAuth'], a?.oauth ?? null, b?.oauth ?? null);
        add(['服务端转发', 'server relay'], a?.serverRelay === true, b?.serverRelay === true);
        add(['TLS 指纹', 'TLS fingerprint'], a?.tlsPinSha256 ?? '', b?.tlsPinSha256 ?? '');
        add(['决策台快问', 'Quick Ask'], quickAskSpec(createQuickAskDraft(a)), quickAskSpec(createQuickAskDraft(b)));
    }
    // Something this summary has no name for must not read as "no difference".
    if (out.length === 0 && stable(older) !== stable(current)) out.push(zh ? '其他设置' : 'other settings');
    return out;
}

/** Whether the two do something different, as opposed to being named differently. */
export const isFunctionalChange = (a: MarketplaceVersionSnapshot, b: MarketplaceVersionSnapshot): boolean =>
    stable([a.mcp, a.skill, a.workflow, a.context]) !== stable([b.mcp, b.skill, b.workflow, b.context]);

const credentialNames = ({ mcp }: MarketplaceVersionSnapshot): string[] => [
    ...Object.keys(mcp?.headers ?? {}),
    ...Object.keys(mcp?.env ?? {}),
    ...(mcp?.fields ?? []).filter((field) => field.secret).map((field) => field.key),
];

/**
 * What restoring `older` does to stored credentials. Versions hold no values, and the server deletes
 * the ones whose name the restored version does not have.
 */
export function describeCredentialEffect(older: MarketplaceVersionSnapshot, current: MarketplaceVersionSnapshot, scope: MarketplaceItemView['scope'], zh: boolean): string | null {
    if (!older.mcp || !current.mcp) return null;
    // The history of a shared copy does not say which names there are.
    if (scope === 'community') return zh ? '那个版本没有的请求头和环境变量，凭据会被删除。' : 'Credentials for headers and variables that version does not have are deleted.';
    const [before, after] = [credentialNames(current), credentialNames(older)];
    const lost = before.filter((name) => !after.includes(name));
    const missing = after.filter((name) => !before.includes(name));
    const list = (names: string[]) => names.join(zh ? '、' : ', ');
    if (lost.length > 0 || missing.length > 0) {
        return [
            lost.length > 0 ? (zh ? `${list(lost)} 的凭据会被删除。` : `The stored value of ${list(lost)} is deleted.`) : '',
            missing.length > 0 ? (zh ? `${list(missing)} 的凭据需要重新填写。` : `${list(missing)} needs its value entered again.`) : '',
        ].filter(Boolean).join(zh ? '' : ' ');
    }
    return before.length > 0 ? (zh ? '已加密的凭据不变。' : 'Encrypted credentials stay as they are.') : null;
}

/** The connection of an MCP as label and value pairs; credentials appear by name only. */
export function describeMcp(mcp: MarketplaceMcpSpec, zh: boolean): Array<{ label: string; value: string }> {
    const askedAddress = mcp.fields.some((field) => field.target === 'url' && !field.secret);
    const rows: Array<[string, string, string | undefined]> = [
        ['标识', 'Name', mcp.serverName],
        ['传输方式', 'Transport', mcp.transport.toUpperCase()],
        ['地址', 'Address', mcp.url ?? (mcp.transport === 'stdio' ? undefined : askedAddress ? (zh ? '由订阅者填写' : 'Filled in by each subscriber') : (zh ? '由凭据提供，已隐藏' : 'Kept in a credential'))],
        ['命令', 'Command', mcp.command],
        ['参数', 'Arguments', mcp.args?.length ? formatArgsText(mcp.args) : undefined],
        ['请求头', 'Headers', Object.keys(mcp.headers ?? {}).join(zh ? '、' : ', ')],
        ['环境变量', 'Variables', Object.keys(mcp.env ?? {}).join(zh ? '、' : ', ')],
        ['配置项', 'Settings', mcp.fields.map((field) => (zh ? field.label : field.labelEn || field.label)).join(zh ? '、' : ', ')],
    ];
    return rows.flatMap(([zhLabel, enLabel, value]) => (value ? [{ label: zh ? zhLabel : enLabel, value }] : []));
}
