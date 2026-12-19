import * as React from 'react';
import type { useUnistyles } from 'react-native-unistyles';
import { lmcColors } from '@/components/lmc/lmcColors';
import type { OfficeImage } from '@/utils/lmc/officeMedia';
import type { DocxRun } from '@/utils/lmc/officeRuns';

/** Building blocks shared by the file viewers. They are web DOM, like the previews that use them. */
export type PreviewTheme = ReturnType<typeof useUnistyles>['theme'];

export const MONO_STACK = 'ui-monospace, SFMono-Regular, Menlo, monospace';

/** Copies text, resolving to whether the browser allowed it. */
export async function copyText(text: string): Promise<boolean> {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        return false;
    }
}

/** Small segmented toggle used by the preview toolbars. */
export function Segmented<T extends string>({ theme, label, value, options, onChange }: {
    theme: PreviewTheme; label: string; value: T; options: { id: T; label: string }[]; onChange: (value: T) => void;
}) {
    const colors = lmcColors(theme);
    return <div role="radiogroup" aria-label={label} style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 2, padding: 2, borderRadius: 8, border: `1px solid ${colors.border}`, background: theme.colors.surface }}>
        {options.map(option => {
            const active = option.id === value;
            return <button key={option.id} type="button" role="radio" aria-checked={active} onClick={() => onChange(option.id)} style={{
                minHeight: 28, padding: '3px 10px', borderRadius: 6, border: 0, cursor: 'pointer', fontSize: 12.5, fontFamily: 'inherit',
                background: active ? colors.brand : 'transparent', color: active ? colors.onBrand : theme.colors.textSecondary, fontWeight: active ? 600 : 400,
            }}>{option.label}</button>;
        })}
    </div>;
}

export function Toolbar({ theme, children }: { theme: PreviewTheme; children: React.ReactNode }) {
    return <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '8px 0', borderBottom: `1px solid ${lmcColors(theme).border}`, marginBottom: 8, flexShrink: 0 }}>{children}</div>;
}

export function ToolButton({ theme, label, children, onClick, disabled = false, pressed, expanded }: {
    theme: PreviewTheme; label: string; children?: React.ReactNode; onClick: () => void; disabled?: boolean; pressed?: boolean; expanded?: boolean;
}) {
    const colors = lmcColors(theme);
    const on = pressed || expanded;
    return <button type="button" aria-label={label} title={label} aria-pressed={pressed} aria-expanded={expanded} disabled={disabled} onClick={onClick} style={{
        minHeight: 32, minWidth: 32, padding: '4px 10px', borderRadius: 8, border: `1px solid ${on ? colors.brandBorder : colors.border}`, flexShrink: 0,
        background: on ? colors.brandSoft : theme.colors.surface, color: on ? colors.brandInk : theme.colors.text,
        cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.45 : 1, fontSize: 13, fontFamily: 'inherit', whiteSpace: 'nowrap',
    }}>{children ?? label}</button>;
}

export function SearchInput({ theme, label, value, onChange, onStep }: {
    theme: PreviewTheme; label: string; value: string; onChange: (value: string) => void; onStep?: (direction: 1 | -1) => void;
}) {
    return <input type="search" aria-label={label} placeholder={label} value={value} onChange={event => onChange(event.target.value)}
        onKeyDown={event => {
            // Enter also commits an input method's candidate; that one is not a search step.
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || !onStep) return;
            event.preventDefault();
            onStep(event.shiftKey ? -1 : 1);
        }}
        style={{
            flex: '1 1 140px', minWidth: 0, maxWidth: 260, height: 32, boxSizing: 'border-box', padding: '0 10px', borderRadius: 8, fontSize: 13, fontFamily: 'inherit',
            border: `1px solid ${lmcColors(theme).border}`, background: theme.colors.surface, color: theme.colors.text,
        }} />;
}

export function StatusText({ theme, children }: { theme: PreviewTheme; children: React.ReactNode }) {
    return <span role="status" style={{ fontSize: 12, color: theme.colors.textSecondary, whiteSpace: 'nowrap' }}>{children}</span>;
}

export function scrollBox(fill: boolean): React.CSSProperties {
    return { overflow: 'auto', maxWidth: '100%', maxHeight: fill ? '100%' : 'min(60vh, 560px)' };
}

export function PlainTable({ rows, theme, label }: { rows: string[][]; theme: PreviewTheme; label: string }) {
    return <table aria-label={label} style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, color: theme.colors.text }}>
        <tbody>{rows.map((row, index) => <tr key={index}>{(row.length ? row : ['']).map((cell, column) =>
            <td key={column} style={{
                border: `1px solid ${theme.colors.divider}`, padding: '8px 12px', verticalAlign: 'top',
                minWidth: '6ch', maxWidth: '48ch', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
            }}>{cell}</td>,
        )}</tr>)}</tbody>
    </table>;
}

/** Formatted text. Links carry only `http(s)` targets, checked when the file was parsed. */
export function RichText({ text, runs, theme }: { text: string; runs?: DocxRun[]; theme: PreviewTheme }) {
    if (!runs) return <>{text}</>;
    return <>{runs.map((run, index) => {
        const decoration = [run.underline && 'underline', run.strike && 'line-through'].filter(Boolean).join(' ');
        const style: React.CSSProperties = {
            fontWeight: run.bold ? 600 : undefined,
            fontStyle: run.italic ? 'italic' : undefined,
            textDecoration: decoration || undefined,
            ...(run.code ? { fontFamily: MONO_STACK, fontSize: '0.92em', background: theme.colors.surfaceHigh, borderRadius: 4, padding: '1px 4px' } : null),
        };
        return run.href
            ? <a key={index} href={run.href} target="_blank" rel="noopener noreferrer nofollow" style={{ ...style, color: theme.colors.textLink }}>{run.text}</a>
            : <span key={index} style={style}>{run.text}</span>;
    })}</>;
}

/** Shows a picture stored in a document. Its object URL lives exactly as long as this element. */
export function EmbeddedImage({ image, fallbackAlt, style }: { image: OfficeImage; fallbackAlt: string; style?: React.CSSProperties }) {
    const [url, setUrl] = React.useState<string | null>(null);
    const [failed, setFailed] = React.useState(false);
    React.useEffect(() => {
        const next = URL.createObjectURL(image.blob);
        setFailed(false);
        setUrl(next);
        return () => URL.revokeObjectURL(next);
    }, [image]);
    if (!url || failed) return null;
    return <img src={url} alt={image.alt || fallbackAlt} onError={() => setFailed(true)} style={{ display: 'block', maxWidth: '100%', height: 'auto', objectFit: 'contain', ...style }} />;
}
