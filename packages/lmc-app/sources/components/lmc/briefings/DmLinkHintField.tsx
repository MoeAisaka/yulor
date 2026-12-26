import * as React from 'react';
import { View } from 'react-native';
import { Text } from '@/components/StyledText';
import { uiTones } from '@/components/ui/tokens';
import { BRIEFING_LIMITS, updateBriefingSettings } from '@/sync/apiBriefings';
import { t } from '@/text';
import { useBriefings, useBriefingsStore } from './briefingsStore';
import { LoungeButton } from './loungeControls';
import { useLoungePalette } from './loungeTheme';
import { Input, Label } from './publisherFields';

/** What stands in brackets after the link at the end of every message, for example which network it needs. The same for all issues. */
export function DmLinkHintField() {
    const c = useLoungePalette();
    const { overview } = useBriefings();
    const saved = overview?.dmLinkHint;
    const [draft, setDraft] = React.useState<string | null>(null);
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState('');
    // An older server has no such setting.
    if (saved === undefined) return null;
    const value = draft ?? saved ?? '';
    const hint = value.trim();
    const dirty = hint !== (saved ?? '');
    const save = async () => {
        if (saving || !dirty) return;
        setSaving(true);
        setError('');
        try {
            const { dmLinkHint } = await updateBriefingSettings({ dmLinkHint: hint || null });
            useBriefingsStore.setState((state) => (state.overview ? { overview: { ...state.overview, dmLinkHint } } : {}));
            // What was typed while it was being saved stays.
            setDraft((current) => (current === null || current.trim() === hint ? null : current));
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : t('lmc.lounge.backdropFailed'));
        } finally {
            setSaving(false);
        }
    };
    return (
        <View testID="publisher-dm-link" style={{ gap: 6 }}>
            <Label text={t('lmc.lounge.dmLinkHint')} />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Input testID="publisher-dm-link-hint" label={t('lmc.lounge.dmLinkHint')} placeholder={t('lmc.lounge.dmLinkHintPlaceholder')} value={value} onChange={(next) => { setError(''); setDraft(next); }} max={BRIEFING_LIMITS.dmLinkHint} flex={1} />
                <LoungeButton testID="publisher-dm-link-save" kind="outline" size={38} label={t('common.save')} busy={saving} disabled={!dirty} onPress={() => void save()} />
            </View>
            <Text testID="publisher-dm-link-preview" style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>
                {t('lmc.lounge.dmLinkPreview')} <Text style={{ fontSize: 12, lineHeight: 18, color: c.accent }}>{hint ? t('lmc.lounge.dmLinkWith', { title: hint }) : t('lmc.lounge.dmLinkPlain')}</Text>
            </Text>
            {error ? <Text testID="publisher-dm-link-error" accessibilityLiveRegion="polite" style={{ fontSize: 12, lineHeight: 18, color: uiTones(c.theme).danger.fg }}>{error}</Text> : null}
        </View>
    );
}
