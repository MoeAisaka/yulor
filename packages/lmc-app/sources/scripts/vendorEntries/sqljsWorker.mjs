/* global importScripts, initSqlJs */
importScripts('./sql-wasm-browser.js');

const SQLITE_MAGIC = 'SQLite format 3\0';
const MAX_QUERY_ROWS = 2000;
const PAGE_SIZE = 100;
const MAX_CELL_CHARS = 2000;

let sqlInitPromise = null;
let db = null;

function getSql() {
    if (!sqlInitPromise) {
        sqlInitPromise = initSqlJs({
            locateFile: (file) => `./${file}`,
        });
    }
    return sqlInitPromise;
}

function checkMagic(bytes) {
    if (bytes.byteLength < 100) return false;
    for (let i = 0; i < SQLITE_MAGIC.length; i += 1) {
        if (bytes[i] !== SQLITE_MAGIC.charCodeAt(i)) return false;
    }
    return true;
}

function quoteIdent(ident) {
    return `"${String(ident).replace(/"/g, '""')}"`;
}

function formatCell(value) {
    if (value === null || value === undefined) return null;
    if (value instanceof Uint8Array) {
        const preview = Array.from(value.subarray(0, 16))
            .map((b) => b.toString(16).padStart(2, '0'))
            .join('');
        return `<BLOB ${value.byteLength}B 0x${preview}${value.byteLength > 16 ? '…' : ''}>`;
    }
    const str = String(value);
    return str.length > MAX_CELL_CHARS ? `${str.slice(0, MAX_CELL_CHARS)}…` : str;
}

/**
 * Strips SQL comments and string literals to verify the statement is a single,
 * strictly read-only query (SELECT / WITH ... SELECT / EXPLAIN / read-only PRAGMA).
 */
function stripCommentsAndStrings(sql) {
    let out = '';
    let i = 0;
    while (i < sql.length) {
        const ch = sql[i];
        const next = sql[i + 1];
        if (ch === '-' && next === '-') {
            i += 2;
            while (i < sql.length && sql[i] !== '\n') i += 1;
            out += ' ';
            continue;
        }
        if (ch === '/' && next === '*') {
            i += 2;
            while (i + 1 < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1;
            i += 2;
            out += ' ';
            continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') {
            const q = ch;
            i += 1;
            while (i < sql.length) {
                if (sql[i] === q) {
                    if (sql[i + 1] === q) { i += 2; continue; }
                    i += 1;
                    break;
                }
                i += 1;
            }
            out += " '' ";
            continue;
        }
        out += ch;
        i += 1;
    }
    return out.trim();
}

const READONLY_PRAGMA_RE = /^pragma\s+(table_info|table_xinfo|index_list|index_info|foreign_key_list|database_list|encoding|page_size|user_version|application_id)\s*(?:\([^)]*\))?$/i;
// Block write/DDL/transaction/extension keywords without false-positively rejecting
// read-only functions like `SELECT replace(...)` or column names like `commit`/`release`.
const FORBIDDEN_KEYWORDS_RE = /\b(insert|update|delete|drop|alter|create|attach|detach|vacuum|reindex|load_extension)\b|\breplace\s+into\b/i;
const FORBIDDEN_LEADING_RE = /^(replace|begin|commit|rollback|savepoint|release)\b/i;

function assertReadOnlySingleStatement(rawSql) {
    const trimmed = String(rawSql ?? '').trim();
    if (!trimmed) throw new Error('Empty SQL query');
    if (trimmed.length > 16_000) throw new Error('SQL query too long');
    const stripped = stripCommentsAndStrings(trimmed).replace(/;+\s*$/, '');
    if (stripped.includes(';')) throw new Error('Only a single read-only SQL statement is allowed');
    if (FORBIDDEN_LEADING_RE.test(stripped) || FORBIDDEN_KEYWORDS_RE.test(stripped)) {
        throw new Error('Write and DDL statements are blocked in read-only preview');
    }
    if (/^(select|with|explain(\s+query\s+plan)?)\b/i.test(stripped)) return trimmed.replace(/;+\s*$/, '');
    if (READONLY_PRAGMA_RE.test(stripped)) return trimmed.replace(/;+\s*$/, '');
    throw new Error('Only SELECT, WITH, EXPLAIN, and read-only PRAGMA statements are allowed');
}

const MAX_RESULT_CHARS = 8_000_000;

function runBoundedQuery(sql, params = [], maxRows = MAX_QUERY_ROWS) {
    const stmt = db.prepare(sql);
    try {
        if (params.length) stmt.bind(params);
        const columns = stmt.getColumnNames();
        const rows = [];
        let truncated = false;
        let totalChars = 0;
        while (stmt.step()) {
            if (rows.length >= maxRows) {
                truncated = true;
                break;
            }
            const formatted = stmt.get().map(formatCell);
            for (const c of formatted) totalChars += c ? c.length : 0;
            if (totalChars > MAX_RESULT_CHARS) {
                truncated = true;
                break;
            }
            rows.push(formatted);
        }
        return { columns, rows, truncated };
    } finally {
        stmt.free();
    }
}

function inspectSchema() {
    const items = runBoundedQuery(
        `SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('table', 'view', 'index') AND name NOT LIKE 'sqlite_%' ORDER BY type, name`,
        [],
        1000,
    );
    const tables = [];
    const views = [];
    const indexes = [];
    for (const row of items.rows) {
        const [type, name, tblName, ddl] = row;
        if (!name) continue;
        if (type === 'table') {
            let rowCount = null;
            try {
                const cnt = runBoundedQuery(`SELECT COUNT(*) FROM ${quoteIdent(name)}`, [], 1);
                rowCount = Number(cnt.rows[0]?.[0] ?? 0);
            } catch {
                rowCount = null;
            }
            tables.push({ name, ddl: ddl || '', rowCount });
        } else if (type === 'view') {
            views.push({ name, ddl: ddl || '' });
        } else if (type === 'index') {
            indexes.push({ name, tableName: tblName || '', ddl: ddl || '' });
        }
    }
    return { tables, views, indexes };
}

self.onmessage = async (event) => {
    const { id, type, buffer, tableName, page = 0, sortColumn = null, sortDir = 'asc', sql = '' } = event.data || {};
    try {
        if (type === 'open') {
            if (db) { db.close(); db = null; }
            const bytes = new Uint8Array(buffer);
            if (!checkMagic(bytes)) throw new Error('Not a valid SQLite 3 database');
            const SQL = await getSql();
            db = new SQL.Database(bytes);
            // Enforce read-only query mode inside SQLite engine as defense in depth.
            try { db.run('PRAGMA query_only = ON'); } catch { /* ignore if unsupported */ }
            const schema = inspectSchema();
            self.postMessage({ id, ok: true, result: schema });
            return;
        }
        if (type === 'browse') {
            if (!db) throw new Error('Database not loaded');
            const exists = runBoundedQuery(
                `SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?`,
                [String(tableName || '')],
                1,
            );
            if (!exists.rows.length) throw new Error('Table or view not found');
            const safeTable = quoteIdent(tableName);
            const info = runBoundedQuery(`PRAGMA table_info(${safeTable})`, [], 500);
            const colNames = info.rows.map((r) => String(r[1]));
            const validCols = new Set(colNames);
            // Project columns through SQLite-side length guards so views/tables returning
            // hundreds of megabytes per BLOB/TEXT cell are truncated inside SQLite before crossing WASM->JS.
            const selectList = colNames.length
                ? colNames.map((col) => {
                    const q = quoteIdent(col);
                    return `CASE WHEN typeof(${q})='blob' AND length(${q})>65536 THEN '<BLOB ' || length(${q}) || 'B>' WHEN typeof(${q})='text' AND length(${q})>${MAX_CELL_CHARS} THEN substr(${q},1,${MAX_CELL_CHARS}) || '…' ELSE ${q} END AS ${q}`;
                }).join(', ')
                : '*';
            let orderClause = '';
            if (sortColumn && validCols.has(String(sortColumn))) {
                orderClause = ` ORDER BY ${quoteIdent(sortColumn)} ${sortDir === 'desc' ? 'DESC' : 'ASC'}`;
            }
            const safePage = Math.max(0, Math.floor(Number(page) || 0));
            const offset = safePage * PAGE_SIZE;
            const res = runBoundedQuery(
                `SELECT ${selectList} FROM ${safeTable}${orderClause} LIMIT ${PAGE_SIZE + 1} OFFSET ${offset}`,
                [],
                PAGE_SIZE + 1,
            );
            const hasMore = res.rows.length > PAGE_SIZE;
            const rows = hasMore ? res.rows.slice(0, PAGE_SIZE) : res.rows;
            self.postMessage({
                id,
                ok: true,
                result: {
                    tableName,
                    page: safePage,
                    pageSize: PAGE_SIZE,
                    hasMore,
                    columns: res.columns,
                    rows,
                },
            });
            return;
        }
        if (type === 'query') {
            if (!db) throw new Error('Database not loaded');
            const safeSql = assertReadOnlySingleStatement(sql);
            const startedAt = performance.now();
            const res = runBoundedQuery(safeSql, [], MAX_QUERY_ROWS);
            const elapsedMs = Math.round(performance.now() - startedAt);
            self.postMessage({
                id,
                ok: true,
                result: { ...res, page: 0, pageSize: MAX_QUERY_ROWS, hasMore: false, elapsedMs },
            });
            return;
        }
        if (type === 'close') {
            if (db) { db.close(); db = null; }
            self.postMessage({ id, ok: true });
            return;
        }
        throw new Error('Unknown SQLite worker command');
    } catch (error) {
        self.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
};
