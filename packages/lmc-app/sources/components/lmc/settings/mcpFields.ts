/**
 * The subscriber fields of an MCP: what each person fills in for themselves before using it.
 * Pure rules, no React; the server has the final word.
 */
import type { MarketplaceFieldSpec, McpTransport } from '@/sync/apiMarketplace';

export type McpFieldTarget = MarketplaceFieldSpec['target'];
export type McpFieldPreset = 'url' | 'bearer' | 'apiKey' | 'env' | 'custom';

export const MCP_FIELDS_MAX = 24;
const FIELD_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,128}$/;
const HEADER_VALUE_RE = /^[\t\x20-\x7E]+$/;

export const isRemoteTransport = (transport: McpTransport): boolean => transport === 'http' || transport === 'sse';

/** Where a value can go with this transport. */
export const fieldTargetsFor = (transport: McpTransport): McpFieldTarget[] =>
    isRemoteTransport(transport) ? ['url', 'header'] : ['env', 'arg_template'];

export const hasUrlField = (fields: readonly MarketplaceFieldSpec[]): boolean => fields.some((field) => field.target === 'url');

export const presetsFor = (transport: McpTransport): McpFieldPreset[] =>
    isRemoteTransport(transport) ? ['url', 'bearer', 'apiKey', 'custom'] : ['env', 'custom'];

export function presetLabel(preset: McpFieldPreset, zh: boolean): string {
    if (preset === 'url') return zh ? '订阅者服务地址 (URL)' : 'Server URL per subscriber';
    if (preset === 'bearer') return 'Bearer Token';
    if (preset === 'apiKey') return zh ? 'API Key 请求头' : 'API key header';
    if (preset === 'env') return zh ? '环境变量' : 'Environment variable';
    return zh ? '自定义配置项' : 'Custom field';
}

const uniqueKey = (base: string, taken: readonly string[]): string => {
    if (!taken.includes(base)) return base;
    for (let n = 2; ; n += 1) {
        const next = `${base.slice(0, 61)}_${n}`;
        if (!taken.includes(next)) return next;
    }
};

/** A key from the label's ASCII words; labels without any (Chinese, say) become `field`. */
export function deriveFieldKey(label: string, taken: readonly string[]): string {
    const words = label.match(/[A-Za-z0-9]+/g) ?? [];
    const camel = words
        .map((word, i) => (i === 0 ? word.toLowerCase() : word[0].toUpperCase() + word.slice(1).toLowerCase()))
        .join('')
        .replace(/^[0-9]+/, '')
        .slice(0, 48);
    return uniqueKey(FIELD_KEY_RE.test(camel) ? camel : 'field', taken);
}

export function createPresetField(preset: McpFieldPreset, transport: McpTransport, taken: readonly string[], zh: boolean): MarketplaceFieldSpec {
    const named = (zhLabel: string, enLabel: string) => (zh ? { label: zhLabel, labelEn: enLabel } : { label: enLabel });
    if (preset === 'url') {
        return { key: uniqueKey('serverUrl', taken), ...named('服务地址', 'Server URL'), target: 'url', required: true, secret: false, placeholder: 'https://example.com/mcp' };
    }
    if (preset === 'bearer') {
        return { key: uniqueKey('apiToken', taken), ...named('访问令牌', 'Access token'), target: 'header', targetName: 'Authorization', valuePrefix: 'Bearer ', required: true, secret: true };
    }
    if (preset === 'apiKey') {
        return { key: uniqueKey('apiKey', taken), label: 'API Key', target: 'header', targetName: 'X-API-Key', required: true, secret: true };
    }
    if (preset === 'env') {
        return { key: uniqueKey('API_KEY', taken), ...named('环境变量', 'Environment variable'), target: 'env', targetName: 'API_KEY', required: true, secret: true };
    }
    return { key: uniqueKey('field', taken), label: '', target: isRemoteTransport(transport) ? 'header' : 'env', required: false, secret: false };
}

/** Applies an edit, dropping English copies that no longer say what the text says. */
export function patchField(field: MarketplaceFieldSpec, patch: Partial<MarketplaceFieldSpec>, isNew: boolean): MarketplaceFieldSpec {
    const next = { ...field, ...patch };
    if (patch.label !== undefined && patch.label !== field.label && (isNew || field.labelEn === field.label)) delete next.labelEn;
    if (patch.helpText !== undefined && patch.helpText !== field.helpText && (isNew || field.helpTextEn === field.helpText)) delete next.helpTextEn;
    if (patch.target && patch.target !== field.target) {
        if (patch.target !== 'header' && patch.target !== 'env') delete next.targetName;
        if (patch.target !== 'header') delete next.valuePrefix;
        if (patch.target === 'header' && field.target === 'env') delete next.targetName;
    }
    return next;
}

/** Trims what was typed and leaves out empty optional settings, which the server would refuse or keep. */
export function cleanMcpFields(fields: readonly MarketplaceFieldSpec[]): MarketplaceFieldSpec[] {
    return fields.map((field) => {
        const next: MarketplaceFieldSpec = { ...field, key: field.key.trim(), label: field.label.trim() };
        for (const name of ['labelEn', 'placeholder', 'helpText', 'helpTextEn', 'targetName'] as const) {
            const value = next[name]?.trim();
            if (value) next[name] = value;
            else delete next[name];
        }
        // A prefix such as "Bearer " ends in a space on purpose.
        if (!next.valuePrefix) delete next.valuePrefix;
        return next;
    });
}

/** The first thing wrong with the fields, or null. `checkTargets` also refuses places this transport never fills. */
export function validateMcpFields(fields: readonly MarketplaceFieldSpec[], transport: McpTransport, zh: boolean, checkTargets = true): string | null {
    if (fields.length > MCP_FIELDS_MAX) return zh ? `订阅者配置项最多 ${MCP_FIELDS_MAX} 个` : `At most ${MCP_FIELDS_MAX} subscriber fields`;
    const keys = new Set<string>();
    let urls = 0;
    for (const [index, field] of fields.entries()) {
        const label = field.label.trim();
        const name = label || (zh ? `第 ${index + 1} 项` : `field ${index + 1}`);
        if (!label) return zh ? `请填写配置项名称（第 ${index + 1} 项）` : `Enter a label for field ${index + 1}`;
        const key = field.key.trim();
        if (!FIELD_KEY_RE.test(key)) return zh ? `「${name}」的标识须以字母开头，只含字母、数字、_ 或 -` : `The key of "${name}" must start with a letter and use only letters, digits, _ or -`;
        if (keys.has(key)) return zh ? `配置项标识 ${key} 重复` : `Two fields use the key ${key}`;
        keys.add(key);
        if (field.target === 'url' && (urls += 1) > 1) return zh ? '最多只能有一个服务地址 (URL) 配置项' : 'Only one server URL field is allowed';
        if (checkTargets && isRemoteTransport(transport) !== (field.target === 'url' || field.target === 'header')) {
            return zh ? `「${name}」的注入位置与传输方式不匹配，请修改或删除` : `"${name}" cannot be used with this transport. Change or remove it`;
        }
        if (field.target === 'header') {
            if (!HEADER_NAME_RE.test(field.targetName?.trim() ?? '')) return zh ? `「${name}」需要填写有效的请求头名称（英文）` : `"${name}" needs a valid ASCII header name`;
            if (field.valuePrefix && !HEADER_VALUE_RE.test(field.valuePrefix)) return zh ? `「${name}」的值前缀只能使用英文字符` : `The value prefix of "${name}" must be ASCII`;
        }
    }
    return null;
}
