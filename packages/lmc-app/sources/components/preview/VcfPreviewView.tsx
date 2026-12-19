import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { lmcColors } from '@/components/lmc/lmcColors';
import { parseContacts, type Contact, type ContactValue } from '@/utils/lmc/vcfPreview';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { getCurrentLanguage, t } from '@/text';
import { EmbeddedImage, MutedText, Pill, SearchInput, StatusText, ToolButton, Toolbar, ViewerBody, ViewerShell, copyText, type PreviewTheme } from './viewerParts';
import { SourceFallback } from './SourceFallback';

const PAGE = 60;

/** Contact cards. Pressing a number or an address copies it. */
export function VcfPreviewView({ text, name, fill }: { text: string; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const copy = getV280CopyA(getCurrentLanguage()).preview;
    const { contacts, truncated } = React.useMemo(() => parseContacts(text), [text]);
    const [query, setQuery] = React.useState('');
    const [limit, setLimit] = React.useState(PAGE);
    const needle = query.trim().toLowerCase();
    const found = React.useMemo(() => (needle ? contacts.filter(contact => [contact.name, contact.organization, contact.title, ...[...contact.phones, ...contact.emails].map(item => item.value)].join('\n').toLowerCase().includes(needle)) : contacts), [contacts, needle]);
    if (!contacts.length) return <SourceFallback text={text} name={name} fill={fill} />;
    return <ViewerShell fill={fill}>
        <Toolbar theme={theme}>
            {contacts.length > 1 && <SearchInput theme={theme} label={t('lmc.filePreview.searchContacts')} value={query} onChange={setQuery} />}
            <StatusText theme={theme}>{t('lmc.filePreview.contactCount', { count: found.length })}</StatusText>
        </Toolbar>
        <ViewerBody fill={fill} label={name}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 280px), 1fr))', gap: 12 }}>{found.slice(0, limit).map((contact, index) => <Card key={index} contact={contact} theme={theme} />)}</div>
            {found.length > limit && <div style={{ padding: '12px 0' }}><ToolButton theme={theme} label={t('lmc.filePreview.showMore')} onClick={() => setLimit(value => value + PAGE)} /></div>}
            {!found.length && <MutedText theme={theme}>{t('lmc.filePreview.noMatches')}</MutedText>}
            {truncated && <MutedText theme={theme}>{copy.truncated}</MutedText>}
        </ViewerBody>
    </ViewerShell>;
}

function Card({ contact, theme }: { contact: Contact; theme: PreviewTheme }) {
    const colors = lmcColors(theme);
    const [copied, setCopied] = React.useState('');
    const values = (items: ContactValue[]) => items.map((item, index) => <button key={index} type="button" aria-label={`${t('common.copy')} ${item.value}`} onClick={() => void copyText(item.value).then(ok => { if (ok) setCopied(item.value); })} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, minHeight: 32, border: 0, padding: 0, background: 'transparent', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', fontSize: 14, color: theme.colors.textLink, overflowWrap: 'anywhere' }}>
        {item.value}{item.types.map(type => <Pill key={type} theme={theme}>{type}</Pill>)}{copied === item.value && <Pill theme={theme} tone="success">{t('common.copied')}</Pill>}
    </button>);
    return <article style={{ border: `1px solid ${colors.border}`, borderRadius: 10, padding: 14, color: theme.colors.text, display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
            {contact.photo
                ? <EmbeddedImage image={{ ...contact.photo, alt: contact.name }} fallbackAlt={contact.name} style={{ width: 48, height: 48, borderRadius: 24, objectFit: 'cover' }} />
                : <span aria-hidden style={{ width: 48, height: 48, flexShrink: 0, borderRadius: 24, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 18, fontWeight: 600, background: colors.brandSoft, color: colors.brandInk }}>{[...contact.name][0]?.toUpperCase() ?? '?'}</span>}
            <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <div style={{ fontSize: 16, lineHeight: '22px', fontWeight: 600 }}>{contact.name || t('lmc.filePreview.noTitle')}</div>
                {(contact.title || contact.organization) && <div style={{ fontSize: 13, lineHeight: '18px', color: theme.colors.textSecondary }}>{[contact.title, contact.organization].filter(Boolean).join(' · ')}</div>}
            </div>
        </div>
        {values(contact.phones)}
        {values(contact.emails)}
        {contact.addresses.map((item, index) => <div key={index} style={{ fontSize: 13, lineHeight: '19px', overflowWrap: 'anywhere' }}>{item.value}</div>)}
        {contact.urls.map(url => <a key={url} href={url} target="_blank" rel="noopener noreferrer nofollow" style={{ fontSize: 13, color: theme.colors.textLink, overflowWrap: 'anywhere' }}>{url}</a>)}
        {contact.note && <div style={{ fontSize: 13, lineHeight: 1.5, color: theme.colors.textSecondary, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{contact.note}</div>}
    </article>;
}
