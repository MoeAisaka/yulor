import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { VENDOR_URLS } from '@/utils/lmc/vendorVersions';
import { createWorkerClient, type WorkerRpcClient } from '@/utils/lmc/workerClient';
import { t } from '@/text';
import { MutedText, SearchInput, ToolButton, Toolbar, ViewerShell } from './viewerParts';

type Item = { name: string; ddl: string; rowCount?: number | null; tableName?: string };
type Schema = { tables: Item[]; views: Item[]; indexes: Item[] };
type Rows = { tableName?: string; page?: number; pageSize?: number; hasMore?: boolean; columns: string[]; rows: (string | null)[][]; truncated?: boolean; elapsedMs?: number; isQuery?: boolean };
const OPEN_TIMEOUT = 20_000;
const QUERY_TIMEOUT = 5_000;

function csv(name: string, columns: string[], rows: (string | null)[][]) {
    const quote = (value: string | null) => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const url = URL.createObjectURL(new Blob([[columns, ...rows].map(row => row.map(quote).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = `${name || 'query'}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function SqlitePreviewView({ data, name, fill }: { data: ArrayBuffer; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const source = React.useRef(data);
    source.current = data;
    const client = React.useRef<WorkerRpcClient | null>(null);
    const mounted = React.useRef(true);
    const [schema, setSchema] = React.useState<Schema | null>(null);
    const [active, setActive] = React.useState<Item | null>(null);
    const [rows, setRows] = React.useState<Rows | null>(null);
    const [query, setQuery] = React.useState('');
    const [error, setError] = React.useState<string | null>(null);
    const [running, setRunning] = React.useState(false);

    const reopen = React.useCallback(async () => {
        client.current?.dispose();
        client.current = null;
        if (!mounted.current) return null;
        const next = createWorkerClient(new Worker(VENDOR_URLS.sqljsWorker));
        client.current = next;
        try {
            const bytes = source.current.slice(0);
            const value = await next.call<Schema>({ type: 'open', buffer: bytes }, [bytes], OPEN_TIMEOUT);
            if (!mounted.current) {
                next.dispose();
                if (client.current === next) client.current = null;
                return null;
            }
            setSchema(value);
            return next;
        } catch (err) {
            next.dispose();
            if (client.current === next) client.current = null;
            throw err;
        }
    }, []);

    React.useEffect(() => {
        mounted.current = true;
        reopen().catch(err => {
            if (mounted.current) setError(err instanceof Error ? err.message : String(err));
        });
        return () => {
            mounted.current = false;
            client.current?.dispose();
            client.current = null;
        };
    }, [data, reopen]);

    const recoverIfClosed = React.useCallback(async (err: unknown) => {
        if (!mounted.current) return;
        const message = err instanceof Error ? err.message : String(err);
        if (/timed out|closed|terminated/i.test(message)) {
            try { await reopen(); } catch { /* surface original timeout/error */ }
        }
    }, [reopen]);

    const browse = React.useCallback(async (item: Item, page = 0, sortColumn: string | null = null, sortDir: 'asc' | 'desc' = 'asc') => {
        try {
            setError(null);
            setActive(item);
            const activeClient = client.current ?? await reopen();
            if (!activeClient || !mounted.current) return;
            const value = await activeClient.call<Rows>({ type: 'browse', tableName: item.name, page, sortColumn, sortDir }, [], QUERY_TIMEOUT);
            if (mounted.current && value) setRows({ ...value, isQuery: false });
        } catch (err) {
            if (mounted.current) setError(err instanceof Error ? err.message : String(err));
            await recoverIfClosed(err);
        }
    }, [reopen, recoverIfClosed]);

    const run = async () => {
        try {
            setRunning(true);
            setError(null);
            const activeClient = client.current ?? await reopen();
            if (!activeClient || !mounted.current) return;
            const value = await activeClient.call<Rows>({ type: 'query', sql: query }, [], QUERY_TIMEOUT);
            if (mounted.current && value) setRows({ ...value, page: 0, hasMore: false, isQuery: true });
        } catch (err) {
            if (mounted.current) setError(err instanceof Error ? err.message : String(err));
            await recoverIfClosed(err);
        } finally {
            if (mounted.current) setRunning(false);
        }
    };

    const entities = schema ? [...schema.tables, ...schema.views, ...schema.indexes] : [];
    return <ViewerShell fill={fill}>
        <Toolbar theme={theme}>
            <SearchInput theme={theme} label={t('lmc.filePreview.sqlQuery')} value={query} onChange={setQuery} />
            <ToolButton theme={theme} label={t('lmc.filePreview.runQuery')} disabled={running || !query.trim()} onClick={run} />
            {rows && <ToolButton theme={theme} label={t('lmc.filePreview.downloadCsv')} onClick={() => csv(active?.name || name.replace(/\.[^.]+$/, '') || 'query', rows.columns, rows.rows)} />}
        </Toolbar>
        {error && <div role="alert"><MutedText theme={theme}>{error}</MutedText></div>}
        <div style={{ display: 'flex', flex: fill ? 1 : undefined, minHeight: 0, gap: 12 }}>
            <aside aria-label={t('lmc.filePreview.databaseObjects')} style={{ flex: '0 0 min(220px, 35%)', overflow: 'auto', borderRight: `1px solid ${theme.colors.divider}`, paddingRight: 8 }}>
                {entities.map(item => <button key={`${item.name}-${item.tableName ?? ''}`} type="button" onClick={() => (item.rowCount === undefined && !schema?.views.some(view => view.name === item.name) ? setActive(item) : browse(item))} style={{ display: 'block', width: '100%', textAlign: 'left', background: active?.name === item.name ? theme.colors.surfaceHigh : 'transparent', border: 0, color: theme.colors.text, padding: '7px 4px', overflowWrap: 'anywhere', cursor: 'pointer' }}>{item.name}{item.rowCount !== undefined ? ` (${item.rowCount ?? '?'})` : ''}</button>)}
            </aside>
            <main style={{ flex: 1, minWidth: 0, overflow: 'auto' }}>
                {active?.ddl && <pre style={{ whiteSpace: 'pre-wrap', color: theme.colors.textSecondary, fontSize: 12 }}>{active.ddl}</pre>}
                {rows && <Results theme={theme} rows={rows} onSort={column => active && !rows.isQuery && browse(active, 0, column)} onPage={page => active && !rows.isQuery && browse(active, page)} />}
                {!rows && !error && <MutedText theme={theme}>{schema ? t('lmc.filePreview.databaseObjects') : t('lmc.filePreview.loadingDocument')}</MutedText>}
            </main>
        </div>
    </ViewerShell>;
}

function Results({ theme, rows, onSort, onPage }: { theme: ReturnType<typeof useUnistyles>['theme']; rows: Rows; onSort(column: string): void; onPage(page: number): void }) {
    const pageNum = Number.isFinite(rows.page) ? Number(rows.page) : 0;
    return <>
        <table aria-label="SQLite results" style={{ borderCollapse: 'collapse', width: '100%', color: theme.colors.text, fontSize: 13 }}>
            <thead>
                <tr>{rows.columns.map(column => <th key={column} style={{ textAlign: 'left', borderBottom: `1px solid ${theme.colors.divider}`, padding: 8 }}>
                    {rows.isQuery
                        ? <span>{column}</span>
                        : <button type="button" onClick={() => onSort(column)} style={{ border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit' }}>{column}</button>}
                </th>)}</tr>
            </thead>
            <tbody>
                {rows.rows.map((row, index) => <tr key={index}>{row.map((cell, column) => <td key={column} style={{ borderBottom: `1px solid ${theme.colors.divider}`, padding: 8, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{cell ?? 'NULL'}</td>)}</tr>)}
            </tbody>
        </table>
        {rows.truncated && <div role="status" style={{ paddingTop: 6 }}><MutedText theme={theme}>{t('lmc.savedFiles.previewTableSample')}</MutedText></div>}
        {!rows.isQuery && <div style={{ paddingTop: 8, display: 'flex', alignItems: 'center', gap: 8 }}>
            <ToolButton theme={theme} label={t('lmc.filePreview.previousPage')} disabled={pageNum <= 0} onClick={() => onPage(pageNum - 1)}>‹</ToolButton>
            <span role="status" style={{ color: theme.colors.textSecondary }}>{pageNum + 1}</span>
            <ToolButton theme={theme} label={t('lmc.filePreview.nextPage')} disabled={!rows.hasMore} onClick={() => onPage(pageNum + 1)}>›</ToolButton>
        </div>}
    </>;
}
