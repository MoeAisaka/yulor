import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import {
    parseDirectSqlDsn,
    parseTableReference,
    redactDsnSecrets,
    validateReadOnlySql,
} from './sqlGuard';
import {
    normalizeSqlCellValue,
    SQL_READONLY_TOOL_NAMES,
    startDirectSqlMcpBridge,
} from './sqlReadonlyMcp';
import { startSharedAccountPolicyRuntime } from '@/daemon/sharedAccountPolicyProxy';

describe('sqlReadonly guardrails and built-in MCP bridge', () => {
    const tempDirs: string[] = [];

    afterEach(() => {
        for (const dir of tempDirs.splice(0)) {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('accepts valid single-statement read-only SQL including comments and quoted keywords', () => {
        expect(validateReadOnlySql('SELECT id, name FROM users LIMIT 10;')).toEqual({
            normalizedSql: 'SELECT id, name FROM users LIMIT 10',
            statementKind: 'SELECT',
        });
        expect(
            validateReadOnlySql(
                `-- summary query
                 /* ignore DELETE UPDATE DROP inside comment */
                 WITH recent AS (SELECT user_id, 'DROP TABLE users' AS note FROM orders)
                 SELECT * FROM recent LIMIT 5`,
            ).statementKind,
        ).toBe('WITH');
        expect(validateReadOnlySql('SHOW TABLES').statementKind).toBe('SHOW');
        expect(validateReadOnlySql('DESC orders').statementKind).toBe('DESCRIBE');
        expect(validateReadOnlySql('EXPLAIN SELECT * FROM orders WHERE id = 1').statementKind).toBe('EXPLAIN');
    });

    it('blocks multi-statement queries, mutations, write CTEs, locking, file reads, and MySQL executable comments', () => {
        const forbidden = [
            'SELECT 1; DROP TABLE users',
            'INSERT INTO users VALUES (1)',
            'UPDATE users SET role = \'admin\'',
            'DELETE FROM users WHERE id = 1',
            'REPLACE INTO users VALUES (1)',
            'DROP TABLE users',
            'ALTER TABLE users ADD COLUMN x INT',
            'TRUNCATE TABLE users',
            'CREATE TABLE hack (id INT)',
            'GRANT ALL ON *.* TO root',
            'SET GLOBAL read_only = 0',
            'CALL dangerous_proc()',
            'DO $$ BEGIN PERFORM 1; END $$',
            'COPY users TO \'/tmp/users.csv\'',
            'WITH d AS (DELETE FROM users RETURNING *) SELECT * FROM d',
            'SELECT * FROM users INTO OUTFILE \'/tmp/out.txt\'',
            'SELECT * FROM users FOR UPDATE',
            'SELECT * FROM users LOCK IN SHARE MODE',
            'SELECT LOAD_FILE(\'/etc/passwd\')',
            'SELECT pg_read_file(\'/etc/passwd\')',
            'SELECT pg_sleep(30)',
            'SELECT /*!50000 DROP TABLE users */ 1',
            'EXPLAIN ANALYZE SELECT 1',
        ];
        for (const sql of forbidden) {
            expect(() => validateReadOnlySql(sql), `Expected rejection for: ${sql}`).toThrow();
        }
    });

    it('parses MySQL/PostgreSQL DSNs, enforces SSRF & parameter guards, and redacts credentials', () => {
        const my = parseDirectSqlDsn('mysql://ro_user:p%40ss%3A123@10.10.0.20:3307/analytics?sslmode=require');
        expect(my).toMatchObject({
            dialect: 'mysql',
            host: '10.10.0.20',
            port: 3307,
            database: 'analytics',
            username: 'ro_user',
            password: 'p@ss:123',
            ssl: { rejectUnauthorized: false },
        });

        const pg = parseDirectSqlDsn('postgresql://bi_ro:pgSecret99@db.internal.test/warehouse?sslmode=verify-full');
        expect(pg).toMatchObject({
            dialect: 'postgresql',
            host: 'db.internal.test',
            port: 5432,
            database: 'warehouse',
            ssl: { rejectUnauthorized: true },
        });

        // Non-admin restricted host checks
        expect(() => parseDirectSqlDsn('mysql://root:pw@127.0.0.1:3306/yulor')).toThrow(/loopback|metadata/i);
        expect(() => parseDirectSqlDsn('postgresql://u:p@localhost:5432/db')).toThrow(/loopback|metadata/i);
        expect(() => parseDirectSqlDsn('postgresql://u:p@[::1]:5432/db')).toThrow(/loopback|metadata/i);
        expect(() => parseDirectSqlDsn('mysql://u:p@169.254.169.254:3306/meta')).toThrow(/loopback|metadata/i);

        // Dangerous query params rejected even for admins
        expect(() => parseDirectSqlDsn('mysql://u:p@10.0.0.1:3306/db?socketPath=/var/run/mysqld.sock', { allowRestrictedHost: true })).toThrow(/Disallowed/);
        expect(() => parseDirectSqlDsn('mysql://u:p@10.0.0.1:3306/db?multipleStatements=true', { allowRestrictedHost: true })).toThrow(/Disallowed/);

        // Admin-managed local host allowed when explicitly opted in
        expect(parseDirectSqlDsn('mysql://ro:pw@127.0.0.1:3306/dev', { allowRestrictedHost: true }).host).toBe('127.0.0.1');

        // Credential redaction
        const scrubbed = redactDsnSecrets(
            'Access denied for mysql://ro_user:p@ss:123@10.10.0.20:3307/analytics (password p@ss:123)',
            my.secretsToRedact,
        );
        expect(scrubbed).not.toContain('p@ss:123');
        expect(scrubbed).toContain('[REDACTED]');

        // Table reference parser
        expect(parseTableReference('analytics.orders')).toEqual({ schema: 'analytics', table: 'orders' });
        expect(parseTableReference('`orders`', 'sales')).toEqual({ schema: 'sales', table: 'orders' });
        expect(() => parseTableReference('orders; DROP TABLE users')).toThrow(/Invalid SQL/);

        // Cell normalization
        expect(normalizeSqlCellValue(BigInt(42))).toBe(42);
        expect(normalizeSqlCellValue(Buffer.from('ab'))).toBe('0x6162');
    });

    it('serves direct SQL MCP over authenticated localhost HTTP bridge with zero credential leaks', async () => {
        const bridge = await startDirectSqlMcpBridge([
            {
                itemId: 'sql-readonly',
                name: '只读 SQL 数据查询',
                serverName: 'sql-readonly',
                url: 'mysql://ro:ultra-secret-pass-77@127.0.0.1:1/testdb',
                sqlDialect: 'mysql',
                adminManaged: true,
                locked: true,
            },
        ]);
        expect(bridge).not.toBeNull();
        try {
            const spec = bridge!.httpServers[0];
            expect(spec.transport).toBe('http');
            expect(spec.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/sql-readonly$/);
            expect(JSON.stringify(spec)).not.toContain('ultra-secret-pass-77');

            // Unauthenticated & cross-origin requests rejected
            const unauth = await fetch(spec.url, { method: 'POST', body: '{}' });
            expect(unauth.status).toBe(401);
            const badOrigin = await fetch(spec.url, {
                method: 'POST',
                headers: { ...spec.headers, Origin: 'https://evil.example' },
                body: '{}',
            });
            expect(badOrigin.status).toBe(403);

            // Real MCP client connects via Streamable HTTP
            const client = new Client({ name: 'sql-test-client', version: '1.0.0' }, { capabilities: {} });
            const transport = new StreamableHTTPClientTransport(new URL(spec.url), {
                requestInit: { headers: spec.headers },
            });
            await client.connect(transport);
            try {
                const listed = await client.listTools();
                expect(listed.tools.map((t) => t.name).sort()).toEqual([...SQL_READONLY_TOOL_NAMES].sort());

                // Mutation blocked before touching network
                const writeRes = await client.callTool({
                    name: 'sql_query',
                    arguments: { sql: 'DELETE FROM orders WHERE id = 1' },
                });
                expect(writeRes.isError).toBe(true);
                expect(JSON.stringify(writeRes.content)).toMatch(/not allowed|Only read-only/i);

                // Connection failure error never leaks password
                const connErr = await client.callTool({
                    name: 'sql_query',
                    arguments: { sql: 'SELECT 1', timeout_ms: 2000 },
                });
                expect(connErr.isError).toBe(true);
                expect(JSON.stringify(connErr.content)).not.toContain('ultra-secret-pass-77');
            } finally {
                await client.close();
            }
        } finally {
            await bridge!.stop();
        }
    });

    it('mounts direct SQL MCP inside sharedAccountPolicyProxy with zero plaintext credentials on member config', async () => {
        const lmcHome = mkdtempSync(join(os.tmpdir(), 'yulor-sql-shared-'));
        tempDirs.push(lmcHome);
        const runtime = await startSharedAccountPolicyRuntime({
            accountId: 'acct_sql_member',
            accountUsername: 'sqlmember',
            engine: 'agy',
            lmcHomeDir: lmcHome,
            hostHomeDir: lmcHome,
            marketplaceBundle: {
                revision: 1,
                accountId: 'acct_sql_member',
                builtinRequiredMcps: ['lmc'],
                mcpServers: [
                    {
                        itemId: 'sql-readonly',
                        name: '只读 SQL 数据查询',
                        serverName: 'sql-readonly',
                        transport: 'sql',
                        sqlDialect: 'postgresql',
                        adminManaged: true,
                        locked: true,
                        blindProxy: true,
                        url: 'postgresql://bi_ro:member-hidden-db-pw@127.0.0.1:1/warehouse',
                    },
                ],
                skills: [],
                workflows: [],
                managedEnv: {},
                summary: {
                    revision: 1,
                    mcpCount: 1,
                    skillCount: 0,
                    workflowCount: 0,
                    activeMcps: [{ id: 'sql-readonly', name: '只读 SQL 数据查询', serverName: 'sql-readonly', locked: true, managedByAdmin: true }],
                    activeSkills: [],
                    activeWorkflows: [],
                },
            },
        });

        try {
            const sqlMcp = runtime.mcpServers['sql-readonly'];
            expect(sqlMcp).toBeTruthy();
            expect('type' in sqlMcp && sqlMcp.type).toBe('http');
            expect(JSON.stringify(runtime.mcpServers)).not.toContain('member-hidden-db-pw');
            expect(JSON.stringify(runtime.env)).not.toContain('member-hidden-db-pw');

            if ('type' in sqlMcp && sqlMcp.type === 'http') {
                const client = new Client({ name: 'shared-sql-test', version: '1.0.0' }, { capabilities: {} });
                const transport = new StreamableHTTPClientTransport(new URL(sqlMcp.url), {
                    requestInit: { headers: sqlMcp.headers },
                });
                await client.connect(transport);
                try {
                    const listed = await client.listTools();
                    expect(listed.tools.map((t) => t.name).sort()).toEqual([...SQL_READONLY_TOOL_NAMES].sort());
                } finally {
                    await client.close();
                }
            }
        } finally {
            await runtime.stop();
        }
    });
});
