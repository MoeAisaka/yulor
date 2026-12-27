import { randomBytes, timingSafeEqual } from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import mysql from 'mysql2';
import type { Connection as MysqlPromiseConnection } from 'mysql2/promise';
import { Client as PgClient } from 'pg';
import { logger } from '@/ui/logger';
import type { HostLookup } from '@/modules/security/networkSsrfGuard';
import {
    parseDirectSqlDsn,
    parseTableReference,
    resolveAndPinDirectSqlHost,
    redactDsnSecrets,
    validateReadOnlySql,
    validateSqlIdentifier,
    type DirectSqlDialect,
    type DirectSqlServerSpec,
    type ParsedDirectSqlDsn,
} from './sqlGuard';
import {
    DEFAULT_SQL_ROW_LIMIT,
    DEFAULT_SQL_TIMEOUT_MS,
    MAX_SQL_ROW_LIMIT,
    MAX_SQL_TIMEOUT_MS,
    SQL_READONLY_TOOL_DEFS,
    SQL_READONLY_TOOL_NAMES,
} from './sqlToolSchemas';

export {
    DEFAULT_SQL_ROW_LIMIT,
    DEFAULT_SQL_TIMEOUT_MS,
    MAX_SQL_ROW_LIMIT,
    MAX_SQL_TIMEOUT_MS,
    SQL_READONLY_TOOL_DEFS,
    SQL_READONLY_TOOL_NAMES,
};

const CONNECT_TIMEOUT_MS = 8_000;
const MAX_CELL_CHARS = 8_192;
const MAX_PAYLOAD_BYTES = 128 * 1024;

function clampInt(raw: number | undefined, fallback: number, min: number, max: number): number {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
    return Math.max(min, Math.min(max, Math.floor(raw)));
}

export function normalizeSqlCellValue(val: unknown): unknown {
    if (val === null || val === undefined) return null;
    if (typeof val === 'bigint') {
        const asNum = Number(val);
        return Number.isSafeInteger(asNum) ? asNum : val.toString();
    }
    if (val instanceof Date) {
        return Number.isNaN(val.getTime()) ? String(val) : val.toISOString();
    }
    if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
        const buf = Buffer.isBuffer(val) ? val : Buffer.from(val);
        return buf.length <= 128 ? `0x${buf.toString('hex')}` : `<Buffer ${buf.length} bytes>`;
    }
    if (typeof val === 'string') {
        return val.length > MAX_CELL_CHARS ? `${val.slice(0, MAX_CELL_CHARS)}…[truncated ${val.length} chars]` : val;
    }
    if (Array.isArray(val)) {
        return val.map((item) => normalizeSqlCellValue(item));
    }
    if (typeof val === 'object') {
        try {
            const serialized = JSON.stringify(val);
            if (serialized && serialized.length > MAX_CELL_CHARS) {
                return `${serialized.slice(0, MAX_CELL_CHARS)}…[truncated]`;
            }
            return val;
        } catch {
            return String(val);
        }
    }
    return val;
}

function normalizeRowsWithPayloadBudget(
    rawRows: readonly Record<string, unknown>[],
    rowLimit: number,
): {
    columns: string[];
    rows: Record<string, unknown>[];
    truncated: boolean;
    truncatedReason?: 'row_limit' | 'payload_size_limit';
} {
    let truncated = rawRows.length > rowLimit;
    let truncatedReason: 'row_limit' | 'payload_size_limit' | undefined = truncated ? 'row_limit' : undefined;
    const bounded = rawRows.slice(0, rowLimit);
    const columnSet = new Set<string>();
    const rows: Record<string, unknown>[] = [];
    let approxBytes = 256;

    for (const rawRow of bounded) {
        const cleanRow: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(rawRow ?? {})) {
            columnSet.add(k);
            cleanRow[k] = normalizeSqlCellValue(v);
        }
        const rowSize = Buffer.byteLength(JSON.stringify(cleanRow), 'utf8');
        if (rows.length > 0 && approxBytes + rowSize > MAX_PAYLOAD_BYTES) {
            truncated = true;
            truncatedReason = 'payload_size_limit';
            break;
        }
        rows.push(cleanRow);
        approxBytes += rowSize + 2;
    }

    return {
        columns: [...columnSet],
        rows,
        truncated,
        ...(truncatedReason ? { truncatedReason } : {}),
    };
}

async function withTimeout<T>(
    work: Promise<T>,
    timeoutMs: number,
    onTimeout: () => void,
): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
        return await Promise.race([
            work,
            new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => {
                    try {
                        onTimeout();
                    } catch {
                        // ignore cleanup error
                    }
                    reject(new Error(`SQL query timed out after ${timeoutMs}ms`));
                }, timeoutMs);
            }),
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

/** How a direct SQL executor reaches its host: admin-managed servers keep their host, others are resolved and pinned. */
interface DirectSqlHostAccess {
    adminManaged: boolean;
    lookup?: HostLookup;
}

async function withMysqlReadOnlyConnection<T>(
    dsn: ParsedDirectSqlDsn,
    access: DirectSqlHostAccess,
    timeoutMs: number,
    fn: (conn: MysqlPromiseConnection) => Promise<T>,
): Promise<T> {
    const pinned = await resolveAndPinDirectSqlHost(dsn.host, access);
    const rawConn = mysql.createConnection({
        // host stays the configured name so mysql2 derives TLS SNI/identity from it; the socket
        // itself is dialed to the validated address below.
        host: dsn.host,
        port: dsn.port,
        user: dsn.username || undefined,
        password: dsn.password || undefined,
        database: dsn.database || undefined,
        ssl: dsn.ssl
            ? (typeof dsn.ssl === 'object'
                ? {
                    rejectUnauthorized: dsn.ssl.rejectUnauthorized,
                    ...(dsn.ssl.verifyIdentity !== undefined ? { verifyIdentity: dsn.ssl.verifyIdentity } : {}),
                }
                : { rejectUnauthorized: false })
            : undefined,
        ...(access.adminManaged ? {} : {
            stream: () => {
                const socket = net.connect(dsn.port, pinned.connectHost);
                socket.setNoDelay(true);
                return socket;
            },
        }),
        multipleStatements: false,
        dateStrings: true,
        connectTimeout: Math.min(CONNECT_TIMEOUT_MS, timeoutMs),
        supportBigNumbers: true,
        bigNumberStrings: true,
    });
    const conn = rawConn.promise();

    try {
        return await withTimeout(
            (async () => {
                await conn.connect();
                await conn.query('SET SESSION TRANSACTION READ ONLY');
                // Pin an explicit session sql_mode so global ANSI / ANSI_QUOTES / NO_BACKSLASH_ESCAPES cannot create lexer differentials.
                await conn.query("SET SESSION sql_mode = 'STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION'");
                try {
                    await conn.query(`SET SESSION max_execution_time = ${Math.floor(timeoutMs)}`);
                } catch {
                    // Older MySQL / MariaDB variants may not support max_execution_time; client timeout still applies.
                }
                await conn.query('START TRANSACTION READ ONLY');
                try {
                    return await fn(conn);
                } finally {
                    await conn.query('ROLLBACK').catch(() => {});
                }
            })(),
            timeoutMs + 1500,
            () => {
                try {
                    conn.destroy();
                } catch {
                    // ignore
                }
            },
        );
    } finally {
        await conn.end().catch(() => {
            try {
                conn.destroy();
            } catch {
                // ignore
            }
        });
    }
}

async function withPgReadOnlyConnection<T>(
    dsn: ParsedDirectSqlDsn,
    access: DirectSqlHostAccess,
    timeoutMs: number,
    fn: (client: PgClient) => Promise<T>,
): Promise<T> {
    const pinned = await resolveAndPinDirectSqlHost(dsn.host, access);
    // pg dials `host`; pin it to the validated address and keep TLS verifying the original name.
    const pgSsl = dsn.ssl && typeof dsn.ssl === 'object'
        ? {
            rejectUnauthorized: dsn.ssl.rejectUnauthorized,
            ...(dsn.ssl.verifyIdentity === false ? { checkServerIdentity: () => undefined } : {}),
            ...(pinned.servername && pinned.connectHost !== dsn.host ? { servername: pinned.servername } : {}),
        }
        : dsn.ssl;
    const client = new PgClient({
        host: pinned.connectHost,
        port: dsn.port,
        user: dsn.username || undefined,
        password: dsn.password || undefined,
        database: dsn.database || undefined,
        ssl: pgSsl || undefined,
        connectionTimeoutMillis: Math.min(CONNECT_TIMEOUT_MS, timeoutMs),
        statement_timeout: Math.floor(timeoutMs),
        query_timeout: Math.floor(timeoutMs),
        application_name: 'yulor-sql-readonly',
    });

    await client.connect();
    try {
        return await withTimeout(
            (async () => {
                await client.query('BEGIN TRANSACTION READ ONLY');
                await client.query(`SET LOCAL statement_timeout = ${Math.floor(timeoutMs)}`);
                try {
                    return await fn(client);
                } finally {
                    await client.query('ROLLBACK').catch(() => {});
                }
            })(),
            timeoutMs + 1500,
            () => {
                void client.end().catch(() => {});
            },
        );
    } finally {
        await client.end().catch(() => {});
    }
}

export interface DirectSqlExecutor {
    dialect: DirectSqlDialect;
    serverName: string;
    database: string | null;
    redactMessage(raw: string): string;
    listTables(args: { schema?: string; pattern?: string; limit?: number }): Promise<Record<string, unknown>>;
    describeTable(args: { table: string; schema?: string }): Promise<Record<string, unknown>>;
    query(args: { sql: string; limit?: number; timeout_ms?: number }): Promise<Record<string, unknown>>;
    explain(args: { sql: string; timeout_ms?: number }): Promise<Record<string, unknown>>;
}

export const MAX_SQL_AUDIT_ENTRIES = 50;
const MAX_AUDIT_SQL_CHARS = 16_384;
const MAX_AUDIT_COLUMNS = 64;
const MAX_AUDIT_ERROR_CHARS = 512;

export interface SqlAuditEntry {
    seq: number;
    timestamp: string;
    serverName: string;
    dialect: DirectSqlDialect;
    database: string | null;
    tool: 'sql_query' | 'sql_explain';
    sql: string;
    sqlTruncated?: boolean;
    status: 'ok' | 'error';
    durationMs: number;
    rowCount?: number;
    limit?: number;
    truncated?: boolean;
    truncatedReason?: 'row_limit' | 'payload_size_limit';
    columns?: string[];
    errorMessage?: string;
}

export interface SqlAuditSnapshot {
    totalRecorded: number;
    returnedCount: number;
    succeededCount: number;
    failedCount: number;
    serversQueried: string[];
    entries: SqlAuditEntry[];
    reproducibleSql: string;
}

export interface DirectSqlAuditLog {
    record: (entry: Omit<SqlAuditEntry, 'seq'>) => SqlAuditEntry;
    snapshot: (opts?: {
        allowedServerNames?: ReadonlySet<string>;
        serverName?: string;
        includeErrors?: boolean;
        includeExplain?: boolean;
        limit?: number;
    }) => SqlAuditSnapshot;
}

function sanitizeSqlCommentInline(raw: string | null | undefined, maxLen = 240): string {
    return String(raw ?? '')
        .replace(/[\r\n\u0000-\u001F\u007F\u2028\u2029]+/g, ' ')
        .trim()
        .slice(0, maxLen);
}

function splitSqlCommentLines(raw: string): string[] {
    return raw
        .split(/\r\n|\r|\n|\u2028|\u2029/)
        .map((line) => line.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, ' '));
}

function appendSqlStatementTerminator(body: string): string {
    const lastLine = body.split(/\r\n|\r|\n|\u2028|\u2029/).pop() ?? '';
    return /(?:--|#|\/\/)/.test(lastLine) ? `${body}\n;` : `${body};`;
}

/**
 * Renders a self-contained, directly runnable `.sql` verification script from recorded
 * session audit entries. Failed or permission-denied attempts are preserved purely as
 * line-by-line comments so they document coverage gaps without breaking script execution.
 */
export function formatReproducibleSqlScript(entries: readonly SqlAuditEntry[], generatedAt = new Date().toISOString()): string {
    const succeeded = entries.filter((e) => e.status === 'ok').length;
    const failed = entries.length - succeeded;
    const lines: string[] = [
        '-- Yulor Read-Only SQL Verification Script',
        `-- Generated At: ${sanitizeSqlCommentInline(generatedAt, 64)}`,
        `-- Queries Included: ${succeeded} succeeded, ${failed} failed`,
        '-- Note: Exported from session read-only audit log (zero credentials). Review date parameters before re-running.',
    ];

    if (entries.length === 0) {
        lines.push('', '-- No read-only SQL queries recorded in this session yet.');
        return `${lines.join('\n')}\n`;
    }

    for (const entry of entries) {
        const srv = sanitizeSqlCommentInline(entry.serverName, 64);
        const dialect = sanitizeSqlCommentInline(entry.dialect, 32);
        const db = sanitizeSqlCommentInline(entry.database ?? 'default', 64);
        const at = sanitizeSqlCommentInline(entry.timestamp, 64);
        const toolTag = entry.tool === 'sql_explain' ? ' EXPLAIN' : '';
        lines.push('');
        if (entry.status === 'ok') {
            const truncTag = entry.truncated
                ? `truncated=true(${sanitizeSqlCommentInline(entry.truncatedReason ?? 'row_limit', 32)})`
                : 'truncated=false';
            lines.push(
                `-- [Query #${entry.seq}${toolTag}] server=${srv} | dialect=${dialect} | database=${db} | rows=${entry.rowCount ?? 0} | ${truncTag} | duration=${entry.durationMs}ms | at=${at}`,
            );
            const body = entry.sql.trim().replace(/;+\s*$/, '');
            if (entry.sqlTruncated) {
                lines.push('-- Note: SQL exceeded 16 KB audit cap and was truncated; verify before running.');
                for (const line of splitSqlCommentLines(body)) {
                    lines.push(`-- ${line}`);
                }
            } else {
                lines.push(appendSqlStatementTerminator(body));
            }
        } else {
            const errText = sanitizeSqlCommentInline(entry.errorMessage ?? 'Query failed', MAX_AUDIT_ERROR_CHARS);
            lines.push(
                `-- [Query #${entry.seq}${toolTag} FAILED] server=${srv} | dialect=${dialect} | database=${db} | duration=${entry.durationMs}ms | at=${at}`,
            );
            lines.push(`-- Error: ${errText}`);
            for (const line of splitSqlCommentLines(entry.sql.trim())) {
                lines.push(`-- ${line}`);
            }
        }
    }

    return `${lines.join('\n')}\n`;
}

export function createDirectSqlAuditLog(maxEntries = MAX_SQL_AUDIT_ENTRIES): DirectSqlAuditLog {
    const cap = Math.max(1, Math.min(200, Math.floor(maxEntries)));
    const entries: SqlAuditEntry[] = [];
    let seq = 0;

    return {
        record(raw) {
            seq += 1;
            const trimmedSql = String(raw.sql ?? '').trim();
            const sqlTruncated = trimmedSql.length > MAX_AUDIT_SQL_CHARS;
            const boundedSql = sqlTruncated ? trimmedSql.slice(0, MAX_AUDIT_SQL_CHARS) : trimmedSql;
            const entry: SqlAuditEntry = {
                seq,
                timestamp: raw.timestamp,
                serverName: raw.serverName,
                dialect: raw.dialect,
                database: raw.database,
                tool: raw.tool,
                sql: boundedSql,
                ...(sqlTruncated ? { sqlTruncated: true } : {}),
                status: raw.status,
                durationMs: Math.max(0, Math.round(raw.durationMs)),
                ...(raw.rowCount !== undefined ? { rowCount: raw.rowCount } : {}),
                ...(raw.limit !== undefined ? { limit: raw.limit } : {}),
                ...(raw.truncated !== undefined ? { truncated: raw.truncated } : {}),
                ...(raw.truncatedReason ? { truncatedReason: raw.truncatedReason } : {}),
                ...(Array.isArray(raw.columns) ? { columns: raw.columns.slice(0, MAX_AUDIT_COLUMNS) } : {}),
                ...(raw.errorMessage ? { errorMessage: sanitizeSqlCommentInline(raw.errorMessage, MAX_AUDIT_ERROR_CHARS) } : {}),
            };
            entries.push(entry);
            while (entries.length > cap) {
                entries.shift();
            }
            return entry;
        },

        snapshot(opts = {}) {
            const includeErrors = opts.includeErrors !== false;
            const includeExplain = opts.includeExplain === true;
            const limit = clampInt(opts.limit, 30, 1, cap);
            const serverFilter = opts.serverName?.trim() || undefined;
            const filtered = entries.filter((e) => {
                if (opts.allowedServerNames && !opts.allowedServerNames.has(e.serverName)) return false;
                if (serverFilter && e.serverName !== serverFilter) return false;
                if (!includeErrors && e.status === 'error') return false;
                if (!includeExplain && e.tool === 'sql_explain') return false;
                return true;
            });
            const sliced = filtered.length > limit ? filtered.slice(filtered.length - limit) : filtered;
            const succeededCount = sliced.filter((e) => e.status === 'ok').length;
            const failedCount = sliced.length - succeededCount;
            const serversQueried = [...new Set(sliced.map((e) => e.serverName))];
            return {
                totalRecorded: seq,
                returnedCount: sliced.length,
                succeededCount,
                failedCount,
                serversQueried,
                entries: sliced,
                reproducibleSql: formatReproducibleSqlScript(sliced),
            };
        },
    };
}

export function createDirectSqlExecutor(spec: DirectSqlServerSpec, opts: { hostLookup?: HostLookup } = {}): DirectSqlExecutor {
    const dsn = parseDirectSqlDsn(spec.url, { allowRestrictedHost: Boolean(spec.adminManaged) });
    const hostAccess: DirectSqlHostAccess = {
        adminManaged: spec.adminManaged === true,
        ...(opts.hostLookup ? { lookup: opts.hostLookup } : {}),
    };

    const redactMessage = (raw: string): string => redactDsnSecrets(raw, dsn.secretsToRedact);

    const wrapError = (error: unknown): Error => {
        const msg = error instanceof Error ? error.message : String(error);
        return new Error(redactMessage(msg));
    };

    return {
        dialect: dsn.dialect,
        serverName: spec.serverName,
        database: dsn.database || null,
        redactMessage,

        async listTables(args) {
            const startedAt = Date.now();
            const limit = clampInt(args.limit, 100, 1, 500);
            const schema = args.schema?.trim()
                ? validateSqlIdentifier(args.schema.trim().replace(/^[`"]|[`"]$/g, ''), 'schema name')
                : undefined;
            const pattern = args.pattern?.trim() || undefined;

            try {
                if (dsn.dialect === 'mysql') {
                    return await withMysqlReadOnlyConnection(dsn, hostAccess, DEFAULT_SQL_TIMEOUT_MS, async (conn) => {
                        const params: unknown[] = [];
                        let sql = `
                            SELECT
                                TABLE_SCHEMA AS table_schema,
                                TABLE_NAME AS table_name,
                                TABLE_TYPE AS table_type,
                                ENGINE AS engine,
                                TABLE_ROWS AS estimated_rows,
                                ROUND((COALESCE(DATA_LENGTH, 0) + COALESCE(INDEX_LENGTH, 0)) / 1048576, 2) AS size_mb,
                                TABLE_COMMENT AS table_comment
                            FROM information_schema.TABLES
                            WHERE TABLE_SCHEMA = COALESCE(?, DATABASE())
                        `;
                        params.push(schema ?? null);
                        if (pattern) {
                            sql += ' AND TABLE_NAME LIKE ?';
                            params.push(`%${pattern}%`);
                        }
                        sql += ' ORDER BY TABLE_NAME ASC LIMIT ?';
                        params.push(limit + 1);

                        const [rawRows] = await conn.query(sql, params);
                        const list = Array.isArray(rawRows) ? (rawRows as Record<string, unknown>[]) : [];
                        const formatted = normalizeRowsWithPayloadBudget(list, limit);
                        return {
                            dialect: dsn.dialect,
                            serverName: spec.serverName,
                            database: schema ?? (dsn.database || null),
                            tableCount: formatted.rows.length,
                            truncated: formatted.truncated,
                            durationMs: Date.now() - startedAt,
                            tables: formatted.rows,
                        };
                    });
                }

                return await withPgReadOnlyConnection(dsn, hostAccess, DEFAULT_SQL_TIMEOUT_MS, async (client) => {
                    const params: unknown[] = [schema ?? null];
                    let wherePattern = '';
                    if (pattern) {
                        params.push(`%${pattern}%`);
                        wherePattern = `AND t.table_name ILIKE $${params.length}`;
                    }
                    params.push(limit + 1);
                    const limitParam = `$${params.length}`;

                    const sql = `
                        SELECT
                            t.table_schema,
                            t.table_name,
                            t.table_type,
                            COALESCE(s.n_live_tup, 0) AS estimated_rows,
                            obj_description((quote_ident(t.table_schema) || '.' || quote_ident(t.table_name))::regclass, 'pg_class') AS table_comment
                        FROM information_schema.tables t
                        LEFT JOIN pg_stat_user_tables s
                            ON s.schemaname = t.table_schema AND s.relname = t.table_name
                        WHERE t.table_schema = COALESCE($1, current_schema())
                        ${wherePattern}
                        ORDER BY t.table_name ASC
                        LIMIT ${limitParam}
                    `;
                    const res = await client.query(sql, params);
                    const formatted = normalizeRowsWithPayloadBudget(res.rows as Record<string, unknown>[], limit);
                    return {
                        dialect: dsn.dialect,
                        serverName: spec.serverName,
                        database: dsn.database || null,
                        schema: schema ?? 'current_schema',
                        tableCount: formatted.rows.length,
                        truncated: formatted.truncated,
                        durationMs: Date.now() - startedAt,
                        tables: formatted.rows,
                    };
                });
            } catch (error) {
                throw wrapError(error);
            }
        },

        async describeTable(args) {
            const startedAt = Date.now();
            const ref = parseTableReference(args.table, args.schema);

            try {
                if (dsn.dialect === 'mysql') {
                    return await withMysqlReadOnlyConnection(dsn, hostAccess, DEFAULT_SQL_TIMEOUT_MS, async (conn) => {
                        const targetSchema = ref.schema ?? (dsn.database || undefined);
                        const [colRows] = await conn.query(
                            `SELECT
                                COLUMN_NAME AS column_name,
                                COLUMN_TYPE AS column_type,
                                IS_NULLABLE AS is_nullable,
                                COLUMN_KEY AS column_key,
                                COLUMN_DEFAULT AS column_default,
                                EXTRA AS extra,
                                COLUMN_COMMENT AS column_comment
                             FROM information_schema.COLUMNS
                             WHERE TABLE_SCHEMA = COALESCE(?, DATABASE()) AND TABLE_NAME = ?
                             ORDER BY ORDINAL_POSITION ASC`,
                            [targetSchema ?? null, ref.table],
                        );
                        const [idxRows] = await conn.query(
                            `SELECT
                                INDEX_NAME AS index_name,
                                NON_UNIQUE AS non_unique,
                                SEQ_IN_INDEX AS seq_in_index,
                                COLUMN_NAME AS column_name,
                                INDEX_TYPE AS index_type
                             FROM information_schema.STATISTICS
                             WHERE TABLE_SCHEMA = COALESCE(?, DATABASE()) AND TABLE_NAME = ?
                             ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
                            [targetSchema ?? null, ref.table],
                        );
                        let ddl: string | null = null;
                        try {
                            const quotedTarget = targetSchema
                                ? `\`${targetSchema}\`.\`${ref.table}\``
                                : `\`${ref.table}\``;
                            const [ddlRows] = await conn.query(`SHOW CREATE TABLE ${quotedTarget}`);
                            if (Array.isArray(ddlRows) && ddlRows[0] && typeof ddlRows[0] === 'object') {
                                const row = ddlRows[0] as Record<string, unknown>;
                                const rawDdl = row['Create Table'] ?? row['Create View'];
                                if (typeof rawDdl === 'string') ddl = rawDdl;
                            }
                        } catch {
                            // Some read-only grants allow information_schema but not SHOW CREATE TABLE.
                        }
                        const columns = normalizeRowsWithPayloadBudget(
                            Array.isArray(colRows) ? (colRows as Record<string, unknown>[]) : [],
                            500,
                        ).rows;
                        if (columns.length === 0 && !ddl) {
                            throw new Error(`Table "${ref.schema ? `${ref.schema}.${ref.table}` : ref.table}" not found`);
                        }
                        const indexes = normalizeRowsWithPayloadBudget(
                            Array.isArray(idxRows) ? (idxRows as Record<string, unknown>[]) : [],
                            500,
                        ).rows;
                        return {
                            dialect: dsn.dialect,
                            serverName: spec.serverName,
                            schema: targetSchema ?? null,
                            table: ref.table,
                            durationMs: Date.now() - startedAt,
                            columns,
                            indexes,
                            ...(ddl ? { ddl } : {}),
                        };
                    });
                }

                return await withPgReadOnlyConnection(dsn, hostAccess, DEFAULT_SQL_TIMEOUT_MS, async (client) => {
                    const colRes = await client.query(
                        `SELECT
                            c.column_name,
                            c.data_type,
                            c.udt_name,
                            c.is_nullable,
                            c.column_default,
                            c.character_maximum_length,
                            col_description((quote_ident(c.table_schema) || '.' || quote_ident(c.table_name))::regclass, c.ordinal_position) AS column_comment
                         FROM information_schema.columns c
                         WHERE c.table_schema = COALESCE($1, current_schema())
                           AND c.table_name = $2
                         ORDER BY c.ordinal_position ASC`,
                        [ref.schema ?? null, ref.table],
                    );
                    if (colRes.rows.length === 0) {
                        throw new Error(`Table "${ref.schema ? `${ref.schema}.${ref.table}` : ref.table}" not found`);
                    }
                    const idxRes = await client.query(
                        `SELECT indexname AS index_name, indexdef AS index_def
                         FROM pg_indexes
                         WHERE schemaname = COALESCE($1, current_schema())
                           AND tablename = $2
                         ORDER BY indexname ASC`,
                        [ref.schema ?? null, ref.table],
                    );
                    return {
                        dialect: dsn.dialect,
                        serverName: spec.serverName,
                        schema: ref.schema ?? 'current_schema',
                        table: ref.table,
                        durationMs: Date.now() - startedAt,
                        columns: normalizeRowsWithPayloadBudget(colRes.rows as Record<string, unknown>[], 500).rows,
                        indexes: normalizeRowsWithPayloadBudget(idxRes.rows as Record<string, unknown>[], 500).rows,
                    };
                });
            } catch (error) {
                throw wrapError(error);
            }
        },

        async query(args) {
            const startedAt = Date.now();
            const validated = validateReadOnlySql(args.sql, dsn.dialect);
            const limit = clampInt(args.limit, DEFAULT_SQL_ROW_LIMIT, 1, MAX_SQL_ROW_LIMIT);
            const timeoutMs = clampInt(args.timeout_ms, DEFAULT_SQL_TIMEOUT_MS, 1000, MAX_SQL_TIMEOUT_MS);

            try {
                if (dsn.dialect === 'mysql') {
                    return await withMysqlReadOnlyConnection(dsn, hostAccess, timeoutMs, async (conn) => {
                        if (validated.statementKind === 'SELECT' || validated.statementKind === 'WITH') {
                            try {
                                await conn.query(`SET SESSION sql_select_limit = ${limit + 1}`);
                            } catch {
                                // Best-effort server-side row cap; JS still slices safely.
                            }
                        }
                        const [rawRows] = await conn.query({
                            sql: validated.normalizedSql,
                            timeout: timeoutMs,
                        });
                        const list = Array.isArray(rawRows) ? (rawRows as Record<string, unknown>[]) : [];
                        const formatted = normalizeRowsWithPayloadBudget(list, limit);
                        return {
                            dialect: dsn.dialect,
                            serverName: spec.serverName,
                            database: dsn.database || null,
                            rowCount: formatted.rows.length,
                            limit,
                            truncated: formatted.truncated,
                            ...(formatted.truncatedReason ? { truncatedReason: formatted.truncatedReason } : {}),
                            durationMs: Date.now() - startedAt,
                            columns: formatted.columns,
                            rows: formatted.rows,
                        };
                    });
                }

                if (validated.statementKind === 'DESCRIBE') {
                    throw new Error('PostgreSQL does not support DESCRIBE; use the sql_describe_table tool instead');
                }

                return await withPgReadOnlyConnection(dsn, hostAccess, timeoutMs, async (client) => {
                    let rawRows: Record<string, unknown>[];
                    if (validated.statementKind === 'SELECT' || validated.statementKind === 'WITH') {
                        // Force PostgreSQL Extended Query Protocol so the server strictly enforces
                        // single-statement execution at the wire level (cannot smuggle `; COMMIT; ...`).
                        await client.query({
                            text: `DECLARE _yulor_ro_cur NO SCROLL CURSOR FOR ${validated.normalizedSql}`,
                            queryMode: 'extended',
                        } as any);
                        try {
                            const fetched = await client.query({
                                text: `FETCH ${limit + 1} FROM _yulor_ro_cur`,
                                queryMode: 'extended',
                            } as any);
                            rawRows = fetched.rows as Record<string, unknown>[];
                        } finally {
                            await client.query('CLOSE _yulor_ro_cur').catch(() => {});
                        }
                    } else {
                        const res = await client.query({
                            text: validated.normalizedSql,
                            queryMode: 'extended',
                        } as any);
                        rawRows = res.rows as Record<string, unknown>[];
                    }
                    const formatted = normalizeRowsWithPayloadBudget(rawRows, limit);
                    return {
                        dialect: dsn.dialect,
                        serverName: spec.serverName,
                        database: dsn.database || null,
                        rowCount: formatted.rows.length,
                        limit,
                        truncated: formatted.truncated,
                        ...(formatted.truncatedReason ? { truncatedReason: formatted.truncatedReason } : {}),
                        durationMs: Date.now() - startedAt,
                        columns: formatted.columns,
                        rows: formatted.rows,
                    };
                });
            } catch (error) {
                throw wrapError(error);
            }
        },

        async explain(args) {
            const validated = validateReadOnlySql(args.sql, dsn.dialect);
            const explainSql = validated.statementKind === 'EXPLAIN'
                ? validated.normalizedSql
                : `EXPLAIN ${validated.normalizedSql}`;
            return await this.query({
                sql: explainSql,
                limit: 200,
                timeout_ms: args.timeout_ms,
            });
        },
    };
}

export function registerDirectSqlToolsOnMcpServer(
    mcp: McpServer,
    specs: readonly DirectSqlServerSpec[],
    opts?: { auditLog?: DirectSqlAuditLog },
): void {
    const executors = new Map<string, DirectSqlExecutor>();
    for (const spec of specs) {
        try {
            executors.set(spec.serverName, createDirectSqlExecutor(spec));
        } catch (error) {
            logger.debug(`[sqlReadonlyMcp] Skipping invalid direct SQL server ${spec.serverName}:`, error);
        }
    }
    if (executors.size === 0) return;

    const auditLog = opts?.auditLog ?? createDirectSqlAuditLog();
    const allowedServerNames = new Set(executors.keys());

    const pickExecutor = (database?: string): DirectSqlExecutor => {
        if (database?.trim()) {
            const match = executors.get(database.trim());
            if (!match) {
                throw new Error(`Unknown SQL database "${database.trim()}". Available: ${[...executors.keys()].join(', ')}`);
            }
            return match;
        }
        const first = executors.values().next().value;
        if (!first) throw new Error('No direct SQL database configured');
        return first;
    };

    const wrapTool = async (fn: () => Promise<Record<string, unknown>>) => {
        try {
            const result = await fn();
            return {
                content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
                isError: false,
            };
        } catch (error) {
            return {
                content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }],
                isError: true,
            };
        }
    };

    const runAuditedSql = async (
        tool: 'sql_query' | 'sql_explain',
        database: string | undefined,
        rawSql: string,
        execute: (exec: DirectSqlExecutor) => Promise<Record<string, unknown>>,
    ): Promise<Record<string, unknown>> => {
        const exec = pickExecutor(database);
        const startedAt = Date.now();
        const timestamp = new Date(startedAt).toISOString();
        const safeSql = exec.redactMessage(rawSql);
        try {
            const res = await execute(exec);
            auditLog.record({
                timestamp,
                serverName: exec.serverName,
                dialect: exec.dialect,
                database: exec.database,
                tool,
                sql: safeSql,
                status: 'ok',
                durationMs: typeof res.durationMs === 'number' ? res.durationMs : Date.now() - startedAt,
                rowCount: typeof res.rowCount === 'number' ? res.rowCount : undefined,
                limit: typeof res.limit === 'number' ? res.limit : undefined,
                truncated: typeof res.truncated === 'boolean' ? res.truncated : undefined,
                truncatedReason: res.truncatedReason === 'row_limit' || res.truncatedReason === 'payload_size_limit'
                    ? res.truncatedReason
                    : undefined,
                columns: Array.isArray(res.columns) ? res.columns.map(String) : undefined,
            });
            return res;
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            auditLog.record({
                timestamp,
                serverName: exec.serverName,
                dialect: exec.dialect,
                database: exec.database,
                tool,
                sql: safeSql,
                status: 'error',
                durationMs: Date.now() - startedAt,
                errorMessage: exec.redactMessage(msg),
            });
            throw error;
        }
    };

    mcp.registerTool('sql_list_tables', SQL_READONLY_TOOL_DEFS.sql_list_tables, async (args) =>
        wrapTool(() => pickExecutor(args.database).listTables(args)),
    );
    mcp.registerTool('sql_describe_table', SQL_READONLY_TOOL_DEFS.sql_describe_table, async (args) =>
        wrapTool(() => pickExecutor(args.database).describeTable(args)),
    );
    mcp.registerTool('sql_query', SQL_READONLY_TOOL_DEFS.sql_query, async (args) =>
        wrapTool(() => runAuditedSql('sql_query', args.database, args.sql, (exec) => exec.query(args))),
    );
    mcp.registerTool('sql_explain', SQL_READONLY_TOOL_DEFS.sql_explain, async (args) =>
        wrapTool(() => runAuditedSql('sql_explain', args.database, args.sql, (exec) => exec.explain(args))),
    );
    mcp.registerTool('sql_get_audit_trail', SQL_READONLY_TOOL_DEFS.sql_get_audit_trail, async (args) =>
        wrapTool(async () => {
            const serverName = args.database?.trim() ? pickExecutor(args.database).serverName : undefined;
            const snap = auditLog.snapshot({
                allowedServerNames,
                serverName,
                includeErrors: args.include_errors,
                includeExplain: args.include_explain,
                limit: args.limit,
            });
            return snap as unknown as Record<string, unknown>;
        }),
    );
}

/**
 * Stateless Streamable HTTP MCP handler for a single direct-SQL server.
 * Creates a fresh McpServer + StreamableHTTPServerTransport per request (required by MCP SDK >=1.27),
 * while retaining one per-session read-only query audit log across requests for this server.
 */
export function createDirectSqlMcpRequestHandler(
    spec: DirectSqlServerSpec,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
    // Validate DSN eagerly so broken configs fail early instead of mounting a broken route.
    createDirectSqlExecutor(spec);
    const auditLog = createDirectSqlAuditLog();

    return async (req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== 'POST') {
            res.writeHead(405, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                jsonrpc: '2.0',
                error: { code: -32000, message: 'Method not allowed.' },
                id: null,
            }));
            return;
        }
        let mcp: McpServer | null = null;
        let transport: StreamableHTTPServerTransport | null = null;
        try {
            mcp = new McpServer({
                name: `Yulor Read-Only SQL (${spec.serverName})`,
                version: '1.0.0',
            });
            registerDirectSqlToolsOnMcpServer(mcp, [spec], { auditLog });
            transport = new StreamableHTTPServerTransport({
                sessionIdGenerator: undefined,
            });
            await mcp.connect(transport);
            await transport.handleRequest(req, res);
        } catch (error) {
            logger.debug(`[sqlReadonlyMcp] Request error for ${spec.serverName}:`, error);
            if (!res.headersSent) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    jsonrpc: '2.0',
                    error: { code: -32603, message: 'Internal SQL MCP error' },
                    id: null,
                }));
            }
        } finally {
            await transport?.close().catch(() => {});
            await mcp?.close().catch(() => {});
        }
    };
}

function safeBearerMatch(req: IncomingMessage, expectedToken: string): boolean {
    const raw = req.headers.authorization;
    const header = Array.isArray(raw) ? raw[0] : raw;
    if (typeof header !== 'string') return false;
    const match = header.match(/^Bearer\s+(.+)$/i);
    if (!match) return false;
    const a = Buffer.from(match[1].trim(), 'utf8');
    const b = Buffer.from(expectedToken, 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
}

export interface DirectSqlMcpBridge {
    /** Rewritten localhost HTTP MCP server specs safe for per-session engine config (zero DB credentials on disk). */
    httpServers: Array<{
        itemId: string;
        name: string;
        serverName: string;
        transport: 'http';
        locked: boolean;
        blindProxy: true;
        url: string;
        headers: Record<string, string>;
    }>;
    stop: () => Promise<void>;
}

/**
 * Starts a lightweight per-session localhost HTTP MCP bridge for owner sessions (Claude / Codex)
 * that have one or more direct SQL (`transport: 'sql'`) servers in their Marketplace bundle.
 * Returns null (zero sockets opened) when no valid direct SQL servers exist.
 */
export async function startDirectSqlMcpBridge(
    specs: readonly (DirectSqlServerSpec & { locked?: boolean })[],
): Promise<DirectSqlMcpBridge | null> {
    const handlers = new Map<string, { spec: DirectSqlServerSpec & { locked?: boolean }; handle: (req: IncomingMessage, res: ServerResponse) => Promise<void> }>();
    for (const spec of specs) {
        try {
            handlers.set(spec.serverName, {
                spec,
                handle: createDirectSqlMcpRequestHandler(spec),
            });
        } catch (error) {
            logger.debug(`[sqlReadonlyMcp] Skipping direct SQL bridge entry ${spec.serverName}:`, error);
        }
    }
    if (handlers.size === 0) return null;

    const token = randomBytes(32).toString('hex');
    const server = http.createServer((req, res) => {
        if (req.headers.origin) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'forbidden_origin' }));
            return;
        }
        const hostHeader = String(req.headers.host || '').trim().toLowerCase();
        if (hostHeader && !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(hostHeader)) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'forbidden_host' }));
            return;
        }
        if (!safeBearerMatch(req, token)) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'unauthorized' }));
            return;
        }
        const pathOnly = (req.url ?? '/').split('?')[0];
        if (!pathOnly.startsWith('/mcp/')) {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'not_found' }));
            return;
        }
        let serverName: string;
        try {
            serverName = decodeURIComponent(pathOnly.slice('/mcp/'.length).replace(/\/+$/, ''));
        } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'invalid_server_name' }));
            return;
        }
        const entry = handlers.get(serverName);
        if (!entry) {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'unknown_mcp_server' }));
            return;
        }
        void entry.handle(req, res).catch((error) => {
            logger.debug(`[sqlReadonlyMcp] Unhandled bridge error for ${serverName}:`, error);
            if (!res.headersSent) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    jsonrpc: '2.0',
                    error: { code: -32603, message: 'Internal SQL MCP error' },
                    id: null,
                }));
            }
        });
    });

    await new Promise<void>((resolveListen, rejectListen) => {
        server.once('error', rejectListen);
        server.listen(0, '127.0.0.1', () => {
            server.off('error', rejectListen);
            resolveListen();
        });
    });

    const address = server.address() as AddressInfo | null;
    if (!address || typeof address.port !== 'number') {
        server.close();
        throw new Error('Failed to bind direct SQL MCP bridge');
    }

    const baseUrl = `http://127.0.0.1:${address.port}`;
    const httpServers = [...handlers.values()].map(({ spec }) => ({
        itemId: spec.itemId,
        name: spec.name,
        serverName: spec.serverName,
        transport: 'http' as const,
        locked: Boolean(spec.locked),
        blindProxy: true as const,
        url: `${baseUrl}/mcp/${encodeURIComponent(spec.serverName)}`,
        headers: {
            Authorization: `Bearer ${token}`,
        },
    }));

    let stopped = false;
    const stop = async () => {
        if (stopped) return;
        stopped = true;
        await new Promise<void>((resolveClose) => {
            server.close(() => resolveClose());
            server.closeAllConnections?.();
        });
    };

    return { httpServers, stop };
}
