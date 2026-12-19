import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { lmcColors } from '@/components/lmc/lmcColors';
import type { XlsxPreview } from '@/utils/lmc/officePreview';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { getCurrentLanguage, t } from '@/text';
import { SearchInput, StatusText, ToolButton } from './previewChrome';

export const SHEET_PAGE_SIZE = 100;

/**
 * Workbook viewer for .xlsx, .xls and .ods. The first row stays in view as the
 * header. Searching narrows the rows and keeps their original row numbers.
 */
export function SpreadsheetPreviewView({ file, name, fill }: { file: XlsxPreview; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const copy = getV280CopyA(getCurrentLanguage()).preview;
    const [index, setIndex] = React.useState(0);
    const [query, setQuery] = React.useState('');
    const [page, setPage] = React.useState(0);
    const scroller = React.useRef<HTMLDivElement | null>(null);
    const sheet = file.sheets[Math.min(index, file.sheets.length - 1)];
    const needle = query.trim().toLowerCase();

    const { rows, matches, columns } = React.useMemo(() => {
        const source = sheet?.rows ?? [];
        let count = 0;
        let width = 1;
        const body: { row: string[]; number: number }[] = [];
        source.forEach((row, i) => {
            width = Math.max(width, row.length);
            const hits = needle ? row.reduce((sum, cell) => sum + (cell.toLowerCase().includes(needle) ? 1 : 0), 0) : 0;
            count += hits;
            if (i > 0 && (!needle || hits)) body.push({ row, number: i + 1 });
        });
        return { rows: body, matches: count, columns: width };
    }, [sheet, needle]);

    const pages = Math.max(1, Math.ceil(rows.length / SHEET_PAGE_SIZE));
    const current = Math.min(page, pages - 1);
    const visible = rows.slice(current * SHEET_PAGE_SIZE, (current + 1) * SHEET_PAGE_SIZE);
    const goTo = (next: number) => {
        setPage(next);
        scroller.current?.scrollTo?.({ top: 0 });
    };
    const selectSheet = (next: number) => {
        setIndex(next);
        goTo(0);
    };

    if (!sheet) return <Text style={{ color: theme.colors.textSecondary }}>{copy.emptyDocument}</Text>;

    const cellStyle = (text: string): React.CSSProperties => ({
        borderRight: `1px solid ${theme.colors.divider}`, borderBottom: `1px solid ${theme.colors.divider}`,
        padding: '6px 10px', verticalAlign: 'top', minWidth: '6ch', maxWidth: '48ch', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
        background: needle && text.toLowerCase().includes(needle) ? colors.brandSoft : undefined,
    });
    const numberStyle: React.CSSProperties = {
        position: 'sticky', left: 0, zIndex: 1, padding: '6px 8px', textAlign: 'right', verticalAlign: 'top', fontSize: 11, fontWeight: 400, userSelect: 'none',
        color: theme.colors.textSecondary, background: theme.colors.surfaceHigh, borderRight: `1px solid ${theme.colors.divider}`, borderBottom: `1px solid ${theme.colors.divider}`,
    };
    const header = sheet.rows[0] ?? [];
    const cells = (row: string[]) => Array.from({ length: columns }, (_, i) => row[i] ?? '');

    return <div style={{ display: 'flex', flexDirection: 'column', height: fill ? '100%' : undefined, minHeight: 0, minWidth: 0, padding: fill ? '0 12px' : undefined }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '8px 0', flexShrink: 0 }}>
            <SearchInput theme={theme} label={t('lmc.filePreview.searchCells')} value={query} onChange={value => { setQuery(value); goTo(0); }} />
            {needle && <StatusText theme={theme}>{matches ? t('lmc.filePreview.matchCount', { count: matches }) : t('lmc.filePreview.noMatches')}</StatusText>}
            {pages > 1 && <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto' }}>
                <ToolButton theme={theme} label={t('lmc.filePreview.previousPage')} disabled={current === 0} onClick={() => goTo(current - 1)}>‹</ToolButton>
                <StatusText theme={theme}>{t('lmc.filePreview.rowRange', { from: visible[0].number, to: visible[visible.length - 1].number, total: sheet.rows.length })}</StatusText>
                <ToolButton theme={theme} label={t('lmc.filePreview.nextPage')} disabled={current >= pages - 1} onClick={() => goTo(current + 1)}>›</ToolButton>
            </div>}
        </div>
        <div ref={scroller} tabIndex={0} role="region" aria-label={`${name} - ${sheet.name}`} style={{
            overflow: 'auto', maxWidth: '100%', maxHeight: fill ? undefined : 'min(60vh, 560px)', flex: fill ? 1 : undefined, minHeight: 0,
            border: sheet.rows.length ? `1px solid ${theme.colors.divider}` : 0, borderRadius: 8,
        }}>
            {sheet.rows.length
                // Collapsed borders scroll away from sticky cells, so each cell draws its own.
                ? <table aria-label={`${name} - ${sheet.name}`} style={{ borderCollapse: 'separate', borderSpacing: 0, minWidth: '100%', fontSize: 13, color: theme.colors.text }}>
                    <thead><tr>
                        <th scope="col" style={{ ...numberStyle, top: 0, zIndex: 3 }}>1</th>
                        {cells(header).map((cell, column) => <th key={column} scope="col" style={{
                            ...cellStyle(cell), position: 'sticky', top: 0, zIndex: 2, textAlign: 'left', fontWeight: 600, background: theme.colors.surfaceHigh,
                            color: needle && cell.toLowerCase().includes(needle) ? colors.brandInk : undefined,
                        }}>{cell}</th>)}
                    </tr></thead>
                    <tbody>{visible.map(({ row, number }) => <tr key={number}>
                        <th scope="row" style={numberStyle}>{number}</th>
                        {cells(row).map((cell, column) => <td key={column} style={cellStyle(cell)}>{cell}</td>)}
                    </tr>)}</tbody>
                </table>
                : <Text style={{ color: theme.colors.textSecondary }}>{copy.emptyDocument}</Text>}
        </div>
        {file.sheets.length > 1 && <div role="tablist" aria-label={copy.sheets} style={{ display: 'flex', gap: 4, overflowX: 'auto', padding: '8px 0', flexShrink: 0 }}>
            {file.sheets.map((item, i) => {
                const active = item === sheet;
                return <button key={i} type="button" role="tab" aria-selected={active} onClick={() => selectSheet(i)} style={{
                    flexShrink: 0, minHeight: 32, padding: '4px 12px', borderRadius: 8, cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', whiteSpace: 'nowrap',
                    border: `1px solid ${active ? colors.brandBorder : colors.border}`,
                    background: active ? colors.brandSoft : theme.colors.surface, color: active ? colors.brandInk : theme.colors.textSecondary,
                }}>{item.name}</button>;
            })}
        </div>}
        {(sheet.truncated || file.truncated) && <div style={{ padding: '4px 0 8px' }}><Text style={{ color: theme.colors.textSecondary, fontSize: 12 }}>{copy.truncated}</Text></div>}
    </div>;
}
