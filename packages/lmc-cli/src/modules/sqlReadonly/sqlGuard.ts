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
    ssl: boolean | { rejectUnauthorized: boolean; verifyIdentity?: boolean };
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
    quickAskAllowed?: boolean;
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
    'SYS_EXEC',
    'SYS_EVAL',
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
    'DBLINK_SEND_QUERY',
    'DBLINK_OPEN',
    'PG_TERMINATE_BACKEND',
    'PG_CANCEL_BACKEND',
    'PG_RELOAD_CONF',
    'PG_ROTATE_LOGFILE',
    'PG_SLEEP',
    'PG_SLEEP_FOR',
    'PG_SLEEP_UNTIL',
    'SLEEP',
    'BENCHMARK',
    'GET_LOCK',
    'RELEASE_LOCK',
    'PG_ADVISORY_LOCK',
    'PG_ADVISORY_XACT_LOCK',
    'PG_ADVISORY_LOCK_SHARED',
    'PG_ADVISORY_XACT_LOCK_SHARED',
    'PG_TRY_ADVISORY_LOCK',
    'PG_TRY_ADVISORY_XACT_LOCK',
    'PG_TRY_ADVISORY_LOCK_SHARED',
    'PG_TRY_ADVISORY_XACT_LOCK_SHARED',
    'QUERY_TO_XML',
    'QUERY_TO_XML_AND_XMLSCHEMA',
    'QUERY_TO_XMLSCHEMA',
    'TABLE_TO_XML',
    'DATABASE_TO_XML',
    'SCHEMA_TO_XML',
    'CURSOR_TO_XML',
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

    const tlsParamKeys = new Set(['sslmode', 'ssl-mode', 'ssl_mode', 'ssl', 'usessl']);
    const tlsValues: Array<{ key: string; value: string }> = [];
    for (const [k, v] of parsed.searchParams.entries()) {
        if (tlsParamKeys.has(k.toLowerCase())) {
            const cleaned = v.trim().toLowerCase();
            if (cleaned) tlsValues.push({ key: k, value: cleaned });
        }
    }
    let ssl: boolean | { rejectUnauthorized: boolean; verifyIdentity?: boolean } = false;
    const parseTlsValue = (key: string, val: string): boolean | { rejectUnauthorized: boolean; verifyIdentity?: boolean } => {
        if (val === 'disable' || val === 'disabled' || val === 'false' || val === '0' || val === 'off' || val === 'no') {
            return false;
        }
        if (
            val === 'allow'
            || val === 'prefer'
            || val === 'preferred'
            || val === 'require'
            || val === 'required'
            || val === 'true'
            || val === '1'
            || val === 'yes'
            || val === 'on'
        ) {
            return { rejectUnauthorized: false };
        }
        if (val === 'verify-ca' || val === 'verify_ca') {
            return { rejectUnauthorized: true, verifyIdentity: false };
        }
        if (val === 'verify-full' || val === 'verify_full' || val === 'verify-identity' || val === 'verify_identity') {
            return { rejectUnauthorized: true, verifyIdentity: true };
        }
        throw new Error(`Unsupported database TLS parameter "${key}=${val}"`);
    };
    if (tlsValues.length > 0) {
        const parsedTls = tlsValues.map((entry) => parseTlsValue(entry.key, entry.value));
        const firstJson = JSON.stringify(parsedTls[0]);
        for (let idx = 1; idx < parsedTls.length; idx += 1) {
            if (JSON.stringify(parsedTls[idx]) !== firstJson) {
                throw new Error('Conflicting database TLS parameters in connection URL');
            }
        }
        ssl = parsedTls[0];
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
    kind: 'word' | 'ident' | 'lparen' | 'semicolon' | 'other';
    upper: string;
}

/**
 * Lexes SQL outside strings/quoted identifiers/comments using dialect-accurate rules so
 * comment/escape differentials cannot smuggle extra statements or bypass keyword/function checks.
 * Rejects MySQL/MariaDB executable comments, nested block comments, and unterminated literals.
 */
function tokenizeSqlOutsideLiterals(
    sql: string,
    dialect: DirectSqlDialect,
    opts: { backslashEscapes?: boolean } = {},
): { tokens: SqlWordToken[]; strippedSql: string } {
    const tokens: SqlWordToken[] = [];
    let stripped = '';
    const len = sql.length;
    const isMysql = dialect === 'mysql';
    const allowBackslashInQuoted = opts.backslashEscapes ?? isMysql;
    let i = 0;

    // PostgreSQL treats EVERY non-ASCII byte (>= 0x80) as an identifier char (including U+00A0/U+3000),
    // whereas MySQL/MariaDB treat Unicode whitespace outside ASCII as non-identifier separators.
    const isNonAsciiIdentChar = (c: string): boolean =>
        !isMysql
            ? c.charCodeAt(0) >= 0x80
            : (c.charCodeAt(0) >= 0x80 && !/[\s\u00a0\u1680\u2000-\u200f\u2028-\u202f\u205f\u3000\ufeff]/.test(c));
    const isIdentStart = (c: string): boolean => /[A-Za-z_]/.test(c) || isNonAsciiIdentChar(c);
    const isIdentPart = (c: string): boolean => /[A-Za-z0-9_$]/.test(c) || isNonAsciiIdentChar(c);

    while (i < len) {
        const ch = sql[i];
        const next = i + 1 < len ? sql[i + 1] : '';

        // Single-line comment: -- ...
        // In MySQL/MariaDB, `--` starts a comment ONLY when followed by ASCII space/control char (<= 0x20 or 0x7f) or EOF.
        // In PostgreSQL, `--` ends at `\r` OR `\n`.
        if (ch === '-' && next === '-') {
            const after = i + 2 < len ? sql[i + 2] : '';
            const afterCode = after ? after.charCodeAt(0) : -1;
            const isMysqlCommentSpace = after === '' || afterCode === 0x20 || afterCode === 0x7f || (afterCode >= 0 && afterCode < 0x20);
            if (!isMysql || isMysqlCommentSpace) {
                i += 2;
                while (i < len && sql[i] !== '\n' && (isMysql || sql[i] !== '\r')) i += 1;
                stripped += ' ';
                continue;
            }
            tokens.push({ kind: 'other', upper: '' });
            stripped += '-';
            i += 1;
            continue;
        }

        // MySQL-only hash line comment: # ... (in PostgreSQL `#` is an operator, never a comment)
        if (ch === '#' && isMysql) {
            i += 1;
            while (i < len && sql[i] !== '\n') i += 1;
            stripped += ' ';
            continue;
        }

        // Block comment: /* ... */ (reject MySQL /*! and MariaDB /*M! executable comments, and nested /*)
        if (ch === '/' && next === '*') {
            const c2 = i + 2 < len ? sql[i + 2] : '';
            const c3 = i + 3 < len ? sql[i + 3] : '';
            if (c2 === '!' || ((c2 === 'M' || c2 === 'm') && c3 === '!')) {
                throw new Error('Executable versioned comments (/*! ... */ or /*M! ... */) are not allowed in read-only SQL');
            }
            const end = sql.indexOf('*/', i + 2);
            if (end === -1) {
                throw new Error('Unterminated block comment in SQL');
            }
            const nested = sql.indexOf('/*', i + 2);
            if (nested !== -1 && nested < end) {
                throw new Error('Nested block comments are not allowed in read-only SQL');
            }
            i = end + 2;
            stripped += ' ';
            continue;
        }

        // Reject PostgreSQL Unicode-escaped identifiers/strings (`U&"..."` / `U&'...'`) which can hide denylisted function names.
        if (!isMysql && (ch === 'U' || ch === 'u') && next === '&') {
            const prevCh = i > 0 ? sql[i - 1] : '';
            const c2 = i + 2 < len ? sql[i + 2] : '';
            const prevIsIdent = Boolean(prevCh) && isIdentPart(prevCh);
            if (!prevIsIdent && (c2 === '"' || c2 === '\'')) {
                throw new Error('PostgreSQL Unicode-escaped identifiers/strings (U&"..." / U&\'...\') are not allowed in read-only SQL');
            }
        }

        // PostgreSQL escape string literal: E'...' / e'...'
        if (!isMysql && (ch === 'E' || ch === 'e') && next === '\'') {
            const prevCh = i > 0 ? sql[i - 1] : '';
            const prevIsIdent = Boolean(prevCh) && isIdentPart(prevCh);
            if (!prevIsIdent) {
                let j = i + 2;
                let closed = false;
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
                        closed = true;
                        break;
                    }
                    j += 1;
                }
                if (!closed) {
                    throw new Error('Unterminated escape string literal in SQL');
                }
                stripped += sql.slice(i, j);
                tokens.push({ kind: 'other', upper: '' });
                i = j;
                continue;
            }
        }

        // Single-quoted string literal: '...'
        // In PostgreSQL (standard_conforming_strings=on), backslash is literal inside plain '...'.
        if (ch === '\'') {
            let j = i + 1;
            let closed = false;
            while (j < len) {
                if (allowBackslashInQuoted && sql[j] === '\\' && j + 1 < len) {
                    j += 2;
                    continue;
                }
                if (sql[j] === '\'') {
                    if (j + 1 < len && sql[j + 1] === '\'') {
                        j += 2;
                        continue;
                    }
                    j += 1;
                    closed = true;
                    break;
                }
                j += 1;
            }
            if (!closed) {
                throw new Error('Unterminated string literal in SQL');
            }
            stripped += sql.slice(i, j);
            tokens.push({ kind: 'other', upper: '' });
            i = j;
            continue;
        }

        // Double-quoted identifier (PG / ANSI_QUOTES) or string (MySQL default): "..."
        if (ch === '"') {
            let j = i + 1;
            let closed = false;
            let content = '';
            while (j < len) {
                if (allowBackslashInQuoted && sql[j] === '\\' && j + 1 < len) {
                    content += sql[j + 1];
                    j += 2;
                    continue;
                }
                if (sql[j] === '"') {
                    if (j + 1 < len && sql[j + 1] === '"') {
                        content += '"';
                        j += 2;
                        continue;
                    }
                    j += 1;
                    closed = true;
                    break;
                }
                content += sql[j];
                j += 1;
            }
            if (!closed) {
                throw new Error('Unterminated double-quoted literal or identifier in SQL');
            }
            stripped += sql.slice(i, j);
            tokens.push({ kind: 'ident', upper: content.trim().toUpperCase() });
            i = j;
            continue;
        }

        // Backtick-quoted identifier: `...`
        if (ch === '`') {
            let j = i + 1;
            let closed = false;
            let content = '';
            while (j < len) {
                if (sql[j] === '`' && j + 1 < len && sql[j + 1] === '`') {
                    content += '`';
                    j += 2;
                    continue;
                }
                if (sql[j] === '`') {
                    j += 1;
                    closed = true;
                    break;
                }
                content += sql[j];
                j += 1;
            }
            if (!closed) {
                throw new Error('Unterminated backtick-quoted identifier in SQL');
            }
            stripped += sql.slice(i, j);
            tokens.push({ kind: 'ident', upper: content.trim().toUpperCase() });
            i = j;
            continue;
        }

        // PostgreSQL dollar-quoted string: $tag$...$tag$ (supports non-ASCII tag chars; never starts mid-identifier)
        if (!isMysql && ch === '$') {
            const match = sql.slice(i).match(/^\$(?:(?:[A-Za-z_]|[^\x00-\x7f])(?:[A-Za-z0-9_]|[^\x00-\x7f])*)?\$/);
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

        if (isIdentStart(ch)) {
            let j = i + 1;
            while (j < len && isIdentPart(sql[j])) j += 1;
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

function validateTokenizedReadOnlySql(tokens: SqlWordToken[]): ValidatedReadOnlySql['statementKind'] {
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
        if (tok.kind === 'word' && FORBIDDEN_KEYWORDS.has(tok.upper)) {
            throw new Error(`Keyword "${tok.upper}" is not allowed in read-only SQL mode`);
        }

        // Check dangerous function calls: both unquoted word and quoted identifier followed by '('
        if (tok.kind === 'word' || tok.kind === 'ident') {
            const nextTok = effectiveTokens[idx + 1];
            if (nextTok?.kind === 'lparen' && FORBIDDEN_FUNCTION_NAMES.has(tok.upper)) {
                throw new Error(`Function "${tok.upper}()" is not allowed in read-only SQL mode`);
            }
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

    return first.upper === 'DESC' ? 'DESCRIBE' : (first.upper as ValidatedReadOnlySql['statementKind']);
}

export function validateReadOnlySql(rawSql: string, dialect?: DirectSqlDialect): ValidatedReadOnlySql {
    const trimmed = String(rawSql ?? '').trim();
    if (!trimmed) {
        throw new Error('SQL query is empty');
    }
    if (trimmed.length > MAX_SQL_LENGTH) {
        throw new Error(`SQL query exceeds maximum length of ${MAX_SQL_LENGTH} characters`);
    }

    let statementKind: ValidatedReadOnlySql['statementKind'];
    if (dialect === 'postgresql') {
        const { tokens } = tokenizeSqlOutsideLiterals(trimmed, 'postgresql', { backslashEscapes: false });
        statementKind = validateTokenizedReadOnlySql(tokens);
    } else if (dialect === 'mysql') {
        // MySQL executor pins session sql_mode without NO_BACKSLASH_ESCAPES / ANSI_QUOTES,
        // so standard MySQL backslash-escape lexing matches the server 1:1 without false-rejecting `\'`.
        const { tokens } = tokenizeSqlOutsideLiterals(trimmed, 'mysql', { backslashEscapes: true });
        statementKind = validateTokenizedReadOnlySql(tokens);
    } else {
        // Dialect-agnostic call: query must be valid and safe under BOTH PostgreSQL and MySQL lexers.
        const { tokens: pgTokens } = tokenizeSqlOutsideLiterals(trimmed, 'postgresql', { backslashEscapes: false });
        statementKind = validateTokenizedReadOnlySql(pgTokens);
        const { tokens: myTokens } = tokenizeSqlOutsideLiterals(trimmed, 'mysql', { backslashEscapes: true });
        validateTokenizedReadOnlySql(myTokens);
    }

    // Strip a single trailing semicolon cleanly for execution (safe inside PG cursor / MySQL query)
    const normalizedSql = trimmed.replace(/;\s*$/, '').trim();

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
