import net from 'node:net';
import { URL } from 'node:url';
import { isRestrictedInternalIp, resolveAndPinHost, resolvePublicHostViaDoh, type HostLookup } from '@/modules/security/networkSsrfGuard';

export type DirectSqlDialect = 'mysql' | 'postgresql';

export interface ParsedDirectSqlDsn {
    dialect: DirectSqlDialect;
    host: string;
    port: number;
    database: string;
    username: string;
    password: string;
    ssl: boolean | { rejectUnauthorized: boolean };
    rawDsn: string;
    secretsToRedact: string[];
}

export interface DirectSqlServerSpec {
    itemId: string;
    name: string;
    serverName: string;
    url: string;
    sqlDialect?: DirectSqlDialect;
    adminManaged?: boolean;
}

const MAX_SQL_LENGTH = 64 * 1024;
const SAFE_IDENT_PART_RE = /^[A-Za-z_][A-Za-z0-9_$]{0,127}$/;

const ALLOWED_START_KEYWORDS = new Set([
    'SELECT',
    'WITH',
    'SHOW',
    'DESCRIBE',
    'DESC',
    'EXPLAIN',
]);

const FORBIDDEN_KEYWORDS = new Set([
    'INSERT',
    'UPDATE',
    'DELETE',
    'REPLACE',
    'MERGE',
    'UPSERT',
    'DROP',
    'ALTER',
    'TRUNCATE',
    'CREATE',
    'RENAME',
    'GRANT',
    'REVOKE',
    'CALL',
    'EXEC',
    'EXECUTE',
    'DO',
    'COPY',
    'LOCK',
    'UNLOCK',
    'SET',
    'RESET',
    'LOAD',
    'IMPORT',
    'HANDLER',
    'PREPARE',
    'DEALLOCATE',
    'FLUSH',
    'KILL',
    'SHUTDOWN',
    'PURGE',
    'REPAIR',
    'OPTIMIZE',
    'ANALYZE',
    'VACUUM',
    'REINDEX',
    'CLUSTER',
    'COMMENT',
    'SECURITY',
    'LISTEN',
    'NOTIFY',
    'UNLISTEN',
    'DISCARD',
    'CHECKPOINT',
    'BEGIN',
    'COMMIT',
    'ROLLBACK',
    'SAVEPOINT',
    'START',
    'XA',
    'INSTALL',
    'UNINSTALL',
    'OUTFILE',
    'DUMPFILE',
]);

const FORBIDDEN_FUNCTION_NAMES = new Set([
    'LOAD_FILE',
    'PG_READ_FILE',
    'PG_READ_BINARY_FILE',
    'PG_LS_DIR',
    'PG_STAT_FILE',
    'LO_IMPORT',
    'LO_EXPORT',
    'LO_GET',
    'LO_PUT',
    'DBLINK',
    'DBLINK_CONNECT',
    'DBLINK_EXEC',
    'PG_TERMINATE_BACKEND',
    'PG_CANCEL_BACKEND',
    'PG_RELOAD_CONF',
    'PG_ROTATE_LOGFILE',
    'PG_SLEEP',
    'SLEEP',
    'BENCHMARK',
    'GET_LOCK',
    'RELEASE_LOCK',
    'PG_ADVISORY_LOCK',
    'PG_ADVISORY_XACT_LOCK',
]);

const FORBIDDEN_KEYWORD_SEQUENCES: readonly (readonly string[])[] = [
    ['INTO', 'OUTFILE'],
    ['INTO', 'DUMPFILE'],
    ['FOR', 'UPDATE'],
    ['FOR', 'SHARE'],
    ['FOR', 'NO', 'KEY', 'UPDATE'],
    ['FOR', 'KEY', 'SHARE'],
    ['LOCK', 'IN', 'SHARE', 'MODE'],
];

export function isRestrictedSqlHost(rawHost: string): boolean {
    const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (!host) return true;
    if (
        host === 'localhost'
        || host.endsWith('.localhost')
        || host === '0.0.0.0'
        || host === '::'
        || host === '::1'
        || host === 'metadata.google.internal'
        || host === 'metadata.goog'
        || host === 'fd00:ec2::254'
    ) {
        return true;
    }
    const ipv4Mapped = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)
        ?? host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    let ipv4 = host;
    if (ipv4Mapped) {
        if (ipv4Mapped.length === 2) {
            ipv4 = ipv4Mapped[1];
        } else {
            const hi = parseInt(ipv4Mapped[1], 16);
            const lo = parseInt(ipv4Mapped[2], 16);
            ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        }
    }
    const v4 = ipv4.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (v4) {
        const a = Number(v4[1]);
        const b = Number(v4[2]);
        if (a === 127 || a === 0) return true;
        if (a === 169 && b === 254) return true;
    }
    if (host.includes(':') && /^fe[89ab]/i.test(host)) {
        return true;
    }
    return false;
}

/** Where a direct SQL connection actually goes: the address to dial, and the name TLS must verify. */
export interface PinnedDirectSqlHost {
    /** Address (or, for admin-managed servers, the configured host) to open the TCP connection to. */
    connectHost: string;
    /** Original hostname for TLS SNI / identity checks; undefined when the DSN host is an IP literal. */
    servername?: string;
}

/**
 * Resolves the DSN host once (all addresses, verbatim) and refuses it when ANY address is loopback,
 * unspecified, link-local, cloud metadata, IPv4-mapped to one of those, or in reserved/translation
 * space (NAT64, non-public 6to4, Teredo, IPv4-translated, multicast, broadcast). Intranet ranges (RFC1918,
 * CGNAT/overlay, IPv6 ULA) stay allowed so company databases keep working. The caller connects to
 * the returned address, so a rebinding second DNS answer is never used. Admin-managed servers keep
 * their configured host untouched.
 */
export async function resolveAndPinDirectSqlHost(
    host: string,
    opts: { adminManaged?: boolean; lookup?: HostLookup } = {},
): Promise<PinnedDirectSqlHost> {
    const bare = host.trim().replace(/^\[|\]$/g, '');
    const servername = net.isIP(bare) === 0 ? bare : undefined;
    if (opts.adminManaged === true) return { connectHost: bare, ...(servername ? { servername } : {}) };
    const resolved = await resolveAndPinHost(bare, {
        isAllowed: (address) => !isRestrictedSqlHost(address) && !isRestrictedInternalIp(address),
        ...(opts.lookup ? { lookup: opts.lookup } : { fakeIpFallbackLookup: resolvePublicHostViaDoh }),
    });
    if (!resolved.ok) {
        throw new Error(resolved.reason === 'dns_failed'
            ? 'Database host could not be resolved'
            : 'Direct SQL connection to loopback or cloud metadata address is not allowed');
    }
    return { connectHost: resolved.address, ...(servername ? { servername } : {}) };
}

export function parseDirectSqlDsn(
    rawDsn: string,
    opts: { allowRestrictedHost?: boolean } = {},
): ParsedDirectSqlDsn {
    const trimmed = rawDsn.trim();
    if (!trimmed) {
        throw new Error('Database connection URL is empty');
    }
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        throw new Error('Invalid database connection URL');
    }

    let dialect: DirectSqlDialect;
    if (parsed.protocol === 'mysql:' || parsed.protocol === 'mysql2:') {
        dialect = 'mysql';
    } else if (parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:') {
        dialect = 'postgresql';
    } else {
        throw new Error(`Unsupported direct SQL protocol: ${parsed.protocol}`);
    }

    const host = parsed.hostname.replace(/^\[|\]$/g, '');
    if (!host) {
        throw new Error('Database connection URL is missing host');
    }
    if (!opts.allowRestrictedHost && isRestrictedSqlHost(host)) {
        throw new Error('Direct SQL connection to loopback or cloud metadata address is not allowed');
    }

    const defaultPort = dialect === 'mysql' ? 3306 : 5432;
    const port = parsed.port ? Number(parsed.port) : defaultPort;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('Invalid database port');
    }

    // Explicitly forbid Unix socket smuggling via query params
    for (const key of parsed.searchParams.keys()) {
        const lower = key.toLowerCase();
        if (lower === 'socketpath' || lower === 'host' || lower === 'localinfile' || lower === 'multiplestatements') {
            throw new Error(`Disallowed database connection parameter: ${key}`);
        }
    }

    const username = decodeURIComponent(parsed.username || '');
    const password = decodeURIComponent(parsed.password || '');
    const database = decodeURIComponent((parsed.pathname || '').replace(/^\/+/, ''));

    const sslParam = (parsed.searchParams.get('sslmode') ?? parsed.searchParams.get('ssl') ?? '').trim().toLowerCase();
    let ssl: boolean | { rejectUnauthorized: boolean } = false;
    if (sslParam === 'require' || sslParam === 'true' || sslParam === '1' || sslParam === 'prefer') {
        ssl = { rejectUnauthorized: false };
    } else if (sslParam === 'verify-full' || sslParam === 'verify-ca') {
        ssl = { rejectUnauthorized: true };
    }

    const secretsToRedact: string[] = [trimmed];
    if (password.length >= 3) secretsToRedact.push(password);
    if (parsed.password && parsed.password !== password && parsed.password.length >= 3) {
        secretsToRedact.push(parsed.password);
    }

    return {
        dialect,
        host,
        port,
        database,
        username,
        password,
        ssl,
        rawDsn: trimmed,
        secretsToRedact,
    };
}

export function redactDsnSecrets(message: string, secrets: readonly string[] = []): string {
    let out = String(message ?? '');
    for (const secret of secrets) {
        if (!secret) continue;
        out = out.split(secret).join('[REDACTED]');
    }
    // Scrub any embedded URI credentials (scheme://user:pass@host)
    out = out.replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1$2:[REDACTED]@');
    return out;
}

export interface ValidatedReadOnlySql {
    normalizedSql: string;
    statementKind: 'SELECT' | 'WITH' | 'SHOW' | 'DESCRIBE' | 'EXPLAIN';
}

interface SqlWordToken {
    kind: 'word' | 'lparen' | 'semicolon' | 'other';
    upper: string;
}

/**
 * Lexes SQL outside strings/quoted identifiers/comments so keyword checks cannot be
 * bypassed by comments or triggered falsely by values inside string literals.
 * Rejects MySQL versioned executable comments and multi-statement semicolons.
 */
function tokenizeSqlOutsideLiterals(sql: string): { tokens: SqlWordToken[]; strippedSql: string } {
    const tokens: SqlWordToken[] = [];
    let stripped = '';
    const len = sql.length;
    let i = 0;

    while (i < len) {
        const ch = sql[i];
        const next = i + 1 < len ? sql[i + 1] : '';

        // Single-line comment: -- ...
        if (ch === '-' && next === '-') {
            i += 2;
            while (i < len && sql[i] !== '\n') i += 1;
            stripped += ' ';
            continue;
        }

        // MySQL hash line comment: # ...
        if (ch === '#') {
            i += 1;
            while (i < len && sql[i] !== '\n') i += 1;
            stripped += ' ';
            continue;
        }

        // Block comment: /* ... */ (reject MySQL executable comments /*! ... */)
        if (ch === '/' && next === '*') {
            if (i + 2 < len && sql[i + 2] === '!') {
                throw new Error('MySQL executable versioned comments (/*! ... */) are not allowed in read-only SQL');
            }
            const end = sql.indexOf('*/', i + 2);
            if (end === -1) {
                throw new Error('Unterminated block comment in SQL');
            }
            i = end + 2;
            stripped += ' ';
            continue;
        }

        // Single-quoted string literal: '...'
        if (ch === '\'') {
            let j = i + 1;
            while (j < len) {
                if (sql[j] === '\\' && j + 1 < len) {
                    j += 2;
                    continue;
                }
                if (sql[j] === '\'') {
                    if (j + 1 < len && sql[j + 1] === '\'') {
                        j += 2;
                        continue;
                    }
                    j += 1;
                    break;
                }
                j += 1;
            }
            stripped += sql.slice(i, j);
            tokens.push({ kind: 'other', upper: '' });
            i = j;
            continue;
        }

        // Double-quoted identifier: "..."
        if (ch === '"') {
            let j = i + 1;
            while (j < len) {
                if (sql[j] === '"' && j + 1 < len && sql[j + 1] === '"') {
                    j += 2;
                    continue;
                }
                if (sql[j] === '"') {
                    j += 1;
                    break;
                }
                j += 1;
            }
            stripped += sql.slice(i, j);
            tokens.push({ kind: 'other', upper: '' });
            i = j;
            continue;
        }

        // Backtick-quoted identifier: `...`
        if (ch === '`') {
            let j = i + 1;
            while (j < len) {
                if (sql[j] === '`' && j + 1 < len && sql[j + 1] === '`') {
                    j += 2;
                    continue;
                }
                if (sql[j] === '`') {
                    j += 1;
                    break;
                }
                j += 1;
            }
            stripped += sql.slice(i, j);
            tokens.push({ kind: 'other', upper: '' });
            i = j;
            continue;
        }

        // PostgreSQL dollar-quoted string: $tag$...$tag$
        if (ch === '$') {
            const match = sql.slice(i).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
            if (match) {
                const tag = match[0];
                const closeIdx = sql.indexOf(tag, i + tag.length);
                if (closeIdx === -1) {
                    throw new Error('Unterminated dollar-quoted string in SQL');
                }
                const endIdx = closeIdx + tag.length;
                stripped += sql.slice(i, endIdx);
                tokens.push({ kind: 'other', upper: '' });
                i = endIdx;
                continue;
            }
        }

        if (ch === ';') {
            tokens.push({ kind: 'semicolon', upper: ';' });
            stripped += ';';
            i += 1;
            continue;
        }

        if (ch === '(') {
            tokens.push({ kind: 'lparen', upper: '(' });
            stripped += '(';
            i += 1;
            continue;
        }

        if (/[A-Za-z_]/.test(ch)) {
            let j = i + 1;
            while (j < len && /[A-Za-z0-9_$]/.test(sql[j])) j += 1;
            const rawWord = sql.slice(i, j);
            tokens.push({ kind: 'word', upper: rawWord.toUpperCase() });
            stripped += rawWord;
            i = j;
            continue;
        }

        stripped += ch;
        i += 1;
    }

    return { tokens, strippedSql: stripped.trim() };
}

export function validateReadOnlySql(rawSql: string): ValidatedReadOnlySql {
    const trimmed = String(rawSql ?? '').trim();
    if (!trimmed) {
        throw new Error('SQL query is empty');
    }
    if (trimmed.length > MAX_SQL_LENGTH) {
        throw new Error(`SQL query exceeds maximum length of ${MAX_SQL_LENGTH} characters`);
    }

    const { tokens } = tokenizeSqlOutsideLiterals(trimmed);
    if (tokens.length === 0) {
        throw new Error('SQL query contains no executable statement');
    }

    // Allow at most a single trailing semicolon; reject any interior semicolon (multi-statement).
    let effectiveTokens = tokens;
    if (effectiveTokens[effectiveTokens.length - 1]?.kind === 'semicolon') {
        effectiveTokens = effectiveTokens.slice(0, -1);
    }
    if (effectiveTokens.some((t) => t.kind === 'semicolon')) {
        throw new Error('Multiple SQL statements separated by ";" are not allowed');
    }

    const wordTokens = effectiveTokens.filter((t) => t.kind === 'word');
    if (wordTokens.length === 0) {
        throw new Error('SQL query contains no valid statement keyword');
    }

    const first = effectiveTokens[0];
    if (first.kind !== 'word' || !ALLOWED_START_KEYWORDS.has(first.upper)) {
        throw new Error(`Only read-only SELECT, WITH, SHOW, DESCRIBE, and EXPLAIN statements are allowed (got "${first.upper || 'invalid'}")`);
    }

    for (let idx = 0; idx < effectiveTokens.length; idx += 1) {
        const tok = effectiveTokens[idx];
        if (tok.kind !== 'word') continue;

        if (FORBIDDEN_KEYWORDS.has(tok.upper)) {
            throw new Error(`Keyword "${tok.upper}" is not allowed in read-only SQL mode`);
        }

        // Check dangerous function calls: word followed by '('
        const nextTok = effectiveTokens[idx + 1];
        if (nextTok?.kind === 'lparen' && FORBIDDEN_FUNCTION_NAMES.has(tok.upper)) {
            throw new Error(`Function "${tok.upper}()" is not allowed in read-only SQL mode`);
        }
    }

    // Check multi-word forbidden sequences on word tokens
    const upperWords = wordTokens.map((t) => t.upper);
    for (const seq of FORBIDDEN_KEYWORD_SEQUENCES) {
        for (let i = 0; i <= upperWords.length - seq.length; i += 1) {
            let match = true;
            for (let k = 0; k < seq.length; k += 1) {
                if (upperWords[i + k] !== seq[k]) {
                    match = false;
                    break;
                }
            }
            if (match) {
                throw new Error(`Clause "${seq.join(' ')}" is not allowed in read-only SQL mode`);
            }
        }
    }

    if (first.upper === 'WITH' && !upperWords.includes('SELECT')) {
        throw new Error('WITH CTE queries must contain a SELECT statement');
    }

    // Strip a single trailing semicolon cleanly for execution (safe inside PG cursor / MySQL query)
    const normalizedSql = trimmed.replace(/;\s*$/, '').trim();
    const statementKind: ValidatedReadOnlySql['statementKind'] =
        first.upper === 'DESC' ? 'DESCRIBE' : (first.upper as ValidatedReadOnlySql['statementKind']);

    return {
        normalizedSql,
        statementKind,
    };
}

export function validateSqlIdentifier(raw: string, label = 'identifier'): string {
    const trimmed = String(raw ?? '').trim();
    if (!SAFE_IDENT_PART_RE.test(trimmed)) {
        throw new Error(`Invalid SQL ${label}: "${trimmed.slice(0, 64)}"`);
    }
    return trimmed;
}

export function parseTableReference(
    rawTable: string,
    explicitSchema?: string,
): { schema?: string; table: string } {
    const trimmed = String(rawTable ?? '').trim().replace(/^[`"]|[`"]$/g, '');
    if (!trimmed) {
        throw new Error('Table name is required');
    }
    const parts = trimmed.split('.').map((p) => p.trim().replace(/^[`"]|[`"]$/g, ''));
    if (parts.length === 1) {
        const table = validateSqlIdentifier(parts[0], 'table name');
        const schema = explicitSchema?.trim()
            ? validateSqlIdentifier(explicitSchema.trim().replace(/^[`"]|[`"]$/g, ''), 'schema name')
            : undefined;
        return { schema, table };
    }
    if (parts.length === 2) {
        const schema = validateSqlIdentifier(parts[0], 'schema name');
        const table = validateSqlIdentifier(parts[1], 'table name');
        return { schema, table };
    }
    throw new Error('Invalid table reference; expected "table" or "schema.table"');
}
