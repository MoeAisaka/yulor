import { createHash } from 'node:crypto';
import type { McpSpec, StoredMemberCustomItem } from './types';

/**
 * Pre-publish checks and sanitizing for capabilities a member shares with the whole team.
 * Everything here is pure: the store decides what to do with the result.
 */

export type CommunityShareFindingType =
    | 'api_key'
    | 'access_token'
    | 'bearer_token'
    | 'private_key'
    | 'url_credentials'
    | 'managed_secret_reference'
    | 'home_path'
    | 'query_secret'
    | 'jwt'
    | 'webhook_url';

export interface CommunityShareFinding {
    /** Which part of the item the match was found in, e.g. `skill.content` or `mcp.args`. */
    field: string;
    type: CommunityShareFindingType;
}

const SECRET_PATTERNS: ReadonlyArray<{ type: CommunityShareFindingType; re: RegExp }> = [
    { type: 'api_key', re: /\bsk-[A-Za-z0-9_-]{16,}/ },
    { type: 'api_key', re: /\bAKIA[0-9A-Z]{16}\b/ },
    { type: 'access_token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}/ },
    { type: 'access_token', re: /\bgithub_pat_[A-Za-z0-9_]{20,}/ },
    { type: 'access_token', re: /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/ },
    { type: 'bearer_token', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/i },
    { type: 'private_key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
    { type: 'url_credentials', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@${}]+:[^\s/@${}]+@/i },
    // `?api_key=...` / `&token=...` style credentials baked into a URL. `${FIELD}` placeholders are allowed.
    { type: 'query_secret', re: /(?:\?|&)(?:api[_-]?key|token|access[_-]?token|secret|key)=(?!\$\{)[^\s&"']{8,}/i },
    { type: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
    { type: 'api_key', re: /\bAIza[0-9A-Za-z_-]{30,}/ },
    { type: 'webhook_url', re: /https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]+/ },
    // A shared item is resolved with each subscriber's own vault, so it must never name a slot in it.
    { type: 'managed_secret_reference', re: /\$\{\s*(?:secret|yulor)\s*:/i },
    { type: 'home_path', re: /(?:^|[^A-Za-z0-9_])\/Users\/(?!Shared\b)[A-Za-z0-9._-]+/ },
    { type: 'home_path', re: /\b[A-Za-z]:[\\/]+Users[\\/]+(?!Public\b)[A-Za-z0-9._-]+/ },
];

function scanText(field: string, text: string | undefined, out: CommunityShareFinding[]): void {
    if (!text) return;
    for (const { type, re } of SECRET_PATTERNS) {
        if (re.test(text) && !out.some((f) => f.field === field && f.type === type)) {
            out.push({ field, type });
        }
    }
}

/** A header/env value may only survive sharing when it is nothing but `${FIELD_KEY}` placeholders. */
const FIELD_PLACEHOLDER_ONLY_RE = /^(?:[A-Za-z-]{1,24}\s)?\s*\$\{[A-Za-z][A-Za-z0-9_-]{0,63}\}$/;

export function isFieldPlaceholderValue(value: string): boolean {
    return FIELD_PLACEHOLDER_ONLY_RE.test(value.trim());
}

/**
 * The copy of an MCP spec that may be shown to and run by other members: no working directory,
 * no default for a secret field, and only header/env entries whose value is a `${FIELD_KEY}`
 * placeholder (optionally after a scheme word such as `Bearer`). Everything else is dropped.
 */
export function sanitizeMcpSpecForCommunity(spec: McpSpec): McpSpec {
    const keepPlaceholders = (record: Record<string, string> | undefined): Record<string, string> | undefined => {
        if (!record) return undefined;
        const kept = Object.fromEntries(Object.entries(record).filter(([, v]) => isFieldPlaceholderValue(v)));
        return Object.keys(kept).length > 0 ? kept : undefined;
    };
    const headers = keepPlaceholders(spec.headers);
    const env = keepPlaceholders(spec.env);
    const { headers: _h, env: _e, cwd: _cwd, oauth: rawOauth, relayPolicy: _rp, ...rest } = spec;
    const safeOauth = rawOauth
        ? {
            mode: rawOauth.mode,
            ...(rawOauth.scopes?.length ? { scopes: rawOauth.scopes } : {}),
            ...(rawOauth.authorizationServer ? { authorizationServer: rawOauth.authorizationServer } : {}),
        }
        : undefined;
    return {
        ...rest,
        ...(headers ? { headers } : {}),
        ...(env ? { env } : {}),
        ...(safeOauth ? { oauth: safeOauth } : {}),
        fields: spec.fields.map((field) => {
            if (!field.secret) return field;
            const { defaultValue: _d, ...safe } = field;
            return safe;
        }),
    };
}

/**
 * Finds credentials and personal home paths in everything that would become visible to the team.
 * Returns where and what kind, never the matched text.
 */
export function scanCommunityShareSecrets(item: Pick<
    StoredMemberCustomItem,
    'name' | 'nameEn' | 'description' | 'descriptionEn' | 'docsUrl' | 'mcp' | 'skill' | 'workflow' | 'context'
>): CommunityShareFinding[] {
    const out: CommunityShareFinding[] = [];
    scanText('name', item.name, out);
    scanText('nameEn', item.nameEn, out);
    scanText('description', item.description, out);
    scanText('descriptionEn', item.descriptionEn, out);
    scanText('docsUrl', item.docsUrl, out);
    scanText('skill.content', item.skill?.content, out);
    scanText('workflow.content', item.workflow?.content, out);
    for (const input of item.workflow?.inputs ?? []) {
        scanText('workflow.inputs', `${input.placeholder ?? ''}\n${input.defaultValue ?? ''}`, out);
    }
    scanText('context.content', item.context?.content, out);
    scanText('context.triggerHint', item.context?.triggerHint, out);
    scanText('context.coreRule', item.context?.coreRule, out);
    if (item.mcp) {
        const shared = sanitizeMcpSpecForCommunity(item.mcp);
        scanText('mcp.url', shared.url, out);
        scanText('mcp.oauth.authorizationServer', shared.oauth?.authorizationServer, out);
        scanText('mcp.command', shared.command, out);
        scanText('mcp.args', (shared.args ?? []).join('\n'), out);
        // The working directory is dropped from the shared copy; a home path in it is not a leak.
        for (const field of shared.fields) {
            scanText('mcp.fields', `${field.placeholder ?? ''}\n${field.defaultValue ?? ''}\n${field.helpText ?? ''}\n${field.helpTextEn ?? ''}`, out);
        }
    }
    return out;
}

/** Stable id of the shared copy of one member's item, so sharing twice never makes two copies. */
export function communityItemIdFor(authorAccountId: string, sourceItemId: string): string {
    const digest = createHash('sha256').update(`${authorAccountId}\n${sourceItemId}`).digest('hex').slice(0, 20);
    return `community-${digest}`;
}
