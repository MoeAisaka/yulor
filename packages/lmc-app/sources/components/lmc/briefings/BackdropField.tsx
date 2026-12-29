import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { updateBriefingSettings, type BriefingBackdrop } from '@/sync/apiBriefings';
import { t } from '@/text';
import { showToast } from '../Toast';
import { loadBriefings, useBriefings, useBriefingsStore } from './briefingsStore';
import { LoungeBackdrop } from './LoungeBackdrop';
import { LoungeButton } from './loungeControls';
import { isZh, serif, useLoungePalette } from './loungeTheme';
import { Label, useImageUpload } from './publisherFields';

const OPACITIES = [0.08, 0.12, 0.16, 0.22];
const BLURS = [10, 18, 28, 40];
const DEFAULTS = { opacity: 0.12, blurPx: 18 };
/** The page the preview stands for. */
const PAGE = { width: 1376, height: 620, wash: 480, share: 0.64 };

const same = (a: BriefingBackdrop | null, b: BriefingBackdrop | null) => a?.imageFile === b?.imageFile && a?.opacity === b?.opacity && a?.blurPx === b?.blurPx;

/** The picture behind the upper right of the Reading Room: chosen here, seen here, and only then saved for everyone. */
export function BackdropField() {
    const c = useLoungePalette();
    const { overview } = useBriefings();
    const saved = overview?.backdrop ?? null;
    const [draft, setDraft] = React.useState<BriefingBackdrop | null>(saved);
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState('');
    const [width, setWidth] = React.useState(0);
    const { uploading, pick } = useImageUpload({
        onDone: ({ filename, url }) => { setError(''); setDraft((value) => ({ ...DEFAULTS, ...value, imageFile: filename, imageUrl: url })); },
        onError: setError,
    });
    const busy = saving || uploading;
    const dirty = !same(draft, saved);
    const change = (next: Partial<BriefingBackdrop>) => { setError(''); setDraft((value) => value && { ...value, ...next }); };
    const save = async () => {
        if (busy) return;
        setSaving(true);
        setError('');
        try {
            const { backdrop } = await updateBriefingSettings({ backdrop: draft && { imageFile: draft.imageFile, opacity: draft.opacity, blurPx: draft.blurPx } });
            // The page behind the dialog changes at once.
            useBriefingsStore.setState((state) => (state.overview ? { overview: { ...state.overview, backdrop } } : {}));
            setDraft(backdrop);
            showToast(t('lmc.lounge.backdropSaved'), 'success');
            void loadBriefings(true);
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : t('lmc.lounge.backdropFailed'));
        } finally {
            setSaving(false);
        }
    };
    const scale = width / PAGE.width;
    return (
        <View testID="backdrop-field" style={{ gap: 18 }}>
            <View style={{ gap: 4 }}>
                <Text accessibilityRole="header" style={{ fontSize: 20, lineHeight: 28, color: c.ink, ...serif }}>{t('lmc.lounge.backdrop')}</Text>
                <Text style={{ fontSize: 13, lineHeight: 20, color: c.sub }}>{t('lmc.lounge.backdropHint')}</Text>
            </View>
            <View testID="backdrop-preview" accessibilityLabel={t('lmc.lounge.backdropPreview')} onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)}
                style={{ width: '100%', aspectRatio: PAGE.width / PAGE.height, borderRadius: 14, borderWidth: 1, borderColor: c.line, overflow: 'hidden', backgroundColor: c.canvas }}>
                {draft && width > 0 ? <LoungeBackdrop key={draft.imageUrl} backdrop={draft} scale={scale} width={Math.round(width * PAGE.share)} height={Math.round(PAGE.wash * scale)} /> : null}
                {width > 0 ? <PagePreview scale={scale} /> : null}
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                <LoungeButton testID="backdrop-upload" kind="outline" size={38} icon="image-outline" label={draft ? t('lmc.lounge.backdropReplace') : t('lmc.lounge.backdropUpload')} busy={uploading} disabled={saving} onPress={pick} />
                {draft ? <LoungeButton testID="backdrop-clear" size={38} label={t('lmc.lounge.backdropClear')} disabled={busy} onPress={() => { setError(''); setDraft(null); }} /> : <Text style={{ flexShrink: 1, fontSize: 13, lineHeight: 20, color: c.mute }}>{t('lmc.lounge.backdropNone')}</Text>}
            </View>
            {draft ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 32, rowGap: 16 }}>
                    <Choice name="opacity" label={t('lmc.lounge.backdropOpacity')} value={draft.opacity} options={OPACITIES} format={(value) => `${Math.round(value * 100)}%`} disabled={busy} onChange={(opacity) => change({ opacity })} />
                    <Choice name="blur" label={t('lmc.lounge.backdropBlur')} value={draft.blurPx} options={BLURS} format={(value) => `${value}px`} disabled={busy} onChange={(blurPx) => change({ blurPx })} />
                </View>
            ) : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
                <LoungeButton testID="backdrop-save" kind="primary" size={40} label={t('lmc.lounge.backdropSave')} busy={saving} disabled={!dirty || uploading} onPress={() => void save()} />
                <Text testID="backdrop-status" accessibilityLiveRegion="polite" style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 20, color: error ? uiTones(c.theme).danger.fg : c.mute }}>{error || (dirty ? t('lmc.lounge.backdropUnsaved') : '')}</Text>
            </View>
        </View>
    );
}

function Choice({ name, label, value, options, format, disabled, onChange }: { name: string; label: string; value: number; options: readonly number[]; format: (value: number) => string; disabled: boolean; onChange: (value: number) => void }) {
    const c = useLoungePalette();
    // Set some other way to something in between: shown as it is.
    const shown = options.includes(value) ? options : [...options, value].sort((a, b) => a - b);
    return (
        <View style={{ gap: 8 }}>
            <Label text={label} />
            <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: 'row', alignSelf: 'flex-start', padding: 3, borderRadius: 19, backgroundColor: c.soft }}>
                {shown.map((option) => {
                    const active = option === value;
                    return (
                        <Pressable key={option} testID={`backdrop-${name}-${format(option)}`} accessibilityRole="radio" accessibilityLabel={`${label} ${format(option)}`} accessibilityState={{ checked: active, disabled }} aria-checked={active} disabled={disabled} onPress={() => onChange(option)}
                            style={{ minWidth: 54, height: 32, borderRadius: 16, paddingHorizontal: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: active ? c.ink : 'transparent' }}>
                            <Text style={{ fontSize: 13, lineHeight: 18, color: active ? c.canvas : c.sub, fontVariant: ['tabular-nums'], ...Typography.default(active ? 'semiBold' : 'regular') }}>{format(option)}</Text>
                        </Pressable>
                    );
                })}
            </View>
        </View>
    );
}

/** The first screen in outline, enough to judge how words stand on the picture. */
function PagePreview({ scale }: { scale: number }) {
    const c = useLoungePalette();
    const zh = isZh();
    const at = (value: number) => Math.round(value * scale);
    const size = (value: number) => Math.max(8, value * scale);
    return (
        <View aria-hidden pointerEvents="none" style={{ flex: 1 }}>
            <View style={{ height: at(68), borderBottomWidth: 1, borderBottomColor: c.line, paddingHorizontal: at(32), flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <Text style={{ fontSize: size(19), color: c.ink, ...serif }}>{zh ? 'Yulor 决策台' : 'Yulor Executive Desk'}</Text>
                <View style={{ width: at(94), height: at(38), borderRadius: at(19), borderWidth: 1, borderColor: c.line }} />
            </View>
            <View style={{ paddingHorizontal: at(88), paddingTop: at(36), flexDirection: 'row', gap: at(64) }}>
                <Text style={{ width: at(408), fontSize: size(32), color: c.ink, ...serif }}>{zh ? '下午好' : 'Good afternoon'}</Text>
                <View style={{ flex: 1, gap: at(14) }}>
                    <View style={{ height: at(60), borderRadius: at(30), borderWidth: 1, borderColor: c.line, backgroundColor: c.paper }} />
                    <View style={{ flexDirection: 'row', gap: at(8) }}>{[180, 130, 150, 120].map((width) => <View key={width} style={{ width: at(width), height: at(36), borderRadius: at(18), borderWidth: 1, borderColor: c.line }} />)}</View>
                </View>
            </View>
            <View style={{ paddingHorizontal: at(88), paddingTop: at(60), flexDirection: 'row', gap: at(64) }}>
                {[t('lmc.lounge.focus'), t('lmc.hub.title')].map((title) => (
                    <View key={title} style={{ flex: 1, gap: at(20) }}>
                        <Text numberOfLines={1} style={{ paddingBottom: at(10), borderBottomWidth: 1, borderBottomColor: c.line, fontSize: size(20), color: c.ink, ...serif }}>{title}</Text>
                        <View style={{ height: at(150), borderRadius: at(12), backgroundColor: c.soft }} />
                    </View>
                ))}
            </View>
        </View>
    );
}
