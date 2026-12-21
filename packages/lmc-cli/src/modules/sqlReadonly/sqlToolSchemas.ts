import { z } from 'zod';

export const DEFAULT_SQL_ROW_LIMIT = 200;
export const MAX_SQL_ROW_LIMIT = 1000;
export const DEFAULT_SQL_TIMEOUT_MS = 15_000;
export const MAX_SQL_TIMEOUT_MS = 60_000;

export const SQL_READONLY_TOOL_NAMES = [
    'sql_list_tables',
    'sql_describe_table',
    'sql_query',
    'sql_explain',
    'sql_get_audit_trail',
] as const;

export const SQL_READONLY_TOOL_DEFS = {
    sql_list_tables: {
        description: 'List tables and views in the configured read-only MySQL or PostgreSQL database with estimated row counts and comments.',
        title: 'List SQL Tables',
        inputSchema: {
            schema: z.string().max(128).optional().describe('Optional database/schema name (defaults to the connection default database/schema)'),
            pattern: z.string().max(128).optional().describe('Optional case-insensitive substring filter for table names'),
            limit: z.number().int().min(1).max(500).optional().describe('Maximum number of tables to return (default 100, max 500)'),
            database: z.string().max(64).optional().describe('Optional SQL MCP serverName selector when multiple direct SQL databases are configured'),
        },
    },
    sql_describe_table: {
        description: 'Inspect columns, types, indexes, and DDL for a table in the configured read-only MySQL or PostgreSQL database.',
        title: 'Describe SQL Table',
        inputSchema: {
            table: z.string().min(1).max(256).describe('Table name (e.g. "orders" or "analytics.orders")'),
            schema: z.string().max(128).optional().describe('Optional schema/database name if not included in table'),
            database: z.string().max(64).optional().describe('Optional SQL MCP serverName selector when multiple direct SQL databases are configured'),
        },
    },
    sql_query: {
        description: 'Execute a single read-only SQL statement (SELECT / WITH / SHOW / DESCRIBE / EXPLAIN) inside a strictly read-only database transaction with timeout and row cap.',
        title: 'Run Read-Only SQL Query',
        inputSchema: {
            sql: z.string().min(1).max(65536).describe('Single read-only SQL statement (SELECT, WITH ... SELECT, SHOW, DESCRIBE, or EXPLAIN)'),
            limit: z.number().int().min(1).max(MAX_SQL_ROW_LIMIT).optional().describe(`Maximum rows to return (default ${DEFAULT_SQL_ROW_LIMIT}, max ${MAX_SQL_ROW_LIMIT})`),
            timeout_ms: z.number().int().min(1000).max(MAX_SQL_TIMEOUT_MS).optional().describe(`Query timeout in milliseconds (default ${DEFAULT_SQL_TIMEOUT_MS}, max ${MAX_SQL_TIMEOUT_MS})`),
            database: z.string().max(64).optional().describe('Optional SQL MCP serverName selector when multiple direct SQL databases are configured'),
        },
    },
    sql_explain: {
        description: 'Inspect the query execution plan (EXPLAIN) for a read-only SELECT / WITH statement without modifying data.',
        title: 'Explain SQL Query Plan',
        inputSchema: {
            sql: z.string().min(1).max(65536).describe('Read-only SELECT / WITH query (with or without leading EXPLAIN)'),
            timeout_ms: z.number().int().min(1000).max(MAX_SQL_TIMEOUT_MS).optional().describe(`Timeout in milliseconds (default ${DEFAULT_SQL_TIMEOUT_MS}, max ${MAX_SQL_TIMEOUT_MS})`),
            database: z.string().max(64).optional().describe('Optional SQL MCP serverName selector when multiple direct SQL databases are configured'),
        },
    },
    sql_get_audit_trail: {
        description: 'Export the in-session audit trail of executed read-only SQL queries (exact SQL, database alias, dialect, row counts, truncation flags, timing, and redacted permission/query errors) together with a ready-to-save reproducible .sql script.',
        title: 'Get SQL Audit Trail',
        inputSchema: {
            database: z.string().max(64).optional().describe('Optional SQL MCP serverName filter when multiple direct SQL databases are configured'),
            include_errors: z.boolean().optional().describe('Include failed or permission-denied query attempts (default true)'),
            include_explain: z.boolean().optional().describe('Include sql_explain calls in addition to sql_query calls (default false)'),
            limit: z.number().int().min(1).max(50).optional().describe('Maximum recent entries to return (default 30, max 50)'),
        },
    },
};
