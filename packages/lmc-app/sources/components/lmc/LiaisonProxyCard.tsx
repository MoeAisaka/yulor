/** Answering while away: whether the person's AI may answer from work summaries when none of their chats is running, until when, and what it says first. Off unless they turn it on. */
import * as React from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { lmcColors, uiFont, uiRadius } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { OUT_OF_OFFICE_NOTE_MAX, fetchLiaisonPolicy, isLiaisonPolicyUnsupported, isOutOfOfficeActive, putOutOfOfficeProxy, type OutOfOfficeProxy } from '@/sync/apiLiaison';
import { getDateLocale, t } from '@/text';
import { liaisonErrorText } from './liaisonUi';
import { MissionBadge, MissionButton, MissionField, MissionNotice, MissionSegmented } from './missionUi';
import { showToast } from './Toast';

const DAY = 86_400_000;
/** `keep` is the end already saved, to the millisecond. */
export type ProxyExpiry = '1d' | '3d' | '7d' | 'custom' | 'never' | 'keep';
const PRESET_DAYS = { '1d': 1, '3d': 3, '7d': 7 } as const;
const MAX_CUSTOM_DAYS = 365;

/** What the form starts from: the saved note, the saved end kept as it is, and nothing chosen when that end has passed. */
export function proxyDraft(saved: OutOfOfficeProxy | null, now: number): { note: string; expiry: ProxyExpiry | null; days: string } {
    const end = saved?.enabled ? saved.expiresAt ?? null : undefined;
    return { note: saved?.note ?? '', days: '14', expiry: end === undefined ? '3d' : end === null ? 'never' : end > now ? 'keep' : null };
}

/** Null for no end; undefined while none is chosen, the number of days cannot be used, or the end that was kept has passed. */
export function proxyExpiresAt(expiry: ProxyExpiry | null, customDays: string, now: number, saved: OutOfOfficeProxy | null = null): number | null | undefined {
    if (expiry === null) return undefined;
    if (expiry === 'never') return null;
    if (expiry === 'keep') return saved?.expiresAt && saved.expiresAt > now ? saved.expiresAt : undefined;
    if (expiry !== 'custom') return now + PRESET_DAYS[expiry] * DAY;
    const days = /^\d{1,3}$/.test(customDays.trim()) ? Number(customDays) : NaN;
    return days >= 1 && days <= MAX_CUSTOM_DAYS ? now + days * DAY : undefined;
}

const when = (at: number) => new Date(at).toLocaleString(getDateLocale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export const LiaisonProxyCard = React.memo(function LiaisonProxyCard({ summariesOn }: { /** Both the automatic answers and the work summaries are on; without them the proxy can only pass questions on. */ summariesOn: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [proxy, setProxy] = React.useState<OutOfOfficeProxy | null>(null);
    const [supported, setSupported] = React.useState(true);
    const [loadError, setLoadError] = React.useState<string | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    const [editing, setEditing] = React.useState(false);
    const [draft, setDraft] = React.useState(() => proxyDraft(null, 0));
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const [now, setNow] = React.useState(() => Date.now());

    React.useEffect(() => {
        let live = true;
        setLoadError(null);
        fetchLiaisonPolicy().then(
            (policy) => { if (live) { setProxy(policy.outOfOfficeProxy ?? { enabled: false }); setNow(Date.now()); } },
            (failure) => { if (!live) return; if (isLiaisonPolicyUnsupported(failure)) setSupported(false); else setLoadError(liaisonErrorText(failure)); },
        );
        return () => { live = false; };
    }, [attempt]);
    const ends = proxy?.enabled ? proxy.expiresAt ?? null : null;
    // The card turns itself off on the minute it ends, not on the next visit.
    React.useEffect(() => {
        if (ends === null || ends <= Date.now()) return;
        const timer = setTimeout(() => setNow(Date.now()), Math.min(ends - Date.now() + 500, 2_000_000_000));
        return () => clearTimeout(timer);
    }, [ends, now]);

    if (!supported) return null;
    const active = isOutOfOfficeActive(proxy, now);
    const { expiry, days, note } = draft;
    const change = (patch: Partial<typeof draft>) => setDraft((current) => ({ ...current, ...patch }));
    const until = proxyExpiresAt(expiry, days, now, proxy);
    // Every way in and out of the form starts it over from what is saved, so nothing typed and dropped is sent later.
    const edit = (open: boolean) => { const at = Date.now(); setNow(at); setDraft(proxyDraft(proxy, at)); setError(null); setEditing(open); };
    const save = async (next: OutOfOfficeProxy, done: string) => {
        if (busy) return;
        setBusy(true);
        setError(null);
        try {
            const saved = await putOutOfOfficeProxy(next);
            setProxy(saved);
            setNow(Date.now());
            setEditing(false);
            showToast(done, 'success');
        } catch (failure) {
            setError(liaisonErrorText(failure));
        }
        setBusy(false);
    };
    const turnOn = () => {
        const at = Date.now();
        const expiresAt = proxyExpiresAt(expiry, days, at, proxy);
        if (expiresAt === undefined) { setNow(at); return; }
        const text = note.trim();
        void save({ enabled: true, expiresAt, ...(text ? { note: text } : {}) }, t('lmc.liaison.oooSaved'));
    };
    const caption = { ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() };

    return (
        <View testID="liaison-ooo" style={{ gap: 12, padding: 14, borderRadius: uiRadius.card, borderWidth: 1, borderColor: active ? colors.brandInk : colors.border, backgroundColor: theme.colors.surface }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                        <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{t('lmc.liaison.oooTitle')}</Text>
                        {active ? <MissionBadge testID="liaison-ooo-until" tone="success" label={ends === null ? t('lmc.liaison.oooOnForever') : t('lmc.liaison.oooOnUntil', { time: when(ends) })} /> : null}
                    </View>
                    <Text style={caption}>{t('lmc.liaison.oooHint')}</Text>
                </View>
                {proxy ? <Switch testID="liaison-ooo-switch" accessibilityLabel={t('lmc.liaison.oooTitle')} value={active || editing} disabled={busy}
                    onValueChange={(on) => { if (on || !active) { edit(on); return; } edit(false); void save({ enabled: false }, t('lmc.liaison.oooStopped')); }} />
                    : loadError ? null : <ActivityIndicator size="small" color={theme.colors.textSecondary} />}
            </View>
            {loadError ? (
                <View style={{ gap: 8, alignItems: 'flex-start' }}>
                    <MissionNotice tone="danger" icon="alert-circle-outline">{loadError}</MissionNotice>
                    <MissionButton label={t('common.retry')} onPress={() => setAttempt(attempt + 1)} />
                </View>
            ) : null}
            {active || editing ? (
                <MissionNotice testID="liaison-ooo-privacy" icon="shield-checkmark-outline">{t('lmc.liaison.oooPrivacy')}</MissionNotice>
            ) : null}
            {(active || editing) && !summariesOn ? <MissionNotice testID="liaison-ooo-needs" tone="warning">{t('lmc.liaison.oooNeeds')}</MissionNotice> : null}
            {editing ? (
                <View testID="liaison-ooo-form" style={{ gap: 12 }}>
                    <View style={{ gap: 4 }}>
                        <Text style={{ ...caption, ...Typography.default('semiBold') }}>{t('lmc.liaison.oooExpiry')}</Text>
                        <MissionSegmented<ProxyExpiry | ''> testID="liaison-ooo-expiry" value={expiry ?? ''} onChange={(value) => { if (value) change({ expiry: value }); }} options={[
                            { value: '1d', label: t('lmc.liaison.oooDays', { count: 1 }) },
                            { value: '3d', label: t('lmc.liaison.oooDays', { count: 3 }) },
                            { value: '7d', label: t('lmc.liaison.oooDays', { count: 7 }) },
                            { value: 'custom', label: t('lmc.liaison.oooCustom') },
                            { value: 'never', label: t('lmc.liaison.oooForever') },
                        ]} />
                        {expiry === 'keep' && until ? <Text testID="liaison-ooo-keeps" style={caption}>{t('lmc.liaison.oooKeeps', { time: when(until) })}</Text> : null}
                    </View>
                    {expiry === null || (expiry === 'keep' && !until) ? <MissionNotice testID="liaison-ooo-expired" tone="warning">{t('lmc.liaison.oooExpired')}</MissionNotice> : null}
                    {expiry === 'custom' ? <MissionField testID="liaison-ooo-days" label={t('lmc.liaison.oooCustomDays', { max: MAX_CUSTOM_DAYS })} value={days} onChangeText={(value) => change({ days: value })} maxLength={3} inputMode="numeric" editable={!busy} /> : null}
                    <MissionField testID="liaison-ooo-note" label={t('lmc.liaison.oooNote')} placeholder={t('lmc.liaison.oooNotePlaceholder')} hint={t('lmc.liaison.oooNoteHint')} value={note} onChangeText={(value) => change({ note: value })} maxLength={OUT_OF_OFFICE_NOTE_MAX} editable={!busy} />
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        <MissionButton testID="liaison-ooo-save" kind="primary" label={active ? t('common.save') : t('lmc.liaison.oooStart')} busy={busy} disabled={until === undefined} onPress={turnOn} />
                        <MissionButton testID="liaison-ooo-cancel" label={t('common.cancel')} disabled={busy} onPress={() => edit(false)} />
                    </View>
                </View>
            ) : active ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                    <Text testID="liaison-ooo-note-shown" style={{ flex: 1, minWidth: 140, ...caption }}>{proxy?.note ? `“${proxy.note}”` : t('lmc.liaison.oooNoNote')}</Text>
                    <MissionButton testID="liaison-ooo-edit" label={t('lmc.liaison.oooEdit')} disabled={busy} onPress={() => edit(true)} />
                </View>
            ) : null}
            {error ? <MissionNotice testID="liaison-ooo-error" tone="danger" icon="alert-circle-outline">{error}</MissionNotice> : null}
        </View>
    );
});
